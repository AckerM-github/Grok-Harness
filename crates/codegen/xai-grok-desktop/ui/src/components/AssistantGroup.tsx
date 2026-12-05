import type {
  AssistantItem,
  PermissionDecision,
  RequestId,
} from "../lib/session";
import { countReadFiles } from "../lib/session";
import { Sparkles } from "./Icons";
import { PermissionCard } from "./PermissionCard";
import { RichText } from "./RichText";
import { ThoughtRow } from "./ThoughtRow";
import { ToolCard } from "./ToolCard";

export function AssistantGroup({
  item,
  onPermission,
}: {
  item: AssistantItem;
  onPermission: (requestId: RequestId, decision: PermissionDecision) => void;
}) {
  const readFiles = countReadFiles(item.blocks);

  return (
    <div className="assistant-group">
      <div className="assistant-avatar" aria-hidden="true">
        <Sparkles size={13} />
      </div>
      <div className="assistant-content">
        {item.blocks.map((block) => {
          if (block.kind === "thought") {
            return (
              <ThoughtRow
                key={block.id}
                block={block}
                readFiles={readFiles}
              />
            );
          }
          if (block.kind === "message") {
            return <RichText key={block.id} text={block.text} />;
          }
          if (block.kind === "tool") {
            return <ToolCard key={block.id} block={block} />;
          }
          return (
            <PermissionCard
              key={"permission-" + block.requestId}
              block={block}
              onAnswer={(decision) => onPermission(block.requestId, decision)}
            />
          );
        })}
      </div>
    </div>
  );
}
