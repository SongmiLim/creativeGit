// Talks to the AI steps on the server. The only place that sends images out of this browser.
import type { MergeConfig } from "../../server/config";
import type { AppStatus, Attempt, Evaluation, Mode } from "../types";
import { AppError } from "./db";

export type ImageInput = { role: "A" | "B" | "candidate"; assetId: string; png: Blob };
export type MergeInput = { mode: Mode; intent: string; feedback: string[]; sequence: number; images: ImageInput[] };
export type MergeOutput = Pick<Attempt, "model" | "isMock" | "seed" | "cost" | "parameters" | "plan"> & {
  image: Blob;
  prompt: string;
  config: MergeConfig;
};

export interface EngineClient {
  status(): Promise<AppStatus>;
  merge(input: MergeInput): Promise<MergeOutput>;
  /** The candidate to judge is the last image. */
  evaluate(input: MergeInput & { plan: Attempt["plan"] }): Promise<Evaluation>;
}

async function call(path: string, body?: FormData): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, body && { method: "POST", body });
  } catch {
    throw new AppError("offline", "Cannot reach the server. Check your connection.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new AppError(data?.code ?? "server", data?.message ?? `The server could not finish (${response.status}). Try again later.`);
  }
  return data;
}

function form({ images, ...fields }: MergeInput & { plan?: unknown }): FormData {
  const body = new FormData();
  body.append("request", JSON.stringify({ ...fields, images: images.map(({ role, assetId }) => ({ role, assetId })) }));
  images.forEach((image, i) => body.append(`image_${i}`, image.png, `${i}.png`));
  return body;
}

export const engineClient: EngineClient = {
  status: () => call("status"),
  async merge(input) {
    const { image, ...rest } = await call("merge", form(input));
    return { ...rest, image: new Blob([Uint8Array.from(atob(image), (c) => c.charCodeAt(0))]) };
  },
  evaluate: (input) => call("evaluate", form(input)),
};
