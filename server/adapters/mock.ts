// Mock steps. They never call a model and never look at the request text or feedback.
// The generator returns three pre-rendered images in a fixed order, only for the demo pair.
// The evaluator returns example judgments written by hand for those three images.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEMO_PAIR } from "../demoPair.js";
import type { EvaluationRow, Evaluator, ImageGenerator } from "../engine.js";
import type { Proposer } from "../propose.js";
import { stepError } from "../errors.js";

const CANDIDATES = ["c1", "c2", "c3"] as const;
type Candidate = (typeof CANDIDATES)[number];

type Example = [EvaluationRow["verdict"], string, string?];
const EXAMPLES: Record<Candidate, Record<string, Example>> = {
  c1: {
    silhouette_a: ["needs_revision", "The loop is symmetric like B, not asymmetric like A.", "Use A's outline."],
    material_b: ["pass", "The violet gloss resembles B."],
    coherence: ["pass", "No visible defects."],
  },
  c2: {
    silhouette_a: ["pass", "The asymmetric outline resembles A."],
    material_b: ["needs_revision", "The color is pinker than B.", "Match B's violet."],
    coherence: ["uncertain", "Highlights near the base are hard to judge at this size."],
  },
  c3: {
    silhouette_a: ["pass", "The asymmetric outline resembles A."],
    material_b: ["pass", "The violet gloss resembles B."],
    coherence: ["uncertain", "Highlights near the base are hard to judge at this size."],
  },
};

export function mockAdapters(root: string, delayMs: number): { generator: ImageGenerator; evaluator: Evaluator; proposer: Proposer } {
  const image = (name: Candidate) => readFileSync(join(root, "server/mock-images", `${name}.jpg`));
  const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  return {
    generator: {
      async generate(_prompt, request) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const idOf = (role: "A" | "B") => request.images.find((image) => image.role === role)?.assetId;
        if (idOf("A") !== DEMO_PAIR[0] || idOf("B") !== DEMO_PAIR[1]) {
          throw stepError("이 이미지 쌍에는 준비된 데모 이미지가 없습니다. 다른 이미지 가져오기로 다른 도구의 결과를 넣어 이어갈 수 있습니다.", "mock_unavailable");
        }
        const name = CANDIDATES[Math.min(request.sequence, CANDIDATES.length - 1)]!;
        return { data: image(name), model: "mock-generator", isMock: true, seed: null, cost: 0 };
      },
    },
    proposer: {
      // Always the same example. It quotes the newest feedback, but nothing has read it.
      async propose(prompt) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const all = [...prompt.matchAll(/^(F\d+) \[/gm)].map((match) => match[1]);
        return {
          model: "mock-proposer", isMock: true,
          value: { groups: [{ problem: "예시 묶음", feedback: all, covered_by: "" }], proposals: [{ label: "빛 방향 유지", definition: "빛이 들어오는 방향이 그대로인가?", rule: "Keep the direction of the light.", requirement: "soft", reason: "화면 확인용 예시입니다. AI가 피드백을 읽고 만든 제안이 아닙니다.", replaces: "", feedback: all.slice(-1) }] },
        };
      },
    },
    evaluator: {
      async evaluate(_prompt, images, questions) {
        const candidate = images.at(-1)!;
        const name = CANDIDATES.find((n) => sha256(image(n)) === candidate.assetId);
        const rows = questions.map(({ id }): EvaluationRow => {
          const [verdict, evidence, suggestedChange] =
            (name && EXAMPLES[name][id]) || (["uncertain", "No example judgment for this criterion."] as Example);
          return { criterionId: id, verdict, evidence, ...(suggestedChange && { suggestedChange }) };
        });
        return { rows, model: "mock-evaluator", isMock: true };
      },
    },
  };
}
