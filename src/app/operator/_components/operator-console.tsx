"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  CONVERSATION_STATUSES,
  type Conversation,
  type ConversationSummary,
  type ListMessagesResponse,
  type Message,
} from "@/lib/chat-types";
import { isStatusRegression, mergeMessagesById } from "@/lib/realtime-rows";
import {
  fetchConversations,
  fetchMessages,
  postClose,
  postReply,
  postStart,
  type ApiFailure,
} from "../_lib/api-client";
import { subscribeConversationList, subscribeConversationMessages } from "../_lib/operator-realtime";
import { ConversationDetail } from "./conversation-detail";
import { ConversationList, type ListFilter } from "./conversation-list";
import { SignOutButton } from "./sign-out-button";

type Notice = { kind: "success" | "error" | "info"; text: string } | null;
type Busy = "start" | "send" | "close" | null;
type Detail = ListMessagesResponse;
type RealtimeState = "connecting" | "connected" | "disconnected";
type LastMessage = ConversationSummary["last_message"];

interface Props {
  /** サーバーで確かめた、ログイン中の担当者 */
  operator: { id: string; email: string | null };
}

// ---- 一覧と履歴のまとめ方 ----
// APIの応答と Realtime は前後して届くことがある。会話もメッセージも消えることはなく、状態は先へ進むだけなので、
// どちらで届いても「IDでまとめる・状態は戻さない・最新メッセージは新しいほう」で反映する。

const byNewest = (a: Conversation, b: Conversation) =>
  Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id);

function newerLastMessage(a: LastMessage, b: LastMessage): LastMessage {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.created_at) >= Date.parse(a.created_at) ? b : a;
}

/** 会話の新しい状態を反映する。遅れて届いた古い状態には戻さない */
function mergeConversationState<T extends Conversation>(current: T, next: Conversation): T {
  if (isStatusRegression(current.status, next.status)) return current;
  return {
    ...current,
    status: next.status,
    assigned_operator_id: next.assigned_operator_id,
    category: next.category,
  };
}

/** 会話を一覧に反映する。一覧になければ（新しい会話）追加し、作成日時の新しい順に並べる */
function upsertConversation(list: ConversationSummary[] | null, conversation: Conversation) {
  if (!list) return list;
  const current = list.find((c) => c.id === conversation.id);
  if (!current) return [...list, { ...conversation, last_message: null }].sort(byNewest);
  const next = mergeConversationState(current, conversation);
  return next === current ? list : list.map((c) => (c.id === conversation.id ? next : c));
}

/** 一覧の最新メッセージを更新する（より新しいときだけ） */
function applyLastMessage(list: ConversationSummary[] | null, message: Message) {
  if (!list) return list;
  const last: LastMessage = {
    sender_type: message.sender_type,
    content: message.content,
    created_at: message.created_at,
  };
  return list.map((c) =>
    c.id === message.conversation_id ? { ...c, last_message: newerLastMessage(c.last_message, last) } : c,
  );
}

/** 読み直した一覧を反映する。読み直しの後に Realtime で届いた会話や変更は残す */
function mergeListSnapshot(list: ConversationSummary[] | null, snapshot: ConversationSummary[]) {
  if (!list) return snapshot;
  const byId = new Map(list.map((c) => [c.id, c]));
  for (const s of snapshot) {
    const c = byId.get(s.id);
    byId.set(
      s.id,
      c ? { ...mergeConversationState(c, s), last_message: newerLastMessage(c.last_message, s.last_message) } : s,
    );
  }
  return [...byId.values()].sort(byNewest);
}

