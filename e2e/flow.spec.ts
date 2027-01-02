import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const image = (name: string) => join(import.meta.dirname, name.startsWith("c") ? "../server/mock-images" : "../samples/loop", `${name}.jpg`);
const REQUEST = "A의 실루엣은 유지하고 B의 색상과 재질을 적용해 줘.";

const card = (page: Page, name: RegExp) => page.getByLabel("버전 그래프").getByRole("button", { name });
const inspector = (page: Page) => page.getByLabel("선택한 이미지");
const review = (page: Page) => page.getByLabel("검토", { exact: true });
const attempts = (page: Page) => page.getByRole("group", { name: "시도 목록" }).getByRole("button");

/** Gives this browser its own copy of a sample and opens it. Visitors get one by changing something. */
async function fork(page: Page, name: string) {
  await page.getByRole("button", { name: `${name} 열기` }).first().waitFor();
  const id = await page.evaluate(async (wanted) => {
    const call = async (call: string, args: object) =>
      (await fetch("/api/store", { method: "POST", headers: { "X-Creative-Git-Key": localStorage.getItem("creative-git-key")! }, body: JSON.stringify({ call, args }) })).json();
    const { projects } = await call("projects", {});
    return (await call("fork", { projectId: projects.find((p: any) => p.name === wanted && p.byOwner).id })).project.id;
  }, name);
  await page.goto(`/#/${id}`);
  await expect(page.getByRole("button", { name: "이미지 추가하기" })).toBeVisible();
}

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto("/");
  await fork(page, "Loop Sculpture");
  await expect(card(page, /violet lacquer/)).toBeVisible();
});
test.afterEach(() => expect(errors).toEqual([]));

async function openDemoMerge(page: Page) {
  await card(page, /violet lacquer/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 이미지와 합치기" }).click();
  await page.getByRole("textbox", { name: "요청문" }).fill(REQUEST);
}

test("merge: generate, regenerate with feedback, review an older attempt, approve", async ({ page }) => {
  await openDemoMerge(page);
  await expect(page.getByRole("button", { name: /^✧/ })).toBeEnabled();
  await expect(page.getByText("요청문은 결과에 반영되지 않습니다.")).toBeVisible();
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByText("1번 결과를 만드는 중")).toBeVisible();
  await expect(page.getByRole("button", { name: /^✧/ })).toBeDisabled();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();
  await expect(page.getByText("예시 이미지")).toBeVisible();
  await expect(review(page).getByText(/AI가 판단한 것이 아닙니다/)).toBeVisible();

  await review(page).getByRole("combobox", { name: /Silhouette/ }).selectOption("agree");
  await expect(review(page).getByLabel("피드백 종류")).toHaveCount(0);
  await review(page).getByRole("textbox", { name: "피드백" }).fill("형태가 달라졌어. A의 비례를 유지해.");
  await expect(review(page)).toContainText("피드백은 이 시도에 저장됩니다");
  await review(page).getByRole("button", { name: "다시 만들기" }).click();
  await expect(page.getByRole("img", { name: "2번 결과" })).toBeVisible();
  await page.getByText("자세한 기록").click();
  await expect(page.locator(".candidate .record")).toContainText("그대로 합치기");
  await expect(page.locator(".record .pre")).toContainText("A의 비례를 유지해");

  await attempts(page).first().click();
  await expect(review(page).getByRole("combobox", { name: /Silhouette/ })).toHaveValue("agree");
  await expect(review(page)).toContainText("형태가 달라졌어");
  await attempts(page).nth(1).click();

  await review(page).getByRole("button", { name: "2번 결과로 결정하기" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("설명").fill("Asymmetric violet loop");
  await dialog.getByRole("button", { name: "합친 버전 저장하기" }).click();

  await expect(card(page, /Asymmetric violet loop, 현재 버전/)).toBeVisible();
  await expect(inspector(page)).toContainText(await page.evaluate(() => localStorage.getItem("creative-git-name")!));
  await expect(inspector(page)).toContainText(/A · \w{7} Refine asymmetry/);
  await expect(inspector(page)).toContainText(/B · \w{7} Explore violet/);
  await expect(page.getByText("버전 6개 · 브랜치 4개")).toBeVisible();
  await expect(page.locator(".card")).toHaveCount(6);

  await inspector(page).getByRole("button", { name: "합친 과정 보기" }).click();
  await expect(page.getByText("지난 기록")).toBeVisible();
  await expect(review(page).getByRole("button")).toHaveCount(0);
  await expect(attempts(page)).toHaveCount(2);
});

test("the merge screen shows only the request first, without scrolling", async ({ page }) => {
  await openDemoMerge(page);
  const make = page.getByRole("button", { name: /^✧/ });
  const request = page.getByRole("textbox", { name: "요청문" });
  await expect(review(page)).toHaveCount(0);
  await request.fill("");
  await expect(make).toBeDisabled();
  for (const [width, height] of [[1440, 800], [1366, 650]] as const) {
    await page.setViewportSize({ width, height });
    await expect(make, `${width}x${height}`).toBeInViewport({ ratio: 1 });
    await expect(request).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.screenshot({ path: "test-results/setup.png" });
  await page.getByRole("button", { name: "어우러지게 섞기" }).click();
  await page.getByRole("button", { name: "B의 색과 재질을 입혀 줘" }).click();
  await expect(request).toHaveValue("B의 색과 재질을 입혀 줘");
  await expect(page.getByRole("group", { name: "요청문 예시" })).toHaveCount(0); // never replaces written text
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 800 });
  await make.click();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();
  for (const button of [make, review(page).getByRole("button", { name: "1번 결과로 결정하기" }), review(page).getByRole("button", { name: "다시 만들기" })])
    await expect(button).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("내 작업으로 저장했습니다")).toHaveCount(0);
  await page.screenshot({ path: "test-results/reviewing.png" });
});

