import json
import shutil
from concurrent.futures import Future

import pytest
from conftest import png, tips, upload
from fastapi.testclient import TestClient

from creative_git.app import create_app
from creative_git.merge.engine import EngineError, GeneratedImage, MergeEngine
from creative_git.settings import ROOT, Settings


class ManualExecutor:
    """Queues work so a test decides when a generation finishes."""

    def __init__(self):
        self.jobs = []

    def submit(self, fn, *args):
        self.jobs.append(lambda: fn(*args))
        return Future()

    def run(self):
        while self.jobs:
            self.jobs.pop(0)()

    def shutdown(self, **_):
        pass


@pytest.fixture
def jobs():
    return ManualExecutor()


@pytest.fixture
def client(settings, jobs):
    with TestClient(create_app(settings, executor=jobs)) as client:
        yield client


@pytest.fixture
def session(client, demo):
    """The demo pair with a request written: A = form-study (HEAD), B = material-study."""
    response = client.post(
        f"/api/projects/{demo['project']['id']}/sessions",
        json={"incomingCommitId": tips(demo)["material-study"]},
    )
    assert response.status_code == 201
    return client.patch(
        f"/api/sessions/{response.json()['id']}", json={"userIntent": "A의 형태 + B의 재질"}
    ).json()


def start(client, s, mode="initial", source=None, **extra):
    body = {"mode": mode, "sourceAttemptId": source, **extra}
    return client.post(f"/api/sessions/{s['id']}/attempts", json=body)


def generate(client, jobs, s, mode="initial", source=None, **extra):
    response = start(client, s, mode, source, **extra)
    assert response.status_code == 202, response.json()
    jobs.run()
    return client.get(f"/api/sessions/{s['id']}").json()


def approve(client, s, attempt, branch="merged", message="Merge form + material"):
    return client.post(
        f"/api/sessions/{s['id']}/approve",
        json={"attemptId": attempt, "message": message, "newBranch": branch},
    )


def repo(client, s):
    return client.get(f"/api/projects/{s['projectId']}").json()


def test_full_flow_creates_a_two_parent_commit(client, jobs, demo, session):
    s = generate(client, jobs, session)
    first = s["attempts"][0]
    assert s["status"] == "review" and first["isMock"] and first["evaluation"]["isMock"]
    assert repo(client, s)["commits"] == demo["commits"], "attempts must not appear in the graph"

    s = generate(client, jobs, s, "revise", first["id"], feedback="형태를 A처럼")
    second = s["attempts"][1]
    assert second["parentAttemptId"] == first["id"]
    assert second["inputAssetIds"] == [
        s["base"]["assetId"], s["incoming"]["assetId"], first["assetId"]
    ]
    assert second["actualPrompt"] == "A의 형태 + B의 재질\n\n형태를 A처럼"
    assert s["attempts"][0]["feedback"][0]["id"] == second["usedFeedbackIds"][0]

    response = approve(client, s, second["id"])
    assert response.status_code == 201
    after, commit_id = repo(client, s), response.json()["mergedCommitId"]
    merged = after["commits"][-1]
    assert merged["id"] == commit_id
    assert merged["parents"] == [s["base"]["id"], s["incoming"]["id"]]
    assert merged["assetId"] == second["assetId"]
    assert merged["mergeSessionId"] == s["id"] and merged["acceptedAttemptId"] == second["id"]
    assert tips(after) == {**tips(demo), "merged": commit_id}
    assert after["head"] == {"branch": "merged", "commitId": commit_id}
    assert after["commits"][:-1] == demo["commits"]


def test_merge_into_current_branch_moves_only_that_branch(client, jobs, demo, session):
    s = generate(client, jobs, session)
    commit_id = approve(client, s, s["attempts"][0]["id"], branch=None).json()["mergedCommitId"]
    assert tips(repo(client, s)) == {**tips(demo), "form-study": commit_id}


