import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The root dev server. It builds nothing for the app (the Electron renderer has its own config,
// electron/vite.config.ts). It serves the browser harnesses: the mock bridge (dev/mock.html and
// the other dev/*.html pages, driven by dev/drive-*.mjs) and the terminal harnesses under
// scripts/*/ (`npm run verify:*`, which start it with `npm run dev`).
//
// Operator hands each worktree session its own dev port via OPERATOR_DEV_PORT so parallel
// agents don't collide. Plain `npm run dev` → 1420.
// @ts-expect-error process is a nodejs global
const devPort = Number(process.env.OPERATOR_DEV_PORT) || 1420;

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: devPort,
    strictPort: true,
  },
});
