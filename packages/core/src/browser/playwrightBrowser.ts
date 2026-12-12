import {
  firefox,
  chromium,
  webkit,
  Browser as PlaywrightOriginalBrowser,
  BrowserContext,
  Page,
  LaunchOptions,
  BrowserContextOptions,
  ConnectOptions,
  Locator,
  errors as playwrightErrors,
} from "playwright";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  AriaBrowser,
  FileUploadConfig,
  FieldMetadata,
  FormSubmissionTrigger,
  LinkUrl,
  FormSubmissionContext,
  LoadState,
  PageAction,
  TemporaryTab,
} from "./ariaBrowser.js";
import { PlaywrightBlocker } from "@ghostery/adblocker-playwright";
import fetch from "cross-fetch";
import { PlaywrightTabs } from "./playwrightTabs.js";
import TurndownService from "turndown";
import {
  InvalidRefException,
  BrowserActionException,
  BrowserDisconnectedError,
  NavigationTimeoutException,
  NavigationNetworkException,
} from "../errors.js";
import { NavigationRetryConfig, calculateTimeout } from "./navigationRetry.js";
import { getConfigDefaults } from "../config/defaults.js";
import { createNavigationRetryConfig } from "../utils/configMerge.js";
import { ARIA_TREE_SCRIPT } from "./ariaTree/bundle.js";
import {
  withSpan,
  SpanStatusCode,
  SpanName,
  recordSanitizedException,
} from "../telemetry/tracing.js";

export interface PlaywrightBrowserOptions {
  /** Opt in to agent-managed tabs and popup discovery (default: false, maximum 10 tabs). */
  enableTabs?: boolean;
  /** Browser type to use (defaults to 'firefox') */
  browser?: "firefox" | "chrome" | "chromium" | "safari" | "webkit" | "edge";
  /** Enable ad blocking using Ghostery's adblocker */
  blockAds?: boolean;
  /** Block specific resource types to improve performance */
  blockResources?: Array<"image" | "stylesheet" | "font" | "media" | "manifest">;
  /** Bypass Content Security Policy (maps to contextOptions.bypassCSP) */
  bypassCSP?: boolean;
  /** Browser channel to use (e.g. 'chrome', 'msedge', 'chrome-beta', 'firefox') */
  channel?: string;
  /** Path to a browser executable to use instead of the bundled browser (maps to launchOptions.executablePath) */
  executablePath?: string;
  /** Run browser in headless mode (maps to launchOptions.headless) */
  headless?: boolean;
  /** Proxy server URL (http://host:port, https://host:port, socks5://host:port) */
  proxyServer?: string;
  /** Proxy authentication username */
  proxyUsername?: string;
  /** Proxy authentication password */
  proxyPassword?: string;
  /** Chrome DevTools Protocol endpoint URL (chromium browsers only) */
  pwCdpEndpoint?: string;
  /** Ordered list of CDP endpoint URLs to try in sequence (chromium only, takes precedence over pwCdpEndpoint) */
  pwCdpEndpoints?: string[];
  /** Retry/backoff configuration for CDP connection attempts (chromium only) */
  cdpConnectRetry?: Partial<CdpConnectRetryConfig>;
  /** Called when a CDP endpoint fails and the next one is being tried */
  onCdpEndpointCycle?: (attempt: number, error: Error) => void;
  /** Called when a CDP endpoint is successfully connected to */
  onCdpEndpointConnected?: (endpointIndex: number, total: number) => void;
  /** Playwright endpoint URL to connect to remote browser */
  pwEndpoint?: string;
  /** Navigation retry configuration */
  navigationRetry?: Partial<NavigationRetryConfig>;
  /** Timeout for page load and element actions in milliseconds (default: 30000) */
  actionTimeoutMs?: number;
  /**
   * Timeout for evaluating the aria-tree script in a single frame, in milliseconds
   * (default: 5000). Bounds an otherwise unbounded Playwright `evaluate` so an
   * unresponsive frame can't hang the snapshot. A child frame that exceeds it is skipped;
   * a main-frame timeout surfaces as an error (the page's own document is unusable).
   * Primarily a testability seam; rarely needs overriding in production.
   */
  ariaFrameEvaluateTimeoutMs?: number;
  /** Explicit local filesystem allowlist for file uploads. Empty/false disables uploads. */
  allowFileUpload?: false | FileUploadConfig;
}

export interface ExtendedPlaywrightBrowserOptions extends PlaywrightBrowserOptions {
  /** Playwright browser launch options (passed directly to browser.launch()) */
  launchOptions?: LaunchOptions;
  /** Playwright browser context options (passed directly to browser.newContext()) */
  contextOptions?: BrowserContextOptions;
  /** Playwright connect options (passed directly to browser.connect()) */
  connectOptions?: ConnectOptions;
}

/**
 * PlaywrightBrowser - Browser implementation using Playwright's accessibility features
 */
/** Timeout per CDP endpoint connection attempt in milliseconds */
const CDP_CONNECTION_TIMEOUT_MS = 5_000;

/**
 * Retry/backoff settings for CDP connection attempts. Each endpoint is retried up to
 * `maxAttempts` times on transient connection errors before failing over to the next
 * endpoint (a retry is a "failover-to-self"). Backoff is exponential with jitter,
 * capped at `backoffMaxMs`.
 */
export interface CdpConnectRetryConfig {
  /** Max connection attempts per endpoint (>= 1) */
  maxAttempts: number;
  /** Base delay for exponential backoff, in milliseconds */
  backoffBaseMs: number;
  /** Cap on backoff delay, in milliseconds */
  backoffMaxMs: number;
}

/** Resolve a partial retry config against schema defaults, ignoring undefined overrides. */
function resolveCdpConnectRetryConfig(
  partial?: Partial<CdpConnectRetryConfig>,
): CdpConnectRetryConfig {
  const defaults = getConfigDefaults();
  return {
    maxAttempts: Math.max(1, partial?.maxAttempts ?? defaults.cdp_connect_max_attempts),
    backoffBaseMs: partial?.backoffBaseMs ?? defaults.cdp_connect_backoff_base_ms,
    backoffMaxMs: partial?.backoffMaxMs ?? defaults.cdp_connect_backoff_max_ms,
  };
}

/**
 * Timeout for evaluating the aria-tree script in a single frame, in milliseconds.
 *
 * Playwright's `evaluate` has no timeout option and is not governed by
 * `setDefaultTimeout`. A hostile or unresponsive iframe (e.g. a busy ad frame whose
 * main thread never yields) can leave `frame.evaluate` pending forever — neither
 * resolving nor rejecting — which hangs the page snapshot and, in turn, the whole agent.
 * Bounding each evaluate lets us skip such a frame instead of freezing.
 */
const ARIA_FRAME_EVALUATE_TIMEOUT_MS = 5_000;

