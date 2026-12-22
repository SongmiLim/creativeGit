// FLUX.2 on Cloudflare Workers AI. Request format checked on 2026-12-23:
//   https://developers.cloudflare.com/changelog/2026-01-15-flux-2-klein-4b-workers-ai/
// On the Workers Free plan, calls beyond the daily allocation fail (error 3036) and are not billed.
import type { ImageGenerator, InputImage } from "../engine.js";
import { configError, stepError } from "../errors.js";

const MIN_SIDE = 256;
const MAX_SIDE = 1024; // the model allows more, but cost grows with size
const STEP = 16;
const TIMEOUT_MS = 50_000; // below maxDuration in vercel.json, so the user gets a clear message

/** Same proportions as `image`, longest side `maxSide`, rounded to multiples of 16. */
export function outputSize(image: Pick<InputImage, "width" | "height">, maxSide: number) {
  const scale = maxSide / Math.max(image.width, image.height);
  const side = (value: number) => Math.min(maxSide, Math.max(MIN_SIDE, Math.round((value * scale) / STEP) * STEP));
  return { width: side(image.width), height: side(image.height) };
}

export function cloudflareGenerator(accountId: string, token: string, fetcher: typeof fetch = fetch): ImageGenerator {
  return {
    async generate(prompt, request, parameters) {
      const model = String(parameters.model ?? "");
      if (!/^@cf\/[\w.-]+\/[\w.-]+$/.test(model)) throw configError('The cloudflare generator needs a "model" such as "@cf/…/…"');
      const maxSide = Number(parameters.maxSide ?? MAX_SIDE);
      if (!Number.isInteger(maxSide) || maxSide < MIN_SIDE || maxSide > MAX_SIDE || maxSide % STEP) {
        throw configError(`"maxSide" must be a multiple of ${STEP} from ${MIN_SIDE} to ${MAX_SIDE}`);
      }
      const { width, height } = outputSize(request.images[0]!, maxSide);
      const seed = Math.floor(Math.random() * 2 ** 31);

      const form = new FormData();
      form.append("prompt", prompt);
      form.append("width", String(width));
      form.append("height", String(height));
      form.append("seed", String(seed));
      request.images.forEach((image, i) => form.append(`input_image_${i}`, new Blob([image.data], { type: "image/png" }), `${i}.png`));

      // Never retried automatically: a failed call may still have used quota.
      let response: Response;
      try {
        response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: form,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (response.ok && response.headers.get("content-type")?.startsWith("image/")) {
          return { data: new Uint8Array(await response.arrayBuffer()), model, isMock: false, seed, cost: null };
        }
      } catch (error) {
        throw (error as Error).name === "TimeoutError"
          ? stepError("The image model took too long to answer. Try again.", "timeout")
          : stepError("Could not reach the image model. Try again.", "unreachable");
      }
      const body: any = await response.json().catch(() => null);
      const image = body?.result?.image;
      if (response.ok && typeof image === "string") {
        return { data: Buffer.from(image, "base64"), model, isMock: false, seed, cost: null };
      }
      const code = body?.errors?.[0]?.code;
      console.error("Workers AI error", response.status, JSON.stringify(body?.errors ?? null)?.slice(0, 500));
      if (code === 3036) throw stepError("Today's free AI quota is used up. It resets at 00:00 UTC. Mock mode still works.", "quota");
      if (code === 3040) throw stepError("The image model is busy. Try again in a moment.", "busy");
      if (response.status === 401 || response.status === 403) throw stepError("The server's AI credentials were rejected. Check the token.", "credentials");
      throw stepError(`The image model rejected the request (${code ?? response.status}). Try different wording or images.`);
    },
  };
}
