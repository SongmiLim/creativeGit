// Mock steps. They never call a model and never look at the request text or feedback.
// The generator returns three pre-rendered images in a fixed order, only for the demo pair.
// The evaluator returns example judgments written by hand for those three images.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEMO_PAIR } from "../demoPair.js";
import type { EvaluationRow, Evaluator, ImageGenerator } from "../engine.js";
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

export function mockAdapters(root: string, delayMs: number): { generator: ImageGenerator; evaluator: Evaluator } {
  const image = (name: Candidate) => readFileSync(join(root, "server/mock-images", `${name}.jpg`));
  const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  return {
    generator: {
      async generate(_prompt, request) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (request.images[0]?.assetId !== DEMO_PAIR[0] || request.images[1]?.assetId !== DEMO_PAIR[1]) {
          throw stepError("이 이미지 쌍에는 준비된 데모 이미지가 없습니다. Import candidate image로 다른 도구의 결과를 넣어 이어갈 수 있습니다.", "mock_unavailable");
        }
        const name = CANDIDATES[Math.min(request.sequence, CANDIDATES.length - 1)]!;
        return { data: image(name), model: "mock-generator", isMock: true, seed: null, cost: 0 };
      },
    },
    evaluator: {
      async evaluate(_request, candidate, rubric) {
        const name = CANDIDATES.find((n) => sha256(image(n)) === candidate.assetId);
        const rows = rubric.criteria.map(({ id }): EvaluationRow => {
          const [verdict, evidence, suggestedChange] =
            (name && EXAMPLES[name][id]) || (["uncertain", "No example judgment for this criterion."] as Example);
          return { criterionId: id, verdict, evidence, ...(suggestedChange && { suggestedChange }) };
        });
        return { rows, model: "mock-evaluator", isMock: true };
      },
    },
  };
}
