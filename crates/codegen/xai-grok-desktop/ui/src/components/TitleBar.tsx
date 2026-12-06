import { useI18n } from "../hooks/useI18n";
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
  const { t } = useI18n();
  return (
    // Tauri 2.13's drag script understands `deep`: the whole bar drags the
    // window, while CLICKABLE_TAGS (buttons) keep receiving their own clicks.
    <header className="titlebar" data-tauri-drag-region="deep">
      <div className="titlebar-left">
        <button
          type="button"
          className="titlebar-home"
          aria-label={t("titlebar.openWelcome")}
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
          aria-label={t("titlebar.minimize")}
          onClick={() => controlWindow("minimize")}
        >
          <Minus size={10} />
        </button>
        <button
          type="button"
          className="window-button"
          aria-label={t("titlebar.maximize")}
          onClick={() => controlWindow("maximize")}
        >
          <Square size={9} />
        </button>
        <button
          type="button"
          className="window-button window-close"
          aria-label={t("titlebar.close")}
          onClick={() => controlWindow("close")}
        >
          <X size={10} />
        </button>
      </div>
    </header>
  );
}
