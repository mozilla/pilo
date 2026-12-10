import type { BrowserTab } from "../browser/ariaBrowser.js";
import { redactSensitiveValues } from "./actionFirewall.js";

/** Redact raw strings before JSON escaping can change a caller secret. */
export function serializeTabInventory(
  tabs: readonly BrowserTab[],
  sensitiveValues: ReadonlySet<string>,
): string {
  return JSON.stringify(
    tabs.map((tab) => ({
      ...tab,
      title: redactSensitiveValues(tab.title, sensitiveValues),
      url: redactSensitiveValues(tab.url, sensitiveValues),
    })),
  );
}
