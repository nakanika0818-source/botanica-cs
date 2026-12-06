"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Conversation, Message } from "@/lib/chat-types";
import { STATUS_DISPLAY } from "./chat-status";
import {
  MAX_CONTENT_LENGTH,
  mockChatClient,
  mockDemo,
  type CustomerChatClient,
} from "./mock-chat-client";

/** 画面確認用の操作パネルを出すか（仮データの間だけ true） */
const SHOW_MOCK_DEMO = true;

const WELCOME_TEXT =
  "こんにちは。BOTANICAのAIアシスタントです。スキンケア商品、ご注文や配送について、お気軽にご質問ください。";

/** id で重複を除き、古い順に並べる（APIの応答と Realtime の両方で届いても1件にする） */
function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort(
    (a, b) =>
      a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
  );
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ChatWidget({
  client = mockChatClient,
}: {
  client?: CustomerChatClient;
}) {
  const [open, setOpen] = useState(false);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [sendingText, setSendingText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);

  const conversationId = conversation?.id;
  const status = conversation?.status ?? "ai_handling";
  const display = STATUS_DISPLAY[status];
  const isClosed = status === "closed";
  const isSending = sendingText !== null;
  const isAiThinking = isSending && status === "ai_handling";

  // Realtime（いまは仮データ）で届く担当者のメッセージや状態の変化を受け取る
  useEffect(() => {
    if (!conversationId) return;
    return client.subscribe(conversationId, (event) => {
      if (event.type === "message") {
        setMessages((current) => mergeMessages(current, [event.message]));
      } else {
        setConversation(event.conversation);
      }
    });
  }, [client, conversationId]);

  // 新しいメッセージが来たら一番下まで送る
  useEffect(() => {
    listEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages, sendingText, status]);

  // 開いたら入力欄にフォーカスする
  useEffect(() => {
    if (open) textareaRef.current?.focus();
  }, [open]);

  function closePanel() {
    setOpen(false);
    // 閉じたあとは「チャットで相談」ボタンにフォーカスを戻す
    requestAnimationFrame(() => launcherRef.current?.focus());
  }

  function resizeTextarea() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }

  async function send() {
    const text = draft.trim();
    if (!text || isSending || isClosed) return;
    if (text.length > MAX_CONTENT_LENGTH) {
      setError(`メッセージは${MAX_CONTENT_LENGTH}文字以内で入力してください。`);
      return;
    }

    setError(null);
    setSendingText(text);
    setDraft("");
    requestAnimationFrame(resizeTextarea);

    try {
      if (!conversation) {
        const res = await client.createConversation({ first_message: text });
        setConversation(res.conversation);
        setMessages((current) => mergeMessages(current, res.messages));
      } else {
        const res = await client.sendMessage(conversation.id, { content: text });
        setConversation(res.conversation);
        setMessages((current) =>
          mergeMessages(
            current,
            res.ai_reply ? [res.message, res.ai_reply] : [res.message],
          ),
        );
      }
    } catch {
      setDraft(text);
      setError("送信できませんでした。時間をおいて、もう一度お試しください。");
    } finally {
      setSendingText(null);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void send();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey) return;
    // 日本語の変換を確定する Enter では送信しない
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // スマートフォンでは Enter で改行し、送信ボタンで送る
    if (window.matchMedia("(pointer: coarse)").matches) return;
    event.preventDefault();
    void send();
  }

  function startNewConversation() {
    setConversation(null);
    setMessages([]);
    setDraft("");
    setError(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  if (!open) {
    return (
      <button
        ref={launcherRef}
        type="button"
        onClick={() => setOpen(true)}
        className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 flex min-h-14 items-center gap-2 rounded-full bg-[var(--bc-green)] px-6 text-base font-bold text-[var(--bc-ivory)] shadow-lg shadow-black/20 transition hover:bg-[var(--bc-green-dark)] focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-[var(--bc-green)] active:scale-95 sm:right-6 sm:bottom-6"
      >
        <ChatIcon />
        チャットで相談
      </button>
    );
  }

  return (
    <section
      role="dialog"
      aria-label="BOTANICA チャットサポート"
      onKeyDown={(e) => e.key === "Escape" && closePanel()}
      className="fixed inset-x-0 top-0 z-50 flex h-dvh flex-col overflow-hidden bg-[var(--bc-ivory)] text-[var(--bc-ink)] sm:inset-x-auto sm:top-auto sm:right-6 sm:bottom-6 sm:h-[min(680px,calc(100dvh-3rem))] sm:w-[400px] sm:rounded-2xl sm:border sm:border-[var(--bc-ivory-dark)] sm:shadow-2xl sm:shadow-black/25"
    >
      {/* ヘッダー */}
      <header className="bg-[var(--bc-green)] pt-[env(safe-area-inset-top)] text-[var(--bc-ivory)]">
        <div className="flex items-center gap-3 px-4 py-3">
          <div className="flex-1">
            <p className="text-xs tracking-[0.2em] opacity-80">BOTANICA</p>
            <h2 className="text-base font-bold">チャットサポート</h2>
          </div>
          <button
            type="button"
            onClick={closePanel}
            aria-label="チャットを閉じる"
            className="flex size-11 items-center justify-center rounded-full transition hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-[var(--bc-ivory)]"
          >
            <CloseIcon />
          </button>
        </div>
      </header>

      {/* 状態の表示 */}
      <StatusBar tone={display.tone} label={display.label} description={display.description} />

      {SHOW_MOCK_DEMO && (
        <MockDemoPanel conversation={conversation} />
      )}

      {/* メッセージ一覧 */}
      <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        <ol aria-label="メッセージ一覧" aria-live="polite" className="flex flex-col gap-3">
          <li>
            <Bubble senderLabel="AIアシスタント" tone="ai">
              {WELCOME_TEXT}
            </Bubble>
          </li>
          {messages.map((m) => (
            <li key={m.id}>
              <MessageBubble message={m} />
            </li>
          ))}
          {sendingText !== null && (
            <li>
              <Bubble tone="customer" meta="送信中…" pending>
                {sendingText}
              </Bubble>
            </li>
          )}
          {isAiThinking && (
            <li>
              <TypingIndicator />
            </li>
          )}
        </ol>
        <div ref={listEndRef} />
      </div>

      {/* 入力欄 */}
      {isClosed ? (
        <div className="border-t border-[var(--bc-ivory-dark)] bg-white/60 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-center">
          <p className="mb-3 text-sm text-[var(--bc-muted)]">
            このご相談は対応完了となりました。ご利用ありがとうございました。
          </p>
          <button
            type="button"
            onClick={startNewConversation}
            className="min-h-12 w-full rounded-xl bg-[var(--bc-green)] px-4 font-bold text-[var(--bc-ivory)] transition hover:bg-[var(--bc-green-dark)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--bc-green)]"
          >
            新しく相談する
          </button>
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="border-t border-[var(--bc-ivory-dark)] bg-white/60 px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          {error && (
            <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}
            </p>
          )}
          <div className="flex items-end gap-2">
            <label htmlFor="chat-input" className="sr-only">
              質問を入力
            </label>
            <textarea
              id="chat-input"
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                resizeTextarea();
              }}
              onKeyDown={handleKeyDown}
              maxLength={MAX_CONTENT_LENGTH}
              placeholder="ご質問を入力してください"
              enterKeyHint="send"
              className="max-h-[140px] min-h-12 flex-1 resize-none rounded-xl border border-[var(--bc-ivory-dark)] bg-white px-3 py-3 text-base leading-6 text-[var(--bc-ink)] placeholder:text-[var(--bc-muted)] focus:border-[var(--bc-green)] focus:outline-2 focus:outline-[var(--bc-green)]/30"
            />
            <button
              type="submit"
              disabled={!draft.trim() || isSending}
              className="flex min-h-12 min-w-16 items-center justify-center rounded-xl bg-[var(--bc-green)] px-4 font-bold text-[var(--bc-ivory)] transition hover:bg-[var(--bc-green-dark)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--bc-green)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              送信
            </button>
          </div>
          <p className="mt-1.5 hidden text-xs text-[var(--bc-muted)] sm:block">
            Enter で送信、Shift + Enter で改行
          </p>
          {draft.length > MAX_CONTENT_LENGTH - 200 && (
            <p className="mt-1 text-right text-xs text-[var(--bc-muted)]">
              {draft.length} / {MAX_CONTENT_LENGTH}
            </p>
          )}
        </form>
      )}
    </section>
  );
}

