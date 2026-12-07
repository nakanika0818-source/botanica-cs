"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Conversation, ConversationStatus, Message } from "@/lib/chat-types";
import {
  ChatApiError,
  MAX_CONTENT_LENGTH,
  type CustomerChatClient,
} from "./chat-client";
import {
  CHAT_CLIENT_MODE,
  defaultChatClient,
  type ChatClientMode,
} from "./chat-client-mode";
import { STATUS_DISPLAY } from "./chat-status";
import { MOCK_API_SCENARIOS, mockOperator } from "./mock-api-fetch";
import { mockRealtimeControl, useMockRealtimeInfo } from "./mock-realtime";
import { mockDemo } from "./mock-chat-client";

const WELCOME_TEXT =
  "こんにちは。BOTANICAのAIアシスタントです。スキンケア商品、ご注文や配送について、お気軽にご質問ください。";

/** ai_reply_failed のとき、保存済みの質問を画面に残すための仮のID。本物（Realtime・履歴の読み直し）が届いたら置き換える */
const LOCAL_ID_PREFIX = "local-";

function compareMessages(a: Message, b: Message): number {
  return (
    Date.parse(a.created_at) - Date.parse(b.created_at) ||
    a.created_at.localeCompare(b.created_at) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * メッセージIDで重複を除き、古い順に並べる。
 * 送信APIの応答・Realtime・履歴の読み直しのどれで届いても、同じメッセージは1件だけ表示する。
 * 表示中の会話以外のメッセージは入れない。
 */
function mergeMessages(current: Message[], incoming: Message[], conversationId?: string): Message[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) {
    if (conversationId && m.conversation_id !== conversationId) continue;
    if (!m.id.startsWith(LOCAL_ID_PREFIX) && m.sender_type === "customer") {
      // 保存済みの質問の仮表示を、本物のメッセージで置き換える
      const local = [...byId.values()].find(
        (x) => x.id.startsWith(LOCAL_ID_PREFIX) && x.content === m.content && x.conversation_id === m.conversation_id,
      );
      if (local) byId.delete(local.id);
    }
    byId.set(m.id, m);
  }
  return [...byId.values()].sort(compareMessages);
}

/** 状態は ai_handling → waiting_operator → operator_handling → closed の順にしか進まない */
const STATUS_ORDER: Record<ConversationStatus, number> = {
  ai_handling: 0,
  waiting_operator: 1,
  operator_handling: 2,
  closed: 3,
};

/**
 * 会話の新しい状態を反映する。送信APIの応答・Realtime・履歴の読み直しが前後して届いても、
 * 古い状態に戻さない（例: 担当者対応中のあとに、送信前の「担当者待ち」の応答が届いた場合）
 */
function mergeConversation(current: Conversation | null, next: Conversation): Conversation | null {
  if (!current || current.id !== next.id) return current;
  return STATUS_ORDER[next.status] < STATUS_ORDER[current.status] ? current : next;
}

type Connection = "connecting" | "connected" | "disconnected";

/** ai_reply_failed のときの案内（サーバーの message の前に出す） */
const SAVED_WITHOUT_REPLY_TITLE = "ご質問は保存済みです";

type Notice = { title: string; message: string };

function errorMessage(error: unknown): string {
  if (error instanceof ChatApiError) return error.message;
  return "送信できませんでした。時間をおいて、もう一度お試しください。";
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ChatWidget({
  client = defaultChatClient,
  mode = CHAT_CLIENT_MODE,
}: {
  client?: CustomerChatClient;
  mode?: ChatClientMode;
}) {
  const [open, setOpen] = useState(false);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [sendingText, setSendingText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Realtime の接続状態（会話ごと。会話が変わったら「接続中」から始める） */
  const [connection, setConnection] = useState<{ conversationId: string; state: Connection } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);

  const conversationId = conversation?.id;
  const status = conversation?.status ?? "ai_handling";
  const display = STATUS_DISPLAY[status];
  const isClosed = status === "closed";
  const isSending = sendingText !== null;
  const isAiThinking = isSending && status === "ai_handling";

  const connectionState: Connection =
    connection && connection.conversationId === conversationId ? connection.state : "connecting";

  // 表示中の会話だけを Realtime で購読する。担当者の返信（messages の追加）と状態の変化（conversations の更新）を受け取る。
  // 購読が有効になったとき（初回と再接続のたび）に履歴を読み直し、接続の切れ目に届いたメッセージを取りこぼさない。
  // 会話が変わったとき・チャットを閉じたとき・画面を離れたときは、前の購読を解除する。
  useEffect(() => {
    if (!open || !conversationId || !client.subscribe) return;
    let active = true;
    let syncSeq = 0;

    async function sync(id: string) {
      if (!client.listMessages) return;
      const seq = ++syncSeq;
      try {
        const res = await client.listMessages(id);
        if (!active || seq !== syncSeq) return;
        setConversation((current) => mergeConversation(current, res.conversation));
        setMessages((current) => mergeMessages(current, res.messages, id));
      } catch {
        // 読み直せなくても、次の再接続でもう一度読み直す
      }
    }

    const unsubscribe = client.subscribe(conversationId, {
      onEvent(event) {
        if (!active) return;
        if (event.type === "message") {
          setMessages((current) => mergeMessages(current, [event.message], conversationId));
        } else {
          setConversation((current) => mergeConversation(current, event.conversation));
        }
      },
      onConnected() {
        if (!active) return;
        setConnection({ conversationId, state: "connected" });
        void sync(conversationId);
      },
      onDisconnected() {
        if (!active) return;
        setConnection({ conversationId, state: "disconnected" });
      },
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, conversationId, open]);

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
    setNotice(null);
    setSendingText(text);
    setDraft("");
    requestAnimationFrame(resizeTextarea);

    // 1. 会話がまだなければ作る（本文は {}。最初の質問は作ったあとで /messages に送る）
    let conversationIdToSend = conversation?.id;
    if (!conversationIdToSend) {
      try {
        const created = await client.createConversation({});
        setConversation(created.conversation);
        setMessages((current) => mergeMessages(current, created.messages));
        conversationIdToSend = created.conversation.id;
      } catch (e) {
        // 会話も質問も保存されていないので、入力を戻して送り直せるようにする
        setDraft(text);
        setError(errorMessage(e));
        setSendingText(null);
        return;
      }
    }

    // 2. 同じブラウザのセッション（Cookie）のまま、質問を送る
    try {
      const res = await client.sendMessage(conversationIdToSend, { content: text });
      setConversation((current) => mergeConversation(current, res.conversation));
      setMessages((current) =>
        mergeMessages(
          current,
          res.ai_reply ? [res.message, res.ai_reply] : [res.message],
          conversationIdToSend,
        ),
      );
    } catch (e) {
      handleSendError(e, conversationIdToSend, text);
    } finally {
      setSendingText(null);
    }
  }

  function handleSendError(e: unknown, conversationIdSent: string, text: string) {
    const code = e instanceof ChatApiError ? e.code : undefined;

    if (code === "ai_reply_failed") {
      // 質問は保存済み。入力を戻さず、自動で送り直しもしない
      const local: Message = {
        id: `${LOCAL_ID_PREFIX}${Date.now().toString(36)}`,
        conversation_id: conversationIdSent,
        sender_type: "customer",
        sender_id: null,
        content: text,
        created_at: new Date().toISOString(),
      };
      // Realtime で本物がすでに届いていれば、仮の表示は足さない（同じ質問を2回出さない）
      setMessages((current) =>
        current.some(
          (m) =>
            !m.id.startsWith(LOCAL_ID_PREFIX) &&
            m.sender_type === "customer" &&
            m.conversation_id === conversationIdSent &&
            m.content === text,
        )
          ? current
          : mergeMessages(current, [local]),
      );
      setNotice({ title: SAVED_WITHOUT_REPLY_TITLE, message: errorMessage(e) });
      return;
    }

    if (code === "invalid_status") {
      // 顧客の送信が 409 になるのは、会話が対応完了になっているとき（docs/chat-api.md 3.4）
      setConversation((current) => current && { ...current, status: "closed" });
      return;
    }

    // ほかのエラーでは保存されていないので、入力を戻して送り直せるようにする
    setDraft(text);
    setError(errorMessage(e));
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
    setNotice(null);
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
      {conversationId && client.subscribe && connectionState === "disconnected" && !isClosed && (
        <p
          role="status"
          className="border-b border-[var(--bc-ivory-dark)] bg-[var(--bc-amber-soft)] px-4 py-1.5 text-xs text-[var(--bc-ink)]"
        >
          接続が切れました。再接続すると、最新のメッセージを表示します。
        </p>
      )}

      {mode === "demo" && <MockDemoPanel conversation={conversation} />}
      {mode === "mock-api" && <MockApiPanel conversation={conversation} />}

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
          {notice && (
            <li>
              <div
                role="status"
                className="rounded-xl border border-[var(--bc-amber)]/40 bg-[var(--bc-amber-soft)] px-4 py-3 text-sm text-[var(--bc-ink)]"
              >
                <p className="font-bold text-[var(--bc-amber)]">{notice.title}</p>
                <p className="mt-1 leading-relaxed">{notice.message}</p>
              </div>
            </li>
          )}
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
  const time = formatTime(message.created_at);
  return (
    <Bubble
      tone={message.sender_type}
      senderLabel={message.sender_type === "customer" ? undefined : SENDER_LABEL[message.sender_type]}
      meta={message.id.startsWith(LOCAL_ID_PREFIX) ? `${time} 保存済み・自動応答なし` : time}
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

/** 模擬通信のときだけ出す、応答を切り替える言葉の一覧と、担当者・接続の模擬操作 */
function MockApiPanel({ conversation }: { conversation: Conversation | null }) {
  const info = useMockRealtimeInfo();
  const id = conversation?.id;
  const buttonClass =
    "min-h-9 rounded-lg border border-[var(--bc-green)]/40 bg-white px-3 text-[var(--bc-green)] disabled:opacity-40";
  return (
    <details className="border-b border-dashed border-[var(--bc-ivory-dark)] bg-white/50 px-4 py-1.5 text-xs text-[var(--bc-muted)]">
      <summary className="cursor-pointer py-1 select-none">模擬通信中（APIには接続していません）</summary>
      <ul className="mt-1 mb-1 list-disc space-y-0.5 pl-4">
        {MOCK_API_SCENARIOS.map((s) => (
          <li key={s.keyword}>
            「{s.keyword}」を含める: {s.result}
          </li>
        ))}
        <li>それ以外: AIの返信（ai_handling のまま）</li>
      </ul>
      <p className="mt-2" data-testid="mock-realtime-info">
        模擬Realtime：{info.online ? "接続中" : "切断中"}・購読 {info.subscriptions}件
        {info.subscribedIds.length > 0 && `（${info.subscribedIds.map((x) => `…${x.slice(-4)}`).join("、")}）`}
      </p>
      <div className="mt-2 mb-1 flex flex-wrap gap-2">
        <button type="button" className={buttonClass} disabled={!id} onClick={() => id && mockOperator.start(id)}>
          担当者が対応開始
        </button>
        <button type="button" className={buttonClass} disabled={!id} onClick={() => id && mockOperator.reply(id)}>
          担当者が返信
        </button>
        <button type="button" className={buttonClass} disabled={!id} onClick={() => id && mockOperator.close(id)}>
          担当者が対応完了
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={!id}
          onClick={() => id && mockRealtimeControl.redeliverLatest(id)}
        >
          最新メッセージを再送（重複）
        </button>
        <button type="button" className={buttonClass} disabled={!info.online} onClick={mockRealtimeControl.disconnect}>
          接続を切る
        </button>
        <button type="button" className={buttonClass} disabled={info.online} onClick={mockRealtimeControl.reconnect}>
          再接続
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
