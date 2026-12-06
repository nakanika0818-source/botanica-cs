import type { Metadata } from "next";
import { OperatorConsole } from "./_components/operator-console";

export const metadata: Metadata = {
  title: "担当者コンソール | BOTANICA カスタマーサポート",
};

export default function OperatorPage() {
  return <OperatorConsole />;
}
