import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

// Both tests change the common criteria everyone shares, so one runs after the other.
test.describe.configure({ mode: "default" });

const OWNER_KEY = "e2e-owner-key-".padEnd(43, "0");

/** The owner, with one merge in the owner's own Robot project and the given feedback about it. */
async function ownerWith(page: Page, feedback: string[]) {
  await page.goto("/");
  await page.getByRole("button", { name: "Robot Character 열기" }).first().waitFor();
  return page.evaluate(async ([key, texts]) => {
    localStorage.setItem("creative-git-key", key);
    const call = async (call: string, args: object) =>
      (await fetch("/api/store", { method: "POST", headers: { "X-Creative-Git-Key": key }, body: JSON.stringify({ call, args }) })).json();
    const { projects } = await call("projects", {});
    const project = await call("project", { projectId: projects.find((p: any) => p.name === "Robot Character" && p.byOwner).id });
    const projectId = project.project.id;
    const session = await call("startSession", { projectId, incomingCommitId: project.branches.find((b: any) => b.name === "head").commitId });
    await call("updateSession", { sessionId: session.id, userIntent: "합쳐 줘" });
    const imported = await call("importCandidate", { sessionId: session.id, assetId: session.base.assetId });
    for (const text of texts) {
      const attemptId = crypto.randomUUID().replaceAll("-", "");
      await call("begin", { sessionId: session.id, attemptId, mode: "revise", sourceAttemptId: imported.attempts[0].id, feedback: text, author: "수줍은 만두" });
      await call("cancelAttempt", { sessionId: session.id, attemptId });
    }
    return { projectId, sessionId: session.id as string };
  }, [OWNER_KEY, feedback] as const);
}

test("the owner sees everyone's feedback, gets a proposal, and what is accepted applies to all", async ({ page, browser }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto("/");
  await visitor.getByRole("button", { name: "Loop Sculpture 열기" }).first().click();
  await visitor.evaluate(() => fetch("/api/store", { method: "POST", headers: { "X-Creative-Git-Key": localStorage.getItem("creative-git-key")! }, body: JSON.stringify({ call: "addPersonal", args: { text: "그림자는 연하게", author: "말랑한 수달" } }) }));

  const { projectId, sessionId } = await ownerWith(page, ["어긋남 1", "어긋남 2", "어긋남 3", "어긋남 4", "빛이 반대쪽에서 들어와."]);
  await page.goto(`/#/${projectId}`);
  await page.reload();
  await page.getByRole("heading", { name: "버전 그래프" }).waitFor();
  await page.screenshot({ path: "test-results/graph-owner.png" });
  await page.getByRole("button", { name: "관리", exact: true }).click();
  const entry = page.getByRole("button", { name: /^열기/ });
  await expect(entry).toContainText(/새 피드백 \d+/);
  await page.screenshot({ path: "test-results/records-owner.png" });
  await entry.click();
  await expect(page.getByRole("heading", { name: "공통 기준 관리" })).toBeVisible();
  await expect(page.getByLabel("지금 기준")).toContainText("14개");
  await expect(page.locator(".feedback-list")).toContainText("그림자는 연하게");
  await expect(page.locator(".feedback-list")).toContainText("앞으로도 반영");
  await expect(page.getByText("기준을 제안받기 좋은 때입니다")).toBeVisible();
  await page.getByRole("button", { name: /기준 제안받기/ }).click();
  const proposal = page.getByRole("form", { name: "AI 제안" });
  await expect(proposal).toContainText("예시 제안");
  await expect(proposal.getByRole("button", { name: "결정 저장하기" })).toBeDisabled();
  await expect(page.getByText("기준을 제안받기 좋은 때입니다")).toHaveCount(0);
  await proposal.getByLabel("제안 1 이름").fill("빛이 오는 방향");
  await proposal.getByRole("button", { name: "채택" }).click();
  await page.screenshot({ path: "test-results/rubric.png" });
  await proposal.getByRole("button", { name: "결정 저장하기" }).click();
  await expect(page.locator(".merge-head")).toContainText("v2");
  await expect(page.getByLabel("지금 기준")).toContainText("빛이 오는 방향");
  await expect(page.getByText("AI 제안 1개 중 1개를 채택하고 0개를 거절했습니다")).toBeVisible();
  const group = page.getByRole("group", { name: "문제별 묶음" });
  await expect(group).toContainText("기준 추가됨: 빛이 오는 방향");
  await expect(group).toContainText(/\d+명 · \d+번/);

  await page.getByRole("button", { name: "직접 고치기" }).click();
  await page.getByLabel("기준 15 이름").fill("빛과 그림자 방향");
  await page.getByLabel("바꾼 이유").fill("그림자도 포함");
  await page.getByRole("button", { name: "새 버전으로 저장하기" }).click();
  await expect(page.locator(".history")).toContainText("그림자도 포함");
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });

  // The visitor's next image uses it, without doing anything.
  const { common, personal, isOwner } = await visitor.evaluate(async () => (await fetch("/api/store", { method: "POST", headers: { "X-Creative-Git-Key": localStorage.getItem("creative-git-key")! }, body: JSON.stringify({ call: "criteria", args: {} }) })).json());
  expect([common.length, common.at(-1).label, personal.length, isOwner]).toEqual([15, "빛과 그림자 방향", 1, false]);
  await visitor.context().close();

  await page.goto(`/#/${projectId}/${sessionId}`);
  await page.getByRole("group", { name: "시도 목록" }).getByRole("button").first().click();
  await page.getByText(/기준 체크 \d/).click();
  const shape = page.getByRole("group", { name: "기준 체크" }).getByRole("group", { name: "원래 모양과 재질 그대로" });
  await shape.getByRole("button", { name: "고쳐야 함" }).click();
  await expect(shape.getByRole("button", { name: "고쳐야 함" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "공통 기준 관리 →" }).click();
  await expect(page.getByLabel("지금 기준")).toContainText("1번 중 0번");
  expect(errors).toEqual([]);
});

