"""Version control: projects, commits, branches and HEAD. Knows nothing about AI."""

import hashlib
import json
import re
import sqlite3
import uuid

from .assets import AssetStore
from .db import Database, now
from .errors import conflict, invalid, not_found

BRANCH_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,39}")
MAX_MESSAGE = 200


def new_id() -> str:
    return uuid.uuid4().hex


def clean_message(message: str) -> str:
    message = message.strip()
    if not message:
        raise invalid("message_required", "Add a commit message.")
    if len(message) > MAX_MESSAGE:
        raise invalid("message_too_long", f"Keep the message under {MAX_MESSAGE} characters.")
    return message


def get_project(con: sqlite3.Connection, project_id: str) -> sqlite3.Row:
    row = con.execute("SELECT * FROM project WHERE id=? AND archived=0", (project_id,)).fetchone()
    if not row:
        raise not_found("Project")
    return row


def get_commit(con: sqlite3.Connection, project_id: str, commit_id: str) -> sqlite3.Row:
    row = con.execute(
        "SELECT * FROM commits WHERE id=? AND project_id=?", (commit_id, project_id)
    ).fetchone()
    if not row:
        raise not_found("Commit")
    return row


def get_branch(con: sqlite3.Connection, project_id: str, name: str) -> sqlite3.Row:
    row = con.execute(
        "SELECT * FROM branch WHERE project_id=? AND name=?", (project_id, name)
    ).fetchone()
    if not row:
        raise not_found(f"Branch {name}")
    return row


def head_commit_id(con: sqlite3.Connection, project: sqlite3.Row) -> str | None:
    if project["head_commit"]:
        return project["head_commit"]
    return get_branch(con, project["id"], project["head_branch"])["commit_id"]


def set_head(con, project_id: str, *, branch: str | None = None, commit: str | None = None) -> None:
    con.execute(
        "UPDATE project SET head_branch=?, head_commit=? WHERE id=?", (branch, commit, project_id)
    )


def add_branch(con, project_id: str, name: str, commit_id: str | None) -> str:
    name = name.strip()
    if not BRANCH_NAME.fullmatch(name):
        raise invalid(
            "bad_branch_name",
            "Branch names use letters, digits, - _ . / and start with a letter or digit (40 max).",
        )
    try:
        con.execute("INSERT INTO branch VALUES (?,?,?,?)", (project_id, name, commit_id, now()))
    except sqlite3.IntegrityError:
        raise conflict("branch_exists", f"A branch named {name} already exists.") from None
    return name


def move_branch(con, project_id: str, name: str, expected: str | None, target: str) -> None:
    """Compare-and-swap, so a stale tab cannot overwrite newer work."""
    changed = con.execute(
        "UPDATE branch SET commit_id=? WHERE project_id=? AND name=? AND commit_id IS ?",
        (target, project_id, name, expected),
    ).rowcount
    if not changed:
        raise conflict(
            "branch_moved", f"{name} has moved since you started. Reload, or save to a new branch."
        )


def add_commit(
    con, project_id: str, asset_id: str, parents: list[str], message: str,
    session_id: str | None = None, attempt_id: str | None = None,
) -> str:
    """Insert an immutable commit. Parents must already exist, so cycles are impossible."""
    message = clean_message(message)
    for parent in parents:
        get_commit(con, project_id, parent)
    created_at = now()
    content = [project_id, asset_id, parents, message, session_id, attempt_id, created_at]
    commit_id = hashlib.sha256(json.dumps(content).encode()).hexdigest()[:40]
    con.execute(
        """INSERT INTO commits
           SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, ?, ? FROM commits""",
        (commit_id, project_id, asset_id, message, session_id, attempt_id, created_at),
    )
    con.executemany(
        "INSERT INTO commit_parent VALUES (?,?,?)",
        [(commit_id, i, parent) for i, parent in enumerate(parents)],
    )
    return commit_id


