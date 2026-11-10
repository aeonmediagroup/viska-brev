import { beforeEach, describe, expect, it, vi } from "vitest";

let listeners, badges, text;
beforeEach(async () => {
  vi.resetModules();
  listeners = {};
  badges = [];
  text = "";
  const values = {};
  const session = {
    get: vi.fn(async (key) => ({ [key]: values[key] })),
    set: vi.fn(async (entries) => Object.assign(values, entries)),
    remove: vi.fn(async (key) => { delete values[key]; })
  };
  globalThis.browser = { storage: { session, local: { get: vi.fn(async () => ({})) } }, permissions: { contains: vi.fn(async () => true) } };
  const listen = (name) => ({ addListener: (callback) => { listeners[name] = callback; } });
  globalThis.messenger = {
    runtime: { onInstalled: listen("installed"), onConnect: listen("connect"), onMessage: listen("message"), openOptionsPage: vi.fn(), lastError: null },
    menus: { onClicked: listen("menu"), create: vi.fn() },
    commands: { onCommand: listen("command") },
    tabs: { onRemoved: listen("removed"), query: vi.fn(async () => [{ id: 7 }]) },
    compose: { getComposeDetails: vi.fn(async () => ({ isPlainText: true, plainTextBody: text })) },
    composeAction: { setBadgeText: vi.fn(({ text: badge }) => badges.push(badge)), setBadgeBackgroundColor: vi.fn() },
    i18n: { getMessage: (key) => key, getUILanguage: () => "en" }
  };
  await import("../background.js");
});

describe("background errors from shortcuts and menus", () => {
  it("preserves an empty-draft menu failure for a closed panel and clears its badge on open", async () => {
    await listeners.menu({ menuItemId: "run-spelling" }, { id: 7 });
    await vi.waitFor(() => expect(badges).toContain("!"), { timeout: 5000 });
    expect((await listeners.message({ type: "getState", tabId: 7 })).error.code).toBe("nothing-to-proofread");
    listeners.connect({ name: "panel-7", onDisconnect: { addListener: vi.fn() }, postMessage: vi.fn() });
    expect(badges.at(-1)).toBeNull();
    expect((await listeners.message({ type: "getState", tabId: 7 })).state).toBe("error");
  });

  it("badges a provider failure when the panel is closed", async () => {
    text = "Hello world";
    const previous = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response("Unavailable", { status: 503 }));
    try {
      const result = await listeners.message({ type: "run", tabId: 7, level: "grammar", provider: "ollama", language: "en" });
      expect(result.error.code).toBe("provider-unavailable");
      expect(badges.at(-1)).toBe("!");
      expect((await listeners.message({ type: "getState", tabId: 7 })).error.code).toBe("provider-unavailable");
    } finally { globalThis.fetch = previous; }
  });

  it("badges a missing-key shortcut failure and clears the badge for the next run", async () => {
    text = "Hello world";
    browser.storage.session.set({ sessionChoices: { provider: "ollama-cloud" } });
    await listeners.command("proofread-level-grammar");
    await vi.waitFor(() => expect(badges).toContain("!"));
    expect((await listeners.message({ type: "getState", tabId: 7 })).error.code).toBe("missing-configuration");
    await listeners.message({ type: "run", tabId: 7, level: "grammar", provider: "ollama-cloud", language: "en" });
    expect(badges.slice(-2)).toEqual([null, "!"]);
  });
});