// ---- 部品 ----

const STATUS_TONE_CLASS = {
  ai: "bg-[var(--bc-green-soft)] text-[var(--bc-green)]",
  waiting: "bg-[var(--bc-amber-soft)] text-[var(--bc-amber)]",
  operator: "bg-white text-[var(--bc-green)]",
  closed: "bg-[var(--bc-ivory-dark)] text-[var(--bc-muted)]",
} as const;

function StatusBar({
  tone,
  label,
  description,
}: {
  tone: keyof typeof STATUS_TONE_CLASS;
  label: string;
  description: string;
}) {
  return (
    <div
      role="status"
      className={`flex items-center gap-2.5 border-b border-[var(--bc-ivory-dark)] px-4 py-2.5 ${STATUS_TONE_CLASS[tone]}`}
    >
      <span className="relative flex size-2.5 shrink-0" aria-hidden="true">
        {(tone === "ai" || tone === "waiting") && (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-50" />
        )}
        <span className="relative inline-flex size-2.5 rounded-full bg-current" />
      </span>
      <p className="text-sm">
        <span className="font-bold">{label}</span>
        <span className="ml-2 text-xs opacity-90">{description}</span>
      </p>
    </div>
  );
}

const SENDER_LABEL = {
  customer: "あなた",
  ai: "AIアシスタント",
  operator: "担当者",
} as const;

