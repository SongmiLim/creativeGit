"""SQLite access. Every write goes through `Database.write()`, one transaction at a time."""

import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE project (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  -- HEAD: exactly one of these is set.
  head_branch TEXT,
  head_commit TEXT REFERENCES commits(id),
  created_at TEXT NOT NULL,
  CHECK ((head_branch IS NULL) <> (head_commit IS NULL))
);

CREATE TABLE asset (
  id TEXT PRIMARY KEY,               -- sha256 of the file bytes
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE commits (
  id TEXT PRIMARY KEY,               -- hash of the commit's content
  seq INTEGER NOT NULL UNIQUE,       -- creation order
  project_id TEXT NOT NULL REFERENCES project(id),
  asset_id TEXT NOT NULL REFERENCES asset(id),
  message TEXT NOT NULL,
  merge_session_id TEXT UNIQUE REFERENCES merge_session(id),
  accepted_attempt_id TEXT UNIQUE REFERENCES attempt(id),
  created_at TEXT NOT NULL
);

CREATE TABLE commit_parent (
  commit_id TEXT NOT NULL REFERENCES commits(id),
  ordinal INTEGER NOT NULL,          -- 0 = base, 1 = incoming
  parent_id TEXT NOT NULL REFERENCES commits(id),
  PRIMARY KEY (commit_id, ordinal),
  UNIQUE (commit_id, parent_id)
);

CREATE TABLE branch (
  project_id TEXT NOT NULL REFERENCES project(id),
  name TEXT NOT NULL COLLATE NOCASE,
  commit_id TEXT REFERENCES commits(id),  -- NULL until the first commit
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, name)
);

CREATE TABLE merge_session (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id),
  base_commit_id TEXT NOT NULL REFERENCES commits(id),
  incoming_commit_id TEXT NOT NULL REFERENCES commits(id),
  start_branch TEXT,                 -- NULL when HEAD was detached
  start_tip TEXT NOT NULL REFERENCES commits(id),
  user_intent TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL
    CHECK (status IN ('draft','running','review','error','approved','cancelled')),
  selected_attempt_id TEXT REFERENCES attempt(id),
  merged_commit_id TEXT REFERENCES commits(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (base_commit_id <> incoming_commit_id)
);

CREATE TABLE attempt (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES merge_session(id),
  number INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('initial','regenerate','revise','import')),
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','cancelled')),
  parent_attempt_id TEXT REFERENCES attempt(id),    -- candidate used as the starting image
  repeated_attempt_id TEXT REFERENCES attempt(id),  -- attempt whose conditions were reused
  user_intent TEXT NOT NULL,         -- the request as it was at this moment
  feedback_ids TEXT NOT NULL,        -- JSON list
  input_asset_ids TEXT NOT NULL,     -- JSON list, in the order given to the engine
  config TEXT,                       -- JSON: full workflow, prompt and rubric contents
  asset_id TEXT REFERENCES asset(id),
  is_mock INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  parameters TEXT,
  seed INTEGER,
  actual_prompt TEXT,
  plan TEXT,
  cost REAL,                         -- NULL = unknown
  duration_ms INTEGER,
  error TEXT,
  draft_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (session_id, number)
);
-- At most one running attempt per session, whatever the UI does.
CREATE UNIQUE INDEX one_running_attempt ON attempt(session_id) WHERE status = 'running';

CREATE TABLE evaluation (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES attempt(id),
  rubric_version TEXT NOT NULL,
  evaluator_model TEXT NOT NULL,
  is_mock INTEGER NOT NULL,
  rows TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE feedback (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  attempt_id TEXT NOT NULL REFERENCES attempt(id),
  type TEXT NOT NULL
    CHECK (type IN ('correction','preference','new_requirement','judgment')),
  criterion_id TEXT,
  judgment TEXT CHECK (judgment IN ('agree','disagree','unsure')),
  human_score INTEGER CHECK (human_score BETWEEN 1 AND 5),
  text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
"""

# History is append-only. These hold even if application code has a bug.
for _table in ("commits", "commit_parent", "evaluation", "feedback", "asset"):
    for _op in ("UPDATE", "DELETE"):
        SCHEMA += f"""
CREATE TRIGGER {_table}_no_{_op.lower()} BEFORE {_op} ON {_table}
BEGIN SELECT RAISE(ABORT, '{_table} is immutable'); END;
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with self._connect() as con:
            version = con.execute("PRAGMA user_version").fetchone()[0]
            if version == 0:
                con.executescript(f"BEGIN;{SCHEMA}PRAGMA user_version={SCHEMA_VERSION};COMMIT;")
            elif version != SCHEMA_VERSION:
                raise RuntimeError(
                    f"{path} has schema version {version}, this app needs {SCHEMA_VERSION}."
                )

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        con = sqlite3.connect(self.path, isolation_level=None, timeout=10)
        try:
            con.row_factory = sqlite3.Row
            con.execute("PRAGMA foreign_keys = ON")
            yield con
        finally:
            con.close()

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        with self._connect() as con:
            con.execute("BEGIN")  # one consistent snapshot
            yield con

    @contextmanager
    def write(self) -> Iterator[sqlite3.Connection]:
        with self._connect() as con:
            con.execute("BEGIN IMMEDIATE")
            try:
                yield con
            except BaseException:
                con.execute("ROLLBACK")
                raise
            con.execute("COMMIT")