test("a draft survives refresh and leaving the screen", async ({ page }) => {
  await openDemoMerge(page);
  await page.reload(); // immediately, before the autosave delay
  await expect(page.getByRole("textbox", { name: "요청문" })).toHaveValue(REQUEST);
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();
  await review(page).getByRole("textbox", { name: "피드백" }).fill("아직 쓰는 중");
  await page.getByRole("button", { name: "← 버전 그래프" }).click();
  await page.getByLabel("브랜치와 병합").getByRole("button", { name: /확인할 차례/ }).click();
  await expect(review(page).getByRole("textbox", { name: "피드백" })).toHaveValue("아직 쓰는 중");
});

test("regenerate without feedback repeats the request, or uses an edited one", async ({ page }) => {
  await openDemoMerge(page);
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();
  await review(page).getByRole("button", { name: "다시 만들기" }).click();
  await expect(page.getByRole("img", { name: "2번 결과" })).toBeVisible();
  await page.getByText("자세한 기록").click();
  await expect(page.locator(".candidate .record")).toContainText("1번과 같은 조건");
  await page.getByRole("textbox", { name: "요청문" }).fill("A의 형태에 B의 색만 입혀줘.");
  await expect(review(page)).toContainText("바꾼 요청으로");
  await review(page).getByRole("button", { name: "다시 만들기" }).click();
  await expect(page.getByRole("img", { name: "3번 결과" })).toBeVisible();
  await expect(page.locator(".candidate .record")).toContainText("B의 색만 입혀줘");
});

test("choose the base, collect feedback, and continue from a result only when asked", async ({ page }) => {
  const sent = await fakeLiveServer(page, {
    status: 200,
    body: {
      image: readFileSync(image("c2")).toString("base64"), model: "@cf/x/fake-model", isMock: false, seed: 1, cost: null, parameters: {}, plan: null, prompt: "p",
      config: { workflow: { version: "baseline-v1", evaluator: null }, promptVersion: "baseline-v1", prompts: {}, rubric: null },
    },
  });
  const said = () => JSON.parse(Buffer.from(sent.at(-1)!.match(/\{"mode".*\}/)![0], "latin1").toString("utf8"));
  const roles = () => said().images.map((i: { role: string }) => i.role).join();
  await openDemoMerge(page);
  const ways = page.getByRole("group", { name: "합치는 방법" });
  const keep = ways.getByRole("button", { name: "그대로 합치기" });
  const blend = ways.getByRole("button", { name: "어우러지게 섞기" });
  await expect(keep).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();
  expect([said().base, roles()]).toEqual(["A", "A,B"]);

  await review(page).getByRole("textbox", { name: "피드백" }).fill("그림자가 생겼어");
  await review(page).getByRole("button", { name: "다시 만들기" }).click();
  await expect(page.getByRole("img", { name: "2번 결과" })).toBeVisible();
  await review(page).getByRole("textbox", { name: "피드백" }).fill("색이 달라");
  await expect(review(page)).toContainText("지금까지의 피드백 1개도 함께 반영");
  await page.screenshot({ path: "test-results/base.png", fullPage: true });
  await review(page).getByRole("button", { name: "다시 만들기" }).click();
  await expect(page.getByRole("img", { name: "3번 결과" })).toBeVisible();
  expect([said().feedback, roles()]).toEqual([["그림자가 생겼어", "색이 달라"], "A,B"]);

  await review(page).getByRole("textbox", { name: "피드백" }).fill("더 밝게");
  await review(page).getByRole("checkbox", { name: "이 결과에서 이어서 고치기" }).check();
  await review(page).getByRole("button", { name: "다시 만들기" }).click();
  await expect(page.getByRole("img", { name: "4번 결과" })).toBeVisible();
  expect([said().feedback, roles()]).toEqual([["더 밝게"], "A,B,candidate"]);

  // Asked once per feedback; what is kept travels with the next image, and can be switched off.
  const question = page.getByRole("group", { name: "앞으로도 반영할까요?" });
  await expect(question.getByRole("textbox")).toHaveValue("더 밝게");
  await question.getByRole("textbox").fill("전체를 조금 밝게");
  await page.screenshot({ path: "test-results/keep.png" });
  await question.getByRole("button", { name: "내 기준에 추가" }).click();
  await expect(question).toHaveCount(0);
  const picker = page.locator(".picker");
  await expect(picker).toContainText("9개");
  await picker.locator("summary").click();
  await expect(picker.getByRole("button", { name: "오려 붙인 티 없음" }), "a question for blending").toHaveCount(0);
  await picker.getByRole("button", { name: /원래 모양과 재질 그대로/ }).click();
  await expect(picker.locator("summary")).toContainText("8개");
  await page.screenshot({ path: "test-results/picker.png" });
  await page.getByRole("button", { name: "피드백 없이 새로 만들기" }).click();
  await expect(page.getByRole("img", { name: "5번 결과" })).toBeVisible();
  expect(said().criteria).toHaveLength(8);
  expect(said().criteria).toContain("No broken, distorted, duplicated or blurry parts, and no added text.");
  expect(said().criteria.join()).not.toContain("shape, pattern and material");
  expect(said().criteria.at(-1)).toBe("전체를 조금 밝게");
  await page.getByText("자세한 기록").click();
  await expect(page.locator(".candidate .record")).toContainText("전체를 조금 밝게");
  await picker.getByRole("button", { name: "전체를 조금 밝게 지우기" }).click();
  await expect(picker.locator("summary")).toContainText("7개");

  await blend.click();
  await page.getByRole("button", { name: "피드백 없이 새로 만들기" }).click();
  await expect(page.getByRole("img", { name: "6번 결과" })).toBeVisible();
  expect([said().base, roles()]).toEqual(["mix", "A,B"]);
  await page.reload();
  await expect(blend).toHaveAttribute("aria-pressed", "true");
});

