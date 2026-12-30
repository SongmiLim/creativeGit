import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const image = (name: string) => join(import.meta.dirname, name.startsWith("c") ? "../server/mock-images" : "../samples/loop", `${name}.jpg`);
const REQUEST = "A의 실루엣은 유지하고 B의 색상과 재질을 적용해 줘.";

const card = (page: Page, name: RegExp) => page.getByLabel("Commit graph").getByRole("button", { name });
const inspector = (page: Page) => page.getByLabel("Commit inspector");
const review = (page: Page) => page.getByLabel("Review", { exact: true });
const attempts = (page: Page) => page.getByRole("group", { name: "Attempts" }).getByRole("button");

/** Gives this browser its own copy of a sample and opens it. Visitors get one by changing something. */
async function fork(page: Page, name: string) {
  await page.getByRole("button", { name: `Open ${name}` }).first().waitFor();
  const id = await page.evaluate(async (wanted) => {
    const call = async (call: string, args: object) =>
      (await fetch("/api/store", { method: "POST", headers: { "X-Creative-Git-Key": localStorage.getItem("creative-git-key")! }, body: JSON.stringify({ call, args }) })).json();
    const { projects } = await call("projects", {});
    return (await call("fork", { projectId: projects.find((p: any) => p.name === wanted && p.byOwner).id })).project.id;
  }, name);
  await page.goto(`/#/${id}`);
  await expect(page.getByRole("button", { name: "Import image" })).toBeVisible();
}

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto("/");
  await fork(page, "Loop Object Study");
  await expect(card(page, /violet lacquer/)).toBeVisible();
});
test.afterEach(() => expect(errors).toEqual([]));

