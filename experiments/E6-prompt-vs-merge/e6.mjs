// E6: prompt refining vs merging. Usage is in README.md. Needs Node 22+ and `npm install` in the repo.
//   node e6.mjs                     show what would run (no network)
//   node e6.mjs run --live          generate the next round, at most 6 images
//   node e6.mjs tally scores-*.json reveal the methods and count
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const here = import.meta.dirname;
const at = (...p) => join(here, ...p);
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const { pairs } = json(at("tasks.json"));
const rubric = json(at("rubric-v1.json"));
const LOG = at("results", "calls.jsonl");
const METHODS = ["prompt", "merge"];
const MAX_CALLS = 6;

const calls = existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const find = (pair, method, round) => calls.findLast((c) => c.pair === pair && c.method === method && c.round === round);
const [command = "plan", ...args] = process.argv.slice(2);

if (command === "plan" || command === "run") await generate(command === "run");
else if (command === "tally") tally(args);
else fail(`Unknown command: ${command}`);

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Round 2 opens only when every round 1 image exists, so both methods are revised on equal terms. */
function nextJobs() {
  for (const round of [1, 2]) {
    const all = pairs.flatMap((pair) => METHODS.map((method) => ({ pair, method, round, text: pair[method][round - 1] })));
    const open = all.filter((j) => !find(j.pair.id, j.method, round)?.code);
    if (open.length) return open;
  }
  return [];
}

async function generate(run) {
  writeSheet();
  const jobs = nextJobs();
  if (!jobs.length) return console.log("12장을 모두 만들었습니다. score.html을 여세요.");
  for (const j of jobs) console.log(`${j.round}차  ${j.pair.id}  ${j.method.padEnd(6)}  ${j.text ?? "(tasks.json에 문장을 적어야 합니다)"}${j.round === 2 ? `\n     1차 결과: results/images/${find(j.pair.id, j.method, 1).code}.jpg` : ""}`);
  if (jobs.some((j) => !j.text?.trim())) return run ? fail("비어 있는 문장이 있어 실행하지 않았습니다.") : undefined;
  if (!run) return console.log(`\n이미지 ${jobs.length}장. 실행: node e6.mjs run --live`);
  if (!args.includes("--live")) fail("실제 AI를 호출하려면 --live를 붙이세요.");
  const failed = jobs.filter((j) => find(j.pair.id, j.method, j.round));
  if (failed.length && !args.includes("--retry")) fail(`전에 실패한 호출이 ${failed.length}개 있습니다. 다시 하려면 --retry를 붙이세요. 실패도 기록에 남습니다.`);
  const base = process.env.E6_URL ?? "https://creative-git.vercel.app";
  mkdirSync(at("results", "images"), { recursive: true });
  // Random order, so time or server state does not favour one method.
  const order = jobs.map((j) => [Math.random(), j]).sort((a, b) => a[0] - b[0]).map(([, j]) => j).slice(0, MAX_CALLS);
  for (const job of order) {
    const record = await callOnce(base, job);
    appendFileSync(LOG, JSON.stringify(record) + "\n");
    calls.push(record);
    writeSheet();
    console.log(record.code ? `완료 ${job.pair.id} (${record.ms} ms)` : `실패 ${job.pair.id}: ${record.error}`);
    if (!record.code) process.exit(1); // never retried automatically
  }
}

/** The API takes PNG inputs up to 496 px, like the app sends. Edge does the decoding. */
async function shrunkPng(code) {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "msedge" });
  try {
    const page = await browser.newPage();
    const source = "data:image/jpeg;base64," + readFileSync(at("results", "images", `${code}.jpg`)).toString("base64");
    const png = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const scale = Math.min(1, 496 / Math.max(image.width, image.height));
      const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
      const context = canvas.getContext("2d");
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    }, source);
    return Buffer.from(png.split(",")[1], "base64");
  } finally {
    await browser.close();
  }
}

