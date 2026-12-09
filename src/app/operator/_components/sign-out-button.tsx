"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { getBrowserSupabase } from "@/lib/supabase/browser";

/**
 * ログアウトして、ログイン画面に移る。
 * onBeforeSignOut: セッションを消す前に行うこと（担当者コンソールでは Realtime の購読の解除）
 * onSignOutFailed: ログアウトできなかったとき（担当者コンソールでは購読し直す）
 */
export function SignOutButton({
  onBeforeSignOut,
  onSignOutFailed,
}: { onBeforeSignOut?: () => void; onSignOutFailed?: () => void } = {}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setPending(true);
    setError(null);
    onBeforeSignOut?.();
    try {
      // Cookie のセッションを消す。サーバー側でもリフレッシュトークンを無効にする
      const { error: signOutError } = await getBrowserSupabase().auth.signOut();
      if (signOutError) throw signOutError;
    } catch {
      setPending(false);
      setError("ログアウトできませんでした");
      onSignOutFailed?.();
      return;
    }
    // 移動した後もこの画面の状態は残るので、次にログインしたときのために表示を戻しておく
    setPending(false);
    router.replace("/operator/login");
    router.refresh();
  }

  return (
    <span className="inline-flex items-center gap-2">
      {error && (
        <span role="alert" className="text-xs text-red-700">
          {error}
        </span>
      )}
      <button
        type="button"
        onClick={handleClick}
        disabled={pending}
        className="rounded-md border border-stone-300 px-2.5 py-1 text-sm text-stone-700 hover:bg-stone-100 disabled:cursor-wait disabled:opacity-60"
      >
        {pending ? "ログアウト中…" : "ログアウト"}
      </button>
    </span>
  );
}