/** 読み直した会話履歴を反映する。同じ会話なら、メッセージは ID でまとめる（二重に表示しない） */
function mergeDetail(current: Detail | null, incoming: Detail): Detail {
  if (!current || current.conversation.id !== incoming.conversation.id) return incoming;
  return {
    conversation: mergeConversationState(current.conversation, incoming.conversation),
    messages: mergeMessagesById(current.messages, incoming.messages),
  };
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
  /** 一覧の購読の状態 */
  const [listRealtime, setListRealtime] = useState<RealtimeState>("connecting");
  /** 開いている会話の購読の状態（会話ごと。会話を切り替えたら「接続中」から始める） */
  const [messagesRealtime, setMessagesRealtime] = useState<{ id: string; state: RealtimeState } | null>(null);
  /** 増やすと購読し直す（ログアウトに失敗したとき） */
  const [realtimeEpoch, setRealtimeEpoch] = useState(0);

  // 古い応答で新しい表示を上書きしないための目印
  const selectedIdRef = useRef<string | null>(null);
  const listRequestRef = useRef(0);
  /** Realtime の購読をやめる関数（ログアウトの前にも呼ぶ） */
  const unsubscribeListRef = useRef<(() => void) | null>(null);
  const unsubscribeMessagesRef = useRef<(() => void) | null>(null);
  /** 一覧の読み直しの予約（新しい会話や引き継ぎのとき、最新メッセージの表示のために読み直す） */
  const listRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    setConversations((list) => mergeListSnapshot(list, result.data.conversations));
    if (selectFirst && selectedIdRef.current === null) {
      const first = result.data.conversations.find((c) => c.status !== "closed");
      if (first) void selectConversation(first.id);
    }
  }

  /** 一覧を読み直す。selectFirst なら、まだ何も開いていないときに未完了の先頭の会話を開く */
  async function loadList(selectFirst = false) {
    const requestId = ++listRequestRef.current;
    setListLoading(true);
    applyListResult(requestId, await fetchConversations(), selectFirst);
  }

  /**
   * 会話履歴を読み直す。表示中の会話の応答だけを反映し、読み直した会話を返す。
   * keepOnError（再接続時の読み直し）では、一時的に読めなくても今の表示を消さない。
   */
  async function loadDetail(id: string, { keepOnError = false } = {}): Promise<Conversation | null> {
    const result = await fetchMessages(id);
    if (selectedIdRef.current !== id) return result.ok ? result.data.conversation : null;
    setDetailLoading(false);
    if (!result.ok) {
      if (handleUnauthorized(result)) return null;
      if (keepOnError && result.status !== 404) return null;
      setDetail(null);
      setDetailError(
        result.status === 404 ? "この会話は見つかりませんでした" : `会話を読み込めませんでした：${result.message}`,
      );
      return null;
    }
    setDetailError(null);
    setDetail((d) => mergeDetail(d, result.data));
    setConversations((list) => upsertConversation(list, result.data.conversation));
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

  // ---- Realtime ----
  // 届いた変更は表示に反映するだけ。返信や状態の変更は、これまでどおり API を通す。
  // 購読は「一覧（会話の追加・変更）」と「開いている会話（メッセージの追加）」の2つ（docs/chat-api.md 1.5）。

  /** 少し待ってから一覧を読み直す（続けて届いた変更は1回にまとめる） */
  function scheduleListRefresh() {
    if (listRefreshTimerRef.current) clearTimeout(listRefreshTimerRef.current);
    listRefreshTimerRef.current = setTimeout(() => {
      listRefreshTimerRef.current = null;
      void loadList();
    }, 400);
  }

  /** 会話が作られた・変わった：一覧に反映し、開いている会話なら見出しの状態も更新する */
  const onRealtimeConversation = useEffectEvent((conversation: Conversation, event: "INSERT" | "UPDATE") => {
    setConversations((list) => upsertConversation(list, conversation));
    if (selectedIdRef.current === conversation.id) {
      setDetail((d) =>
        d && d.conversation.id === conversation.id
          ? { ...d, conversation: mergeConversationState(d.conversation, conversation) }
          : d,
      );
    }
    // メッセージは開いている会話の分しか購読しないので、新しい会話と引き継ぎでは
    // 一覧を読み直して最新メッセージ（顧客の質問・AIの引き継ぎの案内）も表示する
    if (event === "INSERT" || conversation.status === "waiting_operator") scheduleListRefresh();
  });

  /** 開いている会話にメッセージが追加された：履歴と一覧の最新メッセージを更新する（ID で重複を除く） */
  const onRealtimeMessage = useEffectEvent((message: Message) => {
    setConversations((list) => applyLastMessage(list, message));
    if (selectedIdRef.current === message.conversation_id) {
      setDetail((d) =>
        d && d.conversation.id === message.conversation_id
          ? { ...d, messages: mergeMessagesById(d.messages, [message]) }
          : d,
      );
    }
  });

  /**
   * 一覧の購読が有効になった（初回と再接続のたび）。購読を始めるまでや切れている間の変更を取りこぼさないよう、
   * 一覧を読み直す。入力中の返信（drafts）には触れないので、そのまま残る。
   */
  const onListConnected = useEffectEvent(() => {
    setListRealtime("connected");
    void loadList(true);
  });
  const onListDisconnected = useEffectEvent(() => setListRealtime("disconnected"));

  /** 開いている会話の購読が有効になった（初回・再接続のたび）：その会話を読み直す */
  const onMessagesConnected = useEffectEvent((id: string) => {
    setMessagesRealtime({ id, state: "connected" });
    if (selectedIdRef.current === id) void loadDetail(id, { keepOnError: true });
  });
  const onMessagesDisconnected = useEffectEvent((id: string) => setMessagesRealtime({ id, state: "disconnected" }));

  // 一覧の購読。画面を離れたら（アンマウント）解除する
  useEffect(() => {
    const unsubscribe = subscribeConversationList({
      onConversation: (c, event) => onRealtimeConversation(c, event),
      onConnected: () => onListConnected(),
      onDisconnected: () => onListDisconnected(),
    });
    unsubscribeListRef.current = unsubscribe;
    return () => {
      unsubscribe();
      unsubscribeListRef.current = null;
      if (listRefreshTimerRef.current) clearTimeout(listRefreshTimerRef.current);
    };
  }, [realtimeEpoch]);

  // 開いている会話の購読。会話を切り替えたとき・画面を離れたときは、前の会話の購読を解除する
  useEffect(() => {
    if (!selectedId) return;
    const unsubscribe = subscribeConversationMessages(selectedId, {
      onMessage: (m) => onRealtimeMessage(m),
      onConnected: () => onMessagesConnected(selectedId),
      onDisconnected: () => onMessagesDisconnected(selectedId),
    });
    unsubscribeMessagesRef.current = unsubscribe;
    return () => {
      unsubscribe();
      if (unsubscribeMessagesRef.current === unsubscribe) unsubscribeMessagesRef.current = null;
    };
  }, [selectedId, realtimeEpoch]);

  /** ログアウトの前に購読をやめる（セッションを消した後にイベントを待ち続けない） */
  function stopRealtime() {
    unsubscribeListRef.current?.();
    unsubscribeListRef.current = null;
    unsubscribeMessagesRef.current?.();
    unsubscribeMessagesRef.current = null;
  }

  /** ログアウトできなかったときは、画面に残るので購読し直す */
  function restartRealtime() {
    setListRealtime("connecting");
    setMessagesRealtime(null);
    setRealtimeEpoch((n) => n + 1);
  }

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
      setDetail((d) =>
        d && d.conversation.id === id ? { ...d, conversation: mergeConversationState(d.conversation, conversation) } : d,
      );
    }
    setConversations((list) => upsertConversation(list, conversation));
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
        // Realtime でも同じメッセージが届くので、ID でまとめて1件だけ表示する
        if (selectedIdRef.current === target) {
          setDetail((d) =>
            d && d.conversation.id === target
              ? {
                  conversation: mergeConversationState(d.conversation, conversation),
                  messages: mergeMessagesById(d.messages, [message]),
                }
              : d,
          );
        }
        setConversations((list) => applyLastMessage(upsertConversation(list, conversation), message));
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

  // 画面に出す接続の状態：一覧と開いている会話の購読のどちらかが切れていれば「再接続中」
  const messagesState: RealtimeState | null = selectedId
    ? messagesRealtime?.id === selectedId
      ? messagesRealtime.state
      : "connecting"
    : null;
  const realtime: RealtimeState =
    listRealtime === "disconnected" || messagesState === "disconnected"
      ? "disconnected"
      : listRealtime === "connecting" || messagesState === "connecting"
        ? "connecting"
        : "connected";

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
          <span
            data-testid="realtime-state"
            className={`inline-flex items-center gap-1.5 text-xs ${
              realtime === "connected" ? "text-emerald-700" : realtime === "connecting" ? "text-stone-500" : "text-amber-800"
            }`}
          >
            <span
              aria-hidden="true"
              className={`size-2 rounded-full ${
                realtime === "connected" ? "bg-emerald-600" : realtime === "connecting" ? "bg-stone-400" : "bg-amber-500"
              }`}
            />
            {realtime === "connected" ? "自動更新：オン" : realtime === "connecting" ? "自動更新：接続中…" : "自動更新：再接続中…"}
          </span>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={listLoading}
            className="rounded-md border border-stone-300 px-2.5 py-1 text-stone-700 hover:bg-stone-100 disabled:cursor-wait disabled:opacity-60"
          >
            {listLoading ? "読み込み中…" : "最新の状態に更新"}
          </button>
          <SignOutButton onBeforeSignOut={stopRealtime} onSignOutFailed={restartRealtime} />
        </div>
      </header>

      {realtime === "disconnected" && (
        <p role="status" className="border-b border-amber-300 bg-amber-50 px-5 py-2 text-sm text-amber-900">
          リアルタイム更新が切れました。自動で再接続し、つながったら一覧と開いている会話を読み直します（入力中の返信はそのまま残ります）。すぐに確認するときは「最新の状態に更新」を押してください。
        </p>
      )}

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
