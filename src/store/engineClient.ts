// Talks to the AI steps on the server.
import type { Base, MergeConfig } from "../../server/config";
import type { Question } from "../../server/engine";
import type { JudgeReport } from "../../server/handlers";
import type { AppStatus, Attempt, Evaluation, Mode } from "../types";
import { AppError, request } from "./client";

export type ImageInput = { role: "A" | "B" | "candidate"; assetId: string; png: Blob };
export type MergeInput = { mode: Mode; intent: string; base: Base; feedback: string[]; criteria: string[]; sequence: number; images: ImageInput[] };
export type MergeOutput = Pick<Attempt, "model" | "isMock" | "seed" | "cost" | "parameters" | "plan"> & {
  image: Blob;
  prompt: string;
  config: MergeConfig;
};

export interface EngineClient {
  status(): Promise<AppStatus>;
  merge(input: MergeInput): Promise<MergeOutput>;
  /** The candidate to judge is the last image. `onJudge` hears each judge as soon as it is done. */
  evaluate(input: MergeInput & { questions: Question[] }, onJudge?: (report: JudgeReport) => void): Promise<Evaluation>;
}

const LINES = "application/x-ndjson"; // the same as in server/handlers.ts, which must not end up in the browser
const send = (path: string, body: FormData) => request(`/api/${path}`, { method: "POST", body });

function form({ images, ...fields }: MergeInput & { questions?: Question[] }): FormData {
  const body = new FormData();
  body.append("request", JSON.stringify({ ...fields, images: images.map(({ role, assetId }) => ({ role, assetId })) }));
  images.forEach((image, i) => body.append(`image_${i}`, image.png, `${i}.png`));
  return body;
}

export const engineClient: EngineClient = {
  status: () => request("/api/status"),
  async merge(input) {
    const { image, ...rest } = await send("merge", form(input));
    return { ...rest, image: new Blob([Uint8Array.from(atob(image), (c) => c.charCodeAt(0))]) };
  },
  async evaluate(input, onJudge) {
    const last = await request("/api/evaluate", { method: "POST", body: form(input), headers: { Accept: LINES } }, (line) => line.judge && onJudge?.(line.judge));
    if (last.error) throw new AppError(last.error.code, last.error.message);
    return last.result ?? last;
  },
};
