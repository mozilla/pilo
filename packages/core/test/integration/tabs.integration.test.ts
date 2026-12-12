/** Real Chromium, local HTTP fixtures and a scripted model. No paid APIs or accounts.
 * PILO_TABS_INTEGRATION=1 PILO_CHROMIUM_EXECUTABLE=/path/to/chromium pnpm --filter pilo-core exec vitest run test/integration/tabs.integration.test.ts
 */
// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { BrowserContext, Browser } from "playwright";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { PlaywrightBrowser } from "../../src/browser/playwrightBrowser.js";
import { PageAction } from "../../src/browser/ariaBrowser.js";
import { WebAgent } from "../../src/webAgent.js";
import { WebAgentEventEmitter, WebAgentEventType } from "../../src/events.js";
import { createWebActionTools } from "../../src/tools/webActionTools.js";

const usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};
const finishReason = { unified: "tool-calls", raw: "tool_calls" } as const;
function call(toolName: string, input: Record<string, unknown>) {
  return {
    type: "tool-call" as const,
    toolCallId: toolName,
    toolName,
    input: JSON.stringify(input),
  };
}
async function click(browser: PlaywrightBrowser, name: string) {
  const snapshot = await browser.getTreeWithRefs();
  const ref = snapshot
    .split("\n")
    .find((line) => line.includes(`"${name}"`))
    ?.match(/\[ref=([^\]]+)\]/)?.[1];
  if (!ref) throw new Error(`Missing fixture ref: ${name}`);
  await browser.performAction(ref, PageAction.Click);
  return ref;
}

