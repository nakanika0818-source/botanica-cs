import type { Viewport } from "next";
import { ChatWidget } from "@/components/chat-widget/ChatWidget";
import { brandThemeStyle } from "@/components/chat-widget/theme";

// iPhone のホームバーやノッチの分だけ、ボタンや入力欄を内側に寄せるため
export const viewport: Viewport = {
  viewportFit: "cover",
};

export default function Home() {
  return (
    <main
      style={brandThemeStyle}
      className="flex flex-1 flex-col bg-[var(--bc-ivory)] text-[var(--bc-ink)]"
    >
      <section className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center gap-5 px-6 pt-16 pb-32 text-center">
        <p className="text-sm font-bold tracking-[0.35em] text-[var(--bc-green)]">
          BOTANICA
        </p>
        <h1 className="text-3xl leading-tight font-bold sm:text-4xl">
          BOTANICA カスタマーサポート
        </h1>
        <p className="leading-relaxed text-[var(--bc-muted)]">
          スキンケア商品、ご注文や配送について、チャットでご相談いただけます。
          <br className="hidden sm:inline" />
          AIアシスタントがお答えし、必要に応じて担当者におつなぎします。
        </p>
      </section>
      <ChatWidget />
    </main>
  );
}