function MessageBubble({ message }: { message: Message }) {
  return (
    <Bubble
      tone={message.sender_type}
      senderLabel={message.sender_type === "customer" ? undefined : SENDER_LABEL[message.sender_type]}
      meta={formatTime(message.created_at)}
    >
      {message.content}
    </Bubble>
  );
}

const BUBBLE_CLASS = {
  customer:
    "ml-auto rounded-br-sm bg-[var(--bc-green)] text-[var(--bc-ivory)]",
  ai: "mr-auto rounded-bl-sm bg-[var(--bc-green-soft)] text-[var(--bc-ink)]",
  operator:
    "mr-auto rounded-bl-sm border border-[var(--bc-green)]/40 bg-white text-[var(--bc-ink)]",
} as const;

function Bubble({
  tone,
  senderLabel,
  meta,
  pending = false,
  children,
}: {
  tone: keyof typeof BUBBLE_CLASS;
  senderLabel?: string;
  meta?: string;
  pending?: boolean;
  children: ReactNode;
}) {
  const alignEnd = tone === "customer";
  return (
    <div className={`flex flex-col ${alignEnd ? "items-end" : "items-start"}`}>
      {senderLabel && (
        <span className="mb-1 flex items-center gap-1 text-xs font-bold text-[var(--bc-green)]">
          {tone === "operator" ? <PersonIcon /> : <LeafIcon />}
          {senderLabel}
        </span>
      )}
      <p
        className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-wrap ${BUBBLE_CLASS[tone]} ${pending ? "opacity-60" : ""}`}
      >
        {children}
      </p>
      {meta && <span className="mt-1 text-[11px] text-[var(--bc-muted)]">{meta}</span>}
    </div>
  );
}

function TypingIndicator() {
  return (
    <div className="flex flex-col items-start">
      <span className="mb-1 flex items-center gap-1 text-xs font-bold text-[var(--bc-green)]">
        <LeafIcon />
        AIアシスタント
      </span>
      <div className="flex items-center gap-2 rounded-2xl rounded-bl-sm bg-[var(--bc-green-soft)] px-4 py-3">
        <span className="flex gap-1" aria-hidden="true">
          {[0, 150, 300].map((delay) => (
            <span
              key={delay}
              className="size-2 animate-bounce rounded-full bg-[var(--bc-green)]/60"
              style={{ animationDelay: `${delay}ms` }}
            />
          ))}
        </span>
        <span className="text-sm text-[var(--bc-green)]">AIが回答中…</span>
      </div>
    </div>
  );
}

/** 画面確認用：担当者側の操作を再現する（仮データの間だけ表示） */
function MockDemoPanel({ conversation }: { conversation: Conversation | null }) {
  const status = conversation?.status;
  return (
    <details className="border-b border-dashed border-[var(--bc-ivory-dark)] bg-white/50 px-4 py-1.5 text-xs text-[var(--bc-muted)]">
      <summary className="cursor-pointer py-1 select-none">画面確認用の操作（仮データ）</summary>
      <p className="mt-1">
        「{mockDemo.examples.faq}」と送ると、FAQの仮の案内を表示します。「
        {mockDemo.examples.handoff.join("」「")}
        」と送ると、担当者待ちに切り替わります。担当者は約5秒後に対応を開始します。
      </p>
      <div className="mt-2 mb-1 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={status !== "waiting_operator"}
          onClick={() => conversation && mockDemo.operatorStart(conversation.id)}
          className="min-h-9 rounded-lg border border-[var(--bc-green)]/40 bg-white px-3 text-[var(--bc-green)] disabled:opacity-40"
        >
          担当者がすぐ対応開始
        </button>
        <button
          type="button"
          disabled={!conversation || status === "closed"}
          onClick={() => conversation && mockDemo.operatorClose(conversation.id)}
          className="min-h-9 rounded-lg border border-[var(--bc-green)]/40 bg-white px-3 text-[var(--bc-green)] disabled:opacity-40"
        >
          担当者が対応完了
        </button>
      </div>
    </details>
  );
}

// ---- アイコン ----

function ChatIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function LeafIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15" />
      <path d="M5 19l7-7" />
    </svg>
  );
}

function PersonIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" />
    </svg>
  );
}
