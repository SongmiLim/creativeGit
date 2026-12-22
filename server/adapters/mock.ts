// Mock steps. They never call a model and never look at the request text or feedback.
// The generator returns three pre-rendered images in a fixed order, only for the demo pair.
// The evaluator returns example judgments written by hand for those three images.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvaluationRow, Evaluator, ImageGenerator } from "../engine.js";
import { stepError } from "../errors.js";

const CANDIDATES = ["c1", "c2", "c3"] as const;
type Candidate = (typeof CANDIDATES)[number];
/** sha256 of public/demo/a.jpg and b.jpg. A test checks that they still match. */
export const DEMO_PAIR = ["32504572e63946fad74e37ef2b3983b5739a64dc150c62de6181c19d19799129", "0a52d43e3f1464a25afb9c8f3b7270e4f733a7cc163d3f6c1d08c3534c0e641b"];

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
          throw stepError("Mock mode has no images for this pair. Import a candidate image to continue.", "mock_unavailable");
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
