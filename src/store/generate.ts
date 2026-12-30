// Runs one generation in this tab: records the start, calls the AI steps, uploads the image, and
// records the result. The server keeps the history; this file decides nothing about it.
import type { BeginRequest, Job, Outcome } from "../../server/store/merges";
import type { Mode, Session } from "../types";
import { type Decoder, prepareAsset } from "./assets";
import { AppError, call, nickname, uploadAsset } from "./client";
import type { EngineClient, ImageInput } from "./engineClient";

export type GenerateRequest = Omit<BeginRequest, "attemptId" | "author"> & { engine: Mode };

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

/** Resolves once the attempt is recorded as running. The work continues in this tab. */
export function generate(sessionId: string, { engine, ...request }: GenerateRequest, client: EngineClient, decode: Decoder, readImage: (projectId: string, assetId: string) => Promise<Blob>): Promise<Session> {
  const attemptId = crypto.randomUUID().replaceAll("-", "");
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(lockName(attemptId), async () => {
        remember((list) => (list[attemptId] = sessionId));
        let job: Job;
        try {
          job = await call("begin", { sessionId, attemptId, author: nickname.get(), ...request });
        } catch (error) {
          if ((error as AppError).code !== "offline") remember((list) => delete list[attemptId]); // it never started
          throw error;
        }
        resolve(job.session);
        await run(job, engine, attemptId, client, decode, readImage);
        remember((list) => delete list[attemptId]);
      })
      .catch(reject);
  });
}

async function run(
  { base, inputAssetIds, userIntent, feedback, criteria, sequence, session }: Job, engine: Mode, attemptId: string,
  client: EngineClient, decode: Decoder, readImage: (projectId: string, assetId: string) => Promise<Blob>,
): Promise<void> {
  const { id: sessionId, projectId } = session;
  const start = performance.now();
  const record = (outcome: Outcome, finalStatus?: "succeeded" | "failed") =>
    call("record", { sessionId, attemptId, outcome: { ...outcome, durationMs: Math.round(performance.now() - start) }, finalStatus });
  const shrink = async (role: ImageInput["role"], assetId: string, blob: Blob, maxSide: number): Promise<ImageInput> => {
    const picture = await decode(blob);
    try {
      return { role, assetId, png: await picture.toBlob(maxSide, "image/png") };
    } finally {
      picture.close();
    }
  };

  try {
    const info = (await client.status())[engine];
    if (!info) throw new AppError("live_unavailable", "지금은 이 사이트에서 AI를 쓸 수 없습니다. 페이지를 새로고침해 주세요.");
    const roles = base === "B" ? (["B", "A", "candidate"] as const) : (["A", "B", "candidate"] as const);
    const images = await Promise.all(inputAssetIds.map(async (id, i) => shrink(roles[i]!, id, await readImage(projectId, id), info.inputMaxSide)));
    const input = { mode: engine, intent: userIntent, base, feedback, criteria, sequence, images };
    const { image, prompt, ...result } = await client.merge(input);
    const asset = await prepareAsset(image, decode);
    await uploadAsset(projectId, asset);
    const needsEvaluation = result.config.workflow.evaluator !== null;
    await record({ ...result, actualPrompt: prompt, assetId: asset.id }, needsEvaluation ? undefined : "succeeded");
    if (!needsEvaluation) return;

    // From here on the image is safe, whatever happens to the evaluation.
    let outcome: Outcome;
    try {
      const candidate = await shrink("candidate", asset.id, asset.blob, info.inputMaxSide);
      outcome = { evaluation: await client.evaluate({ ...input, images: [...images, candidate], plan: result.plan }) };
    } catch (error) {
      outcome = { error: `평가하지 못했습니다: ${(error as Error).message}` };
    }
    await record(outcome, "succeeded");
  } catch (error) {
    await record({ error: (error as Error).message || "만들지 못했습니다." }, "failed");
  }
}
