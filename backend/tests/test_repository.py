import sqlite3

import pytest
from conftest import png, tips, upload
from fastapi.testclient import TestClient

from creative_git.app import create_app


def test_empty_project_first_commit_is_a_root(client):
    state = client.post("/api/projects", json={"name": "Fresh"}).json()
    assert state["commits"] == [] and state["head"] == {"branch": "main", "commitId": None}

    state = upload(client, state["project"]["id"], "main", None).json()["state"]
    assert state["commits"][0]["parents"] == []
    assert state["head"]["commitId"] == state["commits"][0]["id"]


def test_commit_moves_only_its_branch(client, demo):
    before = tips(demo)
    result = upload(client, demo["project"]["id"], "form-study", before["form-study"]).json()
    after = tips(result["state"])
    assert after == {**before, "form-study": result["commitId"]}
    new = next(c for c in result["state"]["commits"] if c["id"] == result["commitId"])
    assert new["parents"] == [before["form-study"]]
    assert result["state"]["commits"][:5] == demo["commits"]


def test_checkout_changes_head_only(client, demo):
    url = f"/api/projects/{demo['project']['id']}/checkout"
    state = client.post(url, json={"branch": "main"}).json()
    assert state["head"] == {"branch": "main", "commitId": tips(demo)["main"]}

    middle = demo["commits"][1]["id"]
    state = client.post(url, json={"commitId": middle}).json()
    assert state["head"] == {"branch": None, "commitId": middle}
    assert state["branches"] == demo["branches"] and state["commits"] == demo["commits"]


@pytest.mark.parametrize("body", [{}, {"branch": "main", "commitId": "x"}])
def test_checkout_needs_exactly_one_target(client, demo, body):
    assert client.post(f"/api/projects/{demo['project']['id']}/checkout", json=body).status_code == 400


def test_detached_head_commits_to_a_new_branch(client, demo):
    project, middle = demo["project"]["id"], demo["commits"][1]["id"]
    client.post(f"/api/projects/{project}/checkout", json={"commitId": middle})
    result = upload(client, project, "from-middle", middle, create=True).json()
    assert result["state"]["head"] == {"branch": "from-middle", "commitId": result["commitId"]}
    assert {k: v for k, v in tips(result["state"]).items() if k != "from-middle"} == tips(demo)


def test_stale_tip_is_rejected_and_nothing_changes(client, demo):
    project, tip = demo["project"]["id"], tips(demo)["main"]
    first = upload(client, project, "main", tip).json()["state"]
    response = upload(client, project, "main", tip, color="blue")
    assert response.status_code == 409 and response.json()["code"] == "branch_moved"
    assert client.get(f"/api/projects/{project}").json() == first


@pytest.mark.parametrize("name", ["", " ", "-x", "한글", "a b", "x" * 41, "x?"])
def test_bad_branch_names(client, demo, name):
    response = client.post(
        f"/api/projects/{demo['project']['id']}/branches",
        json={"name": name, "commitId": demo["commits"][0]["id"]},
    )
    assert response.status_code == 400


def test_branch_names_are_unique_ignoring_case(client, demo):
    response = client.post(
        f"/api/projects/{demo['project']['id']}/branches",
        json={"name": "MAIN", "commitId": demo["commits"][0]["id"]},
    )
    assert response.status_code == 409


def test_commits_of_another_project_are_not_reachable(client, demo):
    other = client.post("/api/projects", json={"name": "Other"}).json()["project"]["id"]
    foreign = demo["commits"][0]["id"]
    assert client.post(f"/api/projects/{other}/checkout", json={"commitId": foreign}).status_code == 404
    assert upload(client, other, "x", foreign, create=True).status_code == 404


@pytest.mark.parametrize("data", [b"", b"not an image", png()[:50], b"GIF89a" + b"0" * 50])
def test_bad_files_are_rejected(client, demo, data):
    response = upload(client, demo["project"]["id"], "main", tips(demo)["main"], data=data)
    assert response.status_code == 400
    assert client.get(f"/api/projects/{demo['project']['id']}").json() == demo


@pytest.mark.parametrize("fmt,mime", [("PNG", "image/png"), ("JPEG", "image/jpeg"), ("WEBP", "image/webp")])
def test_original_bytes_are_kept(client, demo, fmt, mime):
    data = png("green", fmt=fmt)
    result = upload(client, demo["project"]["id"], "main", tips(demo)["main"], data=data).json()
    asset = next(c for c in result["state"]["commits"] if c["id"] == result["commitId"])["assetId"]
    response = client.get(f"/api/assets/{asset}")
    assert response.content == data and response.headers["content-type"] == mime
    assert client.get(f"/api/assets/{asset}?thumb=true").headers["content-type"] == "image/webp"


def test_history_is_immutable_in_the_database(client, demo):
    con = sqlite3.connect(client.app.state.db.path)
    for sql in ("UPDATE commits SET message='x'", "DELETE FROM commits", "DELETE FROM commit_parent"):
        with pytest.raises(sqlite3.IntegrityError, match="immutable"):
            con.execute(sql)
    con.close()


def test_state_survives_restart(settings):
    with TestClient(create_app(settings)) as client:
        project = client.get("/api/projects").json()[0]["id"]
        state = client.get(f"/api/projects/{project}").json()
        state = upload(client, project, "main", tips(state)["main"]).json()["state"]
    with TestClient(create_app(settings)) as client:
        assert client.get(f"/api/projects/{project}").json() == state


def test_reset_demo_keeps_other_projects(client, demo):
    other = client.post("/api/projects", json={"name": "Mine"}).json()
    fresh = client.post("/api/demo/reset").json()
    assert fresh["project"]["id"] != demo["project"]["id"] and len(fresh["commits"]) == 5
    assert client.get(f"/api/projects/{other['project']['id']}").json() == other


def test_other_websites_cannot_write(client):
    body = {"name": "x"}
    evil = client.post("/api/projects", json=body, headers={"Origin": "https://evil.example"})
    assert evil.status_code == 403
    assert client.get("/api/projects", headers={"Host": "evil.example"}).status_code == 400
    ok = client.post("/api/projects", json=body, headers={"Origin": "http://localhost:5173"})
    assert ok.status_code == 201
