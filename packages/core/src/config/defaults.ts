/**
 * Config Schema - Browser-Compatible
 *
 * Types, field definitions, and defaults that can run in any environment.
 *
 * IMPORTANT: This module must remain free of Node.js dependencies.
 * Do NOT import: fs, path, os, dotenv, commander, or access process.env.
 * The browser extension (pilo/core) depends on this module being bundleable.
 */

// =============================================================================
// Type Definitions
// =============================================================================

export const PROVIDERS = [
  "openai",
  "openrouter",
  "vertex",
  "ollama",
  "openai-compatible",
  "lmstudio",
  "google",
] as const;
export type Provider = (typeof PROVIDERS)[number];

export const PLAYWRIGHT_BROWSERS = [
  "firefox",
  "chrome",
  "chromium",
  "safari",
  "webkit",
  "edge",
] as const;
export type PlaywrightBrowser = (typeof PLAYWRIGHT_BROWSERS)[number];

export const BROWSERS = [...PLAYWRIGHT_BROWSERS, "bidi", "foxcloud"] as const;
export type Browser = (typeof BROWSERS)[number];

export const REASONING_LEVELS = ["none", "low", "medium", "high"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export const LOGGERS = ["console", "json"] as const;
export type LoggerType = (typeof LOGGERS)[number];

export const SEARCH_PROVIDERS = [
  "none",
  "duckduckgo",
  "google",
  "bing",
  "parallel-api",
  "exa-api",
  "keenable-api",
] as const;
export type SearchProviderName = (typeof SEARCH_PROVIDERS)[number];

export type ConfigFieldType = "string" | "string[]" | "number" | "boolean" | "enum";

export type ConfigCategory =
  | "ai"
  | "browser"
  | "proxy"
  | "logging"
  | "agent"
  | "playwright"
  | "navigation"
  | "action"
  | "search"
  | "tabstack";

// =============================================================================
// PiloConfig Interface (Manual for Readability)
// =============================================================================

/** PiloConfig type - input type (all optional, before defaults applied) */
export interface PiloConfig {
  // AI Configuration
  provider?: Provider;
  model?: string;
  openai_api_key?: string;
  openrouter_api_key?: string;
  google_generative_ai_api_key?: string;
  vertex_project?: string;
  vertex_location?: string;
  ollama_base_url?: string;
  openai_compatible_base_url?: string;
  openai_compatible_name?: string;
  reasoning_effort?: ReasoningLevel;
  llm_provider_timeout_ms?: number;

  // Browser Configuration
  browser?: Browser;
  bidi_url?: string;
  bidi_accept_insecure_certs?: boolean;
  foxcloud_url?: string;
  foxcloud_proxy_url?: string;
  channel?: string;
  executable_path?: string;
  headless?: boolean;
  block_ads?: boolean;
  enable_tabs?: boolean;
  block_resources?: string;

  // Proxy Configuration
  proxy?: string;
  proxy_username?: string;
  proxy_password?: string;

  // Logging Configuration
  logger?: LoggerType;
  metrics_incremental?: boolean;

  // Agent Configuration
  debug?: boolean;
  vision?: boolean;
  max_iterations?: number;
  max_validation_attempts?: number;
  max_repeated_actions?: number;
  max_consecutive_errors?: number;
  max_total_errors?: number;
  initial_navigation_retries?: number;
  starting_url?: string;
  data?: string;
  guardrails?: string;

  // Playwright Configuration
  pw_endpoint?: string;
  pw_cdp_endpoint?: string;
  pw_cdp_endpoints?: string[];
  cdp_connect_max_attempts?: number;
  cdp_connect_backoff_base_ms?: number;
  cdp_connect_backoff_max_ms?: number;
  bypass_csp?: boolean;

  // Navigation Configuration (timeouts in milliseconds)
  navigation_timeout_ms?: number;
  navigation_max_timeout_ms?: number;
  navigation_max_attempts?: number;
  navigation_timeout_multiplier?: number;

  // Action Configuration
  action_timeout_ms?: number;
  trusted_hostnames?: string[];
  unsafe_mode?: boolean;
  upload_allowed_paths?: string[];

  // Search Configuration
  search_provider?: SearchProviderName;
  parallel_api_key?: string;
  exa_api_key?: string;
  keenable_api_key?: string;

  // Tabstack Configuration
  tabstack_api_key?: string;
  tabstack_api_url?: string;
}

/** PiloConfigResolved type - output type (defaults applied) */
export interface PiloConfigResolved {
  // AI Configuration
  provider: Provider;
  model?: string;
  openai_api_key?: string;
  openrouter_api_key?: string;
  google_generative_ai_api_key?: string;
  vertex_project?: string;
  vertex_location?: string;
  ollama_base_url?: string;
  openai_compatible_base_url?: string;
  openai_compatible_name?: string;
  reasoning_effort: ReasoningLevel;
  llm_provider_timeout_ms: number;

  // Browser Configuration
  browser: Browser;
  bidi_url?: string;
  bidi_accept_insecure_certs: boolean;
  foxcloud_url?: string;
  foxcloud_proxy_url?: string;
  channel?: string;
  executable_path?: string;
  headless: boolean;
  block_ads: boolean;
  enable_tabs: boolean;
  block_resources: string;

  // Proxy Configuration
  proxy?: string;
  proxy_username?: string;
  proxy_password?: string;

  // Logging Configuration
  logger: LoggerType;
  metrics_incremental: boolean;

  // Agent Configuration
  debug: boolean;
  vision: boolean;
  max_iterations: number;
  max_validation_attempts: number;
  max_repeated_actions: number;
  max_consecutive_errors: number;
  max_total_errors: number;
  initial_navigation_retries: number;
  starting_url?: string;
  data?: string;
  guardrails?: string;

  // Playwright Configuration
  pw_endpoint?: string;
  pw_cdp_endpoint?: string;
  pw_cdp_endpoints?: string[];
  cdp_connect_max_attempts: number;
  cdp_connect_backoff_base_ms: number;
  cdp_connect_backoff_max_ms: number;
  bypass_csp: boolean;

  // Navigation Configuration (timeouts in milliseconds)
  navigation_timeout_ms: number;
  navigation_max_timeout_ms: number;
  navigation_max_attempts: number;
  navigation_timeout_multiplier: number;

  // Action Configuration
  action_timeout_ms: number;
  trusted_hostnames: string[];
  unsafe_mode: boolean;
  upload_allowed_paths: string[];

  // Search Configuration
  search_provider: SearchProviderName;
  parallel_api_key?: string;
  exa_api_key?: string;
  keenable_api_key?: string;

  // Tabstack Configuration
  tabstack_api_key?: string;
  tabstack_api_url?: string;
}

export type ConfigKey = keyof PiloConfigResolved;

// =============================================================================
// Field Definition Interface
// =============================================================================

export interface FieldDef {
  default?: unknown;
  type: ConfigFieldType;
  values?: readonly string[];
  cli?: string;
  cliShort?: string;
  placeholder?: string;
  env: string[];
  description: string;
  category: ConfigCategory;
  negatable?: boolean;
}

/** Full config field with configKey included (for iteration) */
export interface ConfigField extends FieldDef {
  configKey: ConfigKey;
  enumValues?: readonly string[];
  defaultValue?: unknown;
}

// =============================================================================
// FIELDS - Single Source of Truth
// =============================================================================

export const FIELDS: Record<ConfigKey, FieldDef> = {
  // AI Configuration
  provider: {
    default: "openai",
    type: "enum",
    values: PROVIDERS,
    cli: "--provider",
    placeholder: "name",
    env: ["PILO_PROVIDER"],
    description: "AI provider to use",
    category: "ai",
  },
  model: {
    type: "string",
    cli: "--model",
    placeholder: "name",
    env: ["PILO_MODEL"],
    description: "AI model to use",
    category: "ai",
  },
  openai_api_key: {
    type: "string",
    cli: "--openai-api-key",
    placeholder: "key",
    env: ["OPENAI_API_KEY"],
    description: "OpenAI API key",
    category: "ai",
  },
  openrouter_api_key: {
    type: "string",
    cli: "--openrouter-api-key",
    placeholder: "key",
    env: ["OPENROUTER_API_KEY"],
    description: "OpenRouter API key",
    category: "ai",
  },
  google_generative_ai_api_key: {
    type: "string",
    env: ["GOOGLE_GENERATIVE_AI_API_KEY"],
    description: "Google Generative AI API key",
    category: "ai",
  },
  vertex_project: {
    type: "string",
    env: ["GOOGLE_VERTEX_PROJECT", "GOOGLE_CLOUD_PROJECT", "GCP_PROJECT"],
    description: "Google Vertex AI project ID",
    category: "ai",
  },
  vertex_location: {
    type: "string",
    env: ["GOOGLE_VERTEX_LOCATION", "GOOGLE_CLOUD_REGION"],
    description: "Google Vertex AI location",
    category: "ai",
  },
  ollama_base_url: {
    type: "string",
    env: ["PILO_OLLAMA_BASE_URL"],
    description: "Ollama base URL",
    category: "ai",
  },
  openai_compatible_base_url: {
    type: "string",
    env: ["PILO_OPENAI_COMPATIBLE_BASE_URL"],
    description: "OpenAI-compatible API base URL",
    category: "ai",
  },
  openai_compatible_name: {
    type: "string",
    env: ["PILO_OPENAI_COMPATIBLE_NAME"],
    description: "OpenAI-compatible provider name",
    category: "ai",
  },
  reasoning_effort: {
    default: "none",
    type: "enum",
    values: REASONING_LEVELS,
    cli: "--reasoning-effort",
    placeholder: "level",
    env: ["PILO_REASONING_EFFORT"],
    description: "Reasoning effort level",
    category: "ai",
  },
  // Default 120000 is ~2x the observed p99 of the `pilo.ai.generate` span in
  // Cloud Trace (prod p99 ~61s, nonprod p99 ~39s across ~8.7k calls, 2026-05);
  // only ~0.05-0.37% of calls exceed it, and those are stuck/degraded calls
  // where abort-and-retry is preferable. Tunable per deploy via env/config.
  llm_provider_timeout_ms: {
    default: 120000,
    type: "number",
    cli: "--llm-provider-timeout-ms",
    placeholder: "ms",
    env: ["PILO_LLM_PROVIDER_TIMEOUT_MS"],
    description: "Timeout for LLM provider calls in milliseconds",
    category: "ai",
  },

  // Browser Configuration
  browser: {
    default: "firefox",
    type: "enum",
    values: BROWSERS,
    cli: "--browser",
    cliShort: "-b",
    placeholder: "name",
    env: ["PILO_BROWSER"],
    description: "Browser to use",
    category: "browser",
  },
  bidi_url: {
    type: "string",
    cli: "--bidi-url",
    placeholder: "url",
    env: ["PILO_BIDI_URL"],
    description: "WebSocket URL for BiDi browser (use with --browser bidi)",
    category: "browser",
  },
  bidi_accept_insecure_certs: {
    default: false,
    type: "boolean",
    cli: "--bidi-accept-insecure-certs",
    env: ["PILO_BIDI_ACCEPT_INSECURE_CERTS"],
    description:
      "Accept TLS certificates that fail verification in BiDi mode (use with --browser bidi). Needed for sandboxes served by a private CA. WARNING: disables certificate validation for the whole session; do not use against the public web.",
    category: "browser",
  },
  foxcloud_url: {
    type: "string",
    cli: "--foxcloud-url",
    placeholder: "url",
    env: ["PILO_FOXCLOUD_URL"],
    description: "foxcloud broker URL (use with --browser foxcloud)",
    category: "browser",
  },
  foxcloud_proxy_url: {
    type: "string",
    cli: "--foxcloud-proxy-url",
    placeholder: "url",
    env: ["PILO_FOXCLOUD_PROXY_URL"],
    description: "HTTP proxy URL for foxcloud Firefox instances",
    category: "browser",
  },
  channel: {
    type: "string",
    cli: "--channel",
    placeholder: "name",
    env: ["PILO_CHANNEL"],
    description: "Browser channel (e.g., chrome, msedge, chrome-beta)",
    category: "browser",
  },
  executable_path: {
    type: "string",
    cli: "--executable-path",
    placeholder: "path",
    env: ["PILO_EXECUTABLE_PATH"],
    description: "Path to browser executable",
    category: "browser",
  },
  headless: {
    default: false,
    type: "boolean",
    cli: "--headless",
    env: ["PILO_HEADLESS"],
    description: "Run browser in headless mode",
    category: "browser",
  },
  enable_tabs: {
    default: false,
    type: "boolean",
    cli: "--enable-tabs",
    env: ["PILO_ENABLE_TABS"],
    description: "Enable tab management (Playwright browsers only)",
    category: "browser",
  },
  block_ads: {
    default: true,
    type: "boolean",
    cli: "--block-ads",
    env: ["PILO_BLOCK_ADS"],
    description: "Enable ad blocking",
    category: "browser",
    negatable: true,
  },
  block_resources: {
    default: "media,manifest",
    type: "string",
    cli: "--block-resources",
    placeholder: "types",
    env: ["PILO_BLOCK_RESOURCES"],
    description: "Comma-separated list of resources to block",
    category: "browser",
  },

  // Proxy Configuration
  proxy: {
    type: "string",
    cli: "--proxy",
    placeholder: "url",
    env: ["PILO_PROXY"],
    description: "Proxy server URL (http, https, or socks5)",
    category: "proxy",
  },
  proxy_username: {
    type: "string",
    cli: "--proxy-username",
    placeholder: "user",
    env: ["PILO_PROXY_USERNAME"],
    description: "Proxy authentication username",
    category: "proxy",
  },
  proxy_password: {
    type: "string",
    cli: "--proxy-password",
    placeholder: "pass",
    env: ["PILO_PROXY_PASSWORD"],
    description: "Proxy authentication password",
    category: "proxy",
  },

  // Logging Configuration
  logger: {
    default: "console",
    type: "enum",
    values: LOGGERS,
    cli: "--logger",
    placeholder: "type",
    env: ["PILO_LOGGER"],
    description: "Logger to use",
    category: "logging",
  },
  metrics_incremental: {
    default: false,
    type: "boolean",
    cli: "--metrics-incremental",
    env: ["PILO_METRICS_INCREMENTAL"],
    description: "Show incremental metrics updates",
    category: "logging",
  },

  // Agent Configuration
  debug: {
    default: false,
    type: "boolean",
    cli: "--debug",
    env: ["PILO_DEBUG"],
    description: "Enable debug mode with page snapshots",
    category: "agent",
  },
  vision: {
    default: false,
    type: "boolean",
    cli: "--vision",
    env: ["PILO_VISION"],
    description: "Enable vision capabilities to include screenshots",
    category: "agent",
  },
  max_iterations: {
    default: 50,
    type: "number",
    cli: "--max-iterations",
    placeholder: "n",
    env: ["PILO_MAX_ITERATIONS"],
    description: "Maximum total iterations to prevent infinite loops",
    category: "agent",
  },
  max_validation_attempts: {
    default: 3,
    type: "number",
    cli: "--max-validation-attempts",
    placeholder: "n",
    env: ["PILO_MAX_VALIDATION_ATTEMPTS"],
    description: "Maximum validation attempts",
    category: "agent",
  },
  max_repeated_actions: {
    default: 2,
    type: "number",
    cli: "--max-repeated-actions",
    placeholder: "n",
    env: ["PILO_MAX_REPEATED_ACTIONS"],
    description: "Maximum times an action can be repeated before warning",
    category: "agent",
  },
  max_consecutive_errors: {
    default: 5,
    type: "number",
    cli: "--max-consecutive-errors",
    placeholder: "n",
    env: ["PILO_MAX_CONSECUTIVE_ERRORS"],
    description: "Maximum consecutive errors before failing the task",
    category: "agent",
  },
  max_total_errors: {
    default: 15,
    type: "number",
    cli: "--max-total-errors",
    placeholder: "n",
    env: ["PILO_MAX_TOTAL_ERRORS"],
    description: "Maximum total errors before failing the task",
    category: "agent",
  },
  initial_navigation_retries: {
    default: 1,
    type: "number",
    cli: "--initial-navigation-retries",
    placeholder: "n",
    env: ["PILO_INITIAL_NAVIGATION_RETRIES"],
    description: "Retries for initial navigation with browser restart (0 = no retries)",
    category: "agent",
  },
  starting_url: {
    type: "string",
    cli: "--url",
    cliShort: "-u",
    placeholder: "url",
    env: ["PILO_STARTING_URL"],
    description: "Starting URL for the task",
    category: "agent",
  },
  data: {
    type: "string",
    cli: "--data",
    cliShort: "-d",
    placeholder: "json",
    env: ["PILO_DATA"],
    description: "JSON data to provide context for the task",
    category: "agent",
  },
  guardrails: {
    type: "string",
    cli: "--guardrails",
    cliShort: "-g",
    placeholder: "text",
    env: ["PILO_GUARDRAILS"],
    description: "Safety constraints for the task execution",
    category: "agent",
  },

  // Playwright Configuration
  pw_endpoint: {
    type: "string",
    cli: "--pw-endpoint",
    placeholder: "url",
    env: ["PILO_PW_ENDPOINT"],
    description: "Playwright endpoint URL to connect to remote browser",
    category: "playwright",
  },
  pw_cdp_endpoint: {
    type: "string",
    cli: "--pw-cdp-endpoint",
    placeholder: "url",
    env: ["PILO_PW_CDP_ENDPOINT"],
    description: "Chrome DevTools Protocol endpoint URL (chromium only)",
    category: "playwright",
  },
  pw_cdp_endpoints: {
    type: "string[]",
    cli: "--pw-cdp-endpoints",
    placeholder: "url1,url2,...",
    env: ["PILO_PW_CDP_ENDPOINTS"],
    description:
      "Comma-separated list of CDP endpoint URLs to try in order (chromium only, takes precedence over --pw-cdp-endpoint)",
    category: "playwright",
  },
  cdp_connect_max_attempts: {
    default: 3,
    type: "number",
    cli: "--cdp-connect-max-attempts",
    placeholder: "n",
    env: ["PILO_CDP_CONNECT_MAX_ATTEMPTS"],
    description:
      "Max connection attempts per CDP endpoint before failing over to the next (chromium only). Retries transient connection errors with exponential backoff.",
    category: "playwright",
  },
  cdp_connect_backoff_base_ms: {
    default: 1000,
    type: "number",
    cli: "--cdp-connect-backoff-base-ms",
    placeholder: "ms",
    env: ["PILO_CDP_CONNECT_BACKOFF_BASE_MS"],
    description:
      "Base delay in milliseconds for exponential backoff between CDP connect retries (doubles each attempt, capped at cdp_connect_backoff_max_ms, with jitter)",
    category: "playwright",
  },
  cdp_connect_backoff_max_ms: {
    default: 10000,
    type: "number",
    cli: "--cdp-connect-backoff-max-ms",
    placeholder: "ms",
    env: ["PILO_CDP_CONNECT_BACKOFF_MAX_MS"],
    description:
      "Maximum delay in milliseconds for exponential backoff between CDP connect retries (chromium only)",
    category: "playwright",
  },
  bypass_csp: {
    default: false,
    type: "boolean",
    cli: "--bypass-csp",
    env: ["PILO_BYPASS_CSP"],
    description: "Bypass Content Security Policy (not needed for normal operation)",
    category: "playwright",
  },

  // Navigation Configuration
  navigation_timeout_ms: {
    default: 30000,
    type: "number",
    cli: "--navigation-timeout-ms",
    placeholder: "ms",
    env: ["PILO_NAVIGATION_TIMEOUT_MS"],
    description: "Base navigation timeout in milliseconds",
    category: "navigation",
  },
  navigation_max_timeout_ms: {
    default: 120000,
    type: "number",
    cli: "--navigation-max-timeout-ms",
    placeholder: "ms",
    env: ["PILO_NAVIGATION_MAX_TIMEOUT_MS"],
    description: "Maximum timeout for navigation retries in milliseconds",
    category: "navigation",
  },
  navigation_max_attempts: {
    default: 3,
    type: "number",
    cli: "--navigation-max-attempts",
    placeholder: "n",
    env: ["PILO_NAVIGATION_MAX_ATTEMPTS"],
    description: "Maximum navigation attempts (e.g., 3 = try up to 3 times)",
    category: "navigation",
  },
  navigation_timeout_multiplier: {
    default: 2,
    type: "number",
    cli: "--navigation-timeout-multiplier",
    placeholder: "n",
    env: ["PILO_NAVIGATION_TIMEOUT_MULTIPLIER"],
    description: "Timeout multiplier for each retry (e.g., 2 = 30s → 60s → 120s)",
    category: "navigation",
  },

  // Action Configuration
  action_timeout_ms: {
    default: 30000,
    type: "number",
    cli: "--action-timeout-ms",
    placeholder: "ms",
    env: ["PILO_ACTION_TIMEOUT_MS"],
    description: "Timeout for page load and element actions in milliseconds",
    category: "action",
  },
  trusted_hostnames: {
    default: [],
    type: "string[]",
    cli: "--trusted-hostnames",
    placeholder: "host1,host2,...",
    env: ["PILO_TRUSTED_HOSTNAMES"],
    description:
      "Comma-separated hostnames where the action firewall is bypassed for fills and submissions. WARNING: on listed hosts, prompt injection from page content can drive the agent to fill and submit any field, including personal and credential data. Use only for sites you fully trust to receive your data.",
    category: "action",
  },
  unsafe_mode: {
    default: false,
    type: "boolean",
    cli: "--unsafe",
    env: ["PILO_UNSAFE_MODE"],
    description:
      "Disables the action firewall entirely. WARNING: prompt injection from page content can then cause the agent to submit your data, including credentials, personal info, and conversation context, to attacker-controlled forms. Only enable for trusted, controlled environments.",
    category: "action",
  },
  upload_allowed_paths: {
    default: [],
    type: "string[]",
    cli: "--upload-allowed-paths",
    placeholder: "path1,path2,...",
    env: ["PILO_UPLOAD_ALLOWED_PATHS"],
    description:
      "Comma-separated local filesystem roots where upload_file may read files. Empty means file upload is disabled.",
    category: "action",
  },

  // Search Configuration
  search_provider: {
    default: "none",
    type: "enum",
    values: SEARCH_PROVIDERS,
    cli: "--search-provider",
    placeholder: "name",
    env: ["PILO_SEARCH_PROVIDER"],
    description: "Search provider to use (none disables search tool)",
    category: "search",
  },
  parallel_api_key: {
    type: "string",
    cli: "--parallel-api-key",
    placeholder: "key",
    env: ["PARALLEL_API_KEY"],
    description: "Parallel API key for search",
    category: "search",
  },
  exa_api_key: {
    type: "string",
    cli: "--exa-api-key",
    placeholder: "key",
    env: ["EXA_API_KEY"],
    description: "Exa API key for search",
    category: "search",
  },
  keenable_api_key: {
    type: "string",
    cli: "--keenable-api-key",
    placeholder: "key",
    env: ["KEENABLE_API_KEY"],
    description: "Keenable API key for search",
    category: "search",
  },

  // Tabstack Configuration
  tabstack_api_key: {
    type: "string",
    cli: "--tabstack-api-key",
    placeholder: "key",
    env: ["TABSTACK_API_KEY"],
    description: "Tabstack API key for cloud extraction tools",
    category: "tabstack",
  },
  tabstack_api_url: {
    type: "string",
    cli: "--tabstack-api-url",
    placeholder: "url",
    env: ["TABSTACK_API_URL"],
    description: "Tabstack API base URL (default: https://api.tabstack.ai)",
    category: "tabstack",
  },
};

// =============================================================================
// DEFAULTS - Derived from FIELDS
// =============================================================================

function buildDefaults(): PiloConfigResolved {
  const defaults: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(FIELDS)) {
    if (field.default !== undefined) {
      defaults[key] = field.default;
    }
  }

  // Runtime validation for required fields (fields with non-optional types in PiloConfigResolved)
  const requiredFields: (keyof PiloConfigResolved)[] = [
    "provider",
    "reasoning_effort",
    "llm_provider_timeout_ms",
    "browser",
    "headless",
    "block_ads",
    "enable_tabs",
    "block_resources",
    "logger",
    "metrics_incremental",
    "debug",
    "vision",
    "max_iterations",
    "max_validation_attempts",
    "max_repeated_actions",
    "max_consecutive_errors",
    "max_total_errors",
    "initial_navigation_retries",
    "cdp_connect_max_attempts",
    "cdp_connect_backoff_base_ms",
    "cdp_connect_backoff_max_ms",
    "bypass_csp",
    "navigation_timeout_ms",
    "navigation_max_timeout_ms",
    "navigation_max_attempts",
    "navigation_timeout_multiplier",
    "action_timeout_ms",
    "trusted_hostnames",
    "unsafe_mode",
    "upload_allowed_paths",
    "search_provider",
  ];

  for (const field of requiredFields) {
    if (defaults[field] === undefined) {
      throw new Error(`Missing default for required config field: ${field}`);
    }
  }

  return defaults as unknown as PiloConfigResolved;
}

