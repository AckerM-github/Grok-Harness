import type { UserItem } from "../lib/session";
import { formatClock } from "../lib/format";

export function UserMessage({ item }: { item: UserItem }) {
  return (
    <div className="user-message">
      <div className="user-meta">YOU · {formatClock(item.at)}</div>
      <div className="user-bubble">{item.text}</div>
    </div>
  );
}
