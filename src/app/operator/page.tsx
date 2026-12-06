import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { OperatorConsole } from "./_components/operator-console";
import { SignOutButton } from "./_components/sign-out-button";
import { getOperatorSession } from "./_lib/operator-session";

export const metadata: Metadata = {
  title: "担当者コンソール | BOTANICA カスタマーサポート",
};

export default function OperatorPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-dvh items-center justify-center bg-stone-50 text-sm text-stone-500">
          ログイン状態を確認しています…
        </div>
      }
    >
      <OperatorGate />
    </Suspense>
  );
}

/** セッション（Cookie）を読むため、リクエストごとにサーバーで確かめる。結果はキャッシュしない */
async function OperatorGate() {
  const session = await getOperatorSession();

  switch (session.kind) {
    case "signed_out":
      redirect("/operator/login");
    case "operator":
      // 別の担当者でログインし直したときに、前の担当者の表示を引き継がないよう担当者ごとに作り直す
      return <OperatorConsole key={session.operator.id} operator={session.operator} />;
    case "not_operator":
      return (
        <Notice title="担当者として登録されていません">
          <p>
            {session.email ?? "このアカウント"} は担当者として登録されていないため、担当者コンソールを利用できません。
            管理者に登録を依頼するか、別のアカウントでログインしてください。
          </p>
          <div className="mt-4">
            <SignOutButton />
          </div>
        </Notice>
      );
    case "config_error":
      return (
        <Notice title="Supabase の接続設定を確認してください">
          <p>{session.message}</p>
        </Notice>
      );
  }
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-stone-50 px-4 text-stone-900">
      <div role="alert" className="w-full max-w-md rounded-xl border border-stone-200 bg-white p-6 text-sm shadow-sm">
        <h1 className="mb-2 text-base font-bold">{title}</h1>
        {children}
      </div>
    </main>
  );
}
