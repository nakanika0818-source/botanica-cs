import type { ConversationStatus } from "@/lib/chat-types";
import { STATUS_BADGE_CLASSES, STATUS_LABELS } from "../_lib/display";

export function StatusBadge({ status }: { status: ConversationStatus }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${STATUS_BADGE_CLASSES[status]}`}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}
