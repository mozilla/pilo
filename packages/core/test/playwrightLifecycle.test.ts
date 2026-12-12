import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { PlaywrightBrowser } from "../src/browser/playwrightBrowser.js";

function pageFixture() {
  const page = Object.assign(new EventEmitter(), {
    setDefaultTimeout: vi.fn(),
    close: vi.fn(async () => {
      page.emit("close");
    }),
  });
  return page;
}

function browserFixture() {
  const page = pageFixture();
  const browser = new PlaywrightBrowser({ blockAds: false });
  Reflect.set(browser, "context", { newPage: vi.fn().mockResolvedValue(page) });
  return { browser, page };
}

describe("default Playwright temporary-page lifecycle", () => {
  it("waits for a popup close that starts during opener cleanup", async () => {
    const { browser, page } = browserFixture();
    const child = pageFixture();
    let finishClose!: () => void;
    child.close.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    page.close.mockImplementation(async () => {
      page.emit("popup", child);
      page.emit("close");
    });
    let completed = false;
    const operation = browser
      .runInTemporaryTab(async () => "finished")
      .then(() => {
        completed = true;
      });
    await vi.waitFor(() => expect(child.close).toHaveBeenCalledTimes(1));
    expect(completed).toBe(false);
    finishClose();
    await operation;
  });

  it("waits for ad blocking before invoking the operation", async () => {
    const { browser, page } = browserFixture();
    let markReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const enableBlockingInPage = vi.fn(() => ready);
    Reflect.set(browser, "blocker", { enableBlockingInPage });
    const operation = vi.fn(async () => "finished");
    const result = browser.runInTemporaryTab(operation);
    await vi.waitFor(() => expect(enableBlockingInPage).toHaveBeenCalledWith(page));
    expect(operation).not.toHaveBeenCalled();
    markReady();
    await expect(result).resolves.toBe("finished");
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it("closes the page when blocking setup fails and preserves the setup error", async () => {
    const { browser, page } = browserFixture();
    const error = new Error("blocking setup failed");
    // Resource routing already propagates setup errors on the original default path.
    Reflect.set(browser, "options", { blockResources: ["image"] });
    Object.assign(page, { route: vi.fn().mockRejectedValue(error) });
    const operation = vi.fn();
    await expect(browser.runInTemporaryTab(operation)).rejects.toBe(error);
    expect(operation).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it("preserves a callback error even if page cleanup fails", async () => {
    const { browser, page } = browserFixture();
    const error = new Error("operation failed");
    page.close.mockRejectedValue(new Error("already closed"));
    await expect(
      browser.runInTemporaryTab(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it("retains descendant ownership after its opener closes and closes late popups", async () => {
    const { browser, page } = browserFixture();
    const child = pageFixture();
    const grandchild = pageFixture();
    await browser.runInTemporaryTab(async () => {
      page.emit("popup", child);
      await page.close();
      child.emit("popup", grandchild);
    });
    expect(child.close).toHaveBeenCalledTimes(1);
    expect(grandchild.close).toHaveBeenCalledTimes(1);
    const late = pageFixture();
    grandchild.emit("popup", late);
    await vi.waitFor(() => expect(late.close).toHaveBeenCalledTimes(1));
  });
});
