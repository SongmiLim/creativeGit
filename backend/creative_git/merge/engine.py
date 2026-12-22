"""The replaceable merge engine: step interfaces and the order in which they run.

The engine receives images and text and returns a candidate. It cannot see the database,
branches or commits. MergeController records everything it returns.
"""

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, Protocol

from .config import MergeConfig, config_error, render_prompt


@dataclass(frozen=True)
class InputImage:
    role: Literal["A", "B", "candidate"]
    asset_id: str
    path: Path


@dataclass(frozen=True)
class MergeRequest:
    intent: str
    images: list[InputImage]        # A, B, then the candidate to start from (revise only)
    feedback: list[str] = field(default_factory=list)
    sequence: int = 0               # how many images this session has generated so far


@dataclass(frozen=True)
class GeneratedImage:
    data: bytes
    model: str
    is_mock: bool = False
    seed: int | None = None
    cost: float | None = None       # USD; None = unknown


@dataclass(frozen=True)
class EvaluationResult:
    rows: list[dict]                # criterionId, verdict, evidence, [score], [suggestedChange]
    model: str
    is_mock: bool = False


@dataclass(frozen=True)
class MergeResult:
    image: GeneratedImage
    prompt: str
    parameters: dict
    plan: dict | None = None
    evaluation: EvaluationResult | None = None
    evaluation_error: str | None = None


class EngineError(Exception):
    """A step failed in a way worth explaining. The message is shown to the user."""


class MergePlanner(Protocol):
    def plan(self, request: MergeRequest) -> dict: ...


class ImageGenerator(Protocol):
    def generate(self, prompt: str, request: MergeRequest, parameters: dict) -> GeneratedImage: ...


class Evaluator(Protocol):
    def evaluate(
        self, request: MergeRequest, candidate: bytes, rubric: dict, plan: dict | None
    ) -> EvaluationResult: ...


class MergeEngine:
    """[plan] -> generate -> [evaluate]. Bracketed steps run only if the workflow names them."""

    def __init__(
        self,
        generators: dict[str, ImageGenerator],
        planners: dict[str, MergePlanner] | None = None,
        evaluators: dict[str, Evaluator] | None = None,
    ):
        self.adapters = {
            "generator": generators, "planner": planners or {}, "evaluator": evaluators or {},
        }

    def _adapter(self, config: MergeConfig, step: str):
        spec = config.workflow.get(step)
        if not spec:
            return None
        adapter = self.adapters[step].get(spec["adapter"])
        if adapter is None:
            raise config_error(f'No {step} adapter is named "{spec["adapter"]}"')
        return adapter

    def check(self, config: MergeConfig) -> None:
        for step in self.adapters:
            self._adapter(config, step)

    def run(self, request: MergeRequest, config: MergeConfig) -> MergeResult:
        planner = self._adapter(config, "planner")
        generator = self._adapter(config, "generator")
        evaluator = self._adapter(config, "evaluator")

        plan = planner.plan(request) if planner else None
        prompt = render_prompt(
            config.prompts["revise" if request.feedback else "initial"],
            intent=request.intent,
            feedback="\n".join(request.feedback),
            plan=json.dumps(plan, ensure_ascii=False) if plan else "",
        )
        parameters = config.workflow["generator"].get("parameters", {})
        image = generator.generate(prompt, request, parameters)

        evaluation, evaluation_error = None, None
        if evaluator:
            try:
                evaluation = evaluator.evaluate(request, image.data, config.rubric, plan)
            except Exception as error:  # keep the image: it may have cost money
                evaluation_error = str(error) or type(error).__name__
        return MergeResult(image, prompt, parameters, plan, evaluation, evaluation_error)
