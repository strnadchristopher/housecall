import { test, expect } from "@playwright/test";
import { password, setupToken, signIn } from "./helpers";

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`composer text is vertically centred at ${viewport.width}`, async ({ browser, request }) => {
    // The default run also includes chat.spec.ts, which may already have seeded
    // this owner; this spec must work both alongside it and on its own.
    const seeded = await request.post("/api/setup", {
      data: { setup_token: setupToken, username: "owner", password, device_name: "composer fixture" },
    });
    expect([200, 201, 409]).toContain(seeded.status());
    const context = await browser.newContext({
      viewport,
      ...(viewport.width < 500 ? { hasTouch: true, isMobile: true } : {}),
    });
    try {
      const page = await context.newPage();
      await page.goto("/");
      await signIn(page, "owner");
      const textarea = page.locator(".hc-composer textarea");
      await expect(textarea).toBeVisible();
      const box = await textarea.evaluate(el => {
        const style = getComputedStyle(el);
        const line = parseFloat(style.lineHeight);
        const top = parseFloat(style.paddingTop), bottom = parseFloat(style.paddingBottom);
        return { top, bottom, inner: el.clientHeight - top - bottom, line };
      });
      expect(Math.abs(box.top - box.bottom)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(box.inner - box.line)).toBeLessThanOrEqual(1);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: test.info().outputPath(`composer-${viewport.width}-${colorScheme}.png`) });
      }
    } finally {
      await context.close();
    }
  });
}
