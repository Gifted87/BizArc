// @ts-ignore - Playwright types are resolved when @playwright/test is installed in CI/e2e runner
import { test, expect, type Page } from "@playwright/test";

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:5173";

/**
 * Helper to authenticate via email/password form (using Demo Credentials)
 * with graceful fallback to Offline Demo Mode if no live DB backend is active.
 */
async function authenticateForSmoke(page: Page) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: /Sign in to BizArc/i })
  ).toBeVisible();

  const emailInput = page.locator('input[type="email"]');
  const passwordInput = page.locator('input[type="password"]');
  await expect(emailInput).toBeVisible();
  await expect(passwordInput).toBeVisible();

  // Populate demo credentials and verify form binding
  await page.getByRole("button", { name: /Fill Demo Credentials/i }).click();
  await expect(emailInput).toHaveValue("amara@halcyon.ai");
  await expect(passwordInput).not.toHaveValue("");

  // Attempt credential sign-in; fall back to Offline Demo Mode if backend is unavailable
  await page.getByRole("button", { name: /^Sign In$/i }).click();
  const navigated = await page
    .waitForURL((url: URL) => !url.pathname.endsWith("/login"), { timeout: 3500 })
    .then(() => true)
    .catch(() => false);

  if (!navigated) {
    await page.getByRole("button", { name: /Explore Offline Demo Mode/i }).click();
    await page.waitForURL((url: URL) => !url.pathname.endsWith("/login"), {
      timeout: 5000,
    });
  }
}

test.describe("BizArc Treasury E2E Smoke Suite", () => {
  test("login flow, Overview load, and Light/Dark theme toggle", async ({ page }: { page: Page }) => {
    await authenticateForSmoke(page);

    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    await expect(
      page.getByRole("heading", { name: /Executive Overview & Solvency/i })
    ).toBeVisible();
    await expect(page.getByText(/Treasury Solvency & Liquidity/i)).toBeVisible();

    // Verify Light/Dark theme toggle updates [data-theme]
    const themeRoot = page.locator(".bz[data-theme]").first();
    const initialTheme = await themeRoot.getAttribute("data-theme");
    expect(initialTheme === "light" || initialTheme === "dark").toBe(true);

    const expectedNextTheme = initialTheme === "dark" ? "light" : "dark";
    await page.getByRole("button", { name: /Toggle color theme/i }).click();
    await expect(themeRoot).toHaveAttribute("data-theme", expectedNextTheme);

    // Toggle back to restore initial state
    await page.getByRole("button", { name: /Toggle color theme/i }).click();
    await expect(themeRoot).toHaveAttribute("data-theme", initialTheme!);
  });

  test("Approvals queue (/approvals) renders SPRS queue", async ({ page }: { page: Page }) => {
    await authenticateForSmoke(page);
    await page.goto(`${BASE_URL}/approvals`, { waitUntil: "networkidle" });

    await expect(
      page.getByRole("heading", { name: /Approvals Queue \(SPRS\)/i })
    ).toBeVisible();
    await expect(
      page.getByText(/Pending Human Approval Queue/i)
    ).toBeVisible();
  });

  test("Payment Rails Hub (/rails) renders multi-rail controls", async ({ page }: { page: Page }) => {
    await authenticateForSmoke(page);
    await page.goto(`${BASE_URL}/rails`, { waitUntil: "networkidle" });

    await expect(
      page.getByRole("heading", { name: /Payment Rails Hub/i })
    ).toBeVisible();
  });

  test("Connectors studio (/integrations) renders connector catalog", async ({ page }: { page: Page }) => {
    await authenticateForSmoke(page);
    await page.goto(`${BASE_URL}/integrations`, { waitUntil: "networkidle" });

    await expect(
      page.getByRole("heading", { name: /14 Connectors Studio/i })
    ).toBeVisible();
  });

  test("Swarm Cockpit (/agents and /swarm/copilot) loads AI Swarm workspace", async ({ page }: { page: Page }) => {
    await authenticateForSmoke(page);

    await page.goto(`${BASE_URL}/swarm/copilot`, { waitUntil: "networkidle" });
    const isCopilotDirect = await page
      .getByRole("heading", { name: /Swarm|Copilot/i })
      .isVisible()
      .catch(() => false);

    if (!isCopilotDirect) {
      await page.goto(`${BASE_URL}/agents`, { waitUntil: "networkidle" });
      await expect(
        page.getByRole("heading", { name: /AI Swarm Cockpit/i })
      ).toBeVisible();
    }
  });

  test("Ops Health (/ops/health) renders system diagnostics", async ({ page }: { page: Page }) => {
    await authenticateForSmoke(page);
    await page.goto(`${BASE_URL}/ops/health`, { waitUntil: "networkidle" });

    await expect(
      page.getByRole("heading", { name: /System Health/i })
    ).toBeVisible();
  });

  test("Settings/Profile and Notifications drawer/view load cleanly", async ({ page }: { page: Page }) => {
    await authenticateForSmoke(page);

    // Check /settings/profile (or /settings/company fallback)
    await page.goto(`${BASE_URL}/settings/profile`, { waitUntil: "networkidle" });
    const hasProfileRoute = await page
      .getByRole("heading", { name: /Profile|Settings/i })
      .isVisible()
      .catch(() => false);

    if (!hasProfileRoute) {
      await page.goto(`${BASE_URL}/settings/company`, { waitUntil: "networkidle" });
      await expect(
        page.getByRole("heading", { name: /Company Profile/i })
      ).toBeVisible();
    }

    // Check /notifications route or Notification Drawer trigger
    await page.goto(`${BASE_URL}/notifications`, { waitUntil: "networkidle" });
    const hasNotificationsRoute = await page
      .getByRole("heading", { name: /Notifications/i })
      .isVisible()
      .catch(() => false);

    if (!hasNotificationsRoute) {
      await page.getByRole("button", { name: /Open notifications/i }).click();
      const drawer = page.getByRole("dialog", { name: /Notifications/i });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByText(/Notifications & Alerts/i)).toBeVisible();
      await page.getByRole("button", { name: /Close notifications/i }).click();
      await expect(drawer).toBeHidden();
    }
  });
});
