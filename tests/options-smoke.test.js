import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
const locales = { en: JSON.parse(await readFile("_locales/en/messages.json", "utf8")), sv: JSON.parse(await readFile("_locales/sv/messages.json", "utf8")) };
const message = (key, subs = []) => (locales.en[key]?.message || "").replace(/\$([A-Z]+)\$/g, (_, name) => String(subs[Object.keys(locales.en[key]?.placeholders || {}).indexOf(name)] ?? ""));

describe("options page startup", () => {
  beforeEach(() => {
    vi.resetModules();
    globalThis.browser = {
      i18n: { getMessage: message, getUILanguage: vi.fn(() => "sv-SE") },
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
    const html = await readFile("options/options.html", "utf8");
    document.documentElement.innerHTML = html;
    await import("../options/options.js");
    await vi.waitFor(() => expect(document.querySelector("#saved-indicator")?.textContent).toBe("Saved"));
    expect(document.querySelectorAll(".provider-card")).toHaveLength(4);
    expect(document.querySelector("#prompt-fields textarea")).not.toBeNull();
  });

  it("shows an insecure SGLang key warning immediately after loading settings", async () => {
    browser.storage.local.get.mockResolvedValue({ settings: { sglang: { baseUrl: "http://localhost:30000/v1", apiKey: "secret" } } });
    document.documentElement.innerHTML = await readFile("options/options.html", "utf8");
    await import("../options/options.js");
    await vi.waitFor(() => expect(document.querySelector('[data-provider="sglang"] .http-warning').hidden).toBe(false));
  });

  it.each(["pagehide", "visibilitychange"])("flushes pending settings on %s", async (event) => {
    document.documentElement.innerHTML = await readFile("options/options.html", "utf8");
    await import("../options/options.js");
    await vi.waitFor(() => expect(document.querySelector("#saved-indicator")?.textContent).toBe("Saved"));
    const input = document.querySelector("#sglang-model");
    input.value = "latest-model";
    input.dispatchEvent(new Event("input"));
    if (event === "visibilitychange") {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event(event));
    } else window.dispatchEvent(new Event(event));
    await vi.waitFor(() => expect(browser.storage.local.set).toHaveBeenCalledWith(expect.objectContaining({ settings: expect.objectContaining({ sglang: expect.objectContaining({ model: "latest-model" }) }) })));
    if (event === "visibilitychange") delete document.hidden;
  });

  it("defines every options and popup localization key in both languages", async () => {
    const sources = await Promise.all(["options/options.html", "options/options.js", "popup/panel.html", "popup/panel.js"].map((name) => readFile(name, "utf8")));
    const names = new Set();
    for (const source of sources) {
      for (const [, key] of source.matchAll(/data-i18n(?:-title|-aria-label|-placeholder)?="([^"]+)"/g)) names.add(key);
      for (const [, key] of source.matchAll(/\b(?:i18n|t)\("([a-zA-Z][a-zA-Z0-9]+)"/g)) names.add(key);
    }
    for (const key of names) for (const lang of ["en", "sv"]) expect(locales[lang], `${lang}: ${key}`).toHaveProperty(key);
  });

  it("switches prompt language with selected ARIA state and all prompt fields", async () => {
    const html = await readFile("options/options.html", "utf8");
    document.documentElement.innerHTML = html;
    await import("../options/options.js");
    await vi.waitFor(() => expect(document.querySelectorAll("#prompt-fields textarea")).toHaveLength(3));
    document.querySelector("#tab-en").click();
    expect(document.querySelector("#tab-en").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("#tab-sv").getAttribute("aria-selected")).toBe("false");
    expect(document.querySelector("#prompt-fields").getAttribute("aria-labelledby")).toBe("tab-en");
    expect(document.querySelectorAll("#prompt-fields textarea")).toHaveLength(3);
    expect(document.querySelector('[data-level="grammar"]').value).toContain("dictated one-paragraph");
  });

  it("moves between prompt tabs with arrow keys, Home, and End", async () => {
    document.documentElement.innerHTML = await readFile("options/options.html", "utf8");
    await import("../options/options.js");
    await vi.waitFor(() => expect(document.querySelectorAll("#prompt-fields textarea")).toHaveLength(3));

    const sv = document.querySelector("#tab-sv");
    const en = document.querySelector("#tab-en");
    sv.focus();
    sv.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement).toBe(en);
    expect(en.getAttribute("aria-selected")).toBe("true");
    expect(en.tabIndex).toBe(0);
    expect(sv.tabIndex).toBe(-1);

    en.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(document.activeElement).toBe(sv);
    sv.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(document.activeElement).toBe(en);
    en.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(document.activeElement).toBe(sv);
    expect(sv.getAttribute("aria-selected")).toBe("true");
  });

  it("opens on the tab matching the Thunderbird interface language", async () => {
    browser.i18n.getUILanguage.mockReturnValue("en-GB");
    document.documentElement.innerHTML = await readFile("options/options.html", "utf8");
    await import("../options/options.js");
    await vi.waitFor(() => expect(document.querySelectorAll("#prompt-fields textarea")).toHaveLength(3));

    expect(document.querySelector("#tab-en").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("#tab-en").tabIndex).toBe(0);
    expect(document.querySelector("#tab-sv").tabIndex).toBe(-1);
    expect(document.querySelector("#prompt-fields").getAttribute("aria-labelledby")).toBe("tab-en");
  });

  it("shows an immediate, provider-specific connection status and restores the button", async () => {
    const html = await readFile("options/options.html", "utf8");
    document.documentElement.innerHTML = html;
    await import("../options/options.js");
    await vi.waitFor(() => expect(document.querySelector("#saved-indicator")?.textContent).toBe("Saved"));
    const card = document.querySelector('[data-provider="ollama-cloud"]');
    const button = card.querySelector('[data-action="test"]');
    button.click();
    expect(button.disabled).toBe(true);
    expect(card.querySelector(".connection-status").textContent).toBe("Testing connection…");
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(card.querySelector(".connection-status").textContent).toContain("Ollama Cloud rejected the API key");
  });
});
