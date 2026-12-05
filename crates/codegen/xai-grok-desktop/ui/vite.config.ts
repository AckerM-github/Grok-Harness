import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    // The editor writes atomically through hidden temp dirs on Windows;
    // watching them makes Vite crash with EBUSY while the file is swapped.
    watch: {
      ignored: ["**/.*.tmpdir/**"],
    },
  },
});
