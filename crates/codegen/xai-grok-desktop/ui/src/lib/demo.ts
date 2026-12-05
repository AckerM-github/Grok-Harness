/**
 * Placeholder strings for the empty shell.
 *
 * Everything that used to live here (fake sessions, fake context usage, fake
 * terminal output) moved to real ACP state; only the empty-session copy is
 * left, and `mock.ts` keeps its own fixtures for the browser preview.
 */

/** Title shown before the leader names the session. */
export const DEFAULT_TITLE = "New session";

/** Empty cwd asks the Rust side to use the process working directory. */
export const DEFAULT_CWD = "";
