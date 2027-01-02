import type { IncomingMessage, ServerResponse } from "node:http";
import react from "@vitejs/plugin-react";
import { type Connect, loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { createHandlers } from "./server/handlers";
import { createStore } from "./server/store/handler";
import { installSamples } from "./server/store/samples";

/**
 * Runs the same /api handlers as Vercel, inside `npm run dev` and `npm run preview`. Projects are kept
 * in a database of their own in .local/, never in the real one, even if .env names it.
 */
function localApi(env: Record<string, string | undefined>): Plugin {
  const { status, merge, evaluate, propose } = createHandlers({ env });
  const routes: Record<string, (request: Request) => Promise<Response>> = {
    "GET /api/status": status, "POST /api/merge": merge, "POST /api/evaluate": evaluate, "POST /api/propose": propose,
  };
  const openStore = async () => {
    const { localDatabase, localImages } = await import("./server/store/local"); // not needed to build the site
    const folder = env.CREATIVE_GIT_LOCAL_STORE === "memory" ? undefined : ".local";
    const images = localImages(folder);
    const store = createStore({ db: await localDatabase(folder), images, ownerKey: env.OWNER_KEY, dailyProjects: 1000 });
    await installSamples(store);
    routes["POST /api/store"] = store.handle;
    return images;
  };
  let opening: ReturnType<typeof openStore> | undefined;
  const serve = async (req: IncomingMessage, res: ServerResponse, next: Connect.NextFunction) => {
    if (!req.url?.startsWith("/api/")) return next();
    const images = await (opening ??= openStore());
    const handler = req.url.startsWith("/api/local-images/") ? images.serve : routes[`${req.method} ${req.url.split("?")[0]}`];
    if (!handler) return void res.writeHead(404).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await handler(
      new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method,
        headers: Object.entries(req.headers).filter((h): h is [string, string] => typeof h[1] === "string"),
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    const reader = response.body?.getReader(); // passed on as it comes, like on Vercel
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) res.write(part.value);
    res.end();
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
