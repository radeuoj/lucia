import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In dev, the browser only talks to Vite (:5173); API calls are proxied to the
// Rust server (:3000) so both share one origin and no CORS setup is needed.
const api = "http://127.0.0.1:3000";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/sessions": api,
      "/health": api,
      "/models": api,
      "/model": api,
    },
  },
});
