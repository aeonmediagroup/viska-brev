import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";

describe("options page startup", () => {
  beforeEach(() => {
    vi.resetModules();
    globalThis.browser = {
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined)
        }
      },
      permissions: {
        contains: vi.fn(async () => true),
        request: vi.fn(async () => true)
      }
    };
  });

  it("loads every settings section and reaches Saved state", async () => {
    const html = await readFile("viska-brev/options/options.html", "utf8");
    document.documentElement.innerHTML = html;
    await import("../options/options.js");
    await vi.waitFor(() => expect(document.querySelector("#saved-indicator")?.textContent).toBe("Saved"));
    expect(document.querySelectorAll(".provider-card")).toHaveLength(4);
    expect(document.querySelector("#prompt-fields textarea")).not.toBeNull();
  });
});
