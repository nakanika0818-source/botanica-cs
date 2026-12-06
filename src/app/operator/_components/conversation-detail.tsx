"use client";

import { useEffect, useRef } from "react";
import type { Conversation, Message } from "@/lib/chat-types";
import { customerLabel, formatDateTime, SENDER_LABELS } from "../_lib/display";
import { canClose, canReply, canStart, MAX_CONTENT_LENGTH } from "../_lib/rules";
import { StatusBadge } from "./status-badge";

interface Props {
  conversation: Conversation;
  messages: Message[];
  currentOperatorId: string;
  draft: string;
  onDraftChange: (value: string) => void;
  /** 送信中の操作。終わるまでほかの操作を押せないようにする */
  busy: "start" | "send" | "close" | null;
  onStart: () => void;
  onClose: () => void;
  onSend: () => void;
}

function replyDisabledReason(conversation: Conversation, currentOperatorId: string): string | null {
  if (canReply(conversation, currentOperatorId)) return null;
  switch (conversation.status) {
    case "closed":
      return "この会話は対応完了のため、返信できません。";
    case "waiting_operator":
      return "「対応開始」を押して自分の担当にすると、返信できます。";
    case "ai_handling":
      return "AIが対応中です。担当者待ちになると対応開始できます。";
    case "operator_handling":
      return "ほかの担当者が対応中のため、返信できません。";
  }
}

export function ConversationDetail({
  conversation,
  messages,
  currentOperatorId,
  draft,
  onDraftChange,
  busy,
  onStart,
  onClose,
  onSend,
}: Props) {
  const endRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [conversation.id, messages.length]);

  const disabledReason = replyDisabledReason(conversation, currentOperatorId);
  const replyEnabled = disabledReason === null;
  const trimmedLength = draft.trim().length;
  const tooLong = trimmedLength > MAX_CONTENT_LENGTH;
  const canSubmit = replyEnabled && trimmedLength > 0 && !tooLong && busy === null;

  const assignee =
    conversation.assigned_operator_id === null
      ? "未割り当て"
      : conversation.assigned_operator_id === currentOperatorId
        ? "あなた"
        : "ほかの担当者";

  return (
    <section aria-label="会話" className="flex min-h-0 flex-col bg-stone-50">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-stone-200 bg-white px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-stone-900">{customerLabel(conversation.customer_user_id)}</h2>
            <StatusBadge status={conversation.status} />
          </div>
          <p className="mt-0.5 text-xs text-stone-500">
            {conversation.category ?? "分類なし"} ・ 開始 {formatDateTime(conversation.created_at)} ・ 担当：
            {assignee}
          </p>
        </div>
        <div className="ml-auto flex gap-2">
          {canStart(conversation) && (
            <button
              type="button"
              onClick={onStart}
              disabled={busy !== null}
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-60"
            >
              {busy === "start" ? "開始中…" : "対応開始"}
            </button>
          )}
          {canClose(conversation, currentOperatorId) && (
            <button
              type="button"
              onClick={onClose}
              disabled={busy !== null}
              className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-semibold text-stone-700 hover:bg-stone-100 disabled:cursor-wait disabled:opacity-60"
            >
              {busy === "close" ? "完了処理中…" : "対応完了"}
            </button>
          )}
        </div>
      </header>

      <ol className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4" aria-label="会話履歴">
        {messages.map((m) => {
          const fromOperator = m.sender_type === "operator";
          const label =
            m.sender_type === "operator" && m.sender_id === currentOperatorId
              ? "担当者（あなた）"
              : SENDER_LABELS[m.sender_type];
          return (
            <li key={m.id} className={`flex flex-col ${fromOperator ? "items-end" : "items-start"}`}>
              <span className="mb-1 text-xs text-stone-500">
                {label} ・ {formatDateTime(m.created_at)}
              </span>
              <p
                className={`max-w-[75%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
                  fromOperator
                    ? "rounded-tr-sm bg-emerald-700 text-white"
                    : m.sender_type === "ai"
                      ? "rounded-tl-sm border border-sky-200 bg-sky-50 text-stone-800"
                      : "rounded-tl-sm border border-stone-200 bg-white text-stone-900"
                }`}
              >
                {m.content}
              </p>
            </li>
          );
        })}
        {messages.length === 0 && <li className="text-center text-sm text-stone-500">メッセージはまだありません</li>}
        <li ref={endRef} aria-hidden="true" />
      </ol>

      <form
        className="border-t border-stone-200 bg-white px-5 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) onSend();
        }}
      >
        <label htmlFor="reply" className="sr-only">
          返信
        </label>
        <textarea
          id="reply"
          rows={3}
          value={draft}
          disabled={!replyEnabled}
          readOnly={busy === "send"}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSubmit) onSend();
            }
          }}
          placeholder={replyEnabled ? "顧客への返信を入力（Ctrl + Enter で送信）" : (disabledReason ?? "")}
          className="w-full resize-none rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-500"
        />
        <div className="mt-2 flex items-center gap-3">
          <p className={`text-xs ${disabledReason ? "text-stone-600" : tooLong ? "text-red-700" : "text-stone-500"}`}>
            {disabledReason ?? `${trimmedLength} / ${MAX_CONTENT_LENGTH}文字`}
          </p>
          <button
            type="submit"
            disabled={!canSubmit}
            className="ml-auto rounded-md bg-emerald-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-stone-300"
          >
            {busy === "send" ? "送信中…" : "送信"}
          </button>
        </div>
      </form>
    </section>
  );
}
