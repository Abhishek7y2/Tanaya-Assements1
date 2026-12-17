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

test("standalone /login route renders the sign-in form", async ({ page }) => {
  await page.goto("/login");

  await expect(
    page.getByRole("heading", { name: "Welcome to WorkSphere" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Continue to Owner/ }).click();
  await expect(page.getByLabel("Work email address")).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
});

test("standalone /login route surfaces invalid credentials", async ({
  page,
}) => {
  await page.route("**/auth/login", async (route) => {
    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "INVALID_CREDENTIALS",
          message: "Email or password is incorrect.",
        },
      }),
    });
  });

  await page.goto("/login");
  await page.getByRole("button", { name: /Continue to Owner/ }).click();
  await page.getByLabel("Work email address").fill("person@example.com");
  await page.getByLabel("Password", { exact: true }).fill("wrong-password");
  await page.getByRole("button", { name: /Continue/ }).click();

  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
});
