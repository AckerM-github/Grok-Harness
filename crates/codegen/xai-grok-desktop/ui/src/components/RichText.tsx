import { Fragment } from "react";
import type { ReactNode } from "react";

const TICK = String.fromCharCode(96);

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let buffer = "";
  let key = 0;

  const flush = () => {
    if (buffer.length > 0) {
      nodes.push(buffer);
      buffer = "";
    }
  };

  let index = 0;
  while (index < text.length) {
    if (text[index] === TICK) {
      const end = text.indexOf(TICK, index + 1);
      if (end === -1) {
        // While a chunk is streaming, an opening backtick has no closing pair
        // yet. Render the partial span as code instead of leaking the glyph.
        const rest = text.slice(index + 1);
        if (rest.length > 0) {
          flush();
          nodes.push(
            <code key={keyPrefix + "-code-" + key}>{rest}</code>,
          );
          key += 1;
        }
        index = text.length;
        continue;
      }
      if (end > index + 1) {
        flush();
        nodes.push(
          <code key={keyPrefix + "-code-" + key}>{text.slice(index + 1, end)}</code>,
        );
        key += 1;
        index = end + 1;
        continue;
      }
    }
    if (text.startsWith("**", index)) {
      const end = text.indexOf("**", index + 2);
      if (end > index + 2) {
        flush();
        nodes.push(
          <strong key={keyPrefix + "-strong-" + key}>
            {text.slice(index + 2, end)}
          </strong>,
        );
        key += 1;
        index = end + 2;
        continue;
      }
    }
    buffer += text[index];
    index += 1;
  }

  flush();
  return nodes;
}

export function RichText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.length > 0);
  return (
    <div className={className === undefined ? "rich-text" : "rich-text " + className}>
      {paragraphs.map((paragraph, paragraphIndex) => (
        <p key={"p-" + paragraphIndex}>
          {paragraph.split("\n").map((line, lineIndex) => (
            <Fragment key={"l-" + lineIndex}>
              {lineIndex > 0 ? <br /> : null}
              {renderInline(line, paragraphIndex + "-" + lineIndex)}
            </Fragment>
          ))}
        </p>
      ))}
    </div>
  );
}