def test_approving_an_older_candidate_uses_that_image(client, jobs, session):
    s = generate(client, jobs, session)
    s = generate(client, jobs, s)
    first, second = s["attempts"]
    assert first["assetId"] != second["assetId"]
    client.patch(f"/api/sessions/{s['id']}", json={"userIntent": "edited afterwards"})
    approve(client, s, first["id"])
    after = repo(client, s)
    assert after["commits"][-1]["assetId"] == first["assetId"]
    assert after["sessions"][0]["userIntent"] == first["userIntent"]


def test_second_approval_is_rejected(client, jobs, session):
    s = generate(client, jobs, session)
    attempt = s["attempts"][0]["id"]
    assert approve(client, s, attempt).status_code == 201
    before = repo(client, s)
    assert approve(client, s, attempt, branch="again").status_code == 409
    assert start(client, s).status_code == 409
    assert repo(client, s) == before


def test_failed_approval_changes_nothing(client, jobs, session):
    s = generate(client, jobs, session)
    before = repo(client, s)
    attempt = s["attempts"][0]["id"]
    assert approve(client, s, attempt, branch="main").status_code == 409
    assert approve(client, s, attempt, message=" ").status_code == 400
    assert repo(client, s) == before
    assert client.get(f"/api/sessions/{s['id']}").json() == s


def test_moved_branch_is_never_overwritten(client, jobs, demo, session):
    s = generate(client, jobs, session)
    project = s["projectId"]
    newer = upload(client, project, "form-study", tips(demo)["form-study"]).json()["commitId"]
    s = client.get(f"/api/sessions/{s['id']}").json()
    assert s["currentBranchProblem"] and s["base"]["id"] == tips(demo)["form-study"], "A stays fixed"
    attempt = s["attempts"][0]["id"]
    response = approve(client, s, attempt, branch=None)
    assert response.status_code == 409 and response.json()["code"] == "branch_moved"
    assert tips(repo(client, s))["form-study"] == newer
    assert approve(client, s, attempt).status_code == 201


def test_detached_head_can_only_merge_to_a_new_branch(client, jobs, demo):
    project = demo["project"]["id"]
    client.post(f"/api/projects/{project}/checkout", json={"commitId": demo["commits"][1]["id"]})
    s = client.post(
        f"/api/projects/{project}/sessions", json={"incomingCommitId": tips(demo)["main"]}
    ).json()
    s = client.post(f"/api/sessions/{s['id']}/attempts/import", files={"image": png()}).json()
    attempt = s["attempts"][0]["id"]
    assert approve(client, s, attempt, branch=None).status_code == 409
    assert approve(client, s, attempt).status_code == 201


def test_cannot_merge_head_with_itself(client, demo):
    response = client.post(
        f"/api/projects/{demo['project']['id']}/sessions",
        json={"incomingCommitId": demo["head"]["commitId"]},
    )
    assert response.status_code == 400


def test_only_one_generation_at_a_time(client, jobs, session):
    assert start(client, session).status_code == 202
    assert start(client, session).json()["code"] == "already_running"
    jobs.run()
    assert len(client.get(f"/api/sessions/{session['id']}").json()["attempts"]) == 1


def test_cancel_keeps_a_late_result_out_of_review(client, jobs, session):
    s = start(client, session).json()
    attempt = s["attempts"][0]["id"]
    s = client.post(f"/api/sessions/{s['id']}/attempts/{attempt}/cancel").json()
    assert s["status"] == "draft"
    jobs.run()
    s = client.get(f"/api/sessions/{s['id']}").json()
    assert s["status"] == "draft" and s["attempts"][0]["status"] == "cancelled"
    assert s["attempts"][0]["assetId"], "a result that may have cost money is still recorded"
    assert approve(client, s, attempt).status_code == 400


