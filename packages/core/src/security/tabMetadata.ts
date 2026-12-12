import type { BrowserTab } from "../browser/ariaBrowser.js";
import { redactSensitiveValues } from "./actionFirewall.js";

const MAX_TAB_TITLE_CHARACTERS = 256;

/** Bound model context without splitting Unicode surrogate pairs. */
function limitTabTitle(title: string): string {
  let characters = 0;
  let end = 0;
  for (const character of title) {
    if (characters++ === MAX_TAB_TITLE_CHARACTERS) break;
    end += character.length;
  }
  return title.slice(0, end);
}

/** Redact raw strings before JSON escaping can change a caller secret. */
export function serializeTabInventory(
  tabs: readonly BrowserTab[],
  sensitiveValues: ReadonlySet<string>,
): string {
  return JSON.stringify(
    tabs.map((tab) => ({
      ...tab,
      // Redact first: truncating a secret would prevent an exact-value match.
      title: limitTabTitle(redactSensitiveValues(tab.title, sensitiveValues)),
      url: redactSensitiveValues(tab.url, sensitiveValues),
    })),
  );
}
