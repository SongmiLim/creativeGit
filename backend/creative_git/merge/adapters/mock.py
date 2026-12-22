"""Mock steps. They never call a model and never look at the request text or feedback.

The generator returns three pre-rendered images in a fixed order, only for the demo pair.
The evaluator returns example judgments written by hand for those three images.
"""

import hashlib
import time
from functools import cache

from ...demo import IMAGES
from ..engine import EngineError, EvaluationResult, GeneratedImage, MergeRequest

CANDIDATES = ("c1", "c2", "c3")

EXAMPLES = {
    "c1": {
        "silhouette_a": ("needs_revision", "The loop is symmetric like B, not asymmetric like A.",
                         "Use A's outline."),
        "material_b": ("pass", "The violet gloss resembles B.", None),
        "coherence": ("pass", "No visible defects.", None),
    },
    "c2": {
        "silhouette_a": ("pass", "The asymmetric outline resembles A.", None),
        "material_b": ("needs_revision", "The color is pinker than B.", "Match B's violet."),
        "coherence": ("uncertain", "Highlights near the base are hard to judge at this size.", None),
    },
    "c3": {
        "silhouette_a": ("pass", "The asymmetric outline resembles A.", None),
        "material_b": ("pass", "The violet gloss resembles B.", None),
        "coherence": ("uncertain", "Highlights near the base are hard to judge at this size.", None),
    },
}


@cache
def _bytes(name: str) -> bytes:
    return (IMAGES / f"{name}.jpg").read_bytes()


@cache
def _hash(name: str) -> str:
    return hashlib.sha256(_bytes(name)).hexdigest()


class MockGenerator:
    def __init__(self, delay: float = 0):
        self.delay = delay

    def generate(self, prompt: str, request: MergeRequest, parameters: dict) -> GeneratedImage:
        time.sleep(self.delay)
        if [image.asset_id for image in request.images[:2]] != [_hash("a"), _hash("b")]:
            raise EngineError(
                "Mock mode has no images for this pair. Import a candidate image to continue."
            )
        name = CANDIDATES[min(request.sequence, len(CANDIDATES) - 1)]
        return GeneratedImage(_bytes(name), model="mock-generator", is_mock=True, cost=0.0)


class MockEvaluator:
    def evaluate(self, request, candidate: bytes, rubric: dict, plan) -> EvaluationResult:
        name = next((n for n in CANDIDATES if _bytes(n) == candidate), None)
        rows = []
        for criterion in rubric["criteria"]:
            verdict, evidence, change = EXAMPLES.get(name, {}).get(
                criterion["id"], ("uncertain", "No example judgment for this criterion.", None)
            )
            row = {"criterionId": criterion["id"], "verdict": verdict, "evidence": evidence}
            if change:
                row["suggestedChange"] = change
            rows.append(row)
        return EvaluationResult(rows, model="mock-evaluator", is_mock=True)