test("cancel, then try again", async ({ page }) => {
  await openDemoMerge(page);
  await page.getByRole("button", { name: /^✧/ }).click();
  await page.getByRole("button", { name: "취소" }).click();
  await expect(page.getByText("중간에 멈춘 시도입니다.")).toBeVisible();
  await page.getByRole("button", { name: "다시 시도" }).click();
  await expect(page.getByRole("img", { name: "2번 결과" })).toBeVisible();
});

test("a pair without mock images fails openly, and an imported candidate can be merged", async ({ page }) => {
  await card(page, /polished metal/).click();
  await inspector(page).getByRole("button", { name: "이 이미지와 합치기" }).click();
  await page.getByRole("textbox", { name: "요청문" }).fill(REQUEST);
  await expect(page.getByText(/이 이미지 쌍에는 준비된 데모 이미지도 없습니다/)).toBeVisible();
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("alert")).toContainText("준비된 데모 이미지가 없습니다");
  await expect(page.getByRole("button", { name: "데모 이미지로 체험하기" })).toHaveCount(0);
  await page.locator("input[type=file]").setInputFiles(image("c3"));
  await expect(page.getByRole("img", { name: "2번 결과" })).toBeVisible();
  await expect(review(page)).toContainText("AI 평가가 없습니다");
  await expect(review(page).getByRole("button", { name: "다시 만들기" })).toBeDisabled();

  await review(page).getByRole("button", { name: "2번 결과로 결정하기" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("설명").fill("Imported result");
  await dialog.getByRole("radio", { name: /현재 브랜치 \(form-study\)/ }).check();
  await dialog.getByRole("button", { name: "합친 버전 저장하기" }).click();
  await expect(card(page, /Imported result, 현재 버전/)).toBeVisible();
  await expect(page.getByText("버전 6개 · 브랜치 3개")).toBeVisible();
});

test("detached HEAD needs a branch for new images", async ({ page }) => {
  await card(page, /taller silhouette/).click();
  await expect(card(page, /asymmetry/)).toHaveAccessibleName(/현재 버전/); // selecting is not checkout
  await inspector(page).getByRole("button", { name: /여기서 이어서 작업하기/ }).click();
  await expect(card(page, /taller silhouette/)).toHaveAccessibleName(/현재 버전/);

  await page.getByRole("button", { name: "이미지 추가하기" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("브랜치가 이어지지 않은");
  await dialog.getByLabel(/^이미지 \(/).setInputFiles(image("c1"));
  await dialog.getByLabel("설명").fill("From the middle");
  await dialog.getByLabel("새 브랜치 이름").fill("main");
  await dialog.getByRole("button", { name: "추가하기" }).click();
  await expect(dialog.getByRole("alert")).toContainText("이미 있습니다");
  await dialog.getByLabel("새 브랜치 이름").fill("side-path");
  await dialog.getByRole("button", { name: "추가하기" }).click();
  await expect(card(page, /From the middle, 현재 버전/)).toBeVisible();
});

test("a new project starts empty", async ({ page }) => {
  await page.getByRole("combobox", { name: "프로젝트" }).selectOption("new");
  await page.getByRole("dialog").getByLabel("프로젝트 이름").fill("포스터 실험");
  await page.getByRole("dialog").getByRole("button", { name: "만들기" }).click();
  await expect(page.getByText("아직 이미지가 없습니다")).toBeVisible();
  await page.getByLabel("버전 그래프").getByRole("button", { name: "이미지 추가하기" }).click();
  await page.getByRole("dialog").getByLabel(/^이미지 \(/).setInputFiles(image("a"));
  await page.getByRole("dialog").getByRole("button", { name: "추가하기" }).click();
  await expect(card(page, /a, 현재 버전/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "프로젝트" })).toContainText("포스터 실험");
  await expect(card(page, /a, 현재 버전/)).toBeVisible();
});

test("the context menu works from the keyboard", async ({ page }) => {
  await card(page, /violet lacquer/).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "이 이미지와 합치기" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(card(page, /violet lacquer/)).toBeFocused();
});

test("a branch is archived without questions and restored", async ({ page }) => {
  const sidebar = page.getByLabel("브랜치와 병합");
  await sidebar.getByRole("button", { name: /form-study/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /브랜치 보관하기/ })).toBeDisabled(); // HEAD
  await page.keyboard.press("Escape");

  await card(page, /violet lacquer/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "material-study 브랜치 보관하기" }).click();
  await expect(page.getByText("버전 3개 · 브랜치 2개")).toBeVisible();
  await expect(card(page, /violet lacquer/)).toHaveCount(0);

  await page.reload();
  await sidebar.getByText("보관함 (1)").click();
  await sidebar.getByRole("button", { name: "material-study 되살리기" }).click();
  await expect(page.getByText("버전 5개 · 브랜치 3개")).toBeVisible();
  await expect(card(page, /violet lacquer/)).toBeVisible();
  await expect(sidebar.getByText(/보관함 \(/)).toHaveCount(0);
});

test("an unrelated image starts something new and can be merged", async ({ page }) => {
  const importNew = async (name: string, message: string, branch: string) => {
    await page.getByRole("button", { name: "이미지 추가하기" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/^이미지 \(/).setInputFiles(image(name));
    await dialog.getByLabel("설명").fill(message);
    await expect(dialog.getByRole("radio", { name: /현재 버전에서 이어가기/ })).toBeChecked();
    await dialog.getByRole("radio", { name: /새로 시작하기/ }).check();
    await dialog.getByLabel("새 브랜치 이름").fill(branch);
    await dialog.getByRole("button", { name: "추가하기" }).click();
    await expect(card(page, new RegExp(`${message}, 현재 버전`))).toBeVisible();
    await expect(inspector(page)).toContainText("시작 이미지");
  };
  await importNew("c1", "Lamp", "lamp");
  await importNew("c2", "Mushroom", "mushroom");
  await expect(page.getByText("버전 7개 · 브랜치 5개")).toBeVisible();
  await card(page, /Lamp/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 이미지와 합치기" }).click();
  await expect(page.getByRole("textbox", { name: "요청문" })).toBeVisible();
});

test("details open only for a chosen image, and close again", async ({ page }) => {
  await expect(inspector(page)).toHaveCount(0);
  await page.setViewportSize({ width: 820, height: 700 });
  await page.reload();
  await expect(card(page, /현재 버전/)).toBeInViewport({ ratio: 0.9 }); // the graph opens at the current version
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.screenshot({ path: "test-results/closed.png" });
  await card(page, /violet lacquer/).click();
  await expect(inspector(page)).toContainText("Explore violet lacquer");
  await inspector(page).getByRole("button", { name: "상세 정보 닫기" }).click();
  await expect(inspector(page)).toHaveCount(0);
  await card(page, /violet lacquer/).click();
  await page.locator(".stage").click({ position: { x: 5, y: 5 } }); // empty place
  await expect(inspector(page)).toHaveCount(0);
  await expect(card(page, /violet lacquer/)).toHaveAttribute("aria-pressed", "false");
});

test("panels are resized by dragging, within limits, and stay that way", async ({ page }) => {
  const drag = async (name: string, by: number) => {
    const line = (await page.getByRole("separator", { name }).boundingBox())!;
    const [x, y] = [line.x + line.width / 2, line.y + 200];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y, { steps: 4 });
    await page.mouse.up();
  };
  const width = async (selector: string) => Math.round((await page.locator(selector).first().boundingBox())!.width);
  await page.setViewportSize({ width: 1440, height: 900 });
  await card(page, /violet lacquer/).click();
  await drag("브랜치 목록 너비", 80);
  await drag("상세 정보 너비", -100); // to the left makes the right panel wider
  expect([await width(".sidebar"), await width(".inspector")]).toEqual([300, 410]);
  await page.screenshot({ path: "test-results/resized.png" });
  await drag("상세 정보 너비", -2000);
  expect(await width(".inspector")).toBe(1440 * 0.4);
  expect(await width(".canvas"), "the graph always keeps room").toBeGreaterThan(400);
  await page.reload();
  await expect(card(page, /violet lacquer/)).toBeVisible();
  expect(await width(".sidebar")).toBe(300);
  const line = page.getByRole("separator", { name: "브랜치 목록 너비" });
  await line.press("ArrowLeft");
  expect(await width(".sidebar")).toBe(280);
  await expect(line).toHaveAttribute("aria-valuenow", "280");
  await line.dblclick();
  expect(await width(".sidebar")).toBe(220);

  await openDemoMerge(page);
  await expect(page.getByRole("separator")).toHaveCount(0); // one column until there is a result
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("separator")).toHaveCount(2);
  const before = await width(".panel");
  await drag("요청 칸 너비", 60);
  expect(await width(".panel")).toBe(before + 60);
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.getByRole("separator")).toHaveCount(0); // stacked, nothing to resize
});

test("panels do not overflow sideways", async ({ page }) => {
  const overflowing = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".panel, .candidate, .inspector, .sidebar")]
        .filter((element) => element.scrollWidth > element.clientWidth)
        .map((element) => element.className),
    );
  await card(page, /violet lacquer/).click();
  await expect(inspector(page)).toBeVisible();
  for (const width of [1440, 1024, 700]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await overflowing(), `repository at ${width}px`).toEqual([]);
  }
  await openDemoMerge(page);
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();
  for (const width of [1440, 1024, 700]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await overflowing(), `merge at ${width}px`).toEqual([]);
  }
});

