"""Merge sessions: attempts, feedback, approval. Records what the engine does.

Generating and reviewing never touch commits or branches. Only `approve` does.
"""

import json
import logging
import sqlite3
import time
from concurrent.futures import Executor
from pathlib import Path

from ..assets import AssetStore
from ..db import Database, now
from ..errors import conflict, invalid, not_found
from ..repository import (
    add_branch, add_commit, get_branch, get_commit, get_project, head_commit_id, move_branch,
    new_id, set_head,
)
from .config import MergeConfig, load_config
from .engine import EngineError, InputImage, MergeEngine, MergeRequest

log = logging.getLogger(__name__)
FEEDBACK_TYPES = ("correction", "preference", "new_requirement")
MAX_TEXT = 4000


def check_text(text: str) -> str:
    if len(text) > MAX_TEXT:
        raise invalid("text_too_long", f"Keep the text under {MAX_TEXT} characters.")
    return text


def get_session(con, session_id: str) -> sqlite3.Row:
    row = con.execute("SELECT * FROM merge_session WHERE id=?", (session_id,)).fetchone()
    if not row:
        raise not_found("Merge session")
    return row


def open_session(con, session_id: str) -> sqlite3.Row:
    session = get_session(con, session_id)
    if session["status"] in ("approved", "cancelled"):
        raise conflict("session_closed", f"This merge session is already {session['status']}.")
    return session


def idle_session(con, session_id: str) -> sqlite3.Row:
    session = open_session(con, session_id)
    if session["status"] == "running":
        raise conflict("already_running", "A candidate is already being generated.")
    return session


def get_attempt(con, session_id: str, attempt_id: str) -> sqlite3.Row:
    row = con.execute(
        "SELECT * FROM attempt WHERE id=? AND session_id=?", (attempt_id, session_id)
    ).fetchone()
    if not row:
        raise not_found("Attempt")
    return row


def update_session(con, session_id: str, **fields) -> None:
    fields["updated_at"] = now()
    columns = ", ".join(f"{name}=?" for name in fields)
    con.execute(f"UPDATE merge_session SET {columns} WHERE id=?", (*fields.values(), session_id))


def add_feedback(
    con, attempt_id: str, type: str, text: str = "", criterion_id: str | None = None,
    judgment: str | None = None, human_score: int | None = None,
) -> str:
    feedback_id = new_id()
    con.execute(
        """INSERT INTO feedback
           SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, ?, ?, ? FROM feedback""",
        (feedback_id, attempt_id, type, criterion_id, judgment, human_score, text, now()),
    )
    return feedback_id


