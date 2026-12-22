"""Sample project based on the images in the HTML reference."""

from pathlib import Path

from .assets import AssetStore
from .db import Database
from .repository import RepositoryService, add_branch, add_commit, move_branch, set_head

IMAGES = Path(__file__).parent / "demo_assets"


def seed_demo(db: Database, assets: AssetStore) -> str:
    """Create a fresh demo. Earlier demos are archived, because history is never deleted."""
    with db.write() as con:
        con.execute("UPDATE project SET archived=1 WHERE is_demo=1")
        project = RepositoryService.insert_project(con, "Loop Object Study", is_demo=True)

        def commit(image: str, parents: list[str], message: str) -> str:
            asset = assets.save(con, (IMAGES / f"{image}.jpg").read_bytes())
            return add_commit(con, project, asset, parents, message)

        root = commit("initial", [], "Initial loop concept")
        tall = commit("a1", [root], "Explore a taller silhouette")
        metal = commit("b1", [root], "Explore polished metal")
        form = commit("a", [tall], "Refine asymmetry and silhouette")
        violet = commit("b", [metal], "Explore violet lacquer material")
        move_branch(con, project, "main", None, root)
        add_branch(con, project, "form-study", form)
        add_branch(con, project, "material-study", violet)
        set_head(con, project, branch="form-study")
        return project


def ensure_demo(db: Database, assets: AssetStore) -> None:
    with db.read() as con:
        exists = con.execute("SELECT 1 FROM project LIMIT 1").fetchone()
    if not exists:
        seed_demo(db, assets)