/** Pretends the server has AI credentials. The answer is a local file, so nothing is billed. */
async function fakeLiveServer(page: Page, merge: { status: number; body: object }) {
  await page.route("**/api/status", (route) =>
    route.fulfill({ json: { mock: { workflow: "mock-v0", inputMaxSide: 496, model: "mock" }, live: { workflow: "baseline-v1", inputMaxSide: 496, model: "@cf/x/fake-model" } } }),
  );
  const sent: string[] = [];
  await page.route("**/api/merge", (route) => {
    sent.push(route.request().postDataBuffer()!.toString("latin1"));
    return route.fulfill({ status: merge.status, json: merge.body });
  });
  await page.reload();
  return sent;
}

test("AI mode sends shrunk images, says where they go, and shows the result without a mock label", async ({ page }) => {
  const sent = await fakeLiveServer(page, {
    status: 200,
    body: {
      image: readFileSync(image("c2")).toString("base64"), model: "@cf/x/fake-model", isMock: false, seed: 42, cost: null,
      parameters: {}, plan: null, prompt: "the prompt",
      config: { workflow: { version: "baseline-v1", evaluator: null }, promptVersion: "baseline-v1", prompts: {}, rubric: null },
    },
  });
  await openDemoMerge(page);
  await expect(page.getByText(/Cloudflare Workers AI/)).toBeVisible();
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();
  await expect(page.getByText("예시 이미지")).toHaveCount(0);
  await expect(review(page)).toContainText("AI 평가가 없습니다");
  await page.getByText("자세한 기록").click();
  await expect(page.locator(".candidate .record")).toContainText("42");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.match(/\x89PNG/g)).toHaveLength(2);
  await expect(page.getByRole("group", { name: "Engine" })).toHaveCount(0);
  await expect(page.getByText("데모 모드")).toHaveCount(0);
});