class RepositoryService:
    def __init__(self, db: Database, assets: AssetStore):
        self.db = db
        self.assets = assets

    def list_projects(self) -> list[dict]:
        with self.db.read() as con:
            rows = con.execute(
                "SELECT id, name, is_demo FROM project WHERE archived=0 ORDER BY created_at"
            )
            return [{"id": r["id"], "name": r["name"], "isDemo": bool(r["is_demo"])} for r in rows]

    def create_project(self, name: str) -> str:
        name = name.strip()
        if not name or len(name) > 80:
            raise invalid("bad_project_name", "Enter a project name (80 characters maximum).")
        with self.db.write() as con:
            return self.insert_project(con, name)

    @staticmethod
    def insert_project(con, name: str, is_demo: bool = False) -> str:
        project_id = new_id()
        con.execute(
            "INSERT INTO project VALUES (?,?,?,0,'main',NULL,?)",
            (project_id, name, int(is_demo), now()),
        )
        add_branch(con, project_id, "main", None)
        return project_id

    def state(self, project_id: str) -> dict:
        """Everything the workspace screen needs, read from one snapshot."""
        with self.db.read() as con:
            project = get_project(con, project_id)
            parents: dict[str, list[str]] = {}
            for row in con.execute(
                """SELECT p.* FROM commit_parent p JOIN commits c ON c.id = p.commit_id
                   WHERE c.project_id=? ORDER BY p.commit_id, p.ordinal""",
                (project_id,),
            ):
                parents.setdefault(row["commit_id"], []).append(row["parent_id"])
            commits = con.execute("SELECT * FROM commits WHERE project_id=? ORDER BY seq", (project_id,))
            branches = con.execute(
                "SELECT * FROM branch WHERE project_id=? ORDER BY created_at, name", (project_id,)
            )
            sessions = con.execute(
                """SELECT s.*, (SELECT COUNT(*) FROM attempt a WHERE a.session_id = s.id) AS attempts,
                     -- The text may have been edited after the accepted candidate was made.
                     (SELECT a.user_intent FROM attempt a JOIN commits c
                        ON c.accepted_attempt_id = a.id WHERE a.session_id = s.id) AS accepted_intent
                   FROM merge_session s WHERE project_id=? ORDER BY updated_at DESC""",
                (project_id,),
            )
            return {
                "project": {
                    "id": project["id"], "name": project["name"], "isDemo": bool(project["is_demo"]),
                },
                "head": {
                    "branch": project["head_branch"],
                    "commitId": head_commit_id(con, project),
                },
                "branches": [{"name": b["name"], "commitId": b["commit_id"]} for b in branches],
                "commits": [
                    {
                        "id": c["id"], "assetId": c["asset_id"], "parents": parents.get(c["id"], []),
                        "message": c["message"], "createdAt": c["created_at"],
                        "mergeSessionId": c["merge_session_id"],
                        "acceptedAttemptId": c["accepted_attempt_id"],
                    }
                    for c in commits
                ],
                "sessions": [
                    {
                        "id": s["id"], "baseCommitId": s["base_commit_id"],
                        "incomingCommitId": s["incoming_commit_id"], "status": s["status"],
                        "userIntent": s["accepted_intent"] or s["user_intent"],
                        "attemptCount": s["attempts"],
                    }
                    for s in sessions
                ],
            }

    def checkout(self, project_id: str, branch: str | None, commit_id: str | None) -> None:
        if (branch is None) == (commit_id is None):
            raise invalid("bad_checkout", "Check out either a branch or a commit.")
        with self.db.write() as con:
            get_project(con, project_id)
            if branch is not None:
                set_head(con, project_id, branch=get_branch(con, project_id, branch)["name"])
            else:
                get_commit(con, project_id, commit_id)
                set_head(con, project_id, commit=commit_id)

    def create_branch(self, project_id: str, name: str, commit_id: str, checkout: bool) -> None:
        with self.db.write() as con:
            get_project(con, project_id)
            get_commit(con, project_id, commit_id)
            name = add_branch(con, project_id, name, commit_id)
            if checkout:
                set_head(con, project_id, branch=name)

    def commit_image(
        self, project_id: str, data: bytes, message: str, branch: str,
        expected_tip: str | None, create_branch: bool = False,
    ) -> str:
        """Commit an uploaded image and check out its branch.

        The caller always names the branch. A detached HEAD therefore can never receive a
        commit silently: the user has to pick a branch or create one at `expected_tip`.
        """
        with self.db.write() as con:
            get_project(con, project_id)
            clean_message(message)
            if create_branch:
                if not expected_tip:
                    raise invalid("no_commit", "Commit an image before creating a branch.")
                get_commit(con, project_id, expected_tip)
                branch = add_branch(con, project_id, branch, expected_tip)
            else:
                branch = get_branch(con, project_id, branch)["name"]
            asset_id = self.assets.save(con, data)
            parents = [expected_tip] if expected_tip else []
            commit_id = add_commit(con, project_id, asset_id, parents, message)
            move_branch(con, project_id, branch, expected_tip, commit_id)
            set_head(con, project_id, branch=branch)
            return commit_id
