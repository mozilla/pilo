import { describe, expect, it } from "vitest";
import type { BrowserTab } from "../../src/browser/ariaBrowser.js";
import { serializeTabInventory } from "../../src/security/tabMetadata.js";

function inventory(title: string, sensitiveValues = new Set<string>()): BrowserTab[] {
  return JSON.parse(
    serializeTabInventory(
      [{ id: "T1", title, url: "https://example.com/", isActive: true }],
      sensitiveValues,
    ),
  );
}

describe("model-facing tab inventory", () => {
  it("preserves short titles and tab navigation metadata", () => {
    expect(inventory('A "quoted" title')[0]).toEqual({
      id: "T1",
      title: 'A "quoted" title',
      url: "https://example.com/",
      isActive: true,
    });
  });

  it("caps long titles at 256 Unicode code points without splitting a surrogate pair", () => {
    expect(inventory("🙂".repeat(300))[0].title).toBe("🙂".repeat(256));
    expect(inventory("x".repeat(100_000))[0].title).toBe("x".repeat(256));
  });

  it("redacts a secret crossing the title limit before truncating or JSON escaping", () => {
    const prefix = "x".repeat(250);
    const secret = 'private"\\\n' + "s".repeat(300);
    const title = inventory(prefix + secret, new Set([secret]))[0].title;
    expect(title).toBe((prefix + "[hidden]").slice(0, 256));
    expect(title).not.toContain("private");
  });
});
