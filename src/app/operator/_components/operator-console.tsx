"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  CONVERSATION_STATUSES,
  type Conversation,
  type ConversationSummary,
  type ListMessagesResponse,
} from "@/lib/chat-types";
import {
  fetchConversations,
  fetchMessages,
  postClose,
  postReply,
  postStart,
  type ApiFailure,
} from "../_lib/api-client";
import { ConversationDetail } from "./conversation-detail";
import { ConversationList, type ListFilter } from "./conversation-list";
import { SignOutButton } from "./sign-out-button";

type Notice = { kind: "success" | "error" | "info"; text: string } | null;
type Busy = "start" | "send" | "close" | null;
type Detail = ListMessagesResponse;

interface Props {
  /** サーバーで確かめた、ログイン中の担当者 */
  operator: { id: string; email: string | null };
}

/** 会話の新しい状態を一覧に反映する（最新メッセージは、新しく送ったものがあれば差し替える） */
function mergeIntoList(
  list: ConversationSummary[] | null,
  conversation: Conversation,
  lastMessage?: ConversationSummary["last_message"],
): ConversationSummary[] | null {
  if (!list) return list;
  return list.map((c) =>
    c.id === conversation.id
      ? { ...c, ...conversation, last_message: lastMessage === undefined ? c.last_message : lastMessage }
      : c,
  );
}

