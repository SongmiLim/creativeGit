// Text models on Cloudflare Workers AI, JSON mode. Checked on 2026-12-30:
//   https://developers.cloudflare.com/workers-ai/features/json-mode/
// The model must be on that page's list. On the Workers Free plan, calls beyond the daily allocation
// fail (error 3036 or 4006) and are not billed.
import { configError, stepError } from "../errors.js";
import { type Proposer, SchemaMiss } from "../propose.js";

const TIMEOUT_MS = 25_000; // two calls must fit into maxDuration in vercel.json

export function cloudflareProposer(accountId: string, token: string, fetcher: typeof fetch = fetch): Proposer {
  return {
    async propose(prompt, schema, parameters) {
      const model = String(parameters.model ?? "");
      if (!/^@cf\/[\w.-]+\/[\w.-]+$/.test(model)) throw configError('The cloudflare proposer needs a "model" such as "@cf/…/…"');
      let response: Response;
      let body: any;
      try {
        response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: [{ role: "user", content: prompt }],
            response_format: { type: "json_schema", json_schema: schema },
            max_tokens: Number(parameters.maxTokens ?? 1500), temperature: Number(parameters.temperature ?? 0.2),
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        body = await response.json().catch(() => null);
      } catch (error) {
        throw (error as Error).name === "TimeoutError"
          ? stepError("AI의 응답이 너무 오래 걸립니다. 잠시 후 다시 시도해 주세요.", "timeout")
          : stepError("AI에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.", "unreachable");
      }
      if (response.ok) {
        let value = body?.result?.response;
        if (typeof value === "string") {
          try {
            value = JSON.parse(value);
          } catch {
            throw new SchemaMiss("not JSON");
          }
        }
        return { value, model, isMock: false };
      }
      const { code, message } = body?.errors?.[0] ?? {};
      console.error("Workers AI error", response.status, JSON.stringify(body?.errors ?? null)?.slice(0, 500));
      if (/JSON Mode couldn't be met/i.test(String(message))) throw new SchemaMiss(message);
      if (code === 3036 || code === 4006) throw stepError("오늘의 무료 AI 한도를 모두 썼습니다. 한국 시간 오전 9시에 초기화됩니다.", "quota");
      if (code === 3040) throw stepError("AI가 혼잡합니다. 잠시 후 다시 시도해 주세요.", "busy");
      if (response.status === 401 || response.status === 403) throw stepError("서버의 AI 키가 올바르지 않습니다. 사이트 관리자가 키를 확인해야 합니다.", "credentials");
      throw stepError(`AI가 요청을 거부했습니다(${code ?? response.status}).`);
    },
  };
}
