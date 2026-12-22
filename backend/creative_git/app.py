from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .assets import MAX_BYTES, AssetStore
from .db import Database
from .demo import ensure_demo, seed_demo
from .errors import AppError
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


def read_upload(file: UploadFile) -> bytes:
    return file.file.read(MAX_BYTES + 1)  # one extra byte is enough to detect "too large"


def create_app(settings: Settings) -> FastAPI:
    db = Database(settings.data_dir / "creative_git.db")
    assets = AssetStore(settings.data_dir / "assets")
    repo = RepositoryService(db, assets)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        ensure_demo(db, assets)
        yield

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

    if settings.frontend_dir.is_dir():
        app.mount("/", StaticFiles(directory=settings.frontend_dir, html=True))
    return app