test("the AI checks first: a weak image is made again before it is shown, and the check can be switched off", async ({ page }) => {
  const questions = [{ id: "request_met", label: "요청과 피드백 반영", definition: "보이는가?", requirement: "hard" }, { id: "feature_added", label: "요청한 특징 반영", definition: "보이는가?", requirement: "hard" }];
  const loop = { maxRetries: 2, passPercent: 80 };
  await page.route("**/api/status", (route) =>
    route.fulfill({ json: { mock: { workflow: "mock-v0", inputMaxSide: 496, model: "mock" }, live: { workflow: "baseline-v3", inputMaxSide: 496, model: "@cf/x/fake-model", loop } } }));
  const sent: string[] = [];
  let release = () => {};
  const second = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/merge", async (route) => {
    sent.push(route.request().postDataBuffer()!.toString("utf8"));
    if (sent.length === 2) await second;
    return route.fulfill({ json: {
      image: readFileSync(image(sent.length === 1 ? "c1" : "c3")).toString("base64"), model: "@cf/x/fake-model", isMock: false, seed: 1, cost: null, parameters: {}, plan: null, prompt: "the prompt",
      config: { workflow: { version: "baseline-v3", evaluator: { adapter: "cloudflare" }, loop }, promptVersion: "baseline-v2", prompts: {}, rubric: { version: "always-v0", criteria: [questions[0]] } },
    } });
  });
  let checks = 0;
  await page.route("**/api/evaluate", (route) => {
    const score = checks++ ? 2 : 0;
    const rows = questions.map(({ id }) => ({
      criterionId: id, verdict: score ? "pass" : "needs_revision", score, evidence: score ? "보랏빛 광택이 보입니다." : "광택이 보이지 않습니다.", ...(!score && { suggestedChange: `Add the violet gloss (${id}).` }) }));
    return route.fulfill({ json: { rubricVersion: "always-v0", evaluatorModel: "@cf/x/judge", isMock: false, criteria: questions, rows, judges: [
      { name: "물건", model: "@cf/x/judge", rows }, { name: "전체", model: "@cf/x/judge", rows: rows.map((row) => ({ ...row, verdict: "pass", score: 2 })) }, { name: "배경과 빛", model: "@cf/x/judge", rows: [], error: "확인하는 AI가 혼잡합니다." }] } });
  });
  await page.reload();
  await openDemoMerge(page);
  await expect(page.getByRole("checkbox", { name: /AI가 먼저 확인하고/ })).toBeChecked();
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByText("부족한 점을 고쳐 다시 만드는 중")).toBeVisible();
  await expect(page.getByText("1번은 0점이라 되돌렸습니다.")).toBeVisible();
  await expect(attempts(page).first()).toBeDisabled();
  await expect(attempts(page).locator("img")).toHaveCount(0);
  release();
  await expect(page.getByRole("img", { name: "2번 결과" })).toBeVisible();
  await expect(page.getByText("AI 점수 100")).toBeVisible();
  await expect(page.getByText(/2장을 확인했습니다\(1번 0점, 2번 100점\)/)).toBeVisible();
  expect(sent[0]).not.toContain("violet gloss");
  expect(sent[1]).toContain("Add the violet gloss (feature_added).");
  await expect(review(page).getByText(/채점자 AI 2명이 서로의 답을 모른 채/)).toBeVisible();
  await expect(review(page).getByText(/채점자 ‘배경과 빛’은\(는\) 이번에 답하지 못했습니다/)).toBeVisible();
  await review(page).getByText(/통과했거나 해당 없는 기준 2개/).click();
  await expect(review(page).getByText("물건 2 · 전체 2").first()).toBeVisible();
  await expect(review(page)).toContainText("보랏빛 광택이 보입니다.");

  await attempts(page).first().click();
  await expect(page.getByRole("img", { name: "1번 결과" })).toBeVisible();
  await expect(review(page)).toContainText("광택이 보이지 않습니다.");
  await review(page).getByRole("combobox", { name: "내 판단: 요청한 특징 반영" }).selectOption("disagree");

  await page.getByRole("checkbox", { name: /AI가 먼저 확인하고/ }).uncheck();
  await page.getByRole("button", { name: "피드백 없이 새로 만들기" }).click();
  await expect(page.getByRole("img", { name: "3번 결과" })).toBeVisible();
  expect(checks).toBe(2);
  await expect(review(page)).toContainText("AI 평가가 없습니다");
});

