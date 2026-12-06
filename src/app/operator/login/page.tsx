import type { Metadata } from "next";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "担当者ログイン | BOTANICA カスタマーサポート",
};

export default function OperatorLoginPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-stone-50 px-4 text-stone-900">
      <div className="w-full max-w-sm rounded-xl border border-stone-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-bold tracking-wide">
          BOTANICA <span className="font-medium text-stone-500">担当者コンソール</span>
        </h1>
        <p className="mt-1 text-sm text-stone-600">登録済みの担当者アカウントでログインしてください。</p>
        <LoginForm />
      </div>
    </main>
  );
}
