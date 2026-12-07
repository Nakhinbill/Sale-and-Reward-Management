import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In local development VITE_API_BASE_URL is empty and /api is forwarded to the FastAPI server.
export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: { "/api": { target: process.env.API_PROXY_TARGET ?? "http://127.0.0.1:8000", changeOrigin: false } },
  },
  preview: { host: "127.0.0.1", port: 4173 },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
} as never);
