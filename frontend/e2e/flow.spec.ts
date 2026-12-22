import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";

const image = (name: string) => join(import.meta.dirname, "../../backend/creative_git/demo_assets", `${name}.jpg`);
const REQUEST = "A의 실루엣은 유지하고 B의 색상과 재질을 적용해 줘.";

const card = (page: Page, name: RegExp) => page.getByLabel("Commit graph").getByRole("button", { name });
const inspector = (page: Page) => page.getByLabel("Commit inspector");
const review = (page: Page) => page.getByLabel("Review", { exact: true });
const attempts = (page: Page) => page.getByRole("group", { name: "Attempts" }).getByRole("button");

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.request.post("/api/demo/reset");
  await page.goto("/");
  await expect(page.getByRole("combobox", { name: "Project" })).toBeVisible();
  // The demo may not be first in the list, so open it by name.
  await page.getByRole("combobox", { name: "Project" }).selectOption({ label: "Loop Object Study" });
  await expect(card(page, /violet lacquer/)).toBeVisible();
});
test.afterEach(() => expect(errors).toEqual([]));

async function openDemoMerge(page: Page) {
  await card(page, /violet lacquer/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Merge into HEAD" }).click();
  await page.getByLabel("Merge request").fill(REQUEST);
}

test("merge: generate, revise, review an older attempt, approve", async ({ page }) => {
  await openDemoMerge(page);
  await expect(page.getByRole("button", { name: "Generate" })).toBeEnabled();
  await page.getByRole("button", { name: "Generate" }).click();
  await expect(page.getByText("Generating attempt 1")).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate" })).toBeDisabled();
  await expect(page.getByRole("img", { name: "Attempt 1" })).toBeVisible();
  await expect(page.getByText("Mock image")).toBeVisible();
  await expect(review(page).getByText(/not an AI review/)).toBeVisible();

  await review(page).getByRole("combobox", { name: /Silhouette/ }).selectOption("agree");
  await expect(review(page).getByRole("button", { name: "Revise" })).toBeDisabled();
  await review(page).getByLabel("Your feedback").fill("형태가 달라졌어. A의 비례를 유지해.");
  await review(page).getByRole("button", { name: "Revise" }).click();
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
  await page.getByRole("button", { name: "Generate" }).click();
  await expect(page.getByRole("img", { name: "Attempt 1" })).toBeVisible();
  await review(page).getByLabel("Your feedback").fill("아직 쓰는 중");
  await page.getByRole("button", { name: "← Repository" }).click();
  await page.getByLabel("Branches and sessions").getByRole("button", { name: /review/ }).click();
  await expect(review(page).getByLabel("Your feedback")).toHaveValue("아직 쓰는 중");
});

test("cancel, then try again", async ({ page }) => {
  await openDemoMerge(page);
  await page.getByRole("button", { name: "Generate" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("This attempt was stopped.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("img", { name: "Attempt 2" })).toBeVisible();
});

test("a pair without mock images fails openly, and an imported candidate can be merged", async ({ page }) => {
  await card(page, /polished metal/).click();
  await inspector(page).getByRole("button", { name: "Merge into HEAD" }).click();
  await page.getByLabel("Merge request").fill(REQUEST);
  await page.getByRole("button", { name: "Generate" }).click();
  await expect(page.getByRole("alert")).toContainText("Mock mode has no images for this pair");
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
  await page.getByRole("button", { name: "Generate" }).click();
  await expect(page.getByRole("img", { name: "Attempt 1" })).toBeVisible();
  for (const width of [1440, 1024, 700]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await overflowing(), `merge at ${width}px`).toEqual([]);
  }
});