export function OperatorConsole({ operator }: Props) {
  const router = useRouter();
  const me = operator.id;

  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ListFilter>("open");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<Notice>(null);

  // 古い応答で新しい表示を上書きしないための目印
  const selectedIdRef = useRef<string | null>(null);
  const listRequestRef = useRef(0);

  /** セッションが切れていたらログイン画面へ。処理したら true */
  function handleUnauthorized(failure: ApiFailure) {
    if (failure.status !== 401) return false;
    router.replace("/operator/login");
    router.refresh();
    return true;
  }

  /** 一覧の応答を反映する。後から出したリクエストがあれば、古い応答は捨てる */
  function applyListResult(
    requestId: number,
    result: Awaited<ReturnType<typeof fetchConversations>>,
    selectFirst: boolean,
  ) {
    if (requestId !== listRequestRef.current) return;
    setListLoading(false);
    if (!result.ok) {
      if (handleUnauthorized(result)) return;
      setListError(`一覧を読み込めませんでした：${result.message}`);
      return;
    }
    setListError(null);
    setConversations(result.data.conversations);
    if (selectFirst && selectedIdRef.current === null) {
      const first = result.data.conversations.find((c) => c.status !== "closed");
      if (first) void selectConversation(first.id);
    }
  }

  async function loadList() {
    const requestId = ++listRequestRef.current;
    setListLoading(true);
    applyListResult(requestId, await fetchConversations(), false);
  }

  /** 会話履歴を読み直す。表示中の会話の応答だけを反映し、読み直した会話を返す */
  async function loadDetail(id: string): Promise<Conversation | null> {
    const result = await fetchMessages(id);
    if (selectedIdRef.current !== id) return result.ok ? result.data.conversation : null;
    setDetailLoading(false);
    if (!result.ok) {
      if (handleUnauthorized(result)) return null;
      setDetail(null);
      setDetailError(
        result.status === 404 ? "この会話は見つかりませんでした" : `会話を読み込めませんでした：${result.message}`,
      );
      return null;
    }
    setDetailError(null);
    setDetail(result.data);
    setConversations((list) => mergeIntoList(list, result.data.conversation));
    return result.data.conversation;
  }

  async function selectConversation(id: string) {
    selectedIdRef.current = id;
    setSelectedId(id);
    setDetail((d) => (d?.conversation.id === id ? d : null));
    setDetailError(null);
    setDetailLoading(true);
    await loadDetail(id);
  }

  useEffect(() => {
    // 初回表示で一覧を読み、未完了の先頭の会話を開く（状態の更新は応答を受け取ってから行う）
    const requestId = ++listRequestRef.current;
    void fetchConversations().then((result) => applyListResult(requestId, result, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 初回だけ読む
  }, []);

  /**
   * 操作が断られたとき（403・404・409）。ほかの担当者の操作などで状態が変わっている可能性があるので、
   * 最新の会話と一覧を読み直し、読み直した担当状況に合わせて案内を出す。
   */
  async function recoverFromRejection(id: string, failure: ApiFailure, action: Exclude<Busy, null>) {
    const [latest] = await Promise.all([loadDetail(id), loadList()]);
    let text = failure.message;
    if (latest?.status === "operator_handling" && latest.assigned_operator_id !== me) {
      text =
        action === "start"
          ? "ほかの担当者が先に対応を開始しました。この会話はほかの担当者が対応中です。"
          : "この会話はほかの担当者が対応中のため、操作できません。";
    } else if (latest?.status === "operator_handling" && latest.assigned_operator_id === me && action === "start") {
      text = "この会話はすでにあなたが対応中です。";
    } else if (latest?.status === "closed") {
      text = "この会話はすでに対応完了になっています。";
    } else if (latest === null && failure.status === 404) {
      text = "この会話は見つかりませんでした。";
    }
    setNotice({ kind: "info", text: `${text}最新の担当状況を表示しています。` });
  }

  async function runAction<T>(
    action: Exclude<Busy, null>,
    call: (id: string) => Promise<{ ok: true; data: T } | ApiFailure>,
    onSuccess: (id: string, data: T) => string,
  ) {
    const id = selectedIdRef.current;
    if (!id || busy) return;
    setBusy(action);
    setNotice(null);
    const result = await call(id);
    setBusy(null);

    if (result.ok) {
      setNotice({ kind: "success", text: onSuccess(id, result.data) });
      void loadList();
      return;
    }
    if (handleUnauthorized(result)) return;
    if (result.status === 403 || result.status === 404 || result.status === 409) {
      await recoverFromRejection(id, result, action);
      return;
    }
    setNotice({ kind: "error", text: `${result.message}（${result.status || "通信エラー"}）` });
  }

  /** API が返した会話の状態を、表示中の会話と一覧に反映する */
  function applyConversation(id: string, conversation: Conversation) {
    if (selectedIdRef.current === id) {
      setDetail((d) => (d && d.conversation.id === id ? { ...d, conversation } : d));
    }
    setConversations((list) => mergeIntoList(list, conversation));
  }

  function handleStart() {
    void runAction("start", postStart, (id, data) => {
      applyConversation(id, data.conversation);
      return "対応を開始しました。この会話はあなたの担当になりました。";
    });
  }

  function handleClose() {
    if (!window.confirm("この会話を対応完了にしますか？完了後は返信できなくなります。")) return;
    void runAction("close", postClose, (id, data) => {
      applyConversation(id, data.conversation);
      return "対応完了にしました。";
    });
  }

  function handleSend() {
    const id = selectedIdRef.current;
    if (!id) return;
    const content = (drafts[id] ?? "").trim();
    void runAction(
      "send",
      (target) => postReply(target, content),
      (target, data) => {
        const { message, conversation } = data;
        if (selectedIdRef.current === target) {
          setDetail((d) =>
            d && d.conversation.id === target
              ? {
                  conversation,
                  messages: d.messages.some((m) => m.id === message.id) ? d.messages : [...d.messages, message],
                }
              : d,
          );
        }
        setConversations((list) =>
          mergeIntoList(list, conversation, {
            sender_type: message.sender_type,
            content: message.content,
            created_at: message.created_at,
          }),
        );
        setDrafts((d) => ({ ...d, [target]: "" }));
        return "返信を送信しました。";
      },
    );
  }

  function handleRefresh() {
    setNotice(null);
    void loadList();
    if (selectedIdRef.current) void loadDetail(selectedIdRef.current);
  }

  const all = conversations ?? [];
  const visible =
    filter === "all"
      ? all
      : filter === "open"
        ? all.filter((c) => c.status !== "closed")
        : all.filter((c) => c.status === filter);
  const counts = {
    all: all.length,
    open: all.filter((c) => c.status !== "closed").length,
    ...Object.fromEntries(CONVERSATION_STATUSES.map((s) => [s, all.filter((c) => c.status === s).length])),
  } as Record<ListFilter, number>;

  const shownDetail = detail && detail.conversation.id === selectedId ? detail : null;

  return (
    <div className="flex h-dvh flex-col bg-stone-50 text-stone-900">
      <header className="flex flex-wrap items-center gap-3 border-b border-stone-200 bg-white px-5 py-3">
        <h1 className="text-lg font-bold tracking-wide">
          BOTANICA <span className="font-medium text-stone-500">担当者コンソール</span>
        </h1>
        <div className="ml-auto flex items-center gap-3 text-sm">
          <span className="rounded-md bg-stone-100 px-2.5 py-1 text-stone-700">
            ログイン中：<span className="font-semibold">{operator.email ?? "担当者"}</span>
          </span>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={listLoading}
            className="rounded-md border border-stone-300 px-2.5 py-1 text-stone-700 hover:bg-stone-100 disabled:cursor-wait disabled:opacity-60"
          >
            {listLoading ? "読み込み中…" : "最新の状態に更新"}
          </button>
          <SignOutButton />
        </div>
      </header>

      {(notice || listError) && (
        <div
          role={notice?.kind === "error" || (!notice && listError) ? "alert" : "status"}
          className={`flex items-center gap-3 border-b px-5 py-2 text-sm ${
            notice?.kind === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : notice?.kind === "info"
                ? "border-amber-300 bg-amber-50 text-amber-900"
                : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          <span>{notice?.text ?? listError}</span>
          {notice && (
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="ml-auto text-xs underline underline-offset-2"
            >
              閉じる
            </button>
          )}
        </div>
      )}

      <main className="grid min-h-0 flex-1 grid-cols-[minmax(18rem,24rem)_1fr]">
        <ConversationList
          conversations={visible}
          counts={counts}
          filter={filter}
          onFilterChange={setFilter}
          selectedId={selectedId}
          onSelect={(id) => {
            setNotice(null);
            void selectConversation(id);
          }}
          currentOperatorId={me}
          loading={conversations === null && listLoading}
        />
        {shownDetail ? (
          <ConversationDetail
            conversation={shownDetail.conversation}
            messages={shownDetail.messages}
            currentOperatorId={me}
            draft={drafts[shownDetail.conversation.id] ?? ""}
            onDraftChange={(value) => setDrafts((d) => ({ ...d, [shownDetail.conversation.id]: value }))}
            busy={busy}
            onStart={handleStart}
            onClose={handleClose}
            onSend={handleSend}
          />
        ) : (
          <section className="flex items-center justify-center text-sm text-stone-500" aria-live="polite">
            {selectedId === null
              ? "左の一覧から問い合わせを選んでください"
              : detailLoading
                ? "会話を読み込んでいます…"
                : (detailError ?? "会話を読み込めませんでした")}
          </section>
        )}
      </main>
    </div>
  );
}
