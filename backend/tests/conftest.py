import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from creative_git.app import create_app
from creative_git.settings import Settings


def png(color="red", size=(40, 30), fmt="PNG") -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, fmt)
    return buffer.getvalue()


@pytest.fixture
def settings(tmp_path):
    return Settings(data_dir=tmp_path / "data", mock_delay=0, frontend_dir=tmp_path / "none")


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as client:
        yield client


@pytest.fixture
def demo(client):
    """State of the seeded demo project."""
    return client.get(f"/api/projects/{client.get('/api/projects').json()[0]['id']}").json()


def upload(client, project, branch, tip, color="red", message="New image", create=False, data=None):
    return client.post(
        f"/api/projects/{project}/commits",
        files={"image": ("x.png", data if data is not None else png(color))},
        data={"message": message, "branch": branch, "expectedTip": tip or "", "createBranch": create},
    )


def tips(state) -> dict:
    return {b["name"]: b["commitId"] for b in state["branches"]}
