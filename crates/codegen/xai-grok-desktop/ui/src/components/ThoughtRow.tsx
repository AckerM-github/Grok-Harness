import type { ThoughtBlock } from "../lib/session";
import { Sparkles } from "./Icons";

export function ThoughtRow({
  block,
  readFiles,
}: {
  block: ThoughtBlock;
  readFiles: number;
}) {
  const ended = block.endedAt !== undefined;
  const seconds = Math.max(
    1,
    Math.round(((block.endedAt ?? Date.now()) - block.startedAt) / 1000),
  );
  const label = ended ? "Thought for " + seconds + "s" : "Thinking…";
  const meta =
    readFiles > 0
      ? " · read " + readFiles + (readFiles === 1 ? " file" : " files")
      : "";

  return (
    <div className="thought-row" title={block.text}>
      <Sparkles size={11} />
      <span className="thought-label">{label}</span>
      <span className="thought-meta">{meta}</span>
    </div>
  );
}