test("while an image is checked, each judge's score shows as soon as it is in", async ({ page }) => {
  const questions = [{ id: "request_met", label: "요청과 피드백 반영", definition: "보이는가?", requirement: "hard" }];
  const loop = { maxRetries: 0, passPercent: 95 };
  const judges = [{ name: "물건", focus: "a" }, { name: "전체", focus: "b" }];
  await page.route("**/api/status", (route) =>
    route.fulfill({ json: { mock: { workflow: "mock-v0", inputMaxSide: 496, model: "mock" }, live: { workflow: "baseline-v3", inputMaxSide: 496, model: "@cf/x/fake-model", loop } } }));
  await page.route("**/api/merge", (route) => route.fulfill({ json: {
    image: readFileSync(image("c1")).toString("base64"), model: "@cf/x/fake-model", isMock: false, seed: 1, cost: null, parameters: {}, plan: null, prompt: "the prompt",
    config: { workflow: { version: "baseline-v3", evaluator: { adapter: "cloudflare", judges }, loop }, promptVersion: "baseline-v2", prompts: {}, rubric: { version: "always-v0", criteria: questions } },
  } }));
  // Playwright can only answer in one piece, so the page's own fetch is replaced by one that answers in lines.
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (input, init) => String(input) !== "/api/evaluate" ? real(input, init) : Promise.resolve(new Response(new ReadableStream({
      start: (c) => void ((window as any).line = (value: unknown) => value ? c.enqueue(new TextEncoder().encode(JSON.stringify(value) + "\n")) : c.close()),
    }), { headers: { "Content-Type": "application/x-ndjson" } }));
  });
  const line = (value: unknown) => page.evaluate((v) => (window as any).line(v), value);
  await page.reload();
  await openDemoMerge(page);
  await page.getByRole("button", { name: /^✧/ }).click();
  const list = page.getByRole("list", { name: "채점자별 점수" });
  await expect(list.getByText("채점 중…")).toHaveCount(2);
  await line({ judge: { name: "전체", percent: 50, worst: "각도가 다릅니다." } });
  await expect(list.getByRole("listitem").nth(1)).toContainText("50점");
  await expect(list).toContainText("각도가 다릅니다.");
  await expect(list.getByText("채점 중…")).toHaveCount(1);
  await line({ judge: { name: "물건", percent: 100 } });
  await expect(list).toContainText("100점");
  const rows = [{ criterionId: "request_met", verdict: "needs_revision", score: 1, evidence: "각도가 다릅니다." }];
  await line({ result: { rubricVersion: "always-v0", evaluatorModel: "@cf/x/judge", isMock: false, criteria: questions, rows, judges: [{ name: "물건", model: "m", rows: [{ ...rows[0], verdict: "pass", score: 2 }] }, { name: "전체", model: "m", rows }] } });
  await line(null);
  await expect(page.getByText("AI 점수 50")).toBeVisible();
});

test("generating waits until the server says whether AI is on, even if the first check fails", async ({ page }) => {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  let checks = 0;
  await page.route("**/api/status", async (route) => {
    if (++checks === 1) return route.fulfill({ status: 503, json: { code: "server", message: "Try later." } });
    await answered;
    return route.fulfill({ json: { mock: { workflow: "mock-v0", inputMaxSide: 496, model: "mock" }, live: { workflow: "baseline-v1", inputMaxSide: 496, model: "@cf/x/fake-model" } } });
  });
  await page.reload();
  await openDemoMerge(page);
  await expect(page.getByText(/AI를 쓸 수 있는지 확인하는 중/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^✧/ })).toBeDisabled();
  answer();
  await expect(page.getByRole("button", { name: /^✧/ })).toBeEnabled({ timeout: 10_000 });
  await expect(page.getByText(/Cloudflare Workers AI/)).toBeVisible();
});

test("a failed AI call is explained, keeps the request, and shows demo images only when asked", async ({ page }) => {
  const sent = await fakeLiveServer(page, { status: 429, body: { code: "daily_limit", message: "오늘 쓸 수 있는 AI 생성 10회를 모두 썼습니다." } });
  await openDemoMerge(page);
  await page.getByRole("button", { name: /^✧/ }).click();
  await expect(page.getByRole("alert")).toContainText("AI 생성 10회를 모두 썼습니다");
  await expect(page.getByRole("textbox", { name: "요청문" })).toHaveValue(REQUEST);
  await expect(attempts(page)).toHaveCount(1); // no automatic switch
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('"mode":"live"');

  await page.unroute("**/api/merge"); // the real local server answers with a mock image
  await page.getByRole("button", { name: "데모 이미지로 체험하기" }).click();
  await expect(page.getByRole("img", { name: "2번 결과" })).toBeVisible();
  await expect(page.getByText("예시 이미지")).toBeVisible();
  await expect(page.getByText(/Cloudflare Workers AI/)).toBeVisible(); // the next one is AI again
});

