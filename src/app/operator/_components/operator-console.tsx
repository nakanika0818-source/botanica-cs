"use client";

import { useState } from "react";
import { CONVERSATION_STATUSES } from "@/lib/chat-types";
import {
  closeConversation,
  listConversations,
  listMessages,
  sendOperatorMessage,
  startConversation,
  type MockResult,
} from "../_lib/mock-api";
import { INITIAL_MOCK_STATE, MOCK_CURRENT_OPERATOR_ID, type MockState } from "../_lib/mock-data";
import { ConversationDetail } from "./conversation-detail";
import { ConversationList, type ListFilter } from "./conversation-list";

type Notice = { kind: "success" | "error"; text: string } | null;

const FIRST_CONVERSATION_ID = listConversations(INITIAL_MOCK_STATE)[0]?.id ?? null;

export function OperatorConsole() {
  const [state, setState] = useState<MockState>(INITIAL_MOCK_STATE);
  const [selectedId, setSelectedId] = useState<string | null>(FIRST_CONVERSATION_ID);
  const [filter, setFilter] = useState<ListFilter>("open");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<Notice>(null);

  const me = MOCK_CURRENT_OPERATOR_ID;
  const allConversations = listConversations(state, CONVERSATION_STATUSES);
  const visible =
    filter === "all"
      ? allConversations
      : filter === "open"
        ? listConversations(state)
        : listConversations(state, [filter]);
  const counts = {
    all: allConversations.length,
    open: allConversations.filter((c) => c.status !== "closed").length,
    ...Object.fromEntries(
      CONVERSATION_STATUSES.map((s) => [s, allConversations.filter((c) => c.status === s).length]),
    ),
  } as Record<ListFilter, number>;
  const detail = selectedId ? listMessages(state, selectedId) : null;

  function apply<T>(result: MockResult<T>, successText: string) {
    if (result.ok) {
      setState(result.state);
      setNotice({ kind: "success", text: successText });
      return true;
    }
    setNotice({ kind: "error", text: `${result.error.message}（${result.status} ${result.error.code}）` });
    return false;
  }

  function handleSelect(id: string) {
    setSelectedId(id);
    setNotice(null);
  }

  function handleStart() {
    if (!selectedId) return;
    apply(startConversation(state, selectedId, me), "対応を開始しました。この会話はあなたの担当になりました。");
  }

  function handleClose() {
    if (!selectedId) return;
    if (!window.confirm("この会話を対応完了にしますか？完了後は返信できなくなります。")) return;
    apply(closeConversation(state, selectedId, me), "対応完了にしました。");
  }

  function handleSend() {
    if (!selectedId) return;
    const result = sendOperatorMessage(state, selectedId, me, drafts[selectedId] ?? "", {
      messageId: crypto.randomUUID(),
      now: new Date().toISOString(),
    });
    if (apply(result, "返信を送信しました。")) {
      setDrafts((d) => ({ ...d, [selectedId]: "" }));
    }
  }

  function handleReset() {
    setState(INITIAL_MOCK_STATE);
    setSelectedId(FIRST_CONVERSATION_ID);
    setFilter("open");
    setDrafts({});
    setNotice({ kind: "success", text: "仮データを初期状態に戻しました。" });
  }

  return (
    <div className="flex h-dvh flex-col bg-stone-50 text-stone-900">
      <header className="flex flex-wrap items-center gap-3 border-b border-stone-200 bg-white px-5 py-3">
        <h1 className="text-lg font-bold tracking-wide">
          BOTANICA <span className="font-medium text-stone-500">担当者コンソール</span>
        </h1>
        <div className="ml-auto flex items-center gap-3 text-sm">
          <span className="rounded-md bg-stone-100 px-2.5 py-1 text-stone-700">
            ログイン中：<span className="font-semibold">担当者A（仮）</span>
          </span>
          <button
            type="button"
            onClick={handleReset}
            className="rounded-md border border-stone-300 px-2.5 py-1 text-stone-700 hover:bg-stone-100"
          >
            仮データを初期化
          </button>
        </div>
      </header>

      <div role="note" className="border-b border-amber-300 bg-amber-50 px-5 py-2 text-sm text-amber-900">
        <span className="font-bold">仮データで動作中</span>
        ：Supabase・Claude API には接続していません。ログインも仮の担当者役です。操作内容は保存されず、再読み込みすると元に戻ります。
      </div>

      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={`flex items-center gap-3 border-b px-5 py-2 text-sm ${
            notice.kind === "error"
              ? "border-red-200 bg-red-50 text-red-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="ml-auto text-xs underline underline-offset-2"
          >
            閉じる
          </button>
        </div>
      )}

      <main className="grid min-h-0 flex-1 grid-cols-[minmax(18rem,24rem)_1fr]">
        <ConversationList
          conversations={visible}
          counts={counts}
          filter={filter}
          onFilterChange={setFilter}
          selectedId={selectedId}
          onSelect={handleSelect}
          currentOperatorId={me}
        />
        {detail ? (
          <ConversationDetail
            conversation={detail.conversation}
            messages={detail.messages}
            currentOperatorId={me}
            draft={drafts[detail.conversation.id] ?? ""}
            onDraftChange={(value) => setDrafts((d) => ({ ...d, [detail.conversation.id]: value }))}
            onStart={handleStart}
            onClose={handleClose}
            onSend={handleSend}
          />
        ) : (
          <section className="flex items-center justify-center text-sm text-stone-500">
            左の一覧から問い合わせを選んでください
          </section>
        )}
      </main>
    </div>
  );
}
