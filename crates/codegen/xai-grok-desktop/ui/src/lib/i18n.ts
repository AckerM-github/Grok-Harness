// UI copy for the desktop shell.
//
// Only chrome that this repository owns lives here: the leader's own text
// (permission titles, tool output, command descriptions) is agent content and
// stays whatever the model/leader sent. Keys are grouped by component so a
// missing translation is easy to grep.
//
// Languages: English is the source of truth (its shape defines MessageKey);
// Chinese must declare every key, which the i18n unit test enforces.

export type Lang = "en" | "zh";
export type LangPref = "auto" | Lang;

export const LANG_STORAGE_KEY = "grok.desktop.lang";
export const DEFAULT_LANG_PREF: LangPref = "auto";

const en = {
  // Titlebar -----------------------------------------------------------------
  "titlebar.openWelcome": "Open the grok welcome screen",
  "titlebar.minimize": "Minimize window",
  "titlebar.maximize": "Maximize window",
  "titlebar.close": "Close window",

  // Left rail ----------------------------------------------------------------
  "rail.newSession": "New session",
  "rail.search": "Search sessions",
  "rail.today": "Today",
  "rail.yesterday": "Yesterday",
  "rail.older": "Older",
  "rail.now": "now",
  "rail.notSet": "not set",
  "rail.deleteConfirm": "Delete this session?",
  "rail.delete": "Delete",
  "rail.cancel": "Cancel",
  "rail.rename": "Rename session",
  "rail.deleteSession": "Delete session",
  "rail.sessionTitle": "Session title",
  "rail.noMatch": "No sessions match “{query}”.",
  "rail.empty": "No session yet - start one above.",
  "rail.workspace": "WORKSPACE",
  "rail.model": "MODEL",
  "rail.tokens": "TOKENS",
  "rail.settings": "Settings",

  // Conversation header ------------------------------------------------------
  "header.ready": "Ready",
  "header.connectionError": "Connection error",
  "header.disconnected": "Disconnected",
  "header.connecting": "Connecting…",
  "header.reconnecting": "Reconnecting…",
  "header.reconnectingAttempt": "Reconnecting · attempt {n}",
  "header.waiting": "Waiting for approval · {elapsed}",
  "header.running": "Running",
  "header.files": "{count} files",
  "header.stop": "Stop",
  "header.stopTitle": "Stop this turn",

  // Thread -------------------------------------------------------------------
  "thread.connectionError": "ACP connection error",
  "thread.disconnected": "ACP disconnected",
  "thread.connecting": "Connecting to ACP…",
  "thread.start": "Start by describing a task in the composer below.",
  "thread.streamHint": "Read / Edit / Bash / permission events will stream here.",

  // Composer -----------------------------------------------------------------
  "composer.placeholder": "Keep typing, use @ to reference a file, or paste an image…",
  "composer.message": "Message",
  "composer.files": "files",
  "composer.hint":
    "Enter to send · Shift+Enter for a new line · Ctrl K command palette · Ctrl Shift P session mode",
  "composer.send": "Send message",
  "composer.sendTitle": "Send · Enter",
  "composer.switchModel": "Switch model",
  "composer.models": "Models",
  "composer.modelFallback": "model",
  "composer.sessionMode": "Session mode (Ctrl Shift P)",
  "composer.sessionModeList": "Session mode",
  "composer.effort": "Reasoning effort",
  "composer.removeImage": "Remove {name}",
  "composer.imageTooLarge": "Images larger than 8 MB are not attached.",
  "composer.imageUnreadable": "That image could not be read.",
  "composer.slashCommands": "Slash commands",
  "composer.workspaceFiles": "Workspace files",
  "composer.noMatchingCommand": "No matching command.",
  "composer.noMatchingFile": "No matching file.",
  "composer.searching": "Searching…",

  // Command palette ----------------------------------------------------------
  "palette.aria": "Command palette",
  "palette.search": "Search commands",
  "palette.searchPlaceholder": "Search commands, modes and actions…",
  "palette.searchPlaceholderNoSession": "Start a session to load slash commands…",
  "palette.empty": "No matching command.",
  "palette.commands": "COMMANDS",
  "palette.modes": "SESSION MODE",
  "palette.actions": "ACTIONS",
  "palette.newSession": "New session",
  "palette.newSessionDetail": "Start a fresh ACP session in the current workspace",
  "palette.settings": "Settings",
  "palette.settingsDetail": "Workspace, models and config.toml",
  "palette.stop": "Stop the running turn",
  "palette.stopDetail": "Send session/cancel",
  "palette.current": "current",
  "palette.currentMode": "current session mode",
  "palette.footerNav": "Up / Down to navigate",
  "palette.footerRun": "Enter to run",
  "palette.footerClose": "Esc to close",

  // Inspector ----------------------------------------------------------------
  "inspector.plan": "PLAN",
  "inspector.changedFiles": "CHANGED FILES",
  "inspector.tokens": "TOKENS",
  "inspector.terminal": "TERMINAL",
  "inspector.emptyPlan": "No plan yet.",
  "inspector.emptyFiles": "No files changed yet.",
  "inspector.emptyTerminal": "Terminal output will stream here once the agent runs a command.",
  "inspector.noUsage": "no usage yet",
  "inspector.noUsageHint": "reported per turn by the leader",
  "inspector.usageHint": "input + output this session",
  "inspector.agentTab": "Agent",
  "inspector.shellTab": "Shell",
  "inspector.terminalView": "Terminal view",
  "inspector.noWorkspace": "no workspace",
  "inspector.noWorkspaceTitle": "No workspace selected",
  "inspector.openDiff": "Open diff: {path}",
  "inspector.inProgress": "in progress",
  "inspector.running": "Running…",
  "inspector.noOutput": "No output.",

  // Tool cards ---------------------------------------------------------------
  "tool.expand": "expand",
  "tool.openDiff": "Open the full diff",
  "tool.running": "running",
  "tool.noDiff": "No diff payload in this update",

  // Diff panel ---------------------------------------------------------------
  "diff.aria": "Diff for {path}",
  "diff.added": "added",
  "diff.modified": "modified",
  "diff.deleted": "deleted",
  "diff.prev": "Previous file (k)",
  "diff.next": "Next file (j)",
  "diff.close": "Close (Esc)",
  "diff.closeAria": "Close diff",
  "diff.empty": "This diff is empty.",
  "diff.missing":
    "No diff payload was captured for this file. The session reported it as changed, but the tool update that touched it carried no diff lines.",
  "diff.footerMulti": "j / k or ↑ / ↓ switch files · Esc closes",
  "diff.footerSingle": "Esc closes",
  "diff.noPayload": "no payload",
  "diff.hunks": "{count} hunks",

  // Permission card ----------------------------------------------------------
  "permission.required": "PERMISSION REQUIRED",
  "permission.resolved": "RESOLVED",
  "permission.answered": "Answered",
  "permission.deny": "Deny",
  "permission.alwaysAllow": "Always allow",
  "permission.allowOnce": "Allow once",
  "permission.sending": "Sending…",
  "permission.aria": "Permission required",
  "permission.toolFallback": "terminal",

  // Thought row --------------------------------------------------------------
  "thought.thinking": "Thinking…",
  "thought.done": "Thought for {seconds}s",
  "thought.readOne": " · read 1 file",
  "thought.readMany": " · read {count} files",

  // Notices ------------------------------------------------------------------
  "notice.auth": "Sign-in required",
  "notice.rateLimit": "Rate limited",
  "notice.leader": "Leader offline",
  "notice.other": "Request failed",
  "notice.retry": "Retry",
  "notice.openConfig": "Open config.toml",
  "notice.copyLogin": "Copy login command",
  "notice.retrying": "Retrying...",
  "notice.dismiss": "Dismiss",

  // Settings -----------------------------------------------------------------
  "settings.title": "Settings",
  "settings.reread": "Re-read config.toml",
  "settings.close": "Close (Esc)",
  "settings.closeAria": "Close settings",
  "settings.workspace": "WORKSPACE",
  "settings.notSet": "not set",
  "settings.processCwd": "process cwd",
  "settings.changeFolder": "Change folder…",
  "settings.workspaceHintUnset":
    "No workspace chosen yet: new sessions use the process working directory. Pick a folder to change that.",
  "settings.workspaceHintSet":
    "New sessions start here. The choice is remembered across launches.",
  "settings.models": "MODELS",
  "settings.reading": "Reading config.toml…",
  "settings.noModels":
    "No [model.*] entries. Sessions use the built-in catalogue; pick a model in the composer.",
  "settings.default": "default",
  "settings.context": "ctx",
  "settings.credentialLogin": "login or XAI_API_KEY",
  "settings.credentialApiKey": "api_key in config",
  "settings.credentialEnv": "env {name}",
  "settings.config": "CONFIG",
  "settings.file": "file",
  "settings.status": "status",
  "settings.defaultModel": "default model",
  "settings.loginToken": "login token",
  "settings.loaded": "loaded",
  "settings.missing": "missing (defaults apply)",
  "settings.parseError": "parse error",
  "settings.authPresent": "auth.json present",
  "settings.authNone": "none (api_key / XAI_API_KEY)",
  "settings.builtin": "built-in",
  "settings.openConfig": "Open config.toml",
  "settings.about": "ABOUT",
  "settings.shell": "shell",
  "settings.protocol": "protocol",
  "settings.language": "LANGUAGE",
  "settings.langAuto": "Auto",
  "settings.langEn": "English",
  "settings.langZh": "中文",
  "settings.languageHint": "Chrome copy follows this choice; model output does not.",

  // Welcome ------------------------------------------------------------------
  "welcome.taglineFresh": "Agentic coding, one keystroke away.",
  "welcome.taglineReturn": "Your session stays exactly where you left it.",
  "welcome.begin": "Press any key to begin",
  "welcome.return": "Press any key to return",
  "welcome.noWorkspace": "no workspace",
  "welcome.noModel": "no model",
  "welcome.aria": "grok desktop",

  // Screen-reader announcements ---------------------------------------------
  "app.noUsage": "No token usage reported yet",
  "app.usage": "Context uses {tokens} tokens",
} as const;

