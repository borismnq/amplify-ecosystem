import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const services: Record<string, number> = {
  llm: 4317,
  rag: 4318,
  agents: 4319,
  evals: 4320,
  mcp: 4321,
  webhooks: 4322,
  events: 4323,
};

const proxy = Object.fromEntries(
  Object.entries(services).map(([name, port]) => [
    `/api/${name}`,
    {
      target: `http://127.0.0.1:${port}`,
      rewrite: (path: string) => path.replace(new RegExp(`^/api/${name}`), ""),
    },
  ]),
);

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4310,
    proxy,
  },
  preview: { proxy },
});
