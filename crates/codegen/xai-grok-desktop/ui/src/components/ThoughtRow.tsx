import { useI18n } from "../hooks/useI18n";
import type { ThoughtBlock } from "../lib/session";
import { Sparkles } from "./Icons";

export function ThoughtRow({
  block,
  readFiles,
}: {
  block: ThoughtBlock;
  readFiles: number;
}) {
  const { t } = useI18n();
  const ended = block.endedAt !== undefined;
  const seconds = Math.max(
    1,
    Math.round(((block.endedAt ?? Date.now()) - block.startedAt) / 1000),
  );
  const label = ended ? t("thought.done", { seconds }) : t("thought.thinking");
  const meta =
    readFiles > 0
      ? readFiles === 1
        ? t("thought.readOne")
        : t("thought.readMany", { count: readFiles })
      : "";

  return (
    <div className="thought-row" title={block.text}>
      <Sparkles size={11} />
      <span className="thought-label">{label}</span>
      <span className="thought-meta">{meta}</span>
    </div>
  );
}
