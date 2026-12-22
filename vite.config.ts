import type { IncomingMessage, ServerResponse } from "node:http";
import react from "@vitejs/plugin-react";
import { type Connect, loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { createHandlers } from "./server/handlers";

/** Runs the same /api handlers as Vercel, inside `npm run dev` and `npm run preview`. */
function localApi(env: Record<string, string | undefined>): Plugin {
  const { status, merge, evaluate } = createHandlers({ env });
  const routes: Record<string, (request: Request) => Promise<Response>> = {
    "GET /api/status": status, "POST /api/merge": merge, "POST /api/evaluate": evaluate,
  };
  const serve = async (req: IncomingMessage, res: ServerResponse, next: Connect.NextFunction) => {
    if (!req.url?.startsWith("/api/")) return next();
    const handler = routes[`${req.method} ${req.url.split("?")[0]}`];
    if (!handler) return void res.writeHead(404).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await handler(
      new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method,
        headers: Object.entries(req.headers).filter((h): h is [string, string] => typeof h[1] === "string"),
        body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
  };
  return {
    name: "local-api",
    configureServer: (server) => void server.middlewares.use(serve),
    configurePreviewServer: (server) => void server.middlewares.use(serve),
  };
}

export default defineConfig(({ mode }) => ({
  // Server settings come from .env. Vite exposes only VITE_* to the browser, so keys stay here.
  plugins: [react(), localApi({ ...loadEnv(mode, process.cwd(), ""), ...process.env })],
  server: { host: "127.0.0.1" },
  preview: { host: "127.0.0.1" },
  test: { include: ["tests/**/*.test.ts"] },
}));
