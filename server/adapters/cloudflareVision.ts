// Vision models on Cloudflare Workers AI, in the chat format. Checked on 2026-12-31:
//   https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/
// About 27 neurons for one check with three pictures and eleven questions. On the Workers Free plan, calls beyond
// the daily allocation fail (error 3036 or 4006) and are not billed.
import type { Evaluator } from "../engine.js";
import { configError, stepError } from "../errors.js";
import { answerSchema, readRows } from "../evaluate.js";

const BUDGET_MS = 50_000; // for both calls together, below maxDuration in vercel.json
const WORTH_ASKING_AGAIN_MS = 20_000; // less than this is too short for a second answer

export function cloudflareEvaluator(accountId: string, token: string, fetcher: typeof fetch = fetch, now = Date.now): Evaluator {
  return {
    /** Asks once more only if the answer has the wrong shape. Any other failure is never repeated. */
    async evaluate(prompt, images, questions, parameters) {
      const model = String(parameters.model ?? "");
      if (!/^@cf\/[\w.-]+\/[\w.-]+$/.test(model)) throw configError('The cloudflare evaluator needs a "model" such as "@cf/…/…"');
      const text = (value: string) => ({ type: "text", text: value });
      const content = [
        ...images.flatMap(({ role, data }) => [
          text(`${role === "candidate" ? "RESULT" : role}:`), { type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(data).toString("base64")}` } },
        ]),
        text(prompt),
      ];
      const end = now() + BUDGET_MS;
      for (let call = 1; call <= 2 && (call === 1 || end - now() > WORTH_ASKING_AGAIN_MS); call++) {
        let response: Response;
        let body: any;
        try {
          response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              messages: [{ role: "user", content }], chat_template_kwargs: { enable_thinking: false }, // thinking took about 40 s and four times the neurons
              response_format: { type: "json_schema", json_schema: { name: "check", strict: true, schema: answerSchema(questions.length) } },
              max_completion_tokens: Number(parameters.maxTokens ?? 2000), temperature: Number(parameters.temperature ?? 0),
            }),
            signal: AbortSignal.timeout(Math.max(1, end - now())),
          });
          body = await response.json();
        } catch (error) {
          throw (error as Error).name === "TimeoutError" ? stepError("AI의 확인이 너무 오래 걸립니다.", "timeout") : stepError("확인하는 AI에 연결하지 못했습니다.", "unreachable");
        }
        if (!response.ok) {
          const code = body?.errors?.[0]?.code;
          console.error("Workers AI error", response.status, JSON.stringify(body?.errors ?? null)?.slice(0, 500));
          if (code === 3036 || code === 4006) throw stepError("오늘의 무료 AI 한도를 모두 썼습니다. 한국 시간 오전 9시에 초기화됩니다.", "quota");
          if (code === 3040) throw stepError("확인하는 AI가 혼잡합니다.", "busy");
          throw stepError(`확인하는 AI가 요청을 거부했습니다(${code ?? response.status}).`);
        }
        const answer: any = parse(body?.result?.choices?.[0]?.message?.content);
        const rows = readRows(answer, questions);
        if (rows) return { rows, model, isMock: false, onlyObjects: answer.request === "objects" };
      }
      throw stepError("AI가 정해진 형식으로 답하지 못했습니다.", "bad_answer");
    },
  };
}

function parse(content: unknown): unknown {
  if (typeof content !== "string") return content;
  try {
    return JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
}
