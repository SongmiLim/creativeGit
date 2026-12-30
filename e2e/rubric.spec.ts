import { expect, test } from "@playwright/test";

test("criteria: check a result, get a proposal from the feedback, decide, and see the new version", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto("/");
  await page.getByRole("button", { name: "Loop Object Study 열기" }).first().click();
  await page.getByLabel("버전 그래프").getByRole("button", { name: /violet lacquer/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 이미지와 합치기" }).click();
  await page.getByRole("textbox", { name: "요청문" }).fill("A의 형태에 B의 재질을 입혀 줘.");
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();

  const checklist = page.getByRole("group", { name: "내 평가 기준" });
  const shape = checklist.getByRole("group", { name: "형태 유지" });
  await shape.getByRole("button", { name: "고쳐야 함" }).click();
  await expect(shape.getByRole("button", { name: "고쳐야 함" })).toHaveAttribute("aria-pressed", "true");
  await expect(checklist).toContainText("꼭 지킬 기준(*) 1개가 고쳐야 함입니다");
  await page.getByRole("textbox", { name: "피드백" }).fill("빛이 반대쪽에서 들어와.");
  await page.getByRole("button", { name: "다시 만들기" }).click();
  await expect(page.getByRole("img", { name: "2번 결과" })).toBeVisible();

  await checklist.getByRole("button", { name: /기준 관리/ }).click();
  await expect(page.getByRole("heading", { name: "평가 기준", exact: true })).toBeVisible();
  await expect(page.getByLabel("지금 기준")).toContainText("1번 중 0번");
  await expect(page.getByRole("heading", { name: "쌓인 피드백 1개" })).toBeVisible();
  await expect(page.locator(".feedback-list")).toContainText(await page.evaluate(() => localStorage.getItem("creative-git-name")!));
  await page.getByRole("button", { name: /기준 제안받기/ }).click();
  const proposal = page.getByRole("form", { name: "AI 제안" });
  await expect(proposal).toContainText("예시 제안");
  await expect(proposal).toContainText("“빛이 반대쪽에서 들어와.”");
  await expect(proposal.getByRole("button", { name: "결정 저장하기" })).toBeDisabled();
  await page.screenshot({ path: "test-results/rubric.png" });
  await proposal.getByLabel("제안 1 이름").fill("빛 방향");
  await proposal.getByRole("button", { name: "채택" }).click();
  await expect(proposal.getByText("공통 추천")).toBeVisible();
  await expect(proposal.getByRole("checkbox")).toHaveCount(0); // only for the owner
  await proposal.getByRole("button", { name: "결정 저장하기" }).click();
  await expect(page.getByLabel("지금 기준")).toContainText("빛 방향");
  await expect(page.locator(".merge-head")).toContainText("v2");
  await expect(page.getByText("AI 제안 1개 중 1개를 채택하고 0개를 거절했습니다")).toBeVisible();

  const group = page.getByRole("group", { name: "문제별 묶음" });
  await expect(group).toContainText("기준 추가됨: 빛 방향");
  await group.getByText("예시 묶음").last().click();
  await expect(group).toContainText("빛이 반대쪽에서 들어와.");
  await page.screenshot({ path: "test-results/groups.png" });

  await page.getByRole("button", { name: "직접 고치기" }).click();
  await page.getByLabel("기준 7 이름").fill("빛과 그림자 방향");
  await page.getByLabel("바꾼 이유").fill("그림자도 포함");
  await page.getByRole("button", { name: "새 버전으로 저장하기" }).click();
  await expect(page.locator(".history")).toContainText("그림자도 포함");
  await page.reload();
  await expect(page.locator(".merge-head")).toContainText("v3");
  await page.getByText("예시 묶음").last().click();
  await page.getByRole("button", { name: /1번 결과 보기/ }).click();
  await expect(checklist.getByRole("group", { name: "빛과 그림자 방향" })).toBeVisible();
  await page.screenshot({ path: "test-results/checklist.png" });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goBack();
  await expect(page.locator(".rubric")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test("five new feedbacks bring a hint, which goes away after asking for proposals", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Loop Object Study 열기" }).first().waitFor();
  const id = await page.evaluate(async () => {
    const call = async (call: string, args: object) =>
      (await fetch("/api/store", { method: "POST", headers: { "X-Creative-Git-Key": localStorage.getItem("creative-git-key")! }, body: JSON.stringify({ call, args }) })).json();
    const newId = () => crypto.randomUUID().replaceAll("-", "");
    const { projects } = await call("projects", {});
    const copy = await call("fork", { projectId: projects.find((p: any) => p.name === "Loop Object Study" && p.byOwner).id });
    const projectId = copy.project.id;
    const other = copy.branches.find((b: any) => b.name === "material-study").commitId;
    const session = await call("startSession", { projectId, incomingCommitId: other });
    await call("updateSession", { sessionId: session.id, userIntent: "합쳐 줘" });
    const imported = await call("importCandidate", { sessionId: session.id, assetId: session.base.assetId });
    for (let i = 1; i <= 5; i++) {
      const attemptId = newId();
      await call("begin", { sessionId: session.id, attemptId, mode: "revise", sourceAttemptId: imported.attempts[0].id, feedback: `그림자가 어긋남 ${i}`, author: "수줍은 만두" });
      await call("cancelAttempt", { sessionId: session.id, attemptId });
    }
    return projectId;
  });
  await page.goto(`/#/${id}`);
  const entry = page.getByRole("button", { name: /평가 기준/ });
  await expect(entry).toContainText("새 피드백 5");
  await entry.click();
  await expect(page.getByText("기준을 제안받기 좋은 때입니다")).toBeVisible();
  await expect(page.locator(".feedback-list li")).toHaveCount(5);
  await page.getByRole("button", { name: /기준 제안받기/ }).click();
  await expect(page.getByRole("form", { name: "AI 제안" })).toBeVisible();
  await expect(page.getByText("기준을 제안받기 좋은 때입니다")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "문제별 묶음" })).toContainText("5건");
});

test("the owner puts an accepted criterion into the common ones, and a new project starts with it", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Robot Character 열기" }).first().waitFor();
  const id = await page.evaluate(async (key) => {
    localStorage.setItem("creative-git-key", key);
    const call = async (call: string, args: object) =>
      (await fetch("/api/store", { method: "POST", headers: { "X-Creative-Git-Key": key }, body: JSON.stringify({ call, args }) })).json();
    const { projects } = await call("projects", {});
    const project = await call("project", { projectId: projects.find((p: any) => p.name === "Robot Character" && p.byOwner).id });
    const projectId = project.project.id;
    const session = await call("startSession", { projectId, incomingCommitId: project.branches.find((b: any) => b.name === "head").commitId });
    await call("updateSession", { sessionId: session.id, userIntent: "합쳐 줘" });
    const imported = await call("importCandidate", { sessionId: session.id, assetId: session.base.assetId });
    const attemptId = crypto.randomUUID().replaceAll("-", "");
    await call("begin", { sessionId: session.id, attemptId, mode: "revise", sourceAttemptId: imported.attempts[0].id, feedback: "없던 그림자가 생겼어", author: "Owner" });
    await call("cancelAttempt", { sessionId: session.id, attemptId });
    return projectId;
  }, "e2e-owner-key-".padEnd(43, "0"));
  await page.goto(`/#/${id}/rubric`);
  await page.reload();
  await page.getByRole("button", { name: /기준 제안받기/ }).click();
  const proposal = page.getByRole("form", { name: "AI 제안" });
  await proposal.getByRole("button", { name: "채택" }).click();
  await proposal.getByRole("checkbox", { name: /공통 기준에도 추가/ }).check();
  await page.screenshot({ path: "test-results/common.png" });
  await proposal.getByRole("button", { name: "결정 저장하기" }).click();
  await expect(page.getByRole("status")).toContainText("공통 기준에도 추가해");
  await page.getByText(/^공통 기준 7개/).click();
  await expect(page.locator(".common")).toContainText("빛 방향 유지");
  await expect(page.getByRole("button", { name: "공통 기준 고치기" })).toBeVisible();
  await page.screenshot({ path: "test-results/common-list.png" });
  const labels = await page.evaluate(async () => {
    const call = async (call: string, args: object) =>
      (await fetch("/api/store", { method: "POST", headers: { "X-Creative-Git-Key": localStorage.getItem("creative-git-key")! }, body: JSON.stringify({ call, args }) })).json();
    const made = await call("createProject", { name: "Fresh" });
    const { versions } = await call("rubric", { projectId: made.project.id });
    await call("deleteProject", { projectId: made.project.id });
    return versions.at(-1).criteria.map((c: any) => c.label);
  });
  expect(labels).toContain("빛 방향 유지");
});
