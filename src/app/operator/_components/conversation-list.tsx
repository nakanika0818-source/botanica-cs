import type { ConversationStatus, ConversationSummary } from "@/lib/chat-types";
import { customerLabel, formatDateTime, SENDER_LABELS, STATUS_LABELS } from "../_lib/display";
import { StatusBadge } from "./status-badge";

export type ListFilter = "open" | "all" | ConversationStatus;

const FILTERS: { value: ListFilter; label: string }[] = [
  { value: "open", label: "未完了" },
  { value: "waiting_operator", label: STATUS_LABELS.waiting_operator },
  { value: "operator_handling", label: STATUS_LABELS.operator_handling },
  { value: "ai_handling", label: STATUS_LABELS.ai_handling },
  { value: "closed", label: STATUS_LABELS.closed },
  { value: "all", label: "すべて" },
];

interface Props {
  conversations: ConversationSummary[];
  counts: Record<ListFilter, number>;
  filter: ListFilter;
  onFilterChange: (filter: ListFilter) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  currentOperatorId: string;
  /** 一覧を初めて読み込んでいる間 */
  loading?: boolean;
}

export function ConversationList({
  conversations,
  counts,
  filter,
  onFilterChange,
  selectedId,
  onSelect,
  currentOperatorId,
  loading = false,
}: Props) {
  return (
    <section aria-label="問い合わせ一覧" className="flex min-h-0 flex-col border-r border-stone-200 bg-white">
      <div className="border-b border-stone-200 px-4 py-3">
        <h2 className="text-sm font-bold text-stone-700">問い合わせ一覧</h2>
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="状態で絞り込み">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => onFilterChange(f.value)}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                filter === f.value
                  ? "bg-emerald-700 text-white"
                  : "bg-stone-100 text-stone-700 hover:bg-stone-200"
              }`}
            >
              {f.label} <span className="tabular-nums opacity-80">{counts[f.value]}</span>
            </button>
          ))}
        </div>
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto">
        {conversations.length === 0 && (
          <li className="px-4 py-8 text-center text-sm text-stone-500">
            {loading ? "読み込んでいます…" : "該当する問い合わせはありません"}
          </li>
        )}
        {conversations.map((c) => {
          const selected = c.id === selectedId;
          const mine = c.assigned_operator_id === currentOperatorId;
          return (
            <li key={c.id} className="border-b border-stone-100">
              <button
                type="button"
                onClick={() => onSelect(c.id)}
                aria-current={selected ? "true" : undefined}
                className={`block w-full px-4 py-3 text-left transition-colors ${
                  selected ? "bg-emerald-50 shadow-[inset_3px_0_0] shadow-emerald-600" : "hover:bg-stone-50"
                }`}
              >
                <div className="flex items-center gap-2">
                  <StatusBadge status={c.status} />
                  {mine && c.status !== "closed" && (
                    <span className="text-xs font-semibold text-emerald-700">自分の担当</span>
                  )}
                  <span className="ml-auto text-xs tabular-nums text-stone-500">
                    {formatDateTime(c.created_at)}
                  </span>
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="text-sm font-semibold text-stone-900">{customerLabel(c.customer_user_id)}</span>
                  {c.category && <span className="truncate text-xs text-stone-500">{c.category}</span>}
                </div>
                {c.last_message && (
                  <p className="mt-1 line-clamp-2 text-xs text-stone-600">
                    <span className="font-medium text-stone-500">{SENDER_LABELS[c.last_message.sender_type]}：</span>
                    {c.last_message.content}
                  </p>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
