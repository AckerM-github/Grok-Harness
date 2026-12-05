import { defineConfig } from "vitest/config";

// The lib layer under test is pure data plumbing: no DOM, no Tauri globals.
// Keeping the node environment means a broken import of a browser-only module
// fails the test run instead of being papered over by happy-dom.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