class MergeController:
    def __init__(
        self, db: Database, assets: AssetStore, engine: MergeEngine, executor: Executor,
        config_dir: Path, workflow: str,
    ):
        self.db = db
        self.assets = assets
        self.engine = engine
        self.executor = executor
        self.config_dir = config_dir
        self.workflow = workflow

    def config(self) -> MergeConfig:
        config = load_config(self.config_dir, self.workflow)
        self.engine.check(config)
        return config

    def recover(self) -> None:
        """Attempts cut off by a shutdown are marked failed. They are never rerun by themselves,
        because a real provider may already have charged for them."""
        with self.db.write() as con:
            rows = con.execute("SELECT id, session_id FROM attempt WHERE status='running'").fetchall()
            for row in rows:
                con.execute(
                    "UPDATE attempt SET status='failed', error=? WHERE id=?",
                    ("The app closed before this finished.", row["id"]),
                )
                update_session(con, row["session_id"], status="error")

    # --- session --------------------------------------------------------------

    def start(self, project_id: str, incoming_commit_id: str) -> str:
        with self.db.write() as con:
            project = get_project(con, project_id)
            get_commit(con, project_id, incoming_commit_id)
            base = head_commit_id(con, project)
            if base is None:
                raise invalid("no_commit", "Commit an image before merging.")
            if base == incoming_commit_id:
                raise invalid("same_commit", "Choose a commit other than HEAD.")
            session_id, time_ = new_id(), now()
            con.execute(
                """INSERT INTO merge_session
                   (id, project_id, base_commit_id, incoming_commit_id, start_branch, start_tip,
                    status, created_at, updated_at) VALUES (?,?,?,?,?,?,'draft',?,?)""",
                (session_id, project_id, base, incoming_commit_id, project["head_branch"], base,
                 time_, time_),
            )
            return session_id

    def update(self, session_id: str, intent: str | None, selected: str | None) -> None:
        with self.db.write() as con:
            open_session(con, session_id)
            fields = {}
            if intent is not None:
                fields["user_intent"] = check_text(intent)
            if selected is not None:
                fields["selected_attempt_id"] = get_attempt(con, session_id, selected)["id"]
            if fields:
                update_session(con, session_id, **fields)

    def abandon(self, session_id: str) -> None:
        with self.db.write() as con:
            idle_session(con, session_id)
            update_session(con, session_id, status="cancelled")

    # --- attempts -------------------------------------------------------------

    def generate(
        self, session_id: str, mode: str, source_id: str | None = None,
        feedback: str = "", feedback_type: str = "correction",
    ) -> str:
        """initial:    the current request, from A and B
        regenerate: exactly the conditions of `source_id` again
        revise:     the current request plus feedback, starting from `source_id`
        """
        config = self.config()
        with self.db.write() as con:
            session = idle_session(con, session_id)
            source = get_attempt(con, session_id, source_id) if source_id else None
            if mode != "initial" and source is None:
                raise invalid("source_required", "Choose an attempt first.")

            intent, parent_id, repeated_id = session["user_intent"].strip(), None, None
            feedback_ids: list[str] = []
            if mode == "regenerate":
                if source["mode"] == "import":
                    raise invalid("nothing_to_repeat", "An imported image cannot be regenerated.")
                intent, parent_id = source["user_intent"], source["parent_attempt_id"]
                repeated_id = source["id"]
                feedback_ids = json.loads(source["feedback_ids"])
            elif mode == "revise":
                if source["status"] != "succeeded":
                    raise invalid("no_candidate", "Choose a finished candidate to revise.")
                if not feedback.strip():
                    raise invalid("feedback_required", "Write feedback before revising.")
                if feedback_type not in FEEDBACK_TYPES:
                    raise invalid("bad_feedback_type", "Unknown feedback type.")
                parent_id = source["id"]
                feedback_ids = [
                    add_feedback(con, source["id"], feedback_type, check_text(feedback.strip()))
                ]
                con.execute("UPDATE attempt SET draft_note='' WHERE id=?", (source["id"],))
            if not intent:
                raise invalid("intent_required", "Describe how A and B should be merged.")

            images = [
                InputImage(role, asset, self.assets.path(asset))
                for role, asset in self._input_assets(con, session, parent_id)
            ]
            texts = [
                con.execute("SELECT text FROM feedback WHERE id=?", (id_,)).fetchone()["text"]
                for id_ in feedback_ids
            ]
            sequence = con.execute(
                """SELECT COUNT(*) FROM attempt
                   WHERE session_id=? AND status='succeeded' AND mode<>'import'""",
                (session_id,),
            ).fetchone()[0]
            attempt_id = self._insert_attempt(
                con, session_id, mode, "running", intent,
                parent_attempt_id=parent_id, repeated_attempt_id=repeated_id,
                feedback_ids=json.dumps(feedback_ids),
                input_asset_ids=json.dumps([image.asset_id for image in images]),
                config=json.dumps(config.snapshot(), ensure_ascii=False),
            )
            update_session(con, session_id, status="running", selected_attempt_id=attempt_id)

        request = MergeRequest(intent, images, texts, sequence)
        self.executor.submit(self._run, session_id, attempt_id, request, config)
        return attempt_id

    @staticmethod
    def _input_assets(con, session, parent_id: str | None) -> list[tuple[str, str]]:
        def commit_asset(commit_id):
            return get_commit(con, session["project_id"], commit_id)["asset_id"]

        inputs = [
            ("A", commit_asset(session["base_commit_id"])),
            ("B", commit_asset(session["incoming_commit_id"])),
        ]
        if parent_id:
            inputs.append(("candidate", get_attempt(con, session["id"], parent_id)["asset_id"]))
        return inputs

    @staticmethod
    def _insert_attempt(con, session_id, mode, status, intent, **fields) -> str:
        attempt_id = new_id()
        fields = {
            "id": attempt_id, "session_id": session_id, "mode": mode, "status": status,
            "user_intent": intent, "feedback_ids": "[]", "input_asset_ids": "[]",
            "created_at": now(), **fields,
        }
        fields["number"] = con.execute(
            "SELECT COUNT(*) + 1 FROM attempt WHERE session_id=?", (session_id,)
        ).fetchone()[0]
        con.execute(
            f"INSERT INTO attempt ({', '.join(fields)}) VALUES ({', '.join('?' * len(fields))})",
            tuple(fields.values()),
        )
        return attempt_id

    def _run(self, session_id: str, attempt_id: str, request: MergeRequest, config) -> None:
        started = time.monotonic()
        try:
            result = self.engine.run(request, config)
            self._finish(session_id, attempt_id, result, config, started)
        except Exception as error:
            if isinstance(error, EngineError):
                message = str(error)
            else:
                log.exception("Attempt %s failed", attempt_id)
                message = "Generation failed unexpectedly. See the server log."
            with self.db.write() as con:
                changed = con.execute(
                    """UPDATE attempt SET status='failed', error=?, duration_ms=?
                       WHERE id=? AND status='running'""",
                    (message, self._ms(started), attempt_id),
                ).rowcount
                if changed:
                    update_session(con, session_id, status="error")

    @staticmethod
    def _ms(started: float) -> int:
        return round((time.monotonic() - started) * 1000)

    def _finish(self, session_id, attempt_id, result, config, started) -> None:
        def dump(value):
            return None if value is None else json.dumps(value, ensure_ascii=False)

        with self.db.write() as con:
            asset_id = self.assets.save(con, result.image.data)
            # A result that arrives after Cancel is still recorded (it may have cost money),
            # but the attempt stays cancelled.
            con.execute(
                """UPDATE attempt SET
                     status = CASE status WHEN 'running' THEN 'succeeded' ELSE status END,
                     asset_id=?, is_mock=?, model=?, parameters=?, seed=?, actual_prompt=?,
                     plan=?, cost=?, duration_ms=?, error=?
                   WHERE id=?""",
                (asset_id, int(result.image.is_mock), result.image.model, dump(result.parameters),
                 result.image.seed, result.prompt, dump(result.plan), result.image.cost,
                 self._ms(started),
                 f"Evaluation failed: {result.evaluation_error}" if result.evaluation_error else None,
                 attempt_id),
            )
            if result.evaluation:
                con.execute(
                    "INSERT INTO evaluation VALUES (?,?,?,?,?,?,?)",
                    (new_id(), attempt_id, config.rubric["version"], result.evaluation.model,
                     int(result.evaluation.is_mock), dump(result.evaluation.rows), now()),
                )
            if get_attempt(con, session_id, attempt_id)["status"] == "succeeded":
                update_session(con, session_id, status="review")

    def cancel_attempt(self, session_id: str, attempt_id: str) -> None:
        with self.db.write() as con:
            changed = con.execute(
                """UPDATE attempt SET status='cancelled'
                   WHERE id=? AND session_id=? AND status='running'""",
                (attempt_id, session_id),
            ).rowcount
            if not changed:
                raise conflict("not_running", "This attempt is no longer running.")
            has_candidate = con.execute(
                "SELECT 1 FROM attempt WHERE session_id=? AND status='succeeded'", (session_id,)
            ).fetchone()
            update_session(con, session_id, status="review" if has_candidate else "draft")

    def import_candidate(self, session_id: str, data: bytes) -> str:
        with self.db.write() as con:
            session = idle_session(con, session_id)
            attempt_id = self._insert_attempt(
                con, session_id, "import", "succeeded", session["user_intent"],
                asset_id=self.assets.save(con, data),
            )
            update_session(con, session_id, status="review", selected_attempt_id=attempt_id)
            return attempt_id

    def save_note(self, session_id: str, attempt_id: str, note: str) -> None:
        with self.db.write() as con:
            open_session(con, session_id)
            get_attempt(con, session_id, attempt_id)
            con.execute(
                "UPDATE attempt SET draft_note=? WHERE id=?", (check_text(note), attempt_id)
            )

    def judge(
        self, session_id: str, attempt_id: str, criterion_id: str, judgment: str | None,
        human_score: int | None,
    ) -> None:
        """Record a human judgment. Changing one's mind adds a row; the latest one counts.
        `judgment=None` with no score means "not reviewed"."""
        with self.db.write() as con:
            open_session(con, session_id)
            attempt = get_attempt(con, session_id, attempt_id)
            rubric = json.loads(attempt["config"] or "{}").get("rubric") or {"criteria": []}
            if criterion_id not in {c["id"] for c in rubric["criteria"]}:
                raise not_found("Criterion")
            add_feedback(
                con, attempt_id, "judgment", criterion_id=criterion_id, judgment=judgment,
                human_score=human_score,
            )

    # --- approval -------------------------------------------------------------

    @staticmethod
    def _current_branch_problem(con, session) -> str | None:
        """Why the merge may not go into the starting branch, or None if it may."""
        name = session["start_branch"]
        if not name:
            return "HEAD was detached when this merge started."
        project = get_project(con, session["project_id"])
        if project["head_branch"] != name:
            return f"{name} is no longer checked out."
        if get_branch(con, session["project_id"], name)["commit_id"] != session["start_tip"]:
            return f"{name} has new commits since this merge started."
        return None

    def approve(
        self, session_id: str, attempt_id: str, message: str, new_branch: str | None
    ) -> str:
        """Create the two-parent commit. `new_branch=None` merges into the starting branch."""
        with self.db.write() as con:
            session = idle_session(con, session_id)
            attempt = get_attempt(con, session_id, attempt_id)
            if attempt["status"] != "succeeded":
                raise invalid("no_candidate", "Choose a finished candidate to approve.")
            project_id = session["project_id"]
            if new_branch is None:
                problem = self._current_branch_problem(con, session)
                if problem:
                    raise conflict("branch_moved", f"{problem} Save to a new branch instead.")

            commit_id = add_commit(
                con, project_id, attempt["asset_id"],
                [session["base_commit_id"], session["incoming_commit_id"]], message,
                session_id, attempt_id,
            )
            if new_branch is None:
                branch = session["start_branch"]
                move_branch(con, project_id, branch, session["start_tip"], commit_id)
            else:
                branch = add_branch(con, project_id, new_branch, commit_id)
            set_head(con, project_id, branch=branch)
            update_session(
                con, session_id, status="approved", selected_attempt_id=attempt_id,
                merged_commit_id=commit_id,
            )
            return commit_id

    # --- reading --------------------------------------------------------------

    def detail(self, session_id: str) -> dict:
        with self.db.read() as con:
            session = get_session(con, session_id)
            feedback, evaluations = {}, {}
            for row in con.execute(
                """SELECT f.* FROM feedback f JOIN attempt a ON a.id = f.attempt_id
                   WHERE a.session_id=? ORDER BY f.seq""",
                (session_id,),
            ):
                feedback.setdefault(row["attempt_id"], []).append({
                    "id": row["id"], "type": row["type"], "criterionId": row["criterion_id"],
                    "judgment": row["judgment"], "humanScore": row["human_score"],
                    "text": row["text"], "createdAt": row["created_at"],
                })
            for row in con.execute(
                """SELECT e.* FROM evaluation e JOIN attempt a ON a.id = e.attempt_id
                   WHERE a.session_id=?""",
                (session_id,),
            ):
                evaluations[row["attempt_id"]] = {
                    "rubricVersion": row["rubric_version"], "evaluatorModel": row["evaluator_model"],
                    "isMock": bool(row["is_mock"]), "rows": json.loads(row["rows"]),
                }

            def commit(commit_id):
                row = get_commit(con, session["project_id"], commit_id)
                return {"id": row["id"], "assetId": row["asset_id"], "message": row["message"]}

            attempts = con.execute(
                "SELECT * FROM attempt WHERE session_id=? ORDER BY number", (session_id,)
            )
            problem = self._current_branch_problem(con, session)
            return {
                "id": session["id"], "projectId": session["project_id"],
                "base": commit(session["base_commit_id"]),
                "incoming": commit(session["incoming_commit_id"]),
                "startBranch": session["start_branch"], "startTip": session["start_tip"],
                "userIntent": session["user_intent"], "status": session["status"],
                "selectedAttemptId": session["selected_attempt_id"],
                "mergedCommitId": session["merged_commit_id"],
                "createdAt": session["created_at"], "updatedAt": session["updated_at"],
                "currentBranchProblem": problem,
                "attempts": [
                    self._attempt_json(a, evaluations.get(a["id"]), feedback.get(a["id"], []))
                    for a in attempts
                ],
            }

    @staticmethod
    def _attempt_json(a: sqlite3.Row, evaluation: dict | None, feedback: list[dict]) -> dict:
        def load(value):
            return None if value is None else json.loads(value)

        config = load(a["config"])
        return {
            "id": a["id"], "number": a["number"], "mode": a["mode"], "status": a["status"],
            "parentAttemptId": a["parent_attempt_id"], "repeatedAttemptId": a["repeated_attempt_id"],
            "userIntent": a["user_intent"], "usedFeedbackIds": load(a["feedback_ids"]),
            "inputAssetIds": load(a["input_asset_ids"]), "assetId": a["asset_id"],
            "isMock": bool(a["is_mock"]), "model": a["model"], "parameters": load(a["parameters"]),
            "seed": a["seed"], "actualPrompt": a["actual_prompt"], "plan": load(a["plan"]),
            "cost": a["cost"], "durationMs": a["duration_ms"], "error": a["error"],
            "draftNote": a["draft_note"], "createdAt": a["created_at"],
            "workflowVersion": config and config["workflow"]["version"],
            "promptVersion": config and config["prompt_version"],
            "rubric": config and config["rubric"],
            "config": config,
            "evaluation": evaluation, "feedback": feedback,
        }
