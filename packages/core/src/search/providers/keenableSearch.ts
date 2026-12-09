/**
 * Keenable API Search Provider
 *
 * API-based search provider that uses the Keenable search API.
 * Returns results formatted as markdown for consistency with browser providers.
 */

import type { AriaBrowser } from "../../browser/ariaBrowser.js";
import type { SearchProvider } from "../searchProvider.js";
import {
  wrapExternalContentWithWarning,
  ExternalContentLabel,
} from "../../utils/promptSecurity.js";
import { abbreviateForDebug } from "../debugPreview.js";

interface KeenableSearchResult {
  url: string;
  title?: string;
  snippet?: string;
  description?: string;
}

interface KeenableApiResponse {
  results?: KeenableSearchResult[];
}

export class KeenableSearchProvider implements SearchProvider {
  readonly name = "keenable-api";
  readonly requiresBrowser = false;

  constructor(
    private apiKey: string,
    private debug = false,
  ) {}

  async search(query: string, _browser?: AriaBrowser): Promise<string> {
    const url = "https://api.keenable.ai/v1/search";
    const body = JSON.stringify({ query });

    if (this.debug) {
      // Log the exact outbound request body (sans API key). Matches the [X:debug] console.warn convention.
      console.warn(`[KeenableSearch:debug] POST ${url}`, body);
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": this.apiKey,
      },
      body,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new Error(`Keenable API error (${response.status}): ${errorText}`);
    }

    const data = (await response.json()) as KeenableApiResponse;

    if (this.debug) {
      const results = data.results ?? [];
      console.warn(
        `[KeenableSearch:debug] response: ${results.length} result(s), sample:`,
        abbreviateForDebug(results[0]),
      );
    }

    return this.formatAsMarkdown(query, data);
  }

  private formatAsMarkdown(query: string, data: KeenableApiResponse): string {
    const header = `# Search Results for "${query}" (via ${this.name})`;

    if (!data.results || data.results.length === 0) {
      return wrapExternalContentWithWarning(
        `${header}\n\nNo results found.`,
        ExternalContentLabel.SearchResults,
      );
    }

    const lines: string[] = [];
    data.results.forEach((result, index) => {
      const title = result.title || result.url;
      lines.push(`${index + 1}. [${title}](${result.url})`);
      const text = result.snippet || result.description;
      if (text) {
        lines.push(text);
      }
      lines.push("");
    });

    return wrapExternalContentWithWarning(
      `${header}\n\n${lines.join("\n").trim()}`,
      ExternalContentLabel.SearchResults,
    );
  }
}