export type MessageKey = keyof typeof en;

const zh: Record<MessageKey, string> = {
  "titlebar.openWelcome": "打开 grok 欢迎页",
  "titlebar.minimize": "最小化窗口",
  "titlebar.maximize": "最大化窗口",
  "titlebar.close": "关闭窗口",

  "rail.newSession": "新建会话",
  "rail.search": "搜索会话",
  "rail.today": "今天",
  "rail.yesterday": "昨天",
  "rail.older": "更早",
  "rail.now": "刚刚",
  "rail.notSet": "未设置",
  "rail.deleteConfirm": "删除这个会话？",
  "rail.delete": "删除",
  "rail.cancel": "取消",
  "rail.rename": "重命名会话",
  "rail.deleteSession": "删除会话",
  "rail.sessionTitle": "会话标题",
  "rail.noMatch": "没有匹配“{query}”的会话。",
  "rail.empty": "还没有会话，先从上面新建一个。",
  "rail.workspace": "工作区",
  "rail.model": "模型",
  "rail.tokens": "TOKENS",
  "rail.settings": "设置",

  "header.ready": "就绪",
  "header.connectionError": "连接错误",
  "header.disconnected": "已断开",
  "header.connecting": "连接中…",
  "header.reconnecting": "重新连接中…",
  "header.reconnectingAttempt": "重新连接中 · 第 {n} 次",
  "header.waiting": "等待批准 · {elapsed}",
  "header.running": "运行中",
  "header.files": "{count} 个文件",
  "header.stop": "停止",
  "header.stopTitle": "停止本轮",

  "thread.connectionError": "ACP 连接错误",
  "thread.disconnected": "ACP 已断开",
  "thread.connecting": "正在连接 ACP…",
  "thread.start": "在下方输入框描述任务即可开始。",
  "thread.streamHint": "Read / Edit / Bash 与权限事件会显示在这里。",

  "composer.placeholder": "继续输入，用 @ 引用文件，或粘贴图片…",
  "composer.message": "消息",
  "composer.files": "文件",
  "composer.hint":
    "Enter 发送 · Shift+Enter 换行 · Ctrl K 命令面板 · Ctrl Shift P 会话模式",
  "composer.send": "发送消息",
  "composer.sendTitle": "发送 · Enter",
  "composer.switchModel": "切换模型",
  "composer.models": "模型",
  "composer.modelFallback": "模型",
  "composer.sessionMode": "会话模式（Ctrl Shift P）",
  "composer.sessionModeList": "会话模式",
  "composer.effort": "推理强度",
  "composer.removeImage": "移除 {name}",
  "composer.imageTooLarge": "超过 8 MB 的图片不会被添加。",
  "composer.imageUnreadable": "这张图片无法读取。",
  "composer.slashCommands": "斜杠命令",
  "composer.workspaceFiles": "工作区文件",
  "composer.noMatchingCommand": "没有匹配的命令。",
  "composer.noMatchingFile": "没有匹配的文件。",
  "composer.searching": "搜索中…",

  "palette.aria": "命令面板",
  "palette.search": "搜索命令",
  "palette.searchPlaceholder": "搜索命令、模式与操作…",
  "palette.searchPlaceholderNoSession": "新建会话以加载斜杠命令…",
  "palette.empty": "没有匹配项。",
  "palette.commands": "命令",
  "palette.modes": "会话模式",
  "palette.actions": "操作",
  "palette.newSession": "新建会话",
  "palette.newSessionDetail": "在当前工作区新建一个 ACP 会话",
  "palette.settings": "设置",
  "palette.settingsDetail": "工作区、模型与 config.toml",
  "palette.stop": "停止正在运行的一轮",
  "palette.stopDetail": "发送 session/cancel",
  "palette.current": "当前",
  "palette.currentMode": "当前会话模式",
  "palette.footerNav": "Up / Down 导航",
  "palette.footerRun": "Enter 执行",
  "palette.footerClose": "Esc 关闭",

  "inspector.plan": "计划",
  "inspector.changedFiles": "变更文件",
  "inspector.tokens": "TOKENS",
  "inspector.terminal": "终端",
  "inspector.emptyPlan": "还没有计划。",
  "inspector.emptyFiles": "还没有文件变更。",
  "inspector.emptyTerminal": "agent 运行命令后，终端输出会显示在这里。",
  "inspector.noUsage": "暂无用量",
  "inspector.noUsageHint": "每轮由 leader 上报",
  "inspector.usageHint": "本会话输入 + 输出",
  "inspector.agentTab": "Agent",
  "inspector.shellTab": "Shell",
  "inspector.terminalView": "终端视图",
  "inspector.noWorkspace": "未选择工作区",
  "inspector.noWorkspaceTitle": "未选择工作区",
  "inspector.openDiff": "查看 diff：{path}",
  "inspector.inProgress": "进行中",
  "inspector.running": "运行中…",
  "inspector.noOutput": "没有输出。",

  "tool.expand": "展开",
  "tool.openDiff": "打开完整 diff",
  "tool.running": "运行中",
  "tool.noDiff": "本次更新没有 diff 内容",

  "diff.aria": "{path} 的 diff",
  "diff.added": "新增",
  "diff.modified": "修改",
  "diff.deleted": "删除",
  "diff.prev": "上一个文件（k）",
  "diff.next": "下一个文件（j）",
  "diff.close": "关闭（Esc）",
  "diff.closeAria": "关闭 diff",
  "diff.empty": "这个 diff 是空的。",
  "diff.missing":
    "没有为这个文件捕获到 diff 内容。会话把它报告为已变更，但对应的 tool update 没有携带 diff 行。",
  "diff.footerMulti": "j / k 或 ↑ / ↓ 切换文件 · Esc 关闭",
  "diff.footerSingle": "Esc 关闭",
  "diff.noPayload": "无内容",
  "diff.hunks": "{count} 个 hunk",

  "permission.required": "需要权限",
  "permission.resolved": "已处理",
  "permission.answered": "已回答",
  "permission.deny": "拒绝",
  "permission.alwaysAllow": "始终允许",
  "permission.allowOnce": "允许一次",
  "permission.sending": "发送中…",
  "permission.aria": "需要权限",
  "permission.toolFallback": "终端",

  "thought.thinking": "思考中…",
  "thought.done": "思考了 {seconds} 秒",
  "thought.readOne": " · 读取了 1 个文件",
  "thought.readMany": " · 读取了 {count} 个文件",

  "notice.auth": "需要登录",
  "notice.rateLimit": "触发限流",
  "notice.leader": "Leader 离线",
  "notice.other": "请求失败",
  "notice.retry": "重试",
  "notice.openConfig": "打开 config.toml",
  "notice.copyLogin": "复制登录命令",
  "notice.retrying": "正在重试…",
  "notice.dismiss": "关闭",

  "settings.title": "设置",
  "settings.reread": "重新读取 config.toml",
  "settings.close": "关闭（Esc）",
  "settings.closeAria": "关闭设置",
  "settings.workspace": "工作区",
  "settings.notSet": "未设置",
  "settings.processCwd": "进程目录",
  "settings.changeFolder": "更改目录…",
  "settings.workspaceHintUnset":
    "还没有选择工作区：新会话会使用进程当前目录。选择一个目录即可改变。",
  "settings.workspaceHintSet": "新会话从这里开始，选择会在下次启动时保留。",
  "settings.models": "模型",
  "settings.reading": "正在读取 config.toml…",
  "settings.noModels":
    "没有 [model.*] 配置。会话使用内置模型目录，可在输入框里选择模型。",
  "settings.default": "默认",
  "settings.context": "上下文",
  "settings.credentialLogin": "登录或 XAI_API_KEY",
  "settings.credentialApiKey": "config 中的 api_key",
  "settings.credentialEnv": "环境变量 {name}",
  "settings.config": "配置",
  "settings.file": "文件",
  "settings.status": "状态",
  "settings.defaultModel": "默认模型",
  "settings.loginToken": "登录令牌",
  "settings.loaded": "已加载",
  "settings.missing": "缺失（使用默认值）",
  "settings.parseError": "解析错误",
  "settings.authPresent": "存在 auth.json",
  "settings.authNone": "无（api_key / XAI_API_KEY）",
  "settings.builtin": "内置",
  "settings.openConfig": "打开 config.toml",
  "settings.about": "关于",
  "settings.shell": "外壳",
  "settings.protocol": "协议",
  "settings.language": "语言",
  "settings.langAuto": "自动",
  "settings.langEn": "English",
  "settings.langZh": "中文",
  "settings.languageHint": "仅界面文案跟随此选择，模型输出不受影响。",

  "welcome.taglineFresh": "智能体编程，一键即达。",
  "welcome.taglineReturn": "会话会停留在你离开的地方。",
  "welcome.begin": "按任意键开始",
  "welcome.return": "按任意键返回",
  "welcome.noWorkspace": "未选择工作区",
  "welcome.noModel": "无模型",
  "welcome.aria": "grok desktop",

  "app.noUsage": "还没有上报 token 用量",
  "app.usage": "上下文已使用 {tokens} tokens",
};

