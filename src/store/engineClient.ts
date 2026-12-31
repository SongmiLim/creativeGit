// Talks to the AI steps on the server.
import type { Base, MergeConfig } from "../../server/config";
import type { Question } from "../../server/engine";
import type { AppStatus, Attempt, Evaluation, Mode } from "../types";
import { request } from "./client";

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
  /** The candidate to judge is the last image. */
  evaluate(input: MergeInput & { questions: Question[] }): Promise<Evaluation>;
}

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
  evaluate: (input) => send("evaluate", form(input)),
};
