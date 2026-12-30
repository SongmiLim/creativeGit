// Redraws samples/<project>/*.jpg:  node samples/render.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
// [bed, chair, texture, lighting], [window]   and   [head, arms, color, face]
const IMAGES = {
  house: {
    "empty-room": [[0, 0, 0, 0]], window: [[0, 0, 0, 0], [1, 0, 0, 0]],
    "bed-1": [[1, 0, 0, 0], [1, 0, 0, 0]], "bed-2": [[2, 0, 0, 0], [1, 0, 0, 0]],
    "chair-1": [[0, 1, 0, 0], [1, 0, 0, 0]], "chair-2": [[0, 2, 0, 0], [1, 0, 0, 0]],
    "texture-1": [[0, 0, 1, 0], [1, 0, 0, 0]], "texture-2": [[0, 0, 2, 0], [1, 0, 0, 0]],
    "lighting-1": [[0, 0, 0, 1], [1, 0, 0, 0]], "lighting-2": [[0, 0, 0, 2], [1, 0, 0, 0]],
  },
  robot: {
    basic: [[0, 0, 0, 0]],
    "head-1": [[1, 0, 0, 0]], "head-2": [[2, 0, 0, 0]], "arms-1": [[0, 1, 0, 0]], "arms-2": [[0, 2, 0, 0]],
    "color-1": [[0, 0, 1, 0]], "color-2": [[0, 0, 2, 0]], "face-1": [[0, 0, 0, 1]], "face-2": [[0, 0, 0, 2]],
  },
};
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "msedge" });
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(join(here, "render.html")).href);
  for (const [project, images] of Object.entries(IMAGES)) {
    mkdirSync(join(here, project), { recursive: true });
    for (const [name, [a, b]] of Object.entries(images)) {
      const url = await page.evaluate(([p, x, y]) => window.render(p, x, y ?? undefined), [project, a, b ?? null]);
      writeFileSync(join(here, project, `${name}.jpg`), Buffer.from(url.split(",")[1], "base64"));
    }
  }
} finally {
  await browser.close();
}
