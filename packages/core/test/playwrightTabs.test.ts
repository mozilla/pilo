import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { PlaywrightTabs } from "../src/browser/playwrightTabs.js";

function page(url = "https://example.com") {
  const events = new EventEmitter();
  let closed = false;
  return {
    url: vi.fn(() => url),
    title: vi.fn(async () => "Example"),
    isClosed: () => closed,
    on: events.on.bind(events),
    bringToFront: vi.fn(async () => {}),
    close: vi.fn(async () => {
      closed = true;
      events.emit("close");
    }),
  };
}
function harness(limit = 10, prepare = vi.fn(async (_page: Page) => {})) {
  const activate = vi.fn();
  const tabs = new PlaywrightTabs(prepare, activate, limit);
  const first = page();
  tabs.register(first as unknown as Page, true);
  return { tabs, first, prepare, activate };
}

describe("Playwright tab lifecycle", () => {
  it("keeps stable IDs, does not auto-switch, and never reuses a closed ID", async () => {
    const { tabs } = harness();
    const opened = vi.fn();
    tabs.onTabOpened = opened;
    const child = page("https://example.com/child");
    tabs.register(child as unknown as Page);
    tabs.register(child as unknown as Page);
    expect(await tabs.getTabs()).toEqual([
      { id: "T1", url: "https://example.com", title: "Example", isActive: true },
      { id: "T2", url: "https://example.com/child", title: "Example", isActive: false },
    ]);
    expect(opened).toHaveBeenCalledOnce();
    await tabs.closeTab("T2");
    tabs.register(page() as unknown as Page);
    expect((await tabs.getTabs()).map((tab) => tab.id)).toEqual(["T1", "T3"]);
  });
  it("promotes the most recently visited live tab when the active tab closes", async () => {
    const { tabs } = harness();
    tabs.register(page() as unknown as Page);
    tabs.register(page() as unknown as Page);
    await tabs.switchTab("T2");
    await tabs.switchTab("T3");
    await tabs.closeTab("T3");
    expect(tabs.activeTabId).toBe("T2");
    await tabs.closeTab("T1");
    expect(tabs.activeTabId).toBe("T2");
    await expect(tabs.closeTab("T2")).rejects.toThrow("Keep the active tab open");
  });
  it("handles externally closed tabs and keeps an unseen popup inactive", async () => {
    const { tabs, first, activate } = harness();
    tabs.register(page() as unknown as Page);
    await first.close();
    expect(tabs.activeTabId).toBeNull();
    expect(activate).toHaveBeenLastCalledWith(null);
    await tabs.switchTab("T2");
    expect(tabs.activeTabId).toBe("T2");
  });
  it("treats missing IDs as recoverable browser actions", async () => {
    const { tabs } = harness();
    await expect(tabs.switchTab("T99")).rejects.toMatchObject({ isRecoverable: true });
    await expect(tabs.closeTab("T99")).rejects.toMatchObject({ isRecoverable: true });
  });
  it("caps live tabs and handles close rejection without an unhandled promise", async () => {
    const { tabs } = harness(1);
    const extra = page();
    extra.close.mockRejectedValueOnce(new Error("closed"));
    tabs.register(extra as unknown as Page);
    await Promise.resolve();
    expect(extra.close).toHaveBeenCalledOnce();
    expect(await tabs.getTabs()).toHaveLength(1);
  });
  it("awaits popup preparation before switching and reports setup errors", async () => {
    const prepare = vi.fn(async (_page: Page) => {
      throw new Error("blocking setup failed");
    });
    const { tabs } = harness(10, prepare);
    tabs.register(page() as unknown as Page);
    await expect(tabs.switchTab("T2")).rejects.toThrow("Tab setup failed");
    expect(tabs.activeTabId).toBe("T1");
  });
  it("checks current URLs before switching and before automatic fallback", async () => {
    const { tabs, first, activate } = harness();
    const child = page();
    tabs.register(child as unknown as Page);
    tabs.checkNavigation = (url) => {
      if (url.includes("untrusted")) throw new Error("blocked");
    };
    child.url.mockReturnValue("https://untrusted.test");
    await expect(tabs.switchTab("T2")).rejects.toThrow("blocked");
    expect(tabs.activeTabId).toBe("T1");
    child.url.mockReturnValue("https://example.com");
    await tabs.switchTab("T2");
    first.url.mockReturnValue("https://untrusted.test");
    await expect(tabs.closeTab("T2")).rejects.toThrow("blocked");
    await child.close();
    expect(tabs.activeTabId).toBeNull();
    expect(activate).toHaveBeenLastCalledWith(null);
  });
  it("notifies on active changes so approvals cannot survive tab switches", async () => {
    const { tabs } = harness();
    const changed = vi.fn();
    tabs.onActiveTabChanged = changed;
    tabs.register(page() as unknown as Page);
    await tabs.switchTab("T2");
    await tabs.closeTab("T2");
    expect(changed).toHaveBeenCalledTimes(2);
  });
  it("recovers if a tab closes during activation", async () => {
    const { tabs } = harness();
    const child = page();
    tabs.register(child as unknown as Page);
    child.bringToFront.mockImplementationOnce(async () => {
      await child.close();
    });
    await expect(tabs.switchTab("T2")).rejects.toMatchObject({ isRecoverable: true });
    expect(tabs.activeTabId).toBe("T1");
  });

  it("clears callbacks and entries on restart without recycling IDs", async () => {
    const { tabs } = harness();
    tabs.onTabOpened = vi.fn();
    tabs.checkNavigation = vi.fn();
    tabs.clear();
    expect(await tabs.getTabs()).toEqual([]);
    expect(tabs.checkNavigation).toBeUndefined();
    tabs.register(page() as unknown as Page, true);
    expect(tabs.activeTabId).toBe("T2");
  });
  it("bounds a background tab whose title evaluation never resolves", async () => {
    vi.useFakeTimers();
    try {
      const { tabs } = harness();
      const child = page();
      child.title.mockReturnValue(new Promise<string>(() => {}));
      tabs.register(child as unknown as Page);
      const inventory = tabs.getTabs();
      await vi.advanceTimersByTimeAsync(1000);
      expect((await inventory)[1].title).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