def test_other_pairs_fail_honestly_and_can_use_an_imported_image(client, jobs, demo, session):
    s = client.post(
        f"/api/projects/{demo['project']['id']}/sessions",
        json={"incomingCommitId": tips(demo)["main"]},
    ).json()
    client.patch(f"/api/sessions/{s['id']}", json={"userIntent": "x"})
    s = generate(client, jobs, s)
    assert s["status"] == "error" and s["attempts"][0]["status"] == "failed"
    assert "Mock mode has no images" in s["attempts"][0]["error"]
    assert s["attempts"][0]["assetId"] is None and s["attempts"][0]["evaluation"] is None

    s = client.post(f"/api/sessions/{s['id']}/attempts/import", files={"image": png("blue")}).json()
    imported = s["attempts"][1]
    assert imported["evaluation"] is None and not imported["isMock"]
    assert start(client, s, "regenerate", imported["id"]).status_code == 400
    assert approve(client, s, imported["id"]).status_code == 201


def test_regenerate_repeats_recorded_conditions(client, jobs, session):
    s = generate(client, jobs, session)
    s = generate(client, jobs, s, "revise", s["attempts"][0]["id"], feedback="더 선명하게")
    client.patch(f"/api/sessions/{s['id']}", json={"userIntent": "changed later"})
    s = generate(client, jobs, s, "regenerate", s["attempts"][1]["id"])
    second, third = s["attempts"][1:]
    for key in ("userIntent", "actualPrompt", "inputAssetIds", "usedFeedbackIds", "parentAttemptId"):
        assert third[key] == second[key], key
    assert third["repeatedAttemptId"] == second["id"]


@pytest.mark.parametrize("mode,extra", [("revise", {"feedback": " "}), ("regenerate", {"source": None})])
def test_incomplete_requests_create_no_attempt(client, jobs, session, mode, extra):
    s = generate(client, jobs, session)
    source = extra.pop("source", s["attempts"][0]["id"])
    assert start(client, s, mode, source, **extra).status_code == 400
    assert len(client.get(f"/api/sessions/{s['id']}").json()["attempts"]) == 1


def test_request_is_required(client, session):
    client.patch(f"/api/sessions/{session['id']}", json={"userIntent": "  "})
    assert start(client, session).json()["code"] == "intent_required"


def test_judgments_are_appended(client, jobs, session):
    s = generate(client, jobs, session)
    url = f"/api/sessions/{s['id']}/attempts/{s['attempts'][0]['id']}/judgments"
    client.post(url, json={"criterionId": "coherence", "judgment": "agree"})
    s = client.post(url, json={"criterionId": "coherence", "judgment": "disagree"}).json()
    assert [f["judgment"] for f in s["attempts"][0]["feedback"]] == ["agree", "disagree"]
    assert client.post(url, json={"criterionId": "nope", "judgment": "agree"}).status_code == 404


def test_draft_survives_restart_and_interrupted_work_is_not_rerun(settings, jobs, client, session):
    s = generate(client, jobs, session)
    client.patch(
        f"/api/sessions/{s['id']}/attempts/{s['attempts'][0]['id']}", json={"draftNote": "작성 중"}
    )
    start(client, s)
    jobs.jobs.clear()  # the app dies while the second attempt is running

    with TestClient(create_app(settings, executor=jobs)) as again:
        s = again.get(f"/api/sessions/{s['id']}").json()
        assert jobs.jobs == []
        assert s["userIntent"] == "A의 형태 + B의 재질"
        assert s["attempts"][0]["draftNote"] == "작성 중"
        assert s["status"] == "error" and s["attempts"][1]["status"] == "failed"
        s = generate(again, jobs, s, "regenerate", s["attempts"][1]["id"])
        assert s["status"] == "review"


def test_exports(client, jobs, session):
    s = generate(client, jobs, session)
    assert client.get(f"/api/sessions/{s['id']}/export").json() == s
    text = client.get(f"/api/sessions/{s['id']}/export?format=md").text
    assert "MOCK, not a real evaluation" in text and "A의 형태 + B의 재질" in text
    assert client.get(f"/api/projects/{s['projectId']}/export").json()["sessions"] == [s]


# --- replacing the engine and editing configuration -------------------------------


class FakeGenerator:
    def __init__(self, error=None):
        self.error, self.calls = error, []

    def generate(self, prompt, request, parameters):
        self.calls.append((prompt, [i.role for i in request.images], parameters))
        if self.error:
            raise self.error
        return GeneratedImage(png("purple"), model="fake-1", seed=7, cost=0.01)


