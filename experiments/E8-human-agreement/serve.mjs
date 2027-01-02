// Opens the labeling page on this computer only and keeps the answers in labels.json. Run: node experiments/E8-human-agreement/serve.mjs [set2]
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const data = join(here, process.argv[2] === "set2" ? "set2" : "."); // which pictures and answers
const ids = new Set(JSON.parse(readFileSync(join(data, "items.json"), "utf8")).map((item) => item.id));
const labels = join(data, "labels.json");
const types = { html: "text/html; charset=utf-8", json: "application/json", webp: "image/webp" };
const host = "127.0.0.1:8200";

createServer((req, res) => {
  const end = (status, body = "", type = "text/plain") => res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }).end(body);
  const { pathname } = new URL(req.url, `http://${host}`);
  if (req.headers.host !== host) return end(403);
  if (req.method === "PUT" && pathname === "/labels.json") {
    let text = "";
    req.on("data", (part) => (text += part).length > 100_000 && req.destroy());
    req.on("end", () => {
      try {
        const given = JSON.parse(text);
        if (!Object.entries(given).every(([id, l]) => ids.has(id) && ["good", "bad"].includes(l.verdict))) return end(400);
        writeFileSync(labels, JSON.stringify(given, null, 1) + "\n");
        end(204);
      } catch {
        end(400);
      }
    });
    return;
  }
  const name = pathname === "/" ? "index.html" : pathname.slice(1);
  const file = join(name === "index.html" ? here : data, name);
  if (name === "labels.json" && !existsSync(labels)) return end(200, "{}", types.json);
  if (!/^(index\.html|items\.json|labels\.json|images\/[\w-]+\.webp)$/.test(name) || !existsSync(file)) return end(404);
  end(200, readFileSync(file), types[name.split(".").pop()]);
}).listen(8200, "127.0.0.1", () => console.log(`http://${host}`));