test("anyone downloads each record in three formats and can use the criteria page", async ({ page, browser }) => {
  const { projectId, sessionId } = await ownerWith(page, ["=1+1 색이 달라"]);
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`/#/${projectId}/${sessionId}`);
  const open = visitor.getByRole("button", { name: "관리", exact: true });
  await open.hover();
  await expect(visitor.getByRole("tooltip")).toContainText("내려받기");
  await open.click();
  const dialog = visitor.getByRole("dialog", { name: "관리" });
  await expect(dialog.getByRole("group")).toHaveCount(5);
  await visitor.screenshot({ path: "test-results/records.png" });
  const save = async (record: string, format: string) => {
    const [file] = await Promise.all([visitor.waitForEvent("download"), dialog.getByRole("group", { name: record }).getByRole("button", { name: format }).click()]);
    return [file.suggestedFilename().split(".").pop(), await readFile(await file.path(), "utf8")] as const;
  };
  for (const [record, text] of [["이 합치기 기록", "합쳐 줘"], ["이 프로젝트 기록", "색이 달라"], ["모두의 피드백", "색이 달라"], ["공통 기준", "원래 모양과 재질 그대로"]] as const) {
    for (const [format, extension] of [["엑셀", "csv"], ["JSON", "json"], ["Markdown", "md"]] as const) {
      const [got, content] = await save(record, format);
      expect(got).toBe(extension);
      expect(content, `${record} ${format}`).toContain(text);
      if (extension === "json") JSON.parse(content);
    }
  }
  expect((await save("모두의 피드백", "엑셀"))[1]).toContain("'=1+1 색이 달라"); // never runs as a formula
  await dialog.getByRole("button", { name: /^열기/ }).click();
  await expect(visitor.getByRole("heading", { name: "공통 기준 관리" })).toBeVisible();
  await expect(visitor.getByLabel("피드백과 제안")).toContainText("색이 달라");
  await expect(visitor.getByRole("main")).not.toContainText("그림자는 연하게"); // someone's personal criterion
  await visitor.screenshot({ path: "test-results/rubric-visitor.png" });
  // A visitor can use all of it: ask, reject, edit and go back.
  await visitor.getByRole("button", { name: /기준 제안받기/ }).click();
  const proposal = visitor.getByRole("form", { name: "AI 제안" });
  await proposal.getByRole("button", { name: "거절" }).click();
  await proposal.getByRole("button", { name: "결정 저장하기" }).click();
  await expect(proposal).toHaveCount(0);
  await visitor.getByRole("button", { name: "직접 고치기" }).click();
  await visitor.getByLabel("기준 1 이름").fill("망가진 기준");
  await visitor.getByRole("button", { name: "새 버전으로 저장하기" }).click();
  await expect(visitor.getByLabel("지금 기준")).toContainText("망가진 기준");
  await visitor.getByRole("button", { name: "v1으로 되돌리기" }).click();
  await expect(visitor.getByLabel("지금 기준")).not.toContainText("망가진 기준");
  await visitor.goto(`/#/${projectId}/${sessionId}`);
  await visitor.setViewportSize({ width: 390, height: 800 });
  expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await visitor.screenshot({ path: "test-results/phone.png" });
  await open.click();
  await visitor.screenshot({ path: "test-results/records-phone.png" });
  await visitor.context().close();
});
