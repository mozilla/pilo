import type { Page } from "playwright";
import type { BrowserTab, BrowserTabController } from "./ariaBrowser.js";
import { BrowserActionException } from "../errors.js";

type Tab = { id: string; page: Page; ready: Promise<void>; error?: unknown };

/** Owns stable IDs and lifecycle only; temporary side-quest pages are never registered. */
export class PlaywrightTabs implements BrowserTabController {
  private readonly entries = new Map<string, Tab>();
  private history: string[] = [];
  private nextId = 1;
  private activeId: string | null = null;
  checkNavigation?: (url: string) => void;
  onTabOpened?: (tab: BrowserTab) => void;
  onActiveTabChanged?: () => void;

  constructor(
    private readonly prepare: (page: Page) => Promise<void>,
    private readonly activate: (page: Page | null) => void,
    private readonly maxTabs = 10,
  ) {}

  get activeTabId(): string | null {
    return this.activeId;
  }

  register(page: Page, initial = false): void {
    if (page.isClosed() || [...this.entries.values()].some((tab) => tab.page === page)) return;
    if (this.entries.size >= this.maxTabs) {
      // Site-created popup storms must not exhaust the browser or produce unhandled rejections.
      void page.close().catch(() => {});
      return;
    }
    const id = `T${this.nextId++}`;
    const tab: Tab = { id, page, ready: Promise.resolve() };
    this.entries.set(id, tab);
    page.on("close", () => this.remove(id));
    tab.ready = initial
      ? Promise.resolve()
      : this.prepare(page).catch((error: unknown) => {
          tab.error = error;
        });
    if (initial) this.setActive(tab);
    else {
      // A page event is delivered after the initial response. Do not wait for load or auto-switch.
      this.onTabOpened?.({ id, url: page.url(), title: "", isActive: false });
    }
  }

  private setActive(tab: Tab | undefined): void {
    if (tab) this.checkNavigation?.(tab.page.url());
    this.activeId = tab?.id ?? null;
    if (tab) this.history = [...this.history.filter((id) => id !== tab.id), tab.id];
    this.activate(tab?.page ?? null);
    this.onActiveTabChanged?.();
  }

  private remove(id: string): void {
    this.entries.delete(id);
    this.history = this.history.filter((entry) => entry !== id);
    if (id === this.activeId) {
      // Only fall back to a previously visited tab. An unseen popup still requires a policy check.
      try {
        this.setActive(this.entries.get(this.history.at(-1) ?? ""));
      } catch {
        this.setActive(undefined);
      }
    }
  }

  async getTabs(): Promise<BrowserTab[]> {
    return Promise.all(
      [...this.entries.values()]
        .filter((tab) => !tab.page.isClosed())
        .map(async (tab) => {
          // title() is an unbounded evaluate; a hostile background tab must not stall the agent.
          let timer: ReturnType<typeof setTimeout> | undefined;
          const title = await Promise.race([
            tab.page.title().catch(() => ""),
            new Promise<string>((resolve) => {
              timer = setTimeout(() => resolve(""), 1000);
            }),
          ]).finally(() => clearTimeout(timer));
          return { id: tab.id, url: tab.page.url(), title, isActive: tab.id === this.activeId };
        }),
    );
  }

  async switchTab(id: string): Promise<void> {
    const tab = this.entries.get(id);
    if (!tab || tab.page.isClosed())
      throw new BrowserActionException(
        "switch_tab",
        "Tab is no longer available. Use list_tabs to refresh.",
      );
    await tab.ready;
    if (tab.error)
      throw new BrowserActionException(
        "switch_tab",
        "Tab setup failed. Close it and try another tab.",
      );
    if (tab.page.isClosed())
      throw new BrowserActionException("switch_tab", "Tab closed before activation.");
    this.checkNavigation?.(tab.page.url());
    try {
      await tab.page.bringToFront();
    } catch {
      throw new BrowserActionException(
        "switch_tab",
        "Tab could not be activated. Use list_tabs to refresh.",
      );
    }
    if (tab.page.isClosed() || !this.entries.has(id))
      throw new BrowserActionException("switch_tab", "Tab closed during activation.");
    this.setActive(tab);
  }

  async closeTab(id: string): Promise<void> {
    const tab = this.entries.get(id);
    if (!tab || tab.page.isClosed())
      throw new BrowserActionException(
        "close_tab",
        "Tab is no longer available. Use list_tabs to refresh.",
      );
    if (id === this.activeId && this.history.length < 2) {
      throw new BrowserActionException(
        "close_tab",
        "Keep the active tab open until another tab has been visited.",
      );
    }
    if (id === this.activeId) {
      const previous = this.entries.get(this.history.at(-2) ?? "");
      if (previous) this.checkNavigation?.(previous.page.url());
    }
    try {
      await tab.page.close();
    } catch {
      throw new BrowserActionException(
        "close_tab",
        "Unable to close the tab. Use list_tabs to refresh.",
      );
    }
    this.remove(id);
  }

  clear(): void {
    this.entries.clear();
    this.history = [];
    this.activeId = null;
    // IDs are never reused, even if the browser is restarted.
    this.checkNavigation = undefined;
    this.onTabOpened = undefined;
    this.onActiveTabChanged = undefined;
  }
}
