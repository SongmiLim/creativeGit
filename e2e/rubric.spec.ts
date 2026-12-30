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
  await expect(page.getByLabel("지금 기준")).toContainText("통과 0 · 고쳐야 함 1");
  await expect(page.getByRole("heading", { name: "쌓인 피드백 1개" })).toBeVisible();
  await page.getByRole("button", { name: /기준 제안받기/ }).click();
  const proposal = page.getByRole("form", { name: "AI 제안" });
  await expect(proposal).toContainText("예시 제안");
  await expect(proposal).toContainText("“빛이 반대쪽에서 들어와.”");
  await expect(proposal.getByRole("button", { name: "결정 저장하기" })).toBeDisabled();
  await page.screenshot({ path: "test-results/rubric.png" });
  await proposal.getByLabel("제안 1 이름").fill("빛 방향");
  await proposal.getByRole("button", { name: "채택" }).click();
  await proposal.getByRole("button", { name: "결정 저장하기" }).click();
  await expect(page.getByLabel("지금 기준")).toContainText("빛 방향");
  await expect(page.locator(".merge-head")).toContainText("v2");
  await expect(page.getByText("AI 제안 1개 중 1개를 채택하고 0개를 거절했습니다")).toBeVisible();

  await page.getByRole("button", { name: "직접 고치기" }).click();
  await page.getByLabel("기준 7 이름").fill("빛과 그림자 방향");
  await page.getByLabel("바꾼 이유").fill("그림자도 포함");
  await page.getByRole("button", { name: "새 버전으로 저장하기" }).click();
  await expect(page.locator(".history")).toContainText("그림자도 포함");
  await page.reload();
  await expect(page.locator(".merge-head")).toContainText("v3");
  await page.getByRole("button", { name: /1번 결과 보기/ }).click();
  await expect(checklist.getByRole("group", { name: "빛과 그림자 방향" })).toBeVisible();
  await page.screenshot({ path: "test-results/checklist.png" });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goBack();
  await expect(page.locator(".rubric")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
