import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/auth/refresh", async (route) => {
    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "INVALID_SESSION", message: "No active session." },
      }),
    });
  });
});

test("platform route denies sessions without PLATFORM_ADMIN", async ({
  page,
}) => {
  await page.goto("/platform");

  await expect(page.getByText(/PLATFORM_ADMIN/)).toBeVisible();
});

test("workspace deep link requires sign-in", async ({ page }) => {
  await page.goto("/?view=settings");

  await expect(
    page.getByRole("heading", { name: "Welcome to WorkSphere" }),
  ).toBeVisible();
});