describe.skipIf(process.env.PILO_TABS_INTEGRATION !== "1")(
  "multi-tab workflows (real Chromium)",
  () => {
    let server: Server;
    let base: string;
    let imageRequests = 0;
    let slowResponse: ServerResponse | undefined;
    let requestedSlow: (() => void) | undefined;
    beforeAll(async () => {
      server = createServer((req, res) => {
        const url = new URL(req.url!, "http://localhost");
        if (url.pathname === "/redirect") {
          res.writeHead(302, {
            Location: `http://localhost:${(server.address() as AddressInfo).port}/child`,
          });
          res.end();
          return;
        }
        if (url.pathname === "/image.png") {
          imageRequests++;
          res.end("");
          return;
        }
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        if (url.pathname === "/slow") {
          slowResponse = res;
          requestedSlow?.();
          return;
        }
        if (url.pathname === "/delayed-root") {
          const target = url.searchParams.get("mode") === "self-close" ? "/self-closing" : "/slow";
          res.end(`<script>window.open('${target}')</script>`);
          return;
        }
        if (url.pathname === "/self-closing") {
          res.end("<script>window.open('/slow');window.close()</script>");
          return;
        }
        if (url.pathname === "/temporary-root" || url.pathname === "/temporary-child") {
          const target =
            url.pathname === "/temporary-root" ? "/temporary-child" : "/temporary-leaf";
          res.end(`<title>Temporary popup</title><script>window.open('${target}')</script>`);
          return;
        }

        if (url.pathname === "/child") {
          res.end(
            `<title>Popup result 440</title><h1>Popup result 440</h1><img src="/image.png"><form><label>Email<input name="email" autocomplete="email"></label><button type="button" onclick="window.opener.postMessage('signed-in','*');window.close()">Authorize</button></form>`,
          );
        } else
          res.end(
            `<title>Parent 440</title><h1>Parent 440</h1><p id="status">Signed out</p><script>addEventListener('message',e=>{if(e.data==='signed-in')document.querySelector('#status').textContent='Signed in';})</script><a href="/child">Same tab</a><a target="_blank" href="/child">Open result</a><a target="_blank" href="/redirect">Redirect popup</a><button onclick="window.open('/child')">Open popup</button><button onclick="for(let i=0;i<5;i++)window.open('/child')">Open many</button>${url.searchParams.has("auto") ? "<script>window.open('/child')</script>" : ""}<form><label>Email<input name="email" autocomplete="email"></label><button type="button">Parent action</button></form>`,
          );
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      server.close();
      await once(server, "close");
    });
    function scriptedModel(action: (prompt: unknown) => Promise<ReturnType<typeof call>>) {
      return new MockLanguageModelV4({
        doGenerate: async ({ tools }) => ({
          content: [
            tools?.some((tool) => tool.name === "create_plan")
              ? call("create_plan", {
                  successCriteria: "Fixture completed",
                  plan: "Exercise tab lifecycle",
                })
              : call("validate_task", {
                  taskAssessment: "Fixture completed",
                  completionQuality: "complete",
                }),
          ],
          finishReason,
          usage,
          warnings: [],
        }),
        doStream: async ({ prompt }) => ({
          stream: simulateReadableStream({
            chunks: [
              { type: "stream-start" as const, warnings: [] },
              await action(prompt),
              { type: "finish" as const, finishReason, usage },
            ],
            initialDelayInMs: null,
            chunkDelayInMs: null,
          }),
        }),
      });
    }

    function makeBrowser(enableTabs = true) {
      return new PlaywrightBrowser({
        browser: "chromium",
        headless: true,
        blockAds: false,
        enableTabs,
        blockResources: ["image"],
        executablePath: process.env.PILO_CHROMIUM_EXECUTABLE,
      });
    }
    async function withBrowser(
      fn: (browser: PlaywrightBrowser) => Promise<void>,
      enableTabs = true,
    ) {
      const browser = makeBrowser(enableTabs);
      try {
        await browser.start();
        await browser.goto(base);
        await fn(browser);
      } finally {
        await browser.shutdown();
      }
    }

    it.each(["cleanup", "self-close"])(
      "keeps delayed temporary descendants out of inventory when the opener closes via %s",
      async (mode) => {
        await withBrowser(async (browser) => {
          const inspector = await (
            Reflect.get(browser, "browser") as Browser
          ).newBrowserCDPSession();
          const pageCount = async () =>
            (await inspector.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page")
              .length;
          const slowRequested = new Promise<void>((resolve) => {
            requestedSlow = resolve;
          });
          try {
            await browser.runInTemporaryTab(async (tab) => {
              await tab.goto(`${base}/delayed-root?mode=${mode}`);
              await slowRequested;
            });
            await expect.poll(pageCount).toBe(1);
            slowResponse?.end("<title>Slow response</title>");
            expect(await browser.tabs!.getTabs()).toHaveLength(1);
            expect(await browser.getTitle()).toBe("Parent 440");
          } finally {
            slowResponse?.end();
            slowResponse = undefined;
            requestedSlow = undefined;
            await inspector.detach();
          }
        });
      },
      20_000,
    );

    it.each(["Open result", "Open popup"])(
      "discovers %s without auto-switch, then switches and returns on close",
      async (name) => {
        await withBrowser(async (browser) => {
          await click(browser, name);
          const tabs = await browser.tabs!.getTabs();
          expect(tabs).toHaveLength(2);
          expect(tabs[0].isActive).toBe(true);
          expect(tabs[1]).toMatchObject({
            url: `${base}/child`,
            title: "Popup result 440",
            isActive: false,
          });
          expect(await browser.getUrl()).toBe(`${base}/`);
          await browser.tabs!.switchTab(tabs[1].id);
          expect(await browser.getTreeWithRefs()).toContain("Popup result 440");
          expect(await browser.getTitle()).toBe("Popup result 440");
          await browser.tabs!.closeTab(tabs[1].id);
          expect(await browser.getTitle()).toBe("Parent 440");
        });
      },
      20_000,
    );
    it("preserves same-tab navigation and default opt-out behavior", async () => {
      await withBrowser(async (browser) => {
        expect(browser.tabs).toBeUndefined();
        await click(browser, "Same tab");
        expect(await browser.getTreeWithRefs()).toContain("Popup result 440");
      }, false);
    }, 15_000);
    it("rejects parent refs in a child, including metadata and form checks", async () => {
      await withBrowser(async (browser) => {
        const parentRef = await click(browser, "Open result");
        await browser.tabs!.switchTab("T2");
        const snapshot = await browser.getTreeWithRefs();
        expect(snapshot).toMatch(/ref=T2:E\d+/);
        await expect(browser.performAction(parentRef, PageAction.Click)).rejects.toMatchObject({
          isRecoverable: true,
        });
        await expect(browser.getFieldMetadata(parentRef)).rejects.toMatchObject({
          isRecoverable: true,
        });
        await expect(browser.getFormSubmissionContext(parentRef)).rejects.toMatchObject({
          isRecoverable: true,
        });
        expect(await browser.getRefIdentity(parentRef)).toBeNull();
        const emailRef = snapshot
          .split("\n")
          .find((line) => line.includes('textbox "Email"'))
          ?.match(/ref=([^\]]+)/)?.[1];
        expect(emailRef).toBeDefined();
        expect((await browser.getFieldMetadata(emailRef!)).ref).toBe(emailRef);
        expect(
          (await browser.getFormSubmissionContext(emailRef!, "enter"))?.fields.some(
            (field) => field.ref === emailRef,
          ),
        ).toBe(true);
        expect((await browser.getScreenshot({ withMarks: true })).length).toBeGreaterThan(0);
      });
    }, 20_000);
    it("keeps temporary search tabs out of inventory even during a concurrent popup", async () => {
      await withBrowser(async (browser) => {
        await browser.runInTemporaryTab(async (tab) => {
          await tab.goto(`${base}/child`);
          expect(await tab.getMarkdown()).toContain("Popup result 440");
          expect(await browser.tabs!.getTabs()).toHaveLength(1);
          await click(browser, "Open result");
          expect(await browser.tabs!.getTabs()).toHaveLength(2);
        });
        expect(await browser.tabs!.getTabs()).toHaveLength(2);
      });
    }, 20_000);
    it("blocks popup image requests from the initial navigation", async () => {
      await withBrowser(async (browser) => {
        imageRequests = 0;
        await click(browser, "Open result");
        await browser.tabs!.switchTab("T2");
        expect(await browser.getTreeWithRefs()).toContain("Popup result 440");
        expect(imageRequests).toBe(0);
      });
    }, 20_000);
    it("recovers after the active page is closed externally without auto-visiting an unseen popup", async () => {
      await withBrowser(async (browser) => {
        await click(browser, "Open result");
        // Use the context only to simulate an external close; agent operations use the public capability.
        const context = Reflect.get(browser, "context") as BrowserContext;
        await context.pages()[0].close();
        expect(await browser.getTitle()).toBe("No active tab");
        expect(await browser.getTreeWithRefs()).toContain("No active tab");
        await browser.tabs!.switchTab("T2");
        expect(await browser.getTitle()).toBe("Popup result 440");
      });
    }, 20_000);
    it("applies navigation policy through real switch tools and clears form provenance", async () => {
      await withBrowser(async (browser) => {
        await click(browser, "Redirect popup");
        expect((await browser.tabs!.getTabs())[1].url).toContain("http://localhost:");
        const model = new MockLanguageModelV4();
        const approvedRefs = new Set(["T1:E1"]);
        const agentFilledRefs = new Set(["T1:E2"]);
        const operationalRefs = new Set(["T1:E3"]);
        const trustedHostnames = new Set<string>();
        const tools = createWebActionTools({
          browser,
          eventEmitter: new WebAgentEventEmitter(),
          providerConfig: { model },
          approvedRefs,
          onTabChanged: () => approvedRefs.clear(),
          agentFilledRefs,
          operationalRefs,
          firewall: { trustedHostnames, unsafeMode: false },
          interactive: false,
        });
        const execute = tools.switch_tab.execute!;
        const blocked = await execute(
          { tabId: "T2" },
          { toolCallId: "switch", messages: [], context: {} },
        );
        expect(blocked).toMatchObject({ success: false, isRecoverable: true });
        expect(await browser.getTitle()).toBe("Parent 440");
        trustedHostnames.add("127.0.0.1");
        // Trusting the opener does not trust the host reached after a popup redirect.
        expect(
          await execute({ tabId: "T2" }, { toolCallId: "switch", messages: [], context: {} }),
        ).toMatchObject({ success: false });
        trustedHostnames.add("localhost");
        expect(
          await execute({ tabId: "T2" }, { toolCallId: "switch", messages: [], context: {} }),
        ).toMatchObject({ success: true });
        expect([approvedRefs.size, agentFilledRefs.size, operationalRefs.size]).toEqual([0, 0, 0]);
      });
    }, 20_000);

    it.each([false, true])(
      "cleans up nested temporary popups when callback failure is %s",
      async (fail) => {
        await withBrowser(async (browser) => {
          const context = Reflect.get(browser, "context") as BrowserContext;
          const operation = browser.runInTemporaryTab(async (tab) => {
            await tab.goto(`${base}/temporary-root`);
            await expect.poll(() => context.pages().length).toBe(4);
            expect(await browser.tabs!.getTabs()).toHaveLength(1);
            if (fail) throw new Error("temporary callback failed");
          });
          if (fail) await expect(operation).rejects.toThrow("temporary callback failed");
          else await operation;
          await expect.poll(() => context.pages().length).toBe(1);
          expect(await browser.tabs!.getTabs()).toHaveLength(1);
        });
      },
      20_000,
    );

    it("forwards a starting page's popup before the first model action", async () => {
      const browser = makeBrowser();
      const eventEmitter = new WebAgentEventEmitter();
      const opened: unknown[] = [];
      eventEmitter.on(WebAgentEventType.BROWSER_TAB_OPENED, (event) => opened.push(event));
      let observedAtFirstAction = 0;
      const model = scriptedModel(async () => {
        observedAtFirstAction = opened.length;
        return call("done", { result: "Startup popup observed" });
      });
      const agent = new WebAgent(browser, {
        providerConfig: { model },
        eventEmitter,
        maxIterations: 4,
        vision: false,
        debug: false,
      });
      try {
        expect(
          (await agent.execute("Observe startup popup", { startingUrl: `${base}/?auto=1` }))
            .success,
        ).toBe(true);
        expect(await browser.tabs!.getTabs()).toHaveLength(2);
        expect(observedAtFirstAction).toBe(1);
      } finally {
        await agent.close();
      }
    }, 20_000);

    it("closes five distinct background tabs without a false repetition abort", async () => {
      const browser = makeBrowser();
      let step = 0;
      const model = scriptedModel(async () => {
        if (step++ === 0) {
          const ref = (await browser.getTreeWithRefs())
            .split("\n")
            .find((line) => line.includes('"Open many"'))
            ?.match(/ref=([^\]]+)/)?.[1];
          return call("click", { ref });
        }
        if (step <= 6) return call("close_tab", { tabId: `T${step}` });
        return call("done", { result: "Closed five background tabs" });
      });
      const agent = new WebAgent(browser, {
        providerConfig: { model },
        maxIterations: 12,
        vision: false,
        debug: false,
      });
      try {
        const result = await agent.execute("Close five background tabs", { startingUrl: base });
        expect(result.success).toBe(true);
        expect(result.finalAnswer).toBe("Closed five background tabs");
        expect(await browser.tabs!.getTabs()).toHaveLength(1);
      } finally {
        await agent.close();
      }
    }, 25_000);

    it("restarts a disconnected browser and keeps redirect policy and popup events active", async () => {
      class DisconnectingBrowser extends PlaywrightBrowser {
        private disconnectNextSnapshot = false;
        private disconnectedOnce = false;
        override async performAction(
          ...args: Parameters<PlaywrightBrowser["performAction"]>
        ): Promise<void> {
          await super.performAction(...args);
          if (!this.disconnectedOnce) this.disconnectNextSnapshot = true;
        }
        override async getTreeWithRefs(): Promise<string> {
          if (this.disconnectNextSnapshot) {
            this.disconnectNextSnapshot = false;
            this.disconnectedOnce = true;
            // Close the real transport between actions; do not patch page state or throw a fake error.
            await (Reflect.get(this, "browser") as Browser).close();
          }
          return super.getTreeWithRefs();
        }
      }
      const browser = new DisconnectingBrowser({
        browser: "chromium",
        headless: true,
        enableTabs: true,
        blockAds: false,
        executablePath: process.env.PILO_CHROMIUM_EXECUTABLE,
      });
      const eventEmitter = new WebAgentEventEmitter();
      const reconnected: unknown[] = [];
      const opened: unknown[] = [];
      eventEmitter.on(WebAgentEventType.BROWSER_RECONNECTED, (event) => reconnected.push(event));
      eventEmitter.on(WebAgentEventType.BROWSER_TAB_OPENED, (event) => opened.push(event));
      let step = 0;
      const model = scriptedModel(async (prompt) => {
        if (step < 2) {
          const name = step++ === 0 ? "Parent action" : "Redirect popup";
          const ref = (await browser.getTreeWithRefs())
            .split("\n")
            .find((line) => line.includes(`"${name}"`))
            ?.match(/ref=([^\]]+)/)?.[1];
          return call("click", { ref });
        }
        if (step++ === 2) {
          const tab = (await browser.tabs!.getTabs()).find((entry) =>
            entry.url.includes("localhost:"),
          );
          if (!tab) throw new Error("Redirect popup missing after recovery");
          return call("switch_tab", { tabId: tab.id });
        }
        expect(await browser.getTitle()).toBe("Parent 440");
        expect(JSON.stringify(prompt)).toContain("Security policy blocked navigation");
        return call("done", { result: "Recovered and blocked untrusted redirect" });
      });
      const agent = new WebAgent(browser, {
        providerConfig: { model },
        eventEmitter,
        maxIterations: 12,
        vision: false,
        debug: false,
      });
      try {
        const result = await agent.execute("Recover browser and retain policy", {
          startingUrl: base,
        });
        expect(result.success).toBe(true);
        expect(reconnected).toHaveLength(1);
        expect(opened).toHaveLength(1);
        expect((await browser.tabs!.getTabs()).find((tab) => tab.isActive)?.id).toBe("T2");
      } finally {
        await agent.close();
      }
    }, 30_000);

    it("completes an OAuth-style popup using the real WebAgent tool loop", async () => {
      const browser = makeBrowser();
      const eventEmitter = new WebAgentEventEmitter();
      const opened: unknown[] = [];
      eventEmitter.on(WebAgentEventType.BROWSER_TAB_OPENED, (event) => opened.push(event));
      let step = 0;
      let sawInventory = false;
      const model = new MockLanguageModelV4({
        doGenerate: async ({ tools }) => ({
          content: [
            tools?.some((tool) => tool.name === "create_plan")
              ? call("create_plan", {
                  successCriteria: "Parent says Signed in",
                  plan: "Open popup, switch, authorize, return",
                })
              : call("validate_task", {
                  taskAssessment: "Parent says Signed in",
                  completionQuality: "complete",
                }),
          ],
          finishReason,
          usage,
          warnings: [],
        }),
        doStream: async ({ prompt }) => {
          const text = JSON.stringify(prompt);
          if (text.includes("Available tabs") && text.includes("Popup result 440"))
            sawInventory = true;
          let action;
          if (step === 0 || step === 2) {
            const name = step === 0 ? "Open popup" : "Authorize";
            const snapshot = await browser.getTreeWithRefs();
            const ref = snapshot
              .split("\n")
              .find((line) => line.includes(`"${name}"`))
              ?.match(/ref=([^\]]+)/)?.[1];
            if (!ref) throw new Error(`Missing ${name}`);
            action = call("click", { ref });
          } else if (step === 1) action = call("switch_tab", { tabId: "T2" });
          else {
            expect(await browser.getTreeWithRefs()).toContain("Signed in");
            action = call("done", { result: "Signed in via popup" });
          }
          step++;
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: "stream-start" as const, warnings: [] },
                action,
                { type: "finish" as const, finishReason, usage },
              ],
              initialDelayInMs: null,
              chunkDelayInMs: null,
            }),
          };
        },
      });
      const agent = new WebAgent(browser, {
        providerConfig: { model },
        eventEmitter,
        maxIterations: 8,
        vision: false,
        debug: false,
      });
      try {
        const result = await agent.execute("Sign in using the popup", { startingUrl: base });
        expect(result.success).toBe(true);
        expect(result.finalAnswer).toContain("Signed in via popup");
        expect(opened).toHaveLength(1);
        expect(sawInventory).toBe(true);
        expect(await browser.tabs!.getTabs()).toHaveLength(1);
        expect(await browser.getTitle()).toBe("Parent 440");
      } finally {
        await agent.close();
      }
    }, 30_000);
  },
);
