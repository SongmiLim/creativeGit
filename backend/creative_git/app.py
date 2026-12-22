from concurrent.futures import Executor, ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .assets import MAX_BYTES, AssetStore
from .db import Database
from .demo import ensure_demo, seed_demo
from .errors import AppError
from .merge.adapters.mock import MockEvaluator, MockGenerator
from .merge.controller import MergeController
from .merge.engine import MergeEngine
from .merge.runlog import session_markdown
from .repository import RepositoryService
from .settings import Settings

LOCAL_HOSTS = ["127.0.0.1", "localhost", "testserver"]


class ProjectBody(BaseModel):
    name: str


class CheckoutBody(BaseModel):
    branch: str | None = None
    commitId: str | None = None


class BranchBody(BaseModel):
    name: str
    commitId: str
    checkout: bool = True


class SessionBody(BaseModel):
    incomingCommitId: str


class SessionPatch(BaseModel):
    userIntent: str | None = None
    selectedAttemptId: str | None = None


class AttemptBody(BaseModel):
    mode: Literal["initial", "regenerate", "revise"]
    sourceAttemptId: str | None = None
    feedback: str = ""
    feedbackType: Literal["correction", "preference", "new_requirement"] = "correction"


class NoteBody(BaseModel):
    draftNote: str


class JudgmentBody(BaseModel):
    criterionId: str
    judgment: Literal["agree", "disagree", "unsure"] | None = None
    humanScore: int | None = Field(default=None, ge=1, le=5)


class ApproveBody(BaseModel):
    attemptId: str
    message: str
    newBranch: str | None = None  # None = merge into the starting branch


def build_engine(settings: Settings) -> MergeEngine:
    """Register adapters here. Workflow files choose among them by name."""
    return MergeEngine(
        generators={"mock": MockGenerator(settings.mock_delay)},
        evaluators={"mock": MockEvaluator()},
    )


def read_upload(file: UploadFile) -> bytes:
    return file.file.read(MAX_BYTES + 1)  # one extra byte is enough to detect "too large"


