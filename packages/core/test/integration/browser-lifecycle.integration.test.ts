/** Default browser path: real Chromium and local fixtures, no model/API credentials.
 * PILO_BROWSER_LIFECYCLE_INTEGRATION=1 PILO_CHROMIUM_EXECUTABLE=/path/to/chromium pnpm --filter pilo-core exec vitest run test/integration/browser-lifecycle.integration.test.ts
 */
// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { BrowserContext, Browser } from "playwright";
import { PlaywrightBrowser } from "../../src/browser/playwrightBrowser.js";

describe.skipIf(process.env.PILO_BROWSER_LIFECYCLE_INTEGRATION !== "1")(
  "default browser temporary-page cleanup (real Chromium)",
  () => {
    let server: Server;
    let base: string;
    let slowResponse: ServerResponse | undefined;
    let requestedSlow: (() => void) | undefined;
    beforeAll(async () => {
      server = createServer((req, res) => {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        if (req.url === "/slow") {
          slowResponse = res;
          requestedSlow?.();
        } else if (req.url?.startsWith("/delayed-root")) {
          const target = req.url.includes("self-close") ? "/self-closing" : "/slow";
          res.end(`<script>window.open('${target}')</script>`);
        } else if (req.url === "/self-closing") {
          res.end("<script>window.open('/slow');window.close()</script>");
        } else if (req.url === "/temporary-root" || req.url === "/temporary-child") {
          const target = req.url === "/temporary-root" ? "/temporary-child" : "/temporary-leaf";
          res.end(`<title>Temporary</title><script>window.open('${target}')</script>`);
        } else res.end("<title>Main</title><h1>Preserved main page</h1>");
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    it.each(["cleanup", "self-close"])(
      "closes a pending popup when its opener closes via %s before the response",
      async (mode) => {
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
          const opened = main.waitForEvent("popup");
          await main.evaluate(() => {
            window.open("/unrelated");
          });
          const unrelated = await opened;
          const inspector = await (
            Reflect.get(browser, "browser") as Browser
          ).newBrowserCDPSession();
          const pageCount = async () =>
            (await inspector.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page")
              .length;
          expect(await pageCount()).toBe(2);
          const slowRequested = new Promise<void>((resolve) => {
            requestedSlow = resolve;
          });
          await browser.runInTemporaryTab(async (tab) => {
            await tab.goto(`${base}/delayed-root?mode=${mode}`);
            await slowRequested;
          });
          // Targets exist before Playwright announces a page; page counts alone miss this leak.
          await expect.poll(pageCount).toBe(2);
          expect(unrelated.isClosed()).toBe(false);
          expect(await browser.getTitle()).toBe("Main");
          await inspector.detach();
        } finally {
          slowResponse?.end("<title>Slow response</title>");
          slowResponse = undefined;
          requestedSlow = undefined;
          await browser.shutdown();
        }
      },
      20_000,
    );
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
