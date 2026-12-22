"""Loads workflows/, prompts/ and rubrics/. Files are read again for every attempt, so edits
apply without a restart, and the full contents are stored with the attempt that used them."""

import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path

from ..errors import AppError

PLACEHOLDER = re.compile(r"\{\{(\w+)\}\}")
PROMPT_VARIABLES = {"intent", "feedback", "plan"}


@dataclass(frozen=True)
class MergeConfig:
    workflow: dict
    prompt_version: str
    prompts: dict[str, str]  # "initial" and "revise"
    rubric: dict | None

    def snapshot(self) -> dict:
        return asdict(self)


def config_error(message: str) -> AppError:
    return AppError(500, "bad_config", message)


def _json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise config_error(f"Missing file: {path.parent.name}/{path.name}") from None
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise config_error(f"{path.parent.name}/{path.name}: {error}") from None
    if not isinstance(value, dict) or value.get("version") != path.stem:
        raise config_error(f'{path.parent.name}/{path.name}: "version" must be "{path.stem}"')
    return value


def _rubric(path: Path) -> dict:
    rubric = _json(path)
    criteria = rubric.get("criteria")
    where = f"rubrics/{path.name}"
    if not isinstance(criteria, list) or not criteria:
        raise config_error(f'{where}: "criteria" must be a non-empty list')
    for item in criteria:
        for key in ("id", "label", "definition"):
            if not isinstance(item, dict) or not isinstance(item.get(key), str):
                raise config_error(f'{where}: every criterion needs a text "{key}"')
        if item.get("requirement") not in ("hard", "soft"):
            raise config_error(f'{where}: {item["id"]}: "requirement" must be "hard" or "soft"')
    if len({item["id"] for item in criteria}) != len(criteria):
        raise config_error(f"{where}: criterion ids must be unique")
    return rubric


def load_config(root: Path, version: str) -> MergeConfig:
    workflow = _json(root / "workflows" / f"{version}.json")
    for step in ("planner", "generator", "evaluator"):
        value = workflow.get(step)
        if value is None and step != "generator":
            continue
        if not isinstance(value, dict) or not isinstance(value.get("adapter"), str):
            raise config_error(f'workflows/{version}.json: "{step}" needs an "adapter"')

    prompt_version = workflow.get("prompt")
    prompts = {}
    for name in ("initial", "revise"):
        path = root / "prompts" / str(prompt_version) / f"{name}.md"
        try:
            prompts[name] = path.read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            raise config_error(f"Missing file: prompts/{prompt_version}/{name}.md") from None
        unknown = set(PLACEHOLDER.findall(prompts[name])) - PROMPT_VARIABLES
        if unknown:
            raise config_error(
                f"prompts/{prompt_version}/{name}.md: unknown variable {sorted(unknown)}"
            )

    rubric_version = workflow.get("rubric")
    rubric = _rubric(root / "rubrics" / f"{rubric_version}.json") if rubric_version else None
    if workflow.get("evaluator") and not rubric:
        raise config_error(f"workflows/{version}.json: an evaluator needs a rubric")
    return MergeConfig(workflow, prompt_version, prompts, rubric)


def render_prompt(template: str, **values: str) -> str:
    # One pass, so text typed by the user is never treated as a template.
    return PLACEHOLDER.sub(lambda match: values.get(match[1], ""), template).strip()