class FakePlanner:
    def plan(self, request):
        return {"retain": ["silhouette"]}


class BrokenEvaluator:
    def evaluate(self, *_):
        raise RuntimeError("bad JSON from model")


@pytest.fixture
def config_dir(tmp_path):
    root = tmp_path / "config"
    for name in ("workflows", "prompts", "rubrics"):
        shutil.copytree(ROOT / name, root / name)
    return root


def custom_app(tmp_path, config_dir, jobs, workflow, generator):
    (config_dir / "workflows" / "test-v1.json").write_text(
        json.dumps({"version": "test-v1", "prompt": "passthrough-v0", **workflow}), encoding="utf-8"
    )
    settings = Settings(
        data_dir=tmp_path / "custom", config_dir=config_dir, workflow="test-v1",
        frontend_dir=tmp_path / "none",
    )
    engine = MergeEngine({"fake": generator}, {"fake": FakePlanner()}, {"broken": BrokenEvaluator()})
    return TestClient(create_app(settings, engine, jobs))


def first_session(client):
    project = client.get(f"/api/projects/{client.get('/api/projects').json()[0]['id']}").json()
    s = client.post(
        f"/api/projects/{project['project']['id']}/sessions",
        json={"incomingCommitId": tips(project)["main"]},
    ).json()
    return client.patch(f"/api/sessions/{s['id']}", json={"userIntent": "keep {{plan}} text"}).json()


def test_steps_can_be_replaced_by_configuration(tmp_path, config_dir, jobs):
    generator = FakeGenerator()
    workflow = {
        "planner": {"adapter": "fake"},
        "generator": {"adapter": "fake", "parameters": {"size": "1K"}},
        "evaluator": {"adapter": "broken"}, "rubric": "illustrative-v0",
    }
    (config_dir / "prompts/passthrough-v0/initial.md").write_text("{{intent}} | {{plan}}", "utf-8")
    with custom_app(tmp_path, config_dir, jobs, workflow, generator) as client:
        assert client.get("/api/status").json() == {"workflow": "test-v1", "mock": False}
        attempt = generate(client, jobs, first_session(client))["attempts"][0]
    prompt = 'keep {{plan}} text | {"retain": ["silhouette"]}'  # user text is not a template
    assert generator.calls == [(prompt, ["A", "B"], {"size": "1K"})]
    assert attempt["status"] == "succeeded", "a failed evaluation must not lose the image"
    assert "bad JSON" in attempt["error"] and attempt["evaluation"] is None
    assert (attempt["model"], attempt["seed"], attempt["cost"]) == ("fake-1", 7, 0.01)
    assert attempt["plan"] == {"retain": ["silhouette"]}
    assert attempt["config"]["prompts"]["initial"] == "{{intent}} | {{plan}}"


@pytest.mark.parametrize("error,shown", [
    (EngineError("Quota exceeded"), "Quota exceeded"),
    (RuntimeError("secret-key-123"), "See the server log"),
])
def test_generator_failures_are_recorded(tmp_path, config_dir, jobs, error, shown):
    workflow = {"generator": {"adapter": "fake"}}
    with custom_app(tmp_path, config_dir, jobs, workflow, FakeGenerator(error)) as client:
        s = generate(client, jobs, first_session(client))
    assert s["status"] == "error" and shown in s["attempts"][0]["error"]
    assert "secret" not in json.dumps(s)


@pytest.mark.parametrize("workflow", [
    {},
    {"generator": {"adapter": "missing"}},
    {"generator": {"adapter": "fake"}, "prompt": "missing"},
    {"generator": {"adapter": "fake"}, "evaluator": {"adapter": "broken"}},
])
def test_bad_configuration_is_reported_before_anything_runs(tmp_path, config_dir, jobs, workflow):
    with custom_app(tmp_path, config_dir, jobs, workflow, FakeGenerator()) as client:
        s = first_session(client)
        response = start(client, s)
        assert response.status_code == 500 and response.json()["code"] == "bad_config"
        assert client.get(f"/api/sessions/{s['id']}").json()["attempts"] == []
