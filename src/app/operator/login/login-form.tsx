"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { getBrowserSupabase } from "@/lib/supabase/browser";

/**
 * メールアドレスとパスワードで Supabase Auth にログインする。
 * セッションは Cookie に保存され、/operator を表示するときにサーバーが担当者かどうかを確かめる。
 */
export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);

    let message: string | null = null;
    try {
      const { error: signInError } = await getBrowserSupabase().auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        const status = (signInError as { status?: number }).status;
        message =
          status !== undefined && status >= 400 && status < 500
            ? "メールアドレスまたはパスワードが正しくありません"
            : "ログインできませんでした。時間をおいてもう一度お試しください";
      }
    } catch {
      message = "ログインできませんでした。時間をおいてもう一度お試しください";
    }

    if (message) {
      setError(message);
      setPending(false);
      return;
    }
    setPassword("");
    // 移動した後もこの画面の状態は残る（ログアウトで戻ったときに再表示される）ので、送信中の表示を戻しておく
    setPending(false);
    router.replace("/operator");
    router.refresh();
  }

  return (
    <form className="mt-5 space-y-4" onSubmit={handleSubmit}>
      <div>
        <label htmlFor="email" className="block text-sm font-medium text-stone-700">
          メールアドレス
        </label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
        />
      </div>
      <div>
        <label htmlFor="password" className="block text-sm font-medium text-stone-700">
          パスワード
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
        />
      </div>
      {error && (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-md bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-wait disabled:bg-stone-400"
      >
        {pending ? "ログイン中…" : "ログイン"}
      </button>
    </form>
  );
}