export const DEFAULTS: PiloConfigResolved = buildDefaults();

/** Get all config defaults */
export function getConfigDefaults(): PiloConfigResolved {
  return DEFAULTS;
}

// =============================================================================
// CONFIG_SCHEMA - Array format for iteration
// =============================================================================

export const CONFIG_SCHEMA: ConfigField[] = (Object.keys(FIELDS) as ConfigKey[]).map((key) => {
  const field = FIELDS[key];
  return {
    configKey: key,
    ...field,
    enumValues: field.values,
    defaultValue: field.default,
  } as ConfigField;
});

// =============================================================================
// Helper Functions
// =============================================================================

export function getSchemaField(configKey: string): ConfigField | undefined {
  return CONFIG_SCHEMA.find((field) => field.configKey === configKey);
}

export function getSchemaFieldsByCategory(category: ConfigCategory): ConfigField[] {
  return CONFIG_SCHEMA.filter((field) => field.category === category);
}

export function getCliFields(): ConfigField[] {
  return CONFIG_SCHEMA.filter((field) => field.cli !== undefined);
}

export function getEnvFields(): ConfigField[] {
  return CONFIG_SCHEMA.filter((field) => field.env.length > 0);
}

export function getSchemaConfigKeys(): ConfigKey[] {
  return Object.keys(FIELDS) as ConfigKey[];
}
