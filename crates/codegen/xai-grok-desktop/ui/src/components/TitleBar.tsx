import { getBridge } from "../lib/bridge";
import type { WindowControlAction } from "../lib/bridge";
import { Minus, Sparkles, Square, X } from "./Icons";

// The window buttons live in the drag region; the Rust `window_control`
// command owns minimize/toggle-maximize/close so the webview stays a plain
// UI layer. Outside Tauri (browser/mock) this is a no-op.
function controlWindow(action: WindowControlAction) {
  void getBridge()
    .windowControl(action)
    .catch(() => undefined);
}

export function TitleBar({
  title,
  onOpenWelcome,
}: {
  title: string;
  onOpenWelcome: () => void;
}) {
  return (
    // Tauri 2.13's drag script understands `deep`: the whole bar drags the
    // window, while CLICKABLE_TAGS (buttons) keep receiving their own clicks.
    <header className="titlebar" data-tauri-drag-region="deep">
      <div className="titlebar-left">
        <button
          type="button"
          className="titlebar-home"
          aria-label="Open the grok welcome screen"
          title="grok desktop"
          onClick={onOpenWelcome}
        >
          <span className="titlebar-mark" aria-hidden="true">
            <Sparkles size={11} />
          </span>
          <span className="titlebar-brand">grok</span>
          <span className="desktop-pill">DESKTOP</span>
        </button>
        <span className="titlebar-divider">—</span>
        <span className="titlebar-title">{title}</span>
      </div>
      <div className="window-controls">
        <button
          type="button"
          className="window-button"
          aria-label="Minimize window"
          onClick={() => controlWindow("minimize")}
        >
          <Minus size={10} />
        </button>
        <button
          type="button"
          className="window-button"
          aria-label="Maximize window"
          onClick={() => controlWindow("maximize")}
        >
          <Square size={9} />
        </button>
        <button
          type="button"
          className="window-button window-close"
          aria-label="Close window"
          onClick={() => controlWindow("close")}
        >
          <X size={10} />
        </button>
      </div>
    </header>
  );
}