test("looking around someone else's project copies nothing", async ({ page, browser }) => {
  const url = page.url(); // this browser's own project
  await page.getByRole("button", { name: "모든 프로젝트" }).click();
  await expect(page.getByRole("region", { name: "내 프로젝트" }).getByRole("article")).toHaveCount(1);
  await page.getByRole("button", { name: "3D House 열기" }).first().click();
  await expect(page.getByText("버전 10개 · 브랜치 5개")).toBeVisible();
  const original = page.url();
  await page.getByLabel("브랜치와 병합").getByRole("button", { name: "bed" }).click();
  await expect(inspector(page)).toContainText("Headboard and blue blanket");
  await expect(inspector(page)).toContainText("주인");
  await inspector(page).getByRole("button", { name: "다른 방향으로 시도하기" }).click();
  await page.keyboard.press("Escape");
  expect(page.url()).toBe(original);
  await expect(page.getByRole("button", { name: "프로젝트 메뉴" })).toHaveCount(0); // no rename or delete
  await page.getByRole("button", { name: "모든 프로젝트" }).click();
  await expect(page.getByRole("region", { name: "내 프로젝트" }).getByRole("article")).toHaveCount(1);

  const other = await (await browser.newContext()).newPage();
  await other.goto(url);
  await expect(other.getByText("버전 5개 · 브랜치 3개")).toBeVisible();
  await expect(other.getByText("원본은 바뀌지 않고")).toBeVisible();
  await other.context().close();
});

test("a visitor merges in the owner's project at once, in an own version", async ({ page }) => {
  await page.getByRole("button", { name: "모든 프로젝트" }).click();
  await page.getByRole("button", { name: "Robot Character 열기" }).first().click();
  await expect(page.getByText(/버전 9개/)).toBeVisible();
  const original = page.url();
  await page.getByLabel("브랜치와 병합").getByRole("button", { name: "color" }).click();
  const chosen = await inspector(page).getByRole("heading").innerText();
  await inspector(page).getByRole("button", { name: "이 이미지와 합치기" }).click();
  await expect(page.getByRole("heading", { name: "이미지 합치기" })).toBeVisible();
  await expect(page.getByLabel("합칠 이미지와 요청문")).toContainText(chosen); // the same image, in the copy
  await expect(page.getByRole("textbox", { name: "요청문" })).toBeEnabled();
  expect(page.url()).not.toContain(original.split("#/")[1]!);

  await page.goto(original);
  await expect(page.getByLabel("브랜치와 병합")).toContainText("없음"); // the original has no merge
  await page.getByRole("button", { name: "내 작업 이어서 하기" }).click();
  await expect(page.getByLabel("브랜치와 병합").getByRole("button", { name: /작성 중/ })).toBeVisible();
});