/**
 * Race a promise against a timeout. Rejects with `Error(message)` if `ms` elapses before
 * `promise` settles. The timer is always cleared, so no timer handle leaks on the happy
 * path.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

type TemporaryTabScope = {
  pages: Set<Page>;
  closing: boolean;
  closingPages: WeakSet<Page>;
  pendingCloses: Set<Promise<void>>;
};

export class PlaywrightBrowser implements AriaBrowser {
  public browserName: string;
  public channel: string | undefined;
  private browser: PlaywrightOriginalBrowser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private blocker: PlaywrightBlocker | null = null;
  private readonly tabManager = new PlaywrightTabs(
    async (page) => {
      page.setDefaultTimeout(this.actionTimeoutMs);
      await this.setupPageBlocking(page);
    },
    (page) => {
      this.page = page;
    },
  );
  private readonly temporaryScopes = new WeakMap<Page, TemporaryTabScope>();
  private readonly pendingPageClassifications = new Set<Promise<void>>();
  private readonly openingTemporaryPages = new Set<Promise<Page>>();

  get tabs(): PlaywrightTabs | undefined {
    return this.options.enableTabs ? this.tabManager : undefined;
  }

  // Timeout for page load and element actions (configurable)
  private readonly actionTimeoutMs: number;

  // Timeout for the aria-tree evaluate in a single frame (configurable)
  private readonly ariaFrameEvaluateTimeoutMs: number;

  // Navigation retry configuration
  private readonly navigationConfig: NavigationRetryConfig;

  // CDP endpoint failover state
  private readonly cdpEndpoints: string[];
  private readonly cdpConnectRetry: CdpConnectRetryConfig;
  private nextStartIndex: number = 0;

  /** Called when a CDP endpoint fails and the next one is being tried. Can be set after construction. */
  public onCdpEndpointCycle: ((attempt: number, error: Error) => void) | undefined;
  /** Called when a CDP endpoint is successfully connected to. Can be set after construction. */
  public onCdpEndpointConnected: ((endpointIndex: number, total: number) => void) | undefined;

  constructor(private options: ExtendedPlaywrightBrowserOptions = {}) {
    this.browserName = `playwright:${this.options.browser ?? "firefox"}`;
    this.channel = this.options.channel ?? this.getDefaultChannel();

    // Initialize action timeout from options or use default
    this.actionTimeoutMs = options.actionTimeoutMs ?? getConfigDefaults().action_timeout_ms;

    // Initialize per-frame aria-tree evaluate timeout from options or use default
    this.ariaFrameEvaluateTimeoutMs =
      options.ariaFrameEvaluateTimeoutMs ?? ARIA_FRAME_EVALUATE_TIMEOUT_MS;

    // Initialize navigation retry config with defaults and overrides
    // Uses createNavigationRetryConfig which safely handles undefined values
    this.navigationConfig = createNavigationRetryConfig(options.navigationRetry);

    // Normalize singular → plural for CDP endpoints
    this.cdpEndpoints = options.pwCdpEndpoints?.length
      ? options.pwCdpEndpoints
      : options.pwCdpEndpoint
        ? [options.pwCdpEndpoint]
        : [];

    // Resolve CDP connect retry/backoff config (defaults safely applied)
    this.cdpConnectRetry = resolveCdpConnectRetryConfig(options.cdpConnectRetry);

    // Initialize callbacks from options (can also be set directly after construction)
    this.onCdpEndpointCycle = options.onCdpEndpointCycle;
    this.onCdpEndpointConnected = options.onCdpEndpointConnected;
  }

  private assertBrowserConnected(): void {
    if (this.browser && !this.browser.isConnected())
      throw new BrowserDisconnectedError("Browser connection closed");
  }

  private throwNoActivePage(): never {
    this.assertBrowserConnected();
    if (this.tabs && this.context)
      throw new BrowserActionException(
        "page",
        "No active tab. Use list_tabs and switch_tab to select an open tab.",
      );
    throw new Error("Browser not started");
  }

  get pwEndpoint(): string | undefined {
    return this.options.pwEndpoint;
  }

  /** Returns the currently active CDP endpoint (the last one successfully connected to) */
  get pwCdpEndpoint(): string | undefined {
    if (this.nextStartIndex === 0) return undefined;
    return this.cdpEndpoints[this.nextStartIndex - 1];
  }

  /** Returns the full list of configured CDP endpoints */
  get pwCdpEndpoints(): readonly string[] {
    return this.cdpEndpoints;
  }

  get proxyServer(): string | undefined {
    return this.options.proxyServer;
  }

  /**
   * Get the default channel based on browser type
   */
  private getDefaultChannel(): string | undefined {
    const browserType = this.options.browser ?? "firefox";

    switch (browserType) {
      case "edge":
        // Edge uses the "msedge" channel in Playwright
        return "msedge";
      case "chrome":
        return "chrome";
      case "firefox":
        return "firefox";
      case "chromium":
      case "safari":
      case "webkit":
      default:
        // These browsers don't use channels or use bundled versions
        return undefined;
    }
  }

  /**
   * Maps Pilo's top-level options into the appropriate Playwright options
   * Top-level options take precedence over Playwright options
   */
  private mapOptionsToPlaywright(): {
    launchOptions: LaunchOptions;
    contextOptions: BrowserContextOptions;
    connectOptions: ConnectOptions;
  } {
    const launchOptions: LaunchOptions = {
      headless: false, // Pilo default
      channel: this.options.channel ?? this.getDefaultChannel(),
      ...this.options.launchOptions, // User-provided Playwright options
    };

    // Filter out empty args to avoid Playwright issues
    if (launchOptions.args) {
      launchOptions.args = launchOptions.args.filter((arg) => !!arg);
    }

    const contextOptions: BrowserContextOptions = {
      ...this.options.contextOptions, // User-provided Playwright options
    };

    const connectOptions: ConnectOptions = {
      ...this.options.connectOptions, // User-provided Playwright options
    };

    // Top-level options override Playwright options (clear precedence)
    if (this.options.headless !== undefined) {
      launchOptions.headless = this.options.headless;
    }
    if (this.options.bypassCSP !== undefined) {
      contextOptions.bypassCSP = this.options.bypassCSP;
    }
    if (this.options.channel !== undefined) {
      launchOptions.channel = this.options.channel;
    }
    if (this.options.executablePath !== undefined) {
      launchOptions.executablePath = this.options.executablePath;
    }
    if (this.options.proxyServer) {
      launchOptions.proxy = {
        server: this.options.proxyServer,
        ...(this.options.proxyUsername && { username: this.options.proxyUsername }),
        ...(this.options.proxyPassword && { password: this.options.proxyPassword }),
      };
    }

    return { launchOptions, contextOptions, connectOptions };
  }

  async start(): Promise<void> {
    if (this.browser) {
      throw new Error("Browser already started. Call shutdown() first.");
    }

    // Map all options upfront for clear precedence
    const { launchOptions, contextOptions, connectOptions } = this.mapOptionsToPlaywright();

    // Determine which browser to use
    const browserType = this.options.browser ?? "firefox";

    // Single switch to handle both launch and connect cases
    switch (browserType) {
      case "firefox":
        this.browser = this.options.pwEndpoint
          ? await firefox.connect(this.options.pwEndpoint, connectOptions)
          : await firefox.launch(launchOptions);
        break;

      case "chrome":
      case "chromium":
        if (this.cdpEndpoints.length > 0) {
          this.browser = await this.connectOverCDPWithFailover(connectOptions);
        } else if (this.options.pwEndpoint) {
          this.browser = await chromium.connect(this.options.pwEndpoint, connectOptions);
        } else {
          this.browser = await chromium.launch(launchOptions);
        }
        break;

      case "safari":
      case "webkit":
        this.browser = this.options.pwEndpoint
          ? await webkit.connect(this.options.pwEndpoint, connectOptions)
          : await webkit.launch(launchOptions);
        break;

      case "edge":
        // Edge uses chromium with channel setting (defaults to "msedge")
        if (this.cdpEndpoints.length > 0) {
          this.browser = await this.connectOverCDPWithFailover(connectOptions);
        } else if (this.options.pwEndpoint) {
          this.browser = await chromium.connect(this.options.pwEndpoint, connectOptions);
        } else {
          this.browser = await chromium.launch(launchOptions);
        }
        break;

      default:
        throw new Error(`Unsupported browser: ${browserType}`);
    }

    // Setup context
    this.context = await this.browser.newContext(contextOptions);

    // Context routing also covers the first request of a popup, before its page event.
    if (this.options.enableTabs) await this.setupResourceBlocking(this.context);
    this.page = await this.context.newPage();

    // Set consistent default timeout for all operations
    this.page.setDefaultTimeout(this.actionTimeoutMs);

    // Initialize ad blocker once (reused for temporary tabs)
    if (this.options.blockAds) {
      this.blocker = await PlaywrightBlocker.fromPrebuiltAdsAndTracking(fetch);
    }

    await this.setupPageBlocking(this.page);
    if (this.tabs) {
      this.tabManager.register(this.page, true);
      const context = this.context;
      context.on("page", (page) => {
        const pending = [...this.openingTemporaryPages];
        const classification = Promise.allSettled(pending).then(async () => {
          const opener = await page.opener();
          const scope =
            this.temporaryScopes.get(page) ??
            (opener ? this.temporaryScopes.get(opener) : undefined);
          if (scope) this.trackTemporaryPage(page, scope);
          else if (this.context === context) this.tabManager.register(page);
        });
        this.pendingPageClassifications.add(classification);
        void classification
          .catch(() => page.close().catch(() => {}))
          .finally(() => this.pendingPageClassifications.delete(classification));
      });
    }
  }

  /**
   * Apply ad blocking and resource blocking to a page.
   * Used for both the main page and temporary tabs.
   */
  private async setupPageBlocking(page: Page): Promise<void> {
    if (this.blocker) {
      await this.blocker.enableBlockingInPage(page);
    }

    await this.setupResourceBlocking(page);
  }

  private async setupResourceBlocking(page: Page | BrowserContext): Promise<void> {
    if (this.options.blockResources && this.options.blockResources.length > 0) {
      await page.route("**/*", async (route) => {
        try {
          const request = route.request();
          const resourceType = request.resourceType();

          if (this.options.blockResources!.includes(resourceType as any)) {
            await route.abort();
          } else {
            await route.continue();
          }
        } catch (error) {
          try {
            await route.continue();
          } catch (continueError) {
            // Route may already be handled, ignore
          }
        }
      });
    }
  }

  async shutdown(): Promise<void> {
    try {
      if (this.browser) {
        await this.browser.close();
      }
    } catch (error) {
      // Continue with cleanup even if close() fails
    } finally {
      this.tabManager.clear();
      this.browser = null;
      this.context = null;
      this.page = null;
      this.blocker = null;
    }
  }

  /**
   * Navigate to URL with retry on timeout/network errors
   */
  async goto(url: string): Promise<void> {
    if (!this.page) this.throwNoActivePage();
    return withSpan(
      SpanName.BROWSER_NAVIGATE,
      { attributes: { "pilo.browser.url": url } },
      async (span) => {
        try {
          await this.executeNavigationWithRetry(
            (timeoutMs) => this.performGoto(url, timeoutMs),
            url,
          );
        } catch (error) {
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: error instanceof Error ? error.constructor.name : "Unknown",
          });
          recordSanitizedException(span, error);
          throw error;
        }
      },
    );
  }

  /**
   * Go back with retry on timeout/network errors
   */
  async goBack(): Promise<void> {
    if (!this.page) this.throwNoActivePage();
    await this.executeNavigationWithRetry(
      (timeoutMs) => this.performGoBack(timeoutMs),
      "history.back()",
    );
  }

  /**
   * Go forward with retry on timeout/network errors
   */
  async goForward(): Promise<void> {
    if (!this.page) this.throwNoActivePage();
    await this.executeNavigationWithRetry(
      (timeoutMs) => this.performGoForward(timeoutMs),
      "history.forward()",
    );
  }

  /**
   * Execute navigation with tiered retry logic.
   * Retries on timeout errors and network errors (net::ERR_*).
   */
  private async executeNavigationWithRetry(
    operation: (timeoutMs: number) => Promise<void>,
    url: string,
  ): Promise<void> {
    const maxAttempts = this.navigationConfig.maxAttempts;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const timeoutMs = calculateTimeout(attempt, this.navigationConfig);

      try {
        await operation(timeoutMs);
        return; // Success
      } catch (error) {
        const isTimeout = error instanceof playwrightErrors.TimeoutError;
        const isNetworkError = error instanceof Error && this.isNetworkError(error);
        const isRetryable = isTimeout || isNetworkError;

        if (!isRetryable) {
          throw error;
        }

        // Last attempt - throw appropriate exception
        if (attempt >= maxAttempts) {
          if (isTimeout) {
            throw new NavigationTimeoutException(url, timeoutMs, { attempt, maxAttempts });
          } else {
            throw new NavigationNetworkException(url, (error as Error).message, {
              attempt,
              maxAttempts,
            });
          }
        }

        // More attempts remaining - call retry callback and continue
        if (this.navigationConfig.onRetry) {
          const nextTimeout = calculateTimeout(attempt + 1, this.navigationConfig);
          this.navigationConfig.onRetry(attempt, error as Error, nextTimeout);
        }
      }
    }
  }

  /**
   * Connect over CDP with per-endpoint retry (exponential backoff + jitter) and failover
   * across endpoints. The index wraps modulo from `nextStartIndex` so each call gets a
   * fresh budget — a single-endpoint reconnect (nextStartIndex already past 0) still
   * retries that endpoint instead of looping zero times. Every connect failure is retried
   * (bounded): Playwright flattens connect errors to message-only `Error`s with no
   * structured codes, and connecting is idempotent, so classifying is unsound — we retry
   * all. On success nextStartIndex advances so a later restart prefers the next endpoint.
   */
  private async connectOverCDPWithFailover(
    connectOptions: ConnectOptions,
  ): Promise<PlaywrightOriginalBrowser> {
    const total = this.cdpEndpoints.length;
    const { maxAttempts } = this.cdpConnectRetry;

    for (let visited = 0; visited < total; visited++) {
      const index = (this.nextStartIndex + visited) % total;
      const endpoint = this.cdpEndpoints[index];
      const isLastEndpoint = visited === total - 1;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const browser = await chromium.connectOverCDP(endpoint, {
            ...connectOptions,
            timeout: CDP_CONNECTION_TIMEOUT_MS,
          });
          this.nextStartIndex = index + 1;
          this.onCdpEndpointConnected?.(index + 1, total);
          return browser;
        } catch (err) {
          if (attempt < maxAttempts) {
            await this.delay(this.backoffDelayMs(attempt));
            continue;
          }
          if (!isLastEndpoint) {
            const error = err instanceof Error ? err : new Error(String(err));
            this.onCdpEndpointCycle?.(index + 1, error);
          }
        }
      }
    }

    throw new Error(`All ${total} CDP endpoint(s) failed. Giving up.`);
  }

  /** Exponential backoff with full jitter for the 1-based attempt, capped at backoffMaxMs. */
  private backoffDelayMs(attempt: number): number {
    const { backoffBaseMs, backoffMaxMs } = this.cdpConnectRetry;
    const exponential = backoffBaseMs * 2 ** (attempt - 1);
    const capped = Math.min(exponential, backoffMaxMs);
    return Math.floor(Math.random() * capped);
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Returns true for errors that indicate the CDP browser session was closed
   * while the agent was mid-task. Triggers browser restart rather than ordinary
   * error handling.
   */
  private isBrowserDisconnectedError(error: Error): boolean {
    return (
      error.message.includes("Target page, context or browser has been closed") ||
      error.constructor.name === "TargetClosedError"
    );
  }

  /**
   * Check if an error is a retryable network error.
   * Covers Chromium (net::ERR_*) and Firefox (NS_ERROR_*, NS_BINDING_*) patterns.
   */
  private isNetworkError(error: Error): boolean {
    const message = error.message;
    return (
      message.includes("net::") || // Chromium: net::ERR_CONNECTION_REFUSED, etc.
      message.includes("NS_ERROR_") || // Firefox: NS_ERROR_NET_RESET, etc.
      message.includes("NS_BINDING_") // Firefox: NS_BINDING_ABORTED, etc.
    );
  }

  private async resolveAllowedUploadPath(inputPath: string): Promise<string> {
    const uploadConfig = this.options.allowFileUpload;
    if (!uploadConfig || uploadConfig.allowedPaths.length === 0) {
      throw new BrowserActionException("upload_file", "upload_disabled");
    }

    const resolvedPath = path.resolve(inputPath);
    let stat;
    try {
      stat = await fs.stat(resolvedPath);
    } catch {
      throw new BrowserActionException("upload_file", "upload_path_not_file");
    }

    if (!stat.isFile()) {
      throw new BrowserActionException("upload_file", "upload_path_not_file");
    }

    const realPath = await fs.realpath(resolvedPath);
    for (const allowedRoot of uploadConfig.allowedPaths) {
      try {
        const realRoot = await fs.realpath(path.resolve(allowedRoot));
        const relative = path.relative(realRoot, realPath);
        if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
          return realPath;
        }
      } catch {
        // Ignore missing or unreadable allowlist roots. They simply cannot match.
      }
    }

    throw new BrowserActionException("upload_file", "upload_path_not_allowed");
  }

  private async resolveFileInputLocator(locator: Locator): Promise<Locator> {
    const isDirectFileInput = await locator.evaluate((element) => {
      return element instanceof HTMLInputElement && element.type.toLowerCase() === "file";
    });
    if (isDirectFileInput) return locator;

    const nestedFileInput = locator.locator('input[type="file"]').first();
    if ((await nestedFileInput.count()) > 0) return nestedFileInput;

    throw new BrowserActionException("upload_file", "upload_target_not_file_input");
  }

  /**
   * Internal goto implementation
   */
  private async performGoto(url: string, timeoutMs: number): Promise<void> {
    await this.page!.goto(url, {
      waitUntil: "commit",
      timeout: timeoutMs,
    });
    await this.ensureOptimizedPageLoad();
  }

  /**
   * Internal goBack implementation
   */
  private async performGoBack(timeoutMs: number): Promise<void> {
    await this.page!.goBack({
      waitUntil: "commit",
      timeout: timeoutMs,
    });
    await this.ensureOptimizedPageLoad();
  }

  /**
   * Internal goForward implementation
   */
  private async performGoForward(timeoutMs: number): Promise<void> {
    await this.page!.goForward({
      waitUntil: "commit",
      timeout: timeoutMs,
    });
    await this.ensureOptimizedPageLoad();
  }

  // Private helper method to ensure page is usable with appropriate timeouts
  private async ensureOptimizedPageLoad(): Promise<void> {
    if (!this.page) this.throwNoActivePage();

    try {
      // 1. Wait for DOM to be ready - this is critical for interactivity.
      // Bounded by actionTimeoutMs: a page (or SPA soft-nav) that never reaches
      // domcontentloaded must not hang the agent. On timeout we continue, since the
      // page may still be interactive and the load wait + settle below still run.
      await this.page.waitForLoadState("domcontentloaded", {
        timeout: this.actionTimeoutMs,
      });
    } catch (error) {
      // Still continue since we might be able to interact with what's loaded
    }

    // 2. Try to wait for full load, but don't block forever
    // We catch and ignore timeout errors since the page is usable after domcontentloaded
    try {
      await this.page.waitForLoadState("load", {
        timeout: this.actionTimeoutMs,
      });
    } catch (error) {
      // Page load timed out - continue anyway
    }

    // 3. Wait 1 second for page to settle (animations, dynamic content, etc.)
    await this.page.waitForTimeout(1000);
  }

  async getUrl(): Promise<string> {
    if (!this.page) this.assertBrowserConnected();
    if (!this.page && this.tabs && this.context) return "about:blank";
    if (!this.page) this.throwNoActivePage();
    return this.page.url();
  }

  async getTitle(): Promise<string> {
    if (!this.page) this.assertBrowserConnected();
    if (!this.page && this.tabs && this.context) return "No active tab";
    if (!this.page) this.throwNoActivePage();
    return this.page.title();
  }

  async getTreeWithRefs(): Promise<string> {
    if (!this.page) this.assertBrowserConnected();
    if (!this.page && this.tabs && this.context)
      return "No active tab. Use list_tabs and switch_tab, or abort if no tabs remain.";
    if (!this.page) this.throwNoActivePage();
    return withSpan(SpanName.BROWSER_SNAPSHOT, {}, async (span) => {
      try {
        return await this.getTreeWithRefsImpl();
      } catch (error) {
        if (error instanceof Error && this.isBrowserDisconnectedError(error)) {
          const disconnectError = new BrowserDisconnectedError(error.message);
          span.setStatus({ code: SpanStatusCode.ERROR, message: "BrowserDisconnectedError" });
          recordSanitizedException(span, disconnectError);
          throw disconnectError;
        }
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: error instanceof Error ? error.constructor.name : "Unknown",
        });
        recordSanitizedException(span, error);
        throw error;
      }
    });
  }

  private async getTreeWithRefsImpl(): Promise<string> {
    const prefix = this.tabs ? `${this.tabManager.activeTabId}:E` : "E";
    // Inject the ariaTree bundle and generate snapshot in the main frame.
    // Bounded by a timeout so an unresponsive page can't hang the snapshot forever; a
    // main-frame timeout is a real failure and propagates to getTreeWithRefs's wrapper.
    const mainResult = await withTimeout(
      this.page!.evaluate(
        ({ script, prefix }) => {
          // Idempotent injection guard
          const win = window as any;
          if (!win.__piloAriaTree) {
            const fn = new Function(script);
            fn();
            win.__piloAriaTree = (globalThis as any).__piloAriaTree;
          }
          const counter = { value: 0, prefix };
          const yaml: string = win.__piloAriaTree.generateAndRenderAriaTree(document.body, counter);
          return { yaml, counterValue: counter.value };
        },
        { script: ARIA_TREE_SCRIPT, prefix },
      ),
      this.ariaFrameEvaluateTimeoutMs,
      `aria-tree main-frame evaluate timed out after ${this.ariaFrameEvaluateTimeoutMs}ms`,
    );

    // Handle cross-origin iframes via Playwright's frame API
    const frames = this.page!.frames();
    const childYamls: string[] = [];
    let counter = mainResult.counterValue;

    for (const frame of frames) {
      // Skip the main frame
      if (frame === this.page!.mainFrame()) continue;

      try {
        // Bounded by a timeout: a busy/unresponsive ad iframe can otherwise leave
        // frame.evaluate pending forever (Playwright's evaluate has no timeout).
        const frameResult = await withTimeout(
          frame.evaluate(
            ({ script, counterStart, prefix }) => {
              const win = window as any;
              if (!win.__piloAriaTree) {
                const fn = new Function(script);
                fn();
                win.__piloAriaTree = (globalThis as any).__piloAriaTree;
              }
              const counter = { value: counterStart, prefix };
              const yaml: string = win.__piloAriaTree.generateAndRenderAriaTree(
                document.body,
                counter,
              );
              return { yaml, counterValue: counter.value };
            },
            { script: ARIA_TREE_SCRIPT, counterStart: counter, prefix },
          ),
          this.ariaFrameEvaluateTimeoutMs,
          `aria-tree frame evaluate timed out after ${this.ariaFrameEvaluateTimeoutMs}ms`,
        );
        if (frameResult.yaml) {
          childYamls.push(frameResult.yaml);
          counter = frameResult.counterValue;
        }
      } catch {
        // Cross-origin frame, detached frame, or an evaluate that timed out — skip it.
      }
    }

    // Combine main frame and cross-origin iframe YAMLs
    if (childYamls.length) {
      return mainResult.yaml + "\n" + childYamls.join("\n");
    }
    return mainResult.yaml;
  }

  /**
   * Gets simplified HTML with noise elements removed in browser context.
   * Reduces payload size by removing elements we don't need.
   */
  async getSimpleHtml(): Promise<string> {
    if (!this.page) this.throwNoActivePage();
    return PlaywrightBrowser.getSimpleHtmlFromPage(this.page);
  }

  async getMarkdown(): Promise<string> {
    if (!this.page) this.throwNoActivePage();
    return PlaywrightBrowser.pageToMarkdown(this.page);
  }

  /**
   * Strip noise elements and return innerHTML. Single source of truth
   * for HTML simplification — used by getSimpleHtml() and pageToMarkdown().
   */
  private static async getSimpleHtmlFromPage(page: Page): Promise<string> {
    return page.evaluate(() => {
      const body = document.body || document.documentElement;
      if (!body) return "";
      const clone = body.cloneNode(true) as Element;
      clone.querySelectorAll("head, script, style, noscript").forEach((el) => el.remove());
      return clone.innerHTML;
    });
  }

  /**
   * Convert a page's HTML to markdown, stripping noise elements first.
   */
  private static async pageToMarkdown(page: Page): Promise<string> {
    const html = await PlaywrightBrowser.getSimpleHtmlFromPage(page);

    const turndown = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      emDelimiter: "*",
      strongDelimiter: "**",
    });

    return turndown.turndown(html);
  }

  async getScreenshot(options?: { withMarks?: boolean }): Promise<Buffer> {
    if (!this.page) this.throwNoActivePage();
    return withSpan(SpanName.BROWSER_SCREENSHOT, {}, async (span) => {
      try {
        // Apply SoM overlay before screenshot if requested.
        // Failures are non-fatal — a plain screenshot is still useful.
        if (options?.withMarks) {
          try {
            await this.page!.evaluate(() => {
              const win = window as any;
              win.__piloAriaTree?.applySetOfMarks?.();
            });
          } catch {
            // Can fail if page navigated or ariaTree bundle wasn't injected yet
          }
        }

        try {
          return await this.page!.screenshot({
            fullPage: true,
            type: "jpeg",
            quality: 80,
            scale: "css",
          });
        } catch (error) {
          if (error instanceof Error && this.isBrowserDisconnectedError(error)) {
            throw new BrowserDisconnectedError(error.message);
          }
          throw error;
        } finally {
          if (options?.withMarks) {
            try {
              await this.page!.evaluate(() => {
                const win = window as any;
                win.__piloAriaTree?.removeSetOfMarks?.();
              });
            } catch {
              // Page may have navigated between screenshot and cleanup
            }
          }
        }
      } catch (error) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: error instanceof Error ? error.constructor.name : "Unknown",
        });
        recordSanitizedException(span, error);
        throw error;
      }
    });
  }

  async waitForLoadState(state: LoadState, options?: { timeout?: number }): Promise<void> {
    if (!this.page) this.throwNoActivePage();
    try {
      await this.page.waitForLoadState(state, options);
    } catch (error) {
      throw error; // Re-throw to allow caller to handle
    }
  }

  /**
   * Validates that an element reference exists on the current page
   * @param ref The element reference to validate
   * @returns The locator for the valid element
   * @throws InvalidRefException if the element doesn't exist
   */
  private async validateElementRef(ref: string): Promise<Locator> {
    if (
      this.tabs &&
      (!ref.startsWith(`${this.tabManager.activeTabId}:E`) || !/^T[0-9]+:E[0-9]+$/.test(ref))
    )
      throw new InvalidRefException(ref);
    if (!this.page) this.throwNoActivePage();

    const locator = this.page.locator(`[data-pilo-ref="${ref}"]`);
    const count = await locator.count();

    if (count === 1) return locator;

    if (count > 1) {
      // This shouldn't happen with data-pilo-ref, but let's be defensive
      throw new InvalidRefException(
        ref,
        `Multiple elements found with reference '${ref}'. This may indicate a page structure issue.`,
      );
    }

    // count === 0: the attribute is gone (commonly stripped by React reconciliation
    // after our snapshot set it). Fall back to the JS-side __piloRefMap which holds
    // direct Element references that survive attribute strips. We re-attach the
    // attribute so the subsequent locator query (and any future lookup in this
    // iteration) finds the element via the existing selector path.
    //
    // The ownerDocument check restricts recovery to the main frame's document.
    // Same-origin iframe elements may be in __piloRefMap (the snapshot walks them
    // inline) but cannot be located by page.locator(...) — that searches the main
    // frame only. Recovering them would push the failure to click time as an
    // opaque locator timeout instead of an immediate InvalidRefException.
    const reattached = await this.page.evaluate((r) => {
      const map = (globalThis as { __piloRefMap?: Map<string, Element> }).__piloRefMap;
      const el = map?.get(r);
      if (!el || !el.isConnected || el.ownerDocument !== document) return false;
      el.setAttribute("data-pilo-ref", r);
      return true;
    }, ref);

    if (!reattached) throw new InvalidRefException(ref);

    // Re-validate the post-recovery locator with the same count() check the
    // happy path uses. Guards against a race where another reconciliation
    // pass strips the attribute again, or where setAttribute somehow lands
    // on multiple elements — both turn into the same loud failure as today.
    const recoveredLocator = this.page.locator(`[data-pilo-ref="${ref}"]`);
    const recoveredCount = await recoveredLocator.count();
    if (recoveredCount === 1) return recoveredLocator;
    if (recoveredCount > 1) {
      throw new InvalidRefException(
        ref,
        `Multiple elements found with reference '${ref}'. This may indicate a page structure issue.`,
      );
    }
    throw new InvalidRefException(ref);
  }

  async getRefIdentity(ref: string): Promise<{ role: string; name: string } | null> {
    if (!this.page) return null;
    try {
      return await this.page.evaluate(
        (refArg) =>
          (
            globalThis as unknown as {
              __piloIdentityMap?: Map<string, { role: string; name: string }>;
            }
          ).__piloIdentityMap?.get(refArg) ?? null,
        ref,
      );
    } catch {
      // The page may have navigated or torn down the identity map. Identity
      // is advisory for repetition detection — log nothing, just bail out.
      return null;
    }
  }

  async getLinkUrl(ref: string): Promise<LinkUrl | null> {
    const locator = await this.validateElementRef(ref);

    try {
      // `link.href` is resolved by the browser against the document base URL,
      // so callers never have to reconstruct absolute URLs themselves.
      return await locator.evaluate((element): LinkUrl | null => {
        const link = element.closest("a[href], area[href]") as
          HTMLAnchorElement | HTMLAreaElement | null;
        return link ? { url: link.href, rawHref: link.getAttribute("href") ?? "" } : null;
      });
    } catch (error) {
      throw new BrowserActionException(
        "getLinkUrl",
        `Failed to get link URL: ${error instanceof Error ? error.message : String(error)}`,
        { ref, originalError: error },
      );
    }
  }

  async getFieldMetadata(ref: string): Promise<FieldMetadata> {
    const locator = await this.validateElementRef(ref);

    try {
      return await locator.evaluate((element, elementRef): FieldMetadata => {
        const el = element as HTMLElement;
        const input = el instanceof HTMLInputElement ? el : null;
        const form = getElementForm(el);

        return {
          ref: elementRef,
          tagName: el.tagName.toLowerCase(),
          inputType: input?.type?.toLowerCase() ?? null,
          role: el.getAttribute("role"),
          name: getElementName(el),
          label: getElementLabel(el),
          placeholder: getElementPlaceholder(el),
          autocomplete: getElementAutocomplete(el),
          isContentEditable: el.isContentEditable,
          formId: form?.id || null,
          formAction: form?.action || null,
          formMethod: form?.method?.toLowerCase() || null,
        };

        function getElementForm(node: HTMLElement): HTMLFormElement | null {
          if (
            node instanceof HTMLInputElement ||
            node instanceof HTMLTextAreaElement ||
            node instanceof HTMLSelectElement ||
            node instanceof HTMLButtonElement
          ) {
            return node.form;
          }
          return node.closest("form");
        }

        function getElementName(node: HTMLElement): string | null {
          if (
            node instanceof HTMLInputElement ||
            node instanceof HTMLTextAreaElement ||
            node instanceof HTMLSelectElement ||
            node instanceof HTMLButtonElement
          ) {
            return node.name || null;
          }
          return node.getAttribute("name");
        }

        function getElementLabel(node: HTMLElement): string | null {
          const ariaLabel = node.getAttribute("aria-label");
          if (ariaLabel?.trim()) return ariaLabel.trim();

          const labelledBy = node.getAttribute("aria-labelledby");
          if (labelledBy) {
            const text = labelledBy
              .split(/\s+/)
              .map((id) => node.ownerDocument.getElementById(id)?.textContent?.trim() || "")
              .filter(Boolean)
              .join(" ");
            if (text) return text;
          }

          if ("labels" in node) {
            const labels = (node as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)
              .labels;
            const text = Array.from(labels || [])
              .map((label) => label.textContent?.trim() || "")
              .filter(Boolean)
              .join(" ");
            if (text) return text;
          }

          return null;
        }

        function getElementPlaceholder(node: HTMLElement): string | null {
          if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
            return node.placeholder || null;
          }
          return null;
        }

        function getElementAutocomplete(node: HTMLElement): string | null {
          if (
            node instanceof HTMLInputElement ||
            node instanceof HTMLTextAreaElement ||
            node instanceof HTMLSelectElement
          ) {
            return node.autocomplete || null;
          }
          return null;
        }
      }, ref);
    } catch (error) {
      throw new BrowserActionException(
        "getFieldMetadata",
        `Failed to get field metadata: ${error instanceof Error ? error.message : String(error)}`,
        { ref, originalError: error },
      );
    }
  }

  async getFormSubmissionContext(
    ref: string,
    trigger: FormSubmissionTrigger = "click",
  ): Promise<FormSubmissionContext | null> {
    const locator = await this.validateElementRef(ref);

    try {
      return await locator.evaluate(
        (element, { submitterRef, trigger }): FormSubmissionContext | null => {
          const el = element as HTMLElement;
          if (!canSubmitForm(el, trigger)) return null;

          const form = getSubmissionForm(el);
          if (!form) return null;

          const fields = Array.from(form.elements)
            .filter(
              (field): field is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
                field instanceof HTMLInputElement ||
                field instanceof HTMLTextAreaElement ||
                field instanceof HTMLSelectElement,
            )
            .filter((field) => !field.disabled)
            .map((field) => ({
              ref: field.getAttribute("data-pilo-ref"),
              name: field.name || null,
              tagName: field.tagName.toLowerCase(),
              inputType: field instanceof HTMLInputElement ? field.type.toLowerCase() : null,
              autocomplete: "autocomplete" in field ? field.autocomplete || null : null,
            }));

          const submitterActionUrl = (() => {
            if (!(el instanceof HTMLButtonElement) && !(el instanceof HTMLInputElement))
              return null;
            if (el instanceof HTMLInputElement && el.type !== "submit" && el.type !== "image")
              return null;
            if (el instanceof HTMLButtonElement && el.type !== "submit") return null;
            if (!el.hasAttribute("formaction")) return null;
            return el.formAction || null;
          })();

          return {
            submitterRef,
            formId: form.id || null,
            actionUrl: form.action || null,
            submitterActionUrl,
            method: form.method?.toLowerCase() || null,
            fields,
          };

          function getSubmissionForm(node: HTMLElement): HTMLFormElement | null {
            if (
              node instanceof HTMLButtonElement ||
              node instanceof HTMLInputElement ||
              node instanceof HTMLTextAreaElement ||
              node instanceof HTMLSelectElement
            ) {
              return node.form;
            }
            return node.closest("form");
          }

          function canSubmitForm(node: HTMLElement, submitTrigger: FormSubmissionTrigger): boolean {
            if (submitTrigger === "click") {
              if (node instanceof HTMLButtonElement) {
                return node.type === "submit";
              }
              if (node instanceof HTMLInputElement) {
                return node.type === "submit" || node.type === "image";
              }
              return false;
            }

            if (node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement)
              return false;
            if (!(node instanceof HTMLInputElement)) return false;
            return ![
              "button",
              "checkbox",
              "color",
              "file",
              "hidden",
              "radio",
              "range",
              "reset",
              "submit",
            ].includes(node.type);
          }
        },
        { submitterRef: ref, trigger },
      );
    } catch (error) {
      throw new BrowserActionException(
        "getFormSubmissionContext",
        `Failed to get form submission context: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { ref, trigger, originalError: error },
      );
    }
  }

  async performAction(ref: string, action: PageAction, value?: string): Promise<void> {
    if (!this.page) this.throwNoActivePage();
    return withSpan(
      SpanName.BROWSER_PERFORM,
      {
        attributes: {
          "pilo.browser.action_type": String(action),
          ...(ref && { "pilo.browser.element_ref": ref }),
        },
      },
      async (span) => {
        try {
          try {
            // Always validate ref for any action that uses it
            // This ensures consistent error messages and early validation
            let locator: Locator | null = null;

            // Check if this action requires an element ref
            const requiresElement = this.actionRequiresElement(action);

            if (requiresElement) {
              // Validate and get the locator
              locator = await this.validateElementRef(ref);
              // Scroll element into view so developers can follow along in headed mode
              await locator.scrollIntoViewIfNeeded({ timeout: this.actionTimeoutMs });
            }

            switch (action) {
              // Element interactions
              case PageAction.Click:
                await locator!.click({ timeout: this.actionTimeoutMs });
                // Ensure page is usable after click that may cause navigation
                await this.ensureOptimizedPageLoad();
                break;

              case PageAction.Hover:
                await locator!.hover({ timeout: this.actionTimeoutMs });
                break;

              case PageAction.Fill:
                if (!value)
                  throw new BrowserActionException("fill", "Value required for fill action");
                await locator!.fill(value, { timeout: this.actionTimeoutMs });
                break;

              case PageAction.UploadFile: {
                if (!value) {
                  throw new BrowserActionException("upload_file", "upload_path_required");
                }
                const uploadPath = await this.resolveAllowedUploadPath(value);
                const fileInput = await this.resolveFileInputLocator(locator!);
                await fileInput.setInputFiles(uploadPath, { timeout: this.actionTimeoutMs });
                break;
              }

              case PageAction.Focus:
                await locator!.focus({ timeout: this.actionTimeoutMs });
                break;

              case PageAction.Check:
                await locator!.check({ timeout: this.actionTimeoutMs });
                break;

              case PageAction.Uncheck:
                await locator!.uncheck({ timeout: this.actionTimeoutMs });
                break;

              case PageAction.Select:
                if (!value)
                  throw new BrowserActionException("select", "Value required for select action");
                await locator!.selectOption(value, {
                  timeout: this.actionTimeoutMs,
                });
                // Forms might trigger page reloads on select
                await this.ensureOptimizedPageLoad();
                break;

              case PageAction.Enter:
                await locator!.press("Enter", { timeout: this.actionTimeoutMs });
                // Forms might trigger page reloads on enter
                await this.ensureOptimizedPageLoad();
                break;

              // Navigation and workflow (these don't need element refs)
              case PageAction.Wait:
                if (!value)
                  throw new BrowserActionException("wait", "Value required for wait action");
                const seconds = parseInt(value, 10);
                if (isNaN(seconds) || seconds < 0) {
                  throw new BrowserActionException(
                    "wait",
                    `Invalid wait time: ${value}. Must be a positive number.`,
                  );
                }
                await this.page!.waitForTimeout(seconds * 1000);
                break;

              case PageAction.Goto:
                if (!value)
                  throw new BrowserActionException("goto", "URL required for goto action");
                if (!value.trim()) throw new BrowserActionException("goto", "URL cannot be empty");
                await this.goto(value.trim());
                // Note: goto already calls ensureOptimizedPageLoad internally
                break;

              case PageAction.Back:
                await this.goBack();
                // Note: goBack already calls ensureOptimizedPageLoad internally
                break;

              case PageAction.Forward:
                await this.goForward();
                // Note: goForward already calls ensureOptimizedPageLoad internally
                break;

              case PageAction.Scroll:
                if (!value)
                  throw new BrowserActionException(
                    "scroll",
                    "Direction required for scroll action",
                  );
                await this.page!.evaluate((direction: string) => {
                  switch (direction) {
                    case "down":
                      window.scrollBy({ left: 0, top: window.innerHeight, behavior: "instant" });
                      return;
                    case "up":
                      window.scrollBy({ left: 0, top: -window.innerHeight, behavior: "instant" });
                      return;
                    case "top":
                      window.scrollTo({ left: 0, top: 0, behavior: "instant" });
                      return;
                    case "bottom":
                      window.scrollTo({
                        left: 0,
                        top: document.documentElement.scrollHeight,
                        behavior: "instant",
                      });
                      return;
                    default:
                      throw new Error(`Unsupported scroll direction: ${direction}`);
                  }
                }, value);
                // Settle window for lazy-loaded content: scroll commonly
                // triggers IntersectionObserver-driven loads that hadn't
                // resolved before our next aria snapshot. Tight timeout so
                // we don't burn turns on background telemetry traffic; the
                // catch makes this best-effort.
                await this.page!.waitForLoadState("networkidle", { timeout: 500 }).catch(() => {});
                break;

              case PageAction.Extract:
                // Extract is handled at a higher level in the automation flow
                // The browser implementation doesn't need to do anything
                break;

              case PageAction.Abort:
                // Abort is handled at a higher level in the automation flow
                // The browser implementation doesn't need to do anything
                break;

              case PageAction.Done:
                // This is a no-op in the browser implementation
                // It's handled at a higher level in the automation flow
                break;

              default:
                throw new BrowserActionException(String(action), `Unsupported action: ${action}`);
            }
          } catch (error) {
            // Re-throw browser exceptions as-is
            if (error instanceof InvalidRefException || error instanceof BrowserActionException) {
              throw error;
            }

            // Surface browser disconnects distinctly so WebAgent can trigger a restart
            if (error instanceof Error && this.isBrowserDisconnectedError(error)) {
              throw new BrowserDisconnectedError(error.message);
            }

            // Wrap other errors
            throw new BrowserActionException(
              String(action),
              `Failed to perform action: ${error instanceof Error ? error.message : String(error)}`,
              { originalError: error },
            );
          }
        } catch (error) {
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: error instanceof Error ? error.constructor.name : "Unknown",
          });
          recordSanitizedException(span, error);
          throw error;
        }
      },
    );
  }

  /** Keep descendants in their temporary operation, including after their opener closes. */
  private trackTemporaryPage(page: Page, scope: TemporaryTabScope): void {
    if (this.temporaryScopes.has(page)) return;
    this.temporaryScopes.set(page, scope);
    scope.pages.add(page);
    page.on("close", () => scope.pages.delete(page));
    // Keep tracking descendants even if their opener has already closed.
    page.on("popup", (popup) => this.trackTemporaryPage(popup, scope));
    if (scope.closing || scope.pages.size > 10) this.closeTemporaryPage(page, scope);
  }

  private queueTemporaryClose(scope: TemporaryTabScope, close: () => Promise<unknown>): void {
    const pending = Promise.resolve()
      .then(close)
      .then(
        () => {},
        () => {},
      );
    scope.pendingCloses.add(pending);
    void pending.finally(() => scope.pendingCloses.delete(pending));
  }

  private closeTemporaryPage(page: Page, scope: TemporaryTabScope): void {
    if (scope.closingPages.has(page)) return;
    scope.closingPages.add(page);
    this.queueTemporaryClose(scope, () => page.close());
  }

  /** Chromium announces targets before network responses; Playwright page/popup events do not. */
  private async observeTemporaryTargets(page: Page, scope: TemporaryTabScope) {
    const browser = this.browser;
    if (!browser || browser.browserType().name() !== "chromium") return;
    const session = await browser.newBrowserCDPSession();
    try {
      const pageSession = await this.context!.newCDPSession(page);
      let root: string;
      try {
        root = (await pageSession.send("Target.getTargetInfo")).targetInfo.targetId;
      } finally {
        await pageSession.detach();
      }
      const targets = new Set([root]);
      const destroyed = new Set<string>();
      const closing = new Set<string>();
      const closeTarget = (targetId: string) => {
        if (targetId === root || destroyed.has(targetId) || closing.has(targetId)) return;
        closing.add(targetId);
        this.queueTemporaryClose(scope, () => session.send("Target.closeTarget", { targetId }));
      };
      session.on("Target.targetCreated", ({ targetInfo }) => {
        if (targetInfo.type !== "page" || !targetInfo.openerId || !targets.has(targetInfo.openerId))
          return;
        targets.add(targetInfo.targetId);
        if (scope.closing || targets.size - destroyed.size > 10) closeTarget(targetInfo.targetId);
      });
      session.on("Target.targetDestroyed", ({ targetId }) => {
        if (targets.has(targetId)) destroyed.add(targetId);
      });
      await session.send("Target.setDiscoverTargets", { discover: true });
      return {
        closePendingPopups: () => {
          for (const targetId of targets) closeTarget(targetId);
        },
        dispose: () => session.detach().catch(() => {}),
      };
    } catch (error) {
      await session.detach().catch(() => {});
      throw error;
    }
  }

  /**
   * Run a side quest, then close its page and any descendant popups.
   */
  async runInTemporaryTab<T>(fn: (tab: TemporaryTab) => Promise<T>): Promise<T> {
    if (!this.context) throw new Error("Browser not started");

    const scope: TemporaryTabScope = {
      pages: new Set(),
      closing: false,
      closingPages: new WeakSet(),
      pendingCloses: new Set(),
    };
    const opening = this.context.newPage().then((page) => {
      this.trackTemporaryPage(page, scope);
      return page;
    });
    this.openingTemporaryPages.add(opening);
    let tempPage: Page;
    try {
      tempPage = await opening;
    } finally {
      this.openingTemporaryPages.delete(opening);
    }
    tempPage.setDefaultTimeout(this.actionTimeoutMs);
    let observer: Awaited<ReturnType<PlaywrightBrowser["observeTemporaryTargets"]>>;
    try {
      observer = await this.observeTemporaryTargets(tempPage, scope);
      await this.setupPageBlocking(tempPage);
      const tab: TemporaryTab = {
        goto: async (url: string) => {
          await tempPage.goto(url, { waitUntil: "domcontentloaded" });
        },
        getMarkdown: async () => PlaywrightBrowser.pageToMarkdown(tempPage),
        waitForLoadState: async (state: LoadState, options?: { timeout?: number }) => {
          await tempPage.waitForLoadState(state, options);
        },
      };

      return await fn(tab);
    } finally {
      scope.closing = true;
      await Promise.allSettled([...this.pendingPageClassifications]);
      observer?.closePendingPopups();
      for (const page of scope.pages) this.closeTemporaryPage(page, scope);
      // Classifying or closing a page can discover another temporary descendant.
      while (scope.pendingCloses.size || this.pendingPageClassifications.size) {
        await Promise.allSettled([...scope.pendingCloses, ...this.pendingPageClassifications]);
      }
      await observer?.dispose();
    }
  }

  /**
   * Check if an action requires an element reference
   */
  private actionRequiresElement(action: PageAction): boolean {
    const elementActions = [
      PageAction.Click,
      PageAction.Hover,
      PageAction.Fill,
      PageAction.UploadFile,
      PageAction.Focus,
      PageAction.Check,
      PageAction.Uncheck,
      PageAction.Select,
      PageAction.Enter,
    ];

    return elementActions.includes(action);
  }
}
