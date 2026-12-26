import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4310,
    proxy: {
      "/api/llm": {
        target: "http://127.0.0.1:4317",
        rewrite: (path) => path.replace(/^\/api\/llm/, ""),
      },
      "/api/rag": {
        target: "http://127.0.0.1:4318",
        rewrite: (path) => path.replace(/^\/api\/rag/, ""),
      },
    },
  },
});