export const MESSAGES: Record<Lang, Record<MessageKey, string>> = { en, zh };

export type TranslateVars = Record<string, string | number>;
export type Translate = (key: MessageKey, vars?: TranslateVars) => string;

/** "Auto" follows the webview's own locale; anything else is explicit. */
export function resolveLang(pref: LangPref, host?: string): Lang {
  if (pref !== "auto") {
    return pref;
  }
  const locale = host !== undefined ? host : navigator.language;
  return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function translate(lang: Lang, key: MessageKey, vars?: TranslateVars): string {
  const template = MESSAGES[lang][key] ?? en[key];
  if (vars === undefined) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

export function createTranslator(lang: Lang): Translate {
  return (key, vars) => translate(lang, key, vars);
}

export function readLangPref(storage?: Storage): LangPref {
  try {
    const store = storage ?? window.localStorage;
    const raw = store.getItem(LANG_STORAGE_KEY);
    if (raw === "en" || raw === "zh" || raw === "auto") {
      return raw;
    }
  } catch {
    // Private mode / disabled storage: fall back to auto.
  }
  return DEFAULT_LANG_PREF;
}

export function writeLangPref(pref: LangPref, storage?: Storage): void {
  try {
    const store = storage ?? window.localStorage;
    store.setItem(LANG_STORAGE_KEY, pref);
  } catch {
    // Nothing to persist to; the in-memory choice still applies this session.
  }
}