test("an image added to the owner's project goes to an own version, also after a failed try", async ({ page }) => {
  await page.getByRole("button", { name: "모든 프로젝트" }).click();
  await page.getByRole("button", { name: "3D House 열기" }).first().click();
  await expect(page.getByText("버전 10개 · 브랜치 5개")).toBeVisible();
  const original = page.url();
  let forks = 0;
  await page.route("**/api/store", async (route) => {
    const { call } = route.request().postDataJSON();
    if (call === "fork") forks++;
    if (call === "commitImage" && forks === 1 && !failed) {
      failed = true;
      return route.fulfill({ status: 500, json: { code: "server_error", message: "한 번 실패" } });
    }
    return route.continue();
  });
  let failed = false;
  await page.getByRole("button", { name: "이미지 추가하기" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('input[type="file"]').setInputFiles(image("a1"));
  await dialog.getByRole("button", { name: "추가하기" }).click();
  await expect(dialog.getByRole("alert")).toContainText("한 번 실패");
  await dialog.getByRole("button", { name: "추가하기" }).click();
  await expect(card(page, /a1, 현재 버전/)).toBeVisible();
  await expect(page.getByText("버전 11개 · 브랜치 5개")).toBeVisible();
  expect(forks).toBe(1);
  expect(page.url()).not.toBe(original);
  await page.goto(original);
  await expect(page.getByText("버전 10개 · 브랜치 5개")).toBeVisible();
});

test("a project is renamed and deleted from its menu", async ({ page }) => {
  await page.getByRole("button", { name: "프로젝트 메뉴" }).click();
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).click();
  await page.getByRole("dialog").getByLabel("프로젝트 이름").fill("Renamed study");
  await page.getByRole("dialog").getByRole("button", { name: "바꾸기" }).click();
  await expect(page.getByRole("combobox", { name: "프로젝트" }).locator("option:checked")).toHaveText("Renamed study");
  await page.getByRole("button", { name: "프로젝트 메뉴" }).click();
  await page.getByRole("menuitem", { name: "프로젝트 지우기" }).click();
  await expect(page.getByRole("dialog")).toContainText("되돌릴 수 없습니다");
  await page.getByRole("dialog").getByRole("button", { name: "지우기" }).click();
  await expect(page.getByRole("button", { name: "이 예시로 해 보기" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Renamed study 열기" })).toHaveCount(0);
});

test("a new visitor gets a random nickname, and a changed one signs the next commit", async ({ page }) => {
  await page.evaluate(() => localStorage.removeItem("creative-git-name"));
  await page.reload();
  const me = page.getByRole("button", { name: /내 닉네임/ });
  const given = (await me.innerText()).replace("✎", "").trim();
  expect(given).toMatch(/^[가-힣]+ [가-힣]+$/);
  await page.reload();
  await expect(me).toContainText(given);
  await me.click();
  await page.getByLabel("닉네임", { exact: true }).fill("송이");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(me).toContainText("송이");
  await page.getByRole("button", { name: "이미지 추가하기" }).click();
  await page.getByRole("dialog").locator('input[type="file"]').setInputFiles(image("a1"));
  await page.getByRole("dialog").getByRole("button", { name: "추가하기" }).click();
  await expect(page.getByRole("complementary").filter({ hasText: "만든 사람" })).toContainText("송이");
});

test("the owner signs in with the key, and signing out brings the visitor back", async ({ browser, baseURL }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(baseURL!);
  await page.getByRole("button", { name: "3D House 열기" }).first().waitFor();
  const visitor = await page.evaluate(() => localStorage.getItem("creative-git-key"));
  await page.getByRole("button", { name: /내 닉네임/ }).click();
  await page.getByRole("button", { name: "사이트 주인이에요" }).click();
  await page.getByLabel("소유자 키").fill("wrong");
  await page.getByRole("button", { name: "확인" }).click();
  await expect(page.getByRole("alert")).toContainText("소유자 키가 맞지 않습니다");
  expect(await page.evaluate(() => localStorage.getItem("creative-git-key"))).toBe(visitor);
  await page.getByLabel("소유자 키").fill("e2e-owner-key-".padEnd(43, "0"));
  await page.getByRole("button", { name: "확인" }).click();
  await expect(page.getByRole("region", { name: "내 프로젝트" }).getByRole("button", { name: "3D House 열기" })).toBeVisible();
  await page.getByRole("button", { name: "3D House 메뉴" }).first().click();
  await expect(page.getByRole("menuitem", { name: "이름 바꾸기" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /내 닉네임/ }).click();
  await page.getByRole("button", { name: "이 브라우저에서 주인 해제" }).click();
  await expect(page.getByRole("status")).toContainText("방문자로 씁니다");
  expect(await page.evaluate(() => localStorage.getItem("creative-git-key"))).toBe(visitor);
  await page.context().close();
});

test("work of the browser-only version is offered and moved", async ({ page }) => {
  const id = "ab".repeat(16);
  await page.evaluate(async ([projectId, data]) => {
    const blob = await (await fetch(data!)).blob();
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("creative-git", 1);
      open.onupgradeneeded = () => {
        for (const name of ["projects", "assets"]) open.result.createObjectStore(name, { keyPath: "id" });
        for (const name of ["commits", "sessions"]) open.result.createObjectStore(name, { keyPath: "id" }).createIndex("project", "projectId");
        open.result.createObjectStore("branches", { keyPath: ["projectId", "key"] }).createIndex("project", "projectId");
        open.result.createObjectStore("attempts", { keyPath: "id" }).createIndex("session", "sessionId");
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const createdAt = "2026-12-28T00:00:00.000Z";
    const tx = db.transaction(["projects", "assets", "commits", "branches"], "readwrite");
    tx.objectStore("projects").add({ id: projectId, name: "Old vase", isDemo: false, archived: false, headBranch: "main", headCommit: null, createdAt });
    tx.objectStore("assets").add({ id: hash, mime: "image/jpeg", width: 1, height: 1, bytes: blob.size, blob, thumb: blob, createdAt });
    tx.objectStore("commits").add({ id: "cd".repeat(16), projectId, seq: 1, assetId: hash, parents: [], message: "First vase", createdAt, mergeSessionId: null, acceptedAttemptId: null });
    tx.objectStore("branches").add({ projectId, key: "main", name: "main", commitId: "cd".repeat(16), createdAt });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, [id, `data:image/jpeg;base64,${readFileSync(image("a1")).toString("base64")}`]);

  await page.getByRole("button", { name: "모든 프로젝트" }).click();
  await page.getByRole("button", { name: "예전 작업 옮기기 (1)" }).click();
  await expect(page.getByRole("dialog")).toContainText("누구나 볼 수 있게 됩니다");
  await page.getByRole("dialog").getByRole("button", { name: "사이트 주인이에요" }).click();
  await page.getByLabel("소유자 키").fill("e2e-owner-key-".padEnd(43, "0"));
  await page.getByRole("button", { name: "확인" }).click();
  await expect(page.getByRole("dialog")).toContainText("누구나 볼 수 있게 됩니다");
  await expect(page.getByRole("dialog")).not.toContainText("방문자의 작업으로");
  await page.getByRole("dialog").getByRole("button", { name: "서버로 옮기기" }).click();
  await expect(card(page, /First vase, 현재 버전/)).toBeVisible();
  expect(page.url()).toContain(id);
  await page.getByRole("button", { name: "모든 프로젝트" }).click();
  await expect(page.getByRole("button", { name: "Old vase 열기" })).toBeVisible();
  await expect(page.getByRole("button", { name: /예전 작업 옮기기/ })).toHaveCount(0);
});
