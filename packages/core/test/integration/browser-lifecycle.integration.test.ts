/** Default browser path: real Chromium and local fixtures, no model/API credentials.
 * PILO_BROWSER_LIFECYCLE_INTEGRATION=1 PILO_CHROMIUM_EXECUTABLE=/path/to/chromium pnpm --filter pilo-core exec vitest run test/integration/browser-lifecycle.integration.test.ts
 */
// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { BrowserContext } from "playwright";
import { PlaywrightBrowser } from "../../src/browser/playwrightBrowser.js";

describe.skipIf(process.env.PILO_BROWSER_LIFECYCLE_INTEGRATION !== "1")(
  "default browser temporary-page cleanup (real Chromium)",
  () => {
    let server: Server;
    let base: string;
    beforeAll(async () => {
      server = createServer((req, res) => {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        if (req.url === "/temporary-root" || req.url === "/temporary-child") {
          const target = req.url === "/temporary-root" ? "/temporary-child" : "/temporary-leaf";
          res.end(`<title>Temporary</title><script>window.open('${target}')</script>`);
        } else res.end("<title>Main</title><h1>Preserved main page</h1>");
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      server.close();
      await once(server, "close");
    });

    it.each([false, true])(
      "closes nested temporary popups with callback failure=%s and keeps an unrelated popup",
      async (fail) => {
        const browser = new PlaywrightBrowser({
          browser: "chromium",
          headless: true,
          blockAds: false,
          executablePath: process.env.PILO_CHROMIUM_EXECUTABLE,
        });
        try {
          await browser.start();
          await browser.goto(base);
          const context = Reflect.get(browser, "context") as BrowserContext;
          const main = context.pages()[0];
          const popupOpened = main.waitForEvent("popup");
          await main.evaluate(() => {
            window.open("/unrelated");
          });
          const unrelated = await popupOpened;
          const operation = browser.runInTemporaryTab(async (tab) => {
            await tab.goto(`${base}/temporary-root`);
            await expect.poll(() => context.pages().length).toBe(5);
            if (fail) throw new Error("temporary callback failed");
            return "finished";
          });
          if (fail) await expect(operation).rejects.toThrow("temporary callback failed");
          else await expect(operation).resolves.toBe("finished");
          await expect.poll(() => context.pages().length).toBe(2);
          expect(unrelated.isClosed()).toBe(false);
          expect(await browser.getTitle()).toBe("Main");
          expect(await browser.getTreeWithRefs()).toContain("Preserved main page");
        } finally {
          await browser.shutdown();
        }
      },
      20_000,
    );
  },
);