async function openDemoMerge(page: Page) {
  await card(page, /violet lacquer/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Merge into HEAD" }).click();
  await page.getByLabel("Merge request").fill(REQUEST);
}

test("merge: generate, regenerate with feedback, review an older attempt, approve", async ({ page }) => {
  await openDemoMerge(page);
  await expect(page.getByRole("button", { name: /✧ Generate/ })).toBeEnabled();
  await expect(page.getByText("요청문은 결과에 반영되지 않습니다.")).toBeVisible();
  await page.getByRole("button", { name: /✧ Generate/ }).click();
  await expect(page.getByText("Generating attempt 1")).toBeVisible();
  await expect(page.getByRole("button", { name: /✧ Generate/ })).toBeDisabled();
  await expect(page.getByRole("img", { name: "Attempt 1" })).toBeVisible();
  await expect(page.getByText("Mock image")).toBeVisible();
  await expect(review(page).getByText(/AI가 판단한 것이 아닙니다/)).toBeVisible();

  await review(page).getByRole("combobox", { name: /Silhouette/ }).selectOption("agree");
  await expect(review(page).getByLabel("Feedback type")).toHaveCount(0);
  await review(page).getByLabel("Your feedback").fill("형태가 달라졌어. A의 비례를 유지해.");
  await expect(review(page)).toContainText("피드백은 이 시도에 저장됩니다");
  await review(page).getByRole("button", { name: "Regenerate" }).click();
  await expect(page.getByRole("img", { name: "Attempt 2" })).toBeVisible();
  await page.getByText("Attempt record").click();
  await expect(page.locator(".record")).toContainText("Attempt 1");
  await expect(page.locator(".record .pre")).toContainText("A의 비례를 유지해");

  await attempts(page).first().click();
  await expect(review(page).getByRole("combobox", { name: /Silhouette/ })).toHaveValue("agree");
  await expect(review(page)).toContainText("형태가 달라졌어");
  await attempts(page).nth(1).click();

  await review(page).getByRole("button", { name: "Approve attempt 2" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Commit message").fill("Asymmetric violet loop");
  await dialog.getByRole("button", { name: "Create merge commit" }).click();

  await expect(card(page, /Asymmetric violet loop, current HEAD/)).toBeVisible();
  await expect(inspector(page)).toContainText(await page.evaluate(() => localStorage.getItem("creative-git-name")!));
  await expect(inspector(page)).toContainText(/A · \w{7} Refine asymmetry/);
  await expect(inspector(page)).toContainText(/B · \w{7} Explore violet/);
  await expect(page.getByText("6 commits · 4 branches")).toBeVisible();
  await expect(page.locator(".card")).toHaveCount(6);

  await inspector(page).getByRole("button", { name: "View merge history" }).click();
  await expect(page.getByText("Read-only history")).toBeVisible();
  await expect(review(page).getByRole("button")).toHaveCount(0);
  await expect(attempts(page)).toHaveCount(2);
});

test("a draft survives refresh and leaving the screen", async ({ page }) => {
  await openDemoMerge(page);
  await page.reload(); // immediately, before the autosave delay
  await expect(page.getByLabel("Merge request")).toHaveValue(REQUEST);
  await page.getByRole("button", { name: /✧ Generate/ }).click();
  await expect(page.getByRole("img", { name: "Attempt 1" })).toBeVisible();
  await review(page).getByLabel("Your feedback").fill("아직 쓰는 중");
  await page.getByRole("button", { name: "← Repository" }).click();
  await page.getByLabel("Branches and sessions").getByRole("button", { name: /review/ }).click();
  await expect(review(page).getByLabel("Your feedback")).toHaveValue("아직 쓰는 중");
});

test("regenerate without feedback repeats the request, or uses an edited one", async ({ page }) => {
  await openDemoMerge(page);
  await page.getByRole("button", { name: /✧ Generate/ }).click();
  await expect(page.getByRole("img", { name: "Attempt 1" })).toBeVisible();
  await review(page).getByRole("button", { name: "Regenerate" }).click();
  await expect(page.getByRole("img", { name: "Attempt 2" })).toBeVisible();
  await page.getByText("Attempt record").click();
  await expect(page.locator(".record")).toContainText("RepeatsAttempt 1");
  await page.getByLabel("Merge request").fill("A의 형태에 B의 색만 입혀줘.");
  await expect(review(page)).toContainText("바꾼 요청문으로");
  await review(page).getByRole("button", { name: "Regenerate" }).click();
  await expect(page.getByRole("img", { name: "Attempt 3" })).toBeVisible();
  await expect(page.locator(".record")).toContainText("B의 색만 입혀줘");
});

test("cancel, then try again", async ({ page }) => {
  await openDemoMerge(page);
  await page.getByRole("button", { name: /✧ Generate/ }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("This attempt was stopped.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("img", { name: "Attempt 2" })).toBeVisible();
});

test("a pair without mock images fails openly, and an imported candidate can be merged", async ({ page }) => {
  await card(page, /polished metal/).click();
  await inspector(page).getByRole("button", { name: "Merge into HEAD" }).click();
  await page.getByLabel("Merge request").fill(REQUEST);
  await expect(page.getByText(/이 이미지 쌍에는 준비된 데모 이미지도 없습니다/)).toBeVisible();
  await page.getByRole("button", { name: /✧ Generate/ }).click();
  await expect(page.getByRole("alert")).toContainText("준비된 데모 이미지가 없습니다");
  await expect(page.getByRole("button", { name: "데모 이미지로 체험하기" })).toHaveCount(0);
  await page.locator("input[type=file]").setInputFiles(image("c3"));
  await expect(page.getByRole("img", { name: "Attempt 2" })).toBeVisible();
  await expect(review(page)).toContainText("Not evaluated");
  await expect(review(page).getByRole("button", { name: "Regenerate" })).toBeDisabled();

  await review(page).getByRole("button", { name: "Approve attempt 2" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Commit message").fill("Imported result");
  await dialog.getByRole("radio", { name: /Current branch \(form-study\)/ }).check();
  await dialog.getByRole("button", { name: "Create merge commit" }).click();
  await expect(card(page, /Imported result, current HEAD/)).toBeVisible();
  await expect(page.getByText("6 commits · 3 branches")).toBeVisible();
});

test("detached HEAD needs a branch for new images", async ({ page }) => {
  await card(page, /taller silhouette/).click();
  await expect(card(page, /asymmetry/)).toHaveAccessibleName(/current HEAD/); // selecting is not checkout
  await inspector(page).getByRole("button", { name: /detached HEAD/ }).click();
  await expect(card(page, /taller silhouette/)).toHaveAccessibleName(/current HEAD/);

  await page.getByRole("button", { name: "Import image" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("HEAD is detached");
  await dialog.getByLabel(/^Image/).setInputFiles(image("c1"));
  await dialog.getByLabel("Commit message").fill("From the middle");
  await dialog.getByLabel("New branch name").fill("main");
  await dialog.getByRole("button", { name: "Commit image" }).click();
  await expect(dialog.getByRole("alert")).toContainText("already exists");
  await dialog.getByLabel("New branch name").fill("side-path");
  await dialog.getByRole("button", { name: "Commit image" }).click();
  await expect(card(page, /From the middle, current HEAD/)).toBeVisible();
});

test("a new project starts empty", async ({ page }) => {
  await page.getByRole("combobox", { name: "Project" }).selectOption("new");
  await page.getByRole("dialog").getByLabel("Project name").fill("포스터 실험");
  await page.getByRole("dialog").getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("No commits yet")).toBeVisible();
  await page.getByLabel("Commit graph").getByRole("button", { name: "Import image" }).click();
  await page.getByRole("dialog").getByLabel(/^Image/).setInputFiles(image("a"));
  await page.getByRole("dialog").getByRole("button", { name: "Commit image" }).click();
  await expect(card(page, /a, current HEAD/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Project" })).toContainText("포스터 실험");
  await expect(card(page, /a, current HEAD/)).toBeVisible();
});

test("the context menu works from the keyboard", async ({ page }) => {
  await card(page, /violet lacquer/).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Merge into HEAD" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(card(page, /violet lacquer/)).toBeFocused();
});

test("a branch is archived without questions and restored", async ({ page }) => {
  const sidebar = page.getByLabel("Branches and sessions");
  await sidebar.getByRole("button", { name: /form-study/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /Archive branch/ })).toBeDisabled(); // HEAD
  await page.keyboard.press("Escape");

  await card(page, /violet lacquer/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive branch material-study" }).click();
  await expect(page.getByText("3 commits · 2 branches")).toBeVisible();
  await expect(card(page, /violet lacquer/)).toHaveCount(0);

  await page.reload();
  await sidebar.getByText("Archived (1)").click();
  await sidebar.getByRole("button", { name: "Restore material-study" }).click();
  await expect(page.getByText("5 commits · 3 branches")).toBeVisible();
  await expect(card(page, /violet lacquer/)).toBeVisible();
  await expect(sidebar.getByText(/Archived \(/)).toHaveCount(0);
});

test("an unrelated image starts something new and can be merged", async ({ page }) => {
  const importNew = async (name: string, message: string, branch: string) => {
    await page.getByRole("button", { name: "Import image" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/^Image/).setInputFiles(image(name));
    await dialog.getByLabel("Commit message").fill(message);
    await expect(dialog.getByRole("radio", { name: /Continue from the current version/ })).toBeChecked();
    await dialog.getByRole("radio", { name: /Start something new/ }).check();
    await dialog.getByLabel("New branch name").fill(branch);
    await dialog.getByRole("button", { name: "Commit image" }).click();
    await expect(card(page, new RegExp(`${message}, current HEAD`))).toBeVisible();
    await expect(inspector(page)).toContainText("starting image");
  };
  await importNew("c1", "Lamp", "lamp");
  await importNew("c2", "Mushroom", "mushroom");
  await expect(page.getByText("7 commits · 5 branches")).toBeVisible();
  await card(page, /Lamp/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Merge into HEAD" }).click();
  await expect(page.getByLabel("Merge request")).toBeVisible();
});

test("panels do not overflow sideways", async ({ page }) => {
  const overflowing = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".panel, .candidate, .inspector, .sidebar")]
        .filter((element) => element.scrollWidth > element.clientWidth)
        .map((element) => element.className),
    );
  for (const width of [1440, 1024, 700]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await overflowing(), `repository at ${width}px`).toEqual([]);
  }
  await openDemoMerge(page);
  await page.getByRole("button", { name: /✧ Generate/ }).click();
  await expect(page.getByRole("img", { name: "Attempt 1" })).toBeVisible();
  for (const width of [1440, 1024, 700]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await overflowing(), `merge at ${width}px`).toEqual([]);
  }
});

/** Pretends the server has AI credentials. The answer is a local file, so nothing is billed. */
async function fakeLiveServer(page: Page, merge: { status: number; body: object }) {
  await page.route("**/api/status", (route) =>
    route.fulfill({ json: { mock: { workflow: "mock-v0", inputMaxSide: 496, model: "mock" }, live: { workflow: "baseline-v0", inputMaxSide: 496, model: "@cf/x/fake-model" } } }),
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
      config: { workflow: { version: "baseline-v0", evaluator: null }, promptVersion: "baseline-v0", prompts: {}, rubric: null },
    },
  });
  await openDemoMerge(page);
  await expect(page.getByText(/Cloudflare Workers AI/)).toBeVisible();
  await page.getByRole("button", { name: /✧ Generate/ }).click();
  await expect(page.getByRole("img", { name: "Attempt 1" })).toBeVisible();
  await expect(page.getByText("Mock image")).toHaveCount(0);
  await expect(review(page)).toContainText("Not evaluated");
  await page.getByText("Attempt record").click();
  await expect(page.locator(".record")).toContainText("42");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.match(/\x89PNG/g)).toHaveLength(2);
  await expect(page.getByRole("group", { name: "Engine" })).toHaveCount(0);
  await expect(page.getByText("데모 모드")).toHaveCount(0);
});

test("generating waits until the server says whether AI is on, even if the first check fails", async ({ page }) => {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  let checks = 0;
  await page.route("**/api/status", async (route) => {
    if (++checks === 1) return route.fulfill({ status: 503, json: { code: "server", message: "Try later." } });
    await answered;
    return route.fulfill({ json: { mock: { workflow: "mock-v0", inputMaxSide: 496, model: "mock" }, live: { workflow: "baseline-v0", inputMaxSide: 496, model: "@cf/x/fake-model" } } });
  });
  await page.reload();
  await openDemoMerge(page);
  await expect(page.getByText(/AI를 쓸 수 있는지 확인하는 중/)).toBeVisible();
  await expect(page.getByRole("button", { name: /✧ Generate/ })).toBeDisabled();
  answer();
  await expect(page.getByRole("button", { name: /✧ Generate/ })).toBeEnabled({ timeout: 10_000 });
  await expect(page.getByText(/Cloudflare Workers AI/)).toBeVisible();
});

test("a failed AI call is explained, keeps the request, and shows demo images only when asked", async ({ page }) => {
  const sent = await fakeLiveServer(page, { status: 429, body: { code: "daily_limit", message: "오늘 쓸 수 있는 AI 생성 10회를 모두 썼습니다." } });
  await openDemoMerge(page);
  await page.getByRole("button", { name: /✧ Generate/ }).click();
  await expect(page.getByRole("alert")).toContainText("AI 생성 10회를 모두 썼습니다");
  await expect(page.getByLabel("Merge request")).toHaveValue(REQUEST);
  await expect(attempts(page)).toHaveCount(1); // no automatic switch
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('"mode":"live"');

  await page.unroute("**/api/merge"); // the real local server answers with a mock image
  await page.getByRole("button", { name: "데모 이미지로 체험하기" }).click();
  await expect(page.getByRole("img", { name: "Attempt 2" })).toBeVisible();
  await expect(page.getByText("Mock image")).toBeVisible();
  await expect(page.getByText(/Cloudflare Workers AI/)).toBeVisible(); // the next one is AI again
});

test("the project log downloads", async ({ page }) => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export project log" }).click()]);
  const log = JSON.parse(readFileSync(await download.path(), "utf8"));
  expect(log.commits).toHaveLength(5);
});

test("looking around someone else's project copies nothing", async ({ page, browser }) => {
  const url = page.url(); // this browser's own project
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(page.getByRole("region", { name: "Your projects" }).getByRole("article")).toHaveCount(1);
  await page.getByRole("button", { name: "Open 3D House" }).first().click();
  await expect(page.getByText("10 commits · 5 branches")).toBeVisible();
  const original = page.url();
  await page.getByLabel("Branches and sessions").getByRole("button", { name: "bed" }).click();
  await expect(inspector(page)).toContainText("Headboard and blue blanket");
  await expect(inspector(page)).toContainText("Owner");
  await inspector(page).getByRole("button", { name: "Create branch here" }).click();
  await page.keyboard.press("Escape");
  expect(page.url()).toBe(original);
  await expect(page.getByRole("button", { name: "Project actions" })).toHaveCount(0); // no rename or delete
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(page.getByRole("region", { name: "Your projects" }).getByRole("article")).toHaveCount(1);

  const other = await (await browser.newContext()).newPage();
  await other.goto(url);
  await expect(other.getByText("5 commits · 3 branches")).toBeVisible();
  await expect(other.getByText("원본은 바뀌지 않고")).toBeVisible();
  await other.context().close();
});

test("a visitor merges in the owner's project at once, in an own version", async ({ page }) => {
  await page.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("button", { name: "Open Robot Character" }).first().click();
  await expect(page.getByText(/9 commits/)).toBeVisible();
  const original = page.url();
  await page.getByLabel("Branches and sessions").getByRole("button", { name: "color" }).click();
  const chosen = await inspector(page).getByRole("heading").innerText();
  await inspector(page).getByRole("button", { name: "Merge into HEAD" }).click();
  await expect(page.getByRole("heading", { name: "Creative Merge" })).toBeVisible();
  await expect(page.getByLabel("Sources and request")).toContainText(chosen); // the same image, in the copy
  await expect(page.getByLabel("Merge request")).toBeEnabled();
  expect(page.url()).not.toContain(original.split("#/")[1]!);

  await page.goto(original);
  await expect(page.getByLabel("Branches and sessions")).toContainText("None"); // the original has no merge
  await page.getByRole("button", { name: "Continue my version" }).click();
  await expect(page.getByLabel("Branches and sessions").getByRole("button", { name: /draft/ })).toBeVisible();
});

test("an image added to the owner's project goes to an own version, also after a failed try", async ({ page }) => {
  await page.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("button", { name: "Open 3D House" }).first().click();
  await expect(page.getByText("10 commits · 5 branches")).toBeVisible();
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
  await page.getByRole("button", { name: "Import image" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('input[type="file"]').setInputFiles(image("a1"));
  await dialog.getByRole("button", { name: "Commit image" }).click();
  await expect(dialog.getByRole("alert")).toContainText("한 번 실패");
  await dialog.getByRole("button", { name: "Commit image" }).click();
  await expect(card(page, /a1, current HEAD/)).toBeVisible();
  await expect(page.getByText("11 commits · 5 branches")).toBeVisible();
  expect(forks).toBe(1);
  expect(page.url()).not.toBe(original);
  await page.goto(original);
  await expect(page.getByText("10 commits · 5 branches")).toBeVisible();
});

test("a project is renamed and deleted from its menu", async ({ page }) => {
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("dialog").getByLabel("Project name").fill("Renamed study");
  await page.getByRole("dialog").getByRole("button", { name: "Rename" }).click();
  await expect(page.getByRole("combobox", { name: "Project" }).locator("option:checked")).toHaveText("Renamed study");
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Delete project" }).click();
  await expect(page.getByRole("dialog")).toContainText("cannot be undone");
  await page.getByRole("dialog").getByRole("button", { name: "Delete project" }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Renamed study" })).toHaveCount(0);
});

test("a new visitor gets a random nickname, and a changed one signs the next commit", async ({ page }) => {
  await page.evaluate(() => localStorage.removeItem("creative-git-name"));
  await page.reload();
  const me = page.getByRole("button", { name: /Your nickname/ });
  const given = (await me.innerText()).replace("✎", "").trim();
  expect(given).toMatch(/^[가-힣]+ [가-힣]+$/);
  await page.reload();
  await expect(me).toContainText(given);
  await me.click();
  await page.getByLabel("Nickname", { exact: true }).fill("송이");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(me).toContainText("송이");
  await page.getByRole("button", { name: "Import image" }).click();
  await page.getByRole("dialog").locator('input[type="file"]').setInputFiles(image("a1"));
  await page.getByRole("dialog").getByRole("button", { name: "Commit image" }).click();
  await expect(page.getByRole("complementary").filter({ hasText: "Author" })).toContainText("송이");
});

test("the owner signs in with the key, and signing out brings the visitor back", async ({ browser, baseURL }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(baseURL!);
  await page.getByRole("button", { name: "Open 3D House" }).first().waitFor();
  const visitor = await page.evaluate(() => localStorage.getItem("creative-git-key"));
  await page.getByRole("button", { name: /Your nickname/ }).click();
  await page.getByRole("button", { name: "I own this site" }).click();
  await page.getByLabel("Owner key").fill("wrong");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("alert")).toContainText("소유자 키가 맞지 않습니다");
  expect(await page.evaluate(() => localStorage.getItem("creative-git-key"))).toBe(visitor);
  await page.getByLabel("Owner key").fill("e2e-owner-key-".padEnd(43, "0"));
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("region", { name: "Your projects" }).getByRole("button", { name: "Open 3D House" })).toBeVisible();
  await page.getByRole("button", { name: "Actions for 3D House" }).first().click();
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Your nickname/ }).click();
  await page.getByRole("button", { name: "Stop being the owner here" }).click();
  await expect(page.getByRole("status")).toContainText("visitor again");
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

  await page.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("button", { name: "Move work from this browser (1)" }).click();
  await expect(page.getByRole("dialog")).toContainText("누구나 볼 수 있게 됩니다");
  await page.getByRole("dialog").getByRole("button", { name: "I own this site" }).click();
  await page.getByLabel("Owner key").fill("e2e-owner-key-".padEnd(43, "0"));
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("dialog")).toContainText("누구나 볼 수 있게 됩니다");
  await expect(page.getByRole("dialog")).not.toContainText("방문자의 작업으로");
  await page.getByRole("dialog").getByRole("button", { name: "Move to the server" }).click();
  await expect(card(page, /First vase, current HEAD/)).toBeVisible();
  expect(page.url()).toContain(id);
  await page.getByRole("button", { name: "All projects" }).click();
  await expect(page.getByRole("button", { name: "Open Old vase" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Move work/ })).toHaveCount(0);
});