def create_app(
    settings: Settings, engine: MergeEngine | None = None, executor: Executor | None = None
) -> FastAPI:
    db = Database(settings.data_dir / "creative_git.db")
    assets = AssetStore(settings.data_dir / "assets")
    repo = RepositoryService(db, assets)
    executor = executor or ThreadPoolExecutor(max_workers=2, thread_name_prefix="merge")
    merges = MergeController(
        db, assets, engine or build_engine(settings), executor, settings.config_dir, settings.workflow
    )

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        ensure_demo(db, assets)
        merges.recover()
        yield
        executor.shutdown(wait=False, cancel_futures=True)

    app = FastAPI(title="Creative Git", lifespan=lifespan)
    app.state.db = db
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=LOCAL_HOSTS)

    @app.middleware("http")
    async def block_other_sites(request: Request, call_next):
        """The server has no login, so other websites must not be able to send it writes."""
        origin = request.headers.get("origin")
        if request.method not in ("GET", "HEAD") and origin:
            if urlsplit(origin).hostname not in LOCAL_HOSTS:
                return JSONResponse(
                    {"code": "bad_origin", "message": "Request blocked."}, status_code=403
                )
        return await call_next(request)

    @app.exception_handler(AppError)
    async def on_app_error(_: Request, error: AppError):
        return JSONResponse(
            {"code": error.code, "message": error.message}, status_code=error.status
        )

    @app.exception_handler(RequestValidationError)
    async def on_bad_request(_: Request, error: RequestValidationError):
        return JSONResponse(
            {"code": "bad_request", "message": "The request is not valid."}, status_code=422
        )

    # --- repository -----------------------------------------------------------

    @app.get("/api/projects")
    def list_projects():
        return repo.list_projects()

    @app.post("/api/projects", status_code=201)
    def create_project(body: ProjectBody):
        return repo.state(repo.create_project(body.name))

    @app.post("/api/demo/reset", status_code=201)
    def reset_demo():
        return repo.state(seed_demo(db, assets))

    @app.get("/api/projects/{project_id}")
    def project_state(project_id: str):
        return repo.state(project_id)

    @app.post("/api/projects/{project_id}/checkout")
    def checkout(project_id: str, body: CheckoutBody):
        repo.checkout(project_id, body.branch, body.commitId)
        return repo.state(project_id)

    @app.post("/api/projects/{project_id}/branches", status_code=201)
    def create_branch(project_id: str, body: BranchBody):
        repo.create_branch(project_id, body.name, body.commitId, body.checkout)
        return repo.state(project_id)

    @app.post("/api/projects/{project_id}/commits", status_code=201)
    def commit_image(
        project_id: str,
        image: UploadFile = File(),
        message: str = Form(),
        branch: str = Form(),
        expectedTip: str = Form(""),
        createBranch: bool = Form(False),
    ):
        commit_id = repo.commit_image(
            project_id, read_upload(image), message, branch, expectedTip or None, createBranch
        )
        return {"commitId": commit_id, "state": repo.state(project_id)}

    @app.get("/api/assets/{asset_id}")
    def asset(asset_id: str, thumb: bool = False):
        with db.read() as con:
            path, mime = assets.file(con, asset_id, thumb)
        return FileResponse(
            path, media_type=mime,
            headers={
                "Cache-Control": "public, max-age=31536000, immutable",
                "X-Content-Type-Options": "nosniff",
            },
        )

    # --- merge ----------------------------------------------------------------

    @app.get("/api/status")
    def status():
        workflow = merges.config().workflow
        steps = [workflow.get(step) for step in ("planner", "generator", "evaluator")]
        return {
            "workflow": workflow["version"],
            "mock": all(step["adapter"] == "mock" for step in steps if step),
        }

    @app.post("/api/projects/{project_id}/sessions", status_code=201)
    def start_session(project_id: str, body: SessionBody):
        return merges.detail(merges.start(project_id, body.incomingCommitId))

    @app.get("/api/sessions/{session_id}")
    def session(session_id: str):
        return merges.detail(session_id)

    @app.patch("/api/sessions/{session_id}")
    def update_session(session_id: str, body: SessionPatch):
        merges.update(session_id, body.userIntent, body.selectedAttemptId)
        return merges.detail(session_id)

    @app.post("/api/sessions/{session_id}/abandon")
    def abandon(session_id: str):
        merges.abandon(session_id)
        return merges.detail(session_id)

    @app.post("/api/sessions/{session_id}/attempts", status_code=202)
    def generate(session_id: str, body: AttemptBody):
        merges.generate(
            session_id, body.mode, body.sourceAttemptId, body.feedback, body.feedbackType
        )
        return merges.detail(session_id)

    @app.post("/api/sessions/{session_id}/attempts/import", status_code=201)
    def import_candidate(session_id: str, image: UploadFile = File()):
        merges.import_candidate(session_id, read_upload(image))
        return merges.detail(session_id)

    @app.patch("/api/sessions/{session_id}/attempts/{attempt_id}")
    def save_note(session_id: str, attempt_id: str, body: NoteBody):
        merges.save_note(session_id, attempt_id, body.draftNote)
        return merges.detail(session_id)

    @app.post("/api/sessions/{session_id}/attempts/{attempt_id}/cancel")
    def cancel_attempt(session_id: str, attempt_id: str):
        merges.cancel_attempt(session_id, attempt_id)
        return merges.detail(session_id)

    @app.post("/api/sessions/{session_id}/attempts/{attempt_id}/judgments", status_code=201)
    def judge(session_id: str, attempt_id: str, body: JudgmentBody):
        merges.judge(session_id, attempt_id, body.criterionId, body.judgment, body.humanScore)
        return merges.detail(session_id)

    @app.post("/api/sessions/{session_id}/approve", status_code=201)
    def approve(session_id: str, body: ApproveBody):
        merges.approve(session_id, body.attemptId, body.message, body.newBranch)
        return merges.detail(session_id)

    # --- experiment log -------------------------------------------------------

    def download(name: str) -> dict:
        return {"Content-Disposition": f'attachment; filename="{name}"'}

    @app.get("/api/sessions/{session_id}/export")
    def export_session(session_id: str, format: Literal["json", "md"] = "json"):
        detail, name = merges.detail(session_id), f"creative-git-session-{session_id[:7]}"
        if format == "md":
            return Response(
                session_markdown(detail), media_type="text/markdown", headers=download(f"{name}.md")
            )
        return JSONResponse(detail, headers=download(f"{name}.json"))

    @app.get("/api/projects/{project_id}/export")
    def export_project(project_id: str):
        state = repo.state(project_id)
        state["sessions"] = [merges.detail(s["id"]) for s in state["sessions"]]
        return JSONResponse(state, headers=download(f"creative-git-project-{project_id[:7]}.json"))

    if settings.frontend_dir.is_dir():
        app.mount("/", StaticFiles(directory=settings.frontend_dir, html=True))
    return app
