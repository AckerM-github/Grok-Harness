import { useCallback, useEffect, useState } from "react";
import { useI18n } from "./hooks/useI18n";
import { useSession } from "./hooks/useSession";
import { useSettings } from "./hooks/useSettings";
import { formatTokens } from "./lib/format";
import { CommandPalette } from "./components/CommandPalette";
import { Composer } from "./components/Composer";
import { ConversationHeader } from "./components/ConversationHeader";
import { Inspector } from "./components/Inspector";
import { LeftRail } from "./components/LeftRail";
import { NoticeBar } from "./components/NoticeBar";
import { SettingsPanel } from "./components/SettingsPanel";
import { Thread } from "./components/Thread";
import { TitleBar } from "./components/TitleBar";
import { Welcome } from "./components/Welcome";

export default function App() {
  const { t } = useI18n();
  const {
    state,
    newSession,
    openSession,
    renameSession,
    deleteSession,
    sendPrompt,
    setModel,
    setMode,
    setEffort,
    answerPermission,
    cancel,
    runNoticeAction,
    dismissNotice,
  } = useSession();
  const settings = useSettings();
  const [palette, setPalette] = useState<{
    open: boolean;
    focus: "all" | "modes";
  }>({ open: false, focus: "all" });
  // The branding cover is pure UI state: it never touches the session.
  const [welcome, setWelcome] = useState(false);

  const closePalette = useCallback(() => {
    setPalette((current) => ({ ...current, open: false }));
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.ctrlKey && !event.altKey && key === "k") {
        event.preventDefault();
        setPalette({ open: true, focus: "all" });
        return;
      }
      // Ctrl+Shift+P is the mock's mode shortcut; keep it for muscle memory.
      if (event.ctrlKey && event.shiftKey && key === "p") {
        event.preventDefault();
        setPalette({ open: true, focus: "modes" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const modelLabel =
    state.models.find((model) => model.modelId === state.currentModelId)?.label ??
    state.currentModelId;
  // The session echoes the directory it was created against; before the first
  // session the remembered workspace stands in for it.
  const workspace =
    state.cwd ?? settings.workspace ?? settings.snapshot?.processCwd ?? null;
  // Before the first session the model list is empty, so fall back to the
  // default model recorded in config.toml.
  const welcomeModel = modelLabel ?? settings.snapshot?.defaultModel ?? null;

  const startSession = useCallback(() => {
    void newSession(settings.workspace ?? "");
  }, [newSession, settings.workspace]);


  return (
    <div className="app">
      <TitleBar
        title={state.title}
        onOpenWelcome={() => setWelcome(true)}
      />
      <div className="app-body">
        <LeftRail
          activeTitle={state.title}
          hasSession={state.sessionId !== null}
          currentSessionId={state.sessionId}
          sessions={state.sessions}
          workspace={workspace}
          modelLabel={modelLabel}
          tokensUsed={state.tokensUsed}
          onNewSession={startSession}
          onOpenSession={(row) => void openSession(row)}
          onRenameSession={renameSession}
          onDeleteSession={deleteSession}
          onOpenSettings={settings.openPanel}
          onOpenWelcome={() => setWelcome(true)}
        />
        <main className="center">
          <ConversationHeader
            title={state.title}
            changedFiles={state.changedFiles}
            connection={state.connection}
            running={state.running}
            pendingPermissions={state.pendingPermissions}
            waitingSince={state.waitingSince}
            attempt={state.connectionAttempt}
            onStop={() => {
              void cancel();
            }}
          />
          <Thread
            state={state}
            onPermission={(requestId, decision) => {
              void answerPermission(requestId, decision);
            }}
          />
          {state.notice ? (
            <div className="notice-dock">
              <NoticeBar
                notice={state.notice}
                onAction={runNoticeAction}
                onDismiss={dismissNotice}
              />
            </div>
          ) : null}
          <Composer
            onSend={sendPrompt}
            models={state.models}
            currentModelId={state.currentModelId}
            onSelectModel={(modelId) => {
              void setModel(modelId);
            }}
            modes={state.modes}
            currentModeId={state.currentModeId}
            onSelectMode={(modeId) => {
              void setMode(modeId);
            }}
            efforts={state.effortOptions}
            currentEffort={state.currentEffort}
            onSelectEffort={(value) => {
              void setEffort(value);
            }}
            commands={state.commands}
          />
        </main>
        <Inspector
          plan={state.plan}
          changedFiles={state.changedFiles}
          tokensUsed={state.tokensUsed}
          items={state.items}
          workspace={workspace}
        />
      </div>
      {settings.open ? (
        <SettingsPanel
          snapshot={settings.snapshot}
          workspace={settings.workspace}
          loading={settings.loading}
          error={settings.error}
          onClose={settings.closePanel}
          onRefresh={settings.refresh}
          onPickWorkspace={() => {
            void settings.pickWorkspace();
          }}
          onOpenConfig={() => {
            void settings.openConfig();
          }}
        />
      ) : null}
      <CommandPalette
        open={palette.open}
        focus={palette.focus}
        commands={state.commands}
        modes={state.modes}
        currentModeId={state.currentModeId}
        hasSession={state.sessionId !== null}
        running={state.running}
        onRunCommand={(name) => {
          void sendPrompt("/" + name);
        }}
        onSelectMode={(modeId) => {
          void setMode(modeId);
        }}
        onNewSession={startSession}
        onOpenSettings={settings.openPanel}
        onStop={() => {
          void cancel();
        }}
        onClose={closePalette}
      />
      <Welcome
        open={welcome}
        workspace={workspace}
        model={welcomeModel}
        hasSession={state.sessionId !== null}
        onDismiss={() => setWelcome(false)}
      />
      <div className="sr-only" aria-live="polite">
        {state.tokensUsed === null
          ? t("app.noUsage")
          : t("app.usage", { tokens: formatTokens(state.tokensUsed) })}
      </div>
    </div>
  );
}
