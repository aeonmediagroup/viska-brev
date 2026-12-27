import { afterEach, expect, it, vi } from "vitest";
import { migrateSettings } from "../src/lib/settings.js";
import { configForProvider } from "../src/providers/index.js";
import { streamChat, testConnection } from "../src/providers/openrouter.js";

const config = { apiKey: crypto.randomUUID(), model: "deepseek/deepseek-v4.1-flash-1214", text: "draft" };
async function drain(overrides = {}) {
  for await (const _ of streamChat({ ...config, ...overrides })) { /* consume */ }
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("migrates former defaults and enforces the saved pin across a reasoning retry", async () => {
  const prefs = migrateSettings({
    schemaVersion: 4, activeProvider: "openrouter", ollamaCloud: { model: "deepseek-v4.1-flash:1017" },
    openrouter: { model: "google/gemma-3-12b-it", provider: " river ", privacy: false, allowFallbacks: true }
  });
  expect(prefs.ollamaCloud.model).toBe("deepseek-v4.1-flash:1214");
  expect(prefs.openrouter.model).toBe(config.model);
  const bodies = [];
  vi.stubGlobal("fetch", async (_, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) return new Response("Reasoning cannot be disabled", { status: 400 });
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await drain({ ...configForProvider(prefs), apiKey: config.apiKey });
  expect(bodies.map(b => b.reasoning)).toEqual([{ enabled: false }, { effort: "low", exclude: true }]);
  for (const body of bodies) expect(body.provider).toEqual({ zdr: true, only: ["river"], allow_fallbacks: false });
});

it.each([[401, "auth"], [402, "credits"], [429, "credits"], [504, "timeout"], [400, "generic"]])(
  "keeps ZDR without a pin and never retries HTTP %i", async (status, code) => {
    const fetch = vi.fn(async () => new Response("quota reached", { status }));
    vi.stubGlobal("fetch", fetch);
    await expect(drain()).rejects.toMatchObject({ code });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body).provider).toEqual({ zdr: true });
  }
);

it("verifies credentials before reading the public model list", async () => {
  vi.stubGlobal("fetch", async url => new Response(null, { status: url.endsWith("/key") ? 401 : 200 }));
  await expect(testConnection(config)).rejects.toMatchObject({ code: "auth" });
});

it("distinguishes a network failure from a stalled connection test body", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError(); });
  await expect(drain()).rejects.toMatchObject({ code: "network" });
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (_, { signal }) => ({ ok: true, json: () => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }) }));
  const check = expect(testConnection(config)).rejects.toMatchObject({ code: "timeout" });
  await vi.advanceTimersByTimeAsync(15_000);
  await check;
});

it.each([["length", "truncated"], ["content_filter", "interrupted"]])("rejects visible but incomplete output: %s", async (finish_reason, code) => {
  const event = { choices: [{ delta: { content: "partial" }, finish_reason }] };
  vi.stubGlobal("fetch", async () => new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`));
  await expect(drain()).rejects.toMatchObject({ code });
});
