// Runs one generation in this tab: records the start, calls the AI steps, uploads the image, and
// records the result. The server keeps the history; this file decides nothing about it.
import type { BeginRequest, Job, Outcome } from "../../server/store/merges";
import type { Mode, Session } from "../types";
import { type Decoder, prepareAsset } from "./assets";
import { AppError, call, nickname, uploadAsset } from "./client";
import type { EngineClient, ImageInput } from "./engineClient";
import { judging } from "./judging";

export type GenerateRequest = Omit<BeginRequest, "attemptId" | "author"> & { engine: Mode; aiCheck: boolean };

const STARTED = "creative-git-running"; // attempts this browser started and has not finished
const lockName = (attemptId: string) => `creative-git-attempt-${attemptId}`;
type Started = Record<string, string>; // attempt -> session
const started = (): Started => JSON.parse(localStorage.getItem(STARTED) ?? "{}");
function remember(change: (all: Started) => void) {
  const all = started();
  change(all);
  localStorage.setItem(STARTED, JSON.stringify(all));
}

/**
 * Ends attempts of closed tabs. A running attempt holds a browser lock for as long as its tab lives,
 * so an unlocked one has been abandoned.
 */
export async function recover(): Promise<void> {
  const all = Object.entries(started());
  if (!all.length) return;
  const held = new Set((await navigator.locks.query()).held?.map((lock) => lock.name));
  for (const [attemptId, sessionId] of all) {
    if (held.has(lockName(attemptId))) continue;
    try {
      await call("recover", { sessionId, attemptId });
    } catch (error) {
      if ((error as AppError).code !== "not_found") continue; // try again next time
    }
    remember((list) => delete list[attemptId]);
  }
}

const newId = () => crypto.randomUUID().replaceAll("-", "");
/** Marks an attempt as belonging to this tab while `work` runs. */
async function hold(sessionId: string, attemptId: string, work: () => Promise<void>): Promise<void> {
  await navigator.locks.request(lockName(attemptId), async () => {
    remember((list) => (list[attemptId] = sessionId));
    await work(); // if this fails, the attempt stays in the list and `recover` ends it
    remember((list) => delete list[attemptId]);
  });
}

type Tools = { engine: Mode; aiCheck: boolean; client: EngineClient; decode: Decoder; readImage: (projectId: string, assetId: string) => Promise<Blob> };

/** Resolves once the attempt is recorded as running. The work continues in this tab. */
export function generate(sessionId: string, { engine, aiCheck, ...request }: GenerateRequest, client: EngineClient, decode: Decoder, readImage: (projectId: string, assetId: string) => Promise<Blob>): Promise<Session> {
  const attemptId = newId();
  return new Promise((resolve, reject) => {
    hold(sessionId, attemptId, async () => {
      let job: Job;
      try {
        job = await call("begin", { sessionId, attemptId, author: nickname.get(), ...request });
      } catch (error) {
        if ((error as AppError).code !== "offline") remember((list) => delete list[attemptId]); // it never started
        throw error;
      }
      resolve(job.session);
      await run(job, attemptId, { engine, aiCheck, client, decode, readImage });
    }).catch(reject);
  });
}

/** One image and its AI check. If the server then asks for another try, that one too. */
async function run({ base, inputAssetIds, userIntent, feedback, notes, criteria, sequence, session }: Job, attemptId: string, tools: Tools): Promise<void> {
  const { engine, aiCheck, client, decode, readImage } = tools;
  const { id: sessionId, projectId } = session;
  const start = performance.now();
  const timed = (outcome: Outcome) => ({ ...outcome, durationMs: Math.round(performance.now() - start) });
  const record = (outcome: Outcome, finalStatus?: "succeeded" | "failed") => call("record", { sessionId, attemptId, outcome: timed(outcome), finalStatus });
  const shrink = async (role: ImageInput["role"], assetId: string, blob: Blob, maxSide: number): Promise<ImageInput> => {
    const picture = await decode(blob);
    try {
      return { role, assetId, png: await picture.toBlob(maxSide, "image/png") };
    } finally {
      picture.close();
    }
  };

  let checked: Outcome;
  try {
    const info = (await client.status())[engine];
    if (!info) throw new AppError("live_unavailable", "지금은 이 사이트에서 AI를 쓸 수 없습니다. 페이지를 새로고침해 주세요.");
    const roles = base === "B" ? (["B", "A", "candidate"] as const) : (["A", "B", "candidate"] as const);
    const images = await Promise.all(inputAssetIds.map(async (id, i) => shrink(roles[i]!, id, await readImage(projectId, id), info.inputMaxSide)));
    const input = { mode: engine, intent: userIntent, base, feedback, criteria: criteria.map((c) => c.text), sequence, images };
    const { image, prompt, ...result } = await client.merge({ ...input, feedback: [...feedback, ...notes] });
    const asset = await prepareAsset(image, decode);
    await uploadAsset(projectId, asset);
    const needsEvaluation = result.config.workflow.evaluator !== null && (aiCheck || !result.config.workflow.loop);
    const saved: Session = await record({ ...result, actualPrompt: prompt, assetId: asset.id }, needsEvaluation ? undefined : "succeeded");
    if (saved.attempts.find((a) => a.id === attemptId)?.status !== "running") return; // finished, or cancelled meanwhile

    // From here on the image is safe, whatever happens to the evaluation.
    const questions = criteria.map(({ id, label, text, definition = text, requirement = "soft" as const }) => ({ id, label, definition, requirement }));
    try {
      const candidate = await shrink("candidate", asset.id, asset.blob, info.inputMaxSide);
      checked = { evaluation: await client.evaluate({ ...input, images: [...images, candidate], questions }, (report) => judging.add(attemptId, report)) };
    } catch (error) {
      checked = { error: `AI가 확인하지 못했습니다: ${(error as Error).message}` };
    }
  } catch (error) {
    await record({ error: (error as Error).message || "만들지 못했습니다." }, "failed");
    return;
  }
  const nextAttemptId = newId();
  await hold(sessionId, nextAttemptId, async () => {
    const { job } = await call("advance", { sessionId, attemptId, outcome: timed(checked), nextAttemptId });
    judging.clear(attemptId);
    if (job) await run(job, nextAttemptId, tools);
  });
}