async function callOnce(base, { pair, method, round, text }) {
  const file = (role) => readFileSync(at("pairs", `${pair.id}-${role}.png`));
  // The API always takes A and B. The prompt method sends A twice, so B reaches the model only as words.
  const images = [["A", file("A")], ["B", file(method === "merge" ? "B" : "A")]];
  // Prompt method: round 2 rewrites the whole prompt and starts from A again.
  // Merge method: round 2 keeps the request and revises the round 1 image with feedback.
  const revise = method === "merge" && round === 2;
  if (revise) images.push(["candidate", await shrunkPng(find(pair.id, method, 1).code)]);
  const form = new FormData();
  form.append("request", JSON.stringify({
    mode: "live", intent: revise ? pair.merge[0] : text, feedback: revise ? [text] : [], sequence: round - 1,
    images: images.map(([role]) => ({ role, assetId: `${pair.id}-${role}` })),
  }));
  images.forEach(([, data], i) => form.append(`image_${i}`, new Blob([data], { type: "image/png" }), `${i}.png`));

  const started = Date.now();
  const record = { at: new Date().toISOString(), pair: pair.id, method, round, text };
  try {
    const response = await fetch(`${base}/api/merge`, { method: "POST", body: form, signal: AbortSignal.timeout(65_000) });
    const body = await response.json();
    record.ms = Date.now() - started;
    if (!response.ok) return { ...record, error: body.message ?? String(response.status) };
    if (body.isMock) return { ...record, error: "Mock 이미지가 돌아왔습니다." };
    const code = randomBytes(4).toString("hex"); // says nothing about pair, method or round
    writeFileSync(at("results", "images", `${code}.jpg`), Buffer.from(body.image, "base64"));
    return { ...record, code, model: body.model, seed: body.seed, prompt: body.prompt, workflow: body.config?.workflow?.version };
  } catch (error) {
    return { ...record, ms: Date.now() - started, error: String(error.message ?? error) };
  }
}

/** Data for score.html. It holds codes and pairs only, never the method or the round. */
function writeSheet() {
  const items = calls.filter((c) => c.code).map(({ code, pair }) => ({ code, pair })).sort((a, b) => a.code.localeCompare(b.code));
  const visible = pairs.map(({ id, name, keep, take }) => ({ id, name, keep, take }));
  writeFileSync(at("sheet-data.js"), `// Written by e6.mjs\nwindow.E6 = ${JSON.stringify({ rubric, pairs: visible, items, total: 12 }, null, 1)};\n`);
}

function tally(files) {
  if (!files.length) fail("채점 파일을 지정하세요. 예: node e6.mjs tally scores-me.json");
  const made = calls.filter((c) => c.code);
  const sheets = files.map((f) => json(resolve(f)));
  const lines = ["# E6 집계", "", `이미지 ${made.length}/12장, 실패한 호출 ${calls.length - made.length}개, Rubric ${rubric.version}`];
  for (const { rater, rubric: version, scores } of sheets) {
    if (version !== rubric.version) fail(`${rater}: Rubric 버전이 다릅니다 (${version}).`);
    const get = (c) => scores[c?.code] ?? {};
    const missing = made.filter((c) => !get(c).approve || rubric.criteria.some((k) => !get(c)[k.id])).length;
    lines.push("", `## 채점자: ${rater}`, "");
    if (missing) lines.push(`**채점이 끝나지 않은 이미지 ${missing}장.** 아래 분모에는 포함된다.`, "");
    lines.push("| 항목 (반영 수 / 이미지 수) | 프롬프트 1차 | 프롬프트 2차 | 병합 1차 | 병합 2차 |", "|---|---|---|---|---|");
    const cells = (test) => METHODS.flatMap((m) => [1, 2].map((r) => {
      const group = made.filter((c) => c.method === m && c.round === r);
      return `${group.filter((c) => test(get(c))).length}/${group.length}`;
    })).join(" | ");
    for (const k of rubric.criteria) lines.push(`| ${k.label} | ${cells((s) => s[k.id] === "pass")} |`);
    lines.push(`| 승인 | ${cells((s) => s.approve === "yes")} |`, "", "1차에서 반영이었지만 2차에서 아니게 된 항목:", "");
    const lost = pairs.flatMap((p) => METHODS.flatMap((m) => {
      const [one, two] = [1, 2].map((r) => find(p.id, m, r));
      if (!one?.code || !two?.code) return [];
      return rubric.criteria.filter((k) => get(one)[k.id] === "pass" && get(two)[k.id] && get(two)[k.id] !== "pass").map((k) => `- ${p.name}, ${m === "merge" ? "병합" : "프롬프트"}: ${k.label}`);
    }));
    lines.push(...(lost.length ? lost : ["- 없음"]));
  }
  if (sheets.length === 2) {
    const [a, b] = sheets;
    lines.push("", `## ${a.rater}와 ${b.rater}의 일치`, "", "| 항목 | 같은 판정 | 엇갈린 이미지 |", "|---|---|---|");
    for (const k of rubric.criteria) {
      const both = made.filter((c) => a.scores[c.code]?.[k.id] && b.scores[c.code]?.[k.id]);
      const differ = both.filter((c) => a.scores[c.code][k.id] !== b.scores[c.code][k.id]);
      lines.push(`| ${k.label} | ${both.length - differ.length}/${both.length} | ${differ.map((c) => c.code).join(", ") || "없음"} |`);
    }
  }
  lines.push("", "쌍 3개와 방법별 2회 생성의 결과다. 일반적인 우열이 아니라 이 이미지들에서 본 경향으로만 말한다.", "");
  mkdirSync(at("results"), { recursive: true });
  writeFileSync(at("results", "SUMMARY.md"), lines.join("\n"));
  console.log(lines.join("\n"));
}
