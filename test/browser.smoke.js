import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";

// Run against an already running, real upstream release. Not part of fast fixture tests.
const baseURL = process.env.SMOKE_URL || "http://localhost:8080";
const browser = await chromium.launch({
  headless: true,
  // Service worker script fetching does not always honor context-level TLS bypass.
  args: process.env.SMOKE_IGNORE_HTTPS_ERRORS === "1" ? ["--ignore-certificate-errors"] : [],
});
const failures = [];
try {
  for (let player = 0; player < 2; player++) {
    const context = await browser.newContext({
      ignoreHTTPSErrors: process.env.SMOKE_IGNORE_HTTPS_ERRORS === "1",
    });
    // Accept GPL/touchscreen prompts, but decline the optional clipboard invite.
    // Accepting it opens an in-game text prompt over the normal lobby controls.
    const page = await context.newPage();
    page.on("dialog", async (dialog) => {
      if (dialog.type() === "alert") failures.push(dialog.message().slice(0, 500));
      if (dialog.type() === "confirm" && dialog.message().includes("是否输入邀请链接")) {
        await dialog.dismiss();
      } else {
        await dialog.accept();
      }
    });
    page.on("pageerror", (error) => failures.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400 && !response.url().endsWith("/preload.js")) {
        failures.push(`HTTP ${response.status()} ${response.url()}`);
      }
    });
    await page.goto(baseURL, { waitUntil: "load", timeout: 120_000 });
    let details;
    // Upstream deliberately reloads the page when its JIT worker first activates.
    // Retry the entire initialization across that navigation, not just a locator.
    await expect(async () => {
      details = await page.evaluate(async () => {
        const { lib, game } = await import("/noname.js");
        if (
          !lib.config?.all?.mode?.includes("connect") ||
          !lib.db ||
          !navigator.serviceWorker.controller ||
          !document.querySelector("#arena, #splash")
        )
          return null;
        const worker = await navigator.serviceWorker.getRegistration("/");
        if (!worker?.active) return null;
        const manifest = await (await fetch("/host/manifest.webmanifest")).json();
        await game.promises.saveConfig("mode", "connect");
        localStorage.setItem("show_splash_off", "true");
        return {
          lobby: lib.hallURL,
          scope: worker.scope,
          display: manifest.display,
          orientation: manifest.orientation,
          worker: worker.active.scriptURL,
        };
      });
      assert.ok(details, "Game UI and upstream worker must both be ready");
    }).toPass({ timeout: 120_000, intervals: [200, 500, 1000] });
    assert.match(details.lobby, /\/ws$/);
    assert.equal(details.display, "fullscreen");
    assert.equal(details.orientation, "landscape");
    assert.match(details.worker, /\/service-worker\.js$/);
    const devtools = await context.newCDPSession(page);
    const appManifest = await devtools.send("Page.getAppManifest");
    assert.deepEqual(appManifest.errors, [], "Chromium must accept the PWA manifest");
    await devtools.detach();
    // Exercise the actual game's connection implementation and its authentication,
    // not only a generic WebSocket handshake.
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(
      async () => {
        const { ui } = await import("/noname.js");
        return Boolean(ui.ipbutton);
      },
      undefined,
      { timeout: 120_000 },
    );
    await page.getByText("连接", { exact: true }).click();
    await page.waitForFunction(async () => {
      const { game } = await import("/noname.js");
      return Boolean(game.onlinehall && game.ws?.readyState === WebSocket.OPEN);
    });
    console.log(
      `Browser ${player + 1}: game UI, upstream worker, manifest and lobby connection OK`,
    );
  }
  assert.deepEqual(failures, [], "Upstream browser errors");
} finally {
  await browser.close();
}
