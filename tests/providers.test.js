import { describe, expect, it } from "vitest";
import { DEFAULTS, migrateSettings } from "../src/lib/settings.js";
import { sanitizeDiagnostics } from "../src/lib/diagnostics.js";
import { classifyCompletion, outputBudget, shouldRetry, sseEvents } from "../src/providers/common.js";
import { buildProviderRouting } from "../src/providers/openrouter.js";
import { streamChat as streamOpenRouter } from "../src/providers/openrouter.js";
import { streamChat as streamOllama } from "../src/providers/ollama.js";
import { PROVIDERS, configForProvider } from "../src/providers/index.js";
import { validateProviderUrl, warnsOnInsecureKey } from "../src/lib/host-permission.js";

const bytes = (parts) => new ReadableStream({ start(c) { parts.forEach((x) => c.enqueue(new TextEncoder().encode(x))); c.close(); } });
describe("Viska Brev provider core", () => {
  it("migrates all v1 choices to schema v2", () => { const s = migrateSettings({ backend: "openrouter", ollama: { model: "local" }, openrouter: { apiKey: "k", model: "deepseek", provider: "p", privacy: false, allowFallbacks: false }, defaultLevel: "extend", languagePreference: "sv", promptOverrides: { sv: { grammar: "x" } } }); expect(s).toMatchObject({ schemaVersion: 2, activeProvider: "openrouter", ollama: { model: "local" }, ollamaCloud: { baseUrl: "https://ollama.com/api", apiKey: "" }, openrouter: { apiKey: "k", model: "deepseek", provider: "p", privacy: false, allowFallbacks: false }, sglang: { baseUrl: "http://localhost:30000/v1", apiKey: "" }, defaultLevel: "extend", languagePreference: "sv" }); });
  it("registers all four providers and preserves provider config", () => { expect(Object.keys(PROVIDERS)).toEqual(["ollama", "ollama-cloud", "openrouter", "sglang"]); expect(configForProvider({ activeProvider: "sglang", sglang: { model: "qwen" } }).model).toBe("qwen"); });
  it("validates URLs and warns before sending a key over HTTP", () => { expect(validateProviderUrl("ftp://x").valid).toBe(false); expect(validateProviderUrl("https://a.test/v1").origin).toBe("https://a.test/*"); expect(warnsOnInsecureKey("http://localhost:30000", "key")).toBe(true); });
  it("redacts secrets from copyable diagnostics", () => { const output=JSON.stringify(sanitizeDiagnostics({ detail: "Authorization: Bearer secret-value api_key=abc opaque_credential_12345678901234567890" })); expect(output).not.toContain("secret-value"); expect(output).not.toContain("opaque_credential"); });
  it("parses fragmented CRLF SSE and preserves reasoning events", async () => { const values = []; const event = JSON.stringify({ choices: [{ delta: { reasoning_content: "think" } }] }); for await (const e of sseEvents(bytes([`data: ${event}\r`, "\n\r\ndata: [DONE]\r\n\r\n"]))) values.push(e); expect(values[0]).toContain("reasoning_content"); expect(values[1]).toBe("[DONE]"); });
  it("enforces retry invariants and reasoning budgets", () => { expect(outputBudget({ text: "x", modelMaxOutput: 5000, reasoning: true })).toBeGreaterThanOrEqual(4096); expect(classifyCompletion({ reasoningContent: "hidden" })).toBe("reasoning-only"); expect(shouldRetry({ classification: "reasoning-only" })).toBe(true); expect(shouldRetry({ visibleContent: "partial", classification: "budget-exhausted" })).toBe(false); });
  it("builds OpenRouter privacy and fallback routing", () => { expect(buildProviderRouting({ provider: "x", privacy: true, allowFallbacks: false })).toEqual({ order: ["x"], allow_fallbacks: false, data_collection: "deny", zdr: true }); });
  it("uses OpenRouter bearer auth and parses content plus reasoning SSE", async () => {
    const oldFetch = globalThis.fetch; let request;
    globalThis.fetch = async (url, init) => { request = { url, init }; const reasoning = JSON.stringify({ choices: [{ delta: { reasoning: "r" } }] }); const content = JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }); return new Response(bytes([`data: ${reasoning}\r\n\r\n`, `data: ${content}\r\n\r\ndata: [DONE]\r\n\r\n`])); };
    const result = []; for await (const chunk of streamOpenRouter({ apiKey: "secret", model: "m", system: "s", text: "t" })) result.push(chunk.piece);
    globalThis.fetch = oldFetch; expect(result).toEqual(["ok"]); expect(request.init.headers.Authorization).toBe("Bearer secret"); expect(request.url).toContain("/chat/completions");
  });
  it("parses Ollama JSONL and uses no auth for a local server", async () => {
    const oldFetch = globalThis.fetch; let request;
    globalThis.fetch = async (_url, init) => { request = init; return new Response(bytes(['{"message":{"content":"Hej"}}\n', '{"message":{"content":"!"},"done":true}\n'])); };
    const result = []; for await (const chunk of streamOllama({ baseUrl: "http://localhost:11434", model: "m", system: "s", text: "t" })) result.push(chunk.piece);
    globalThis.fetch = oldFetch; expect(result.join("")).toBe("Hej!"); expect(request.headers.Authorization).toBeUndefined();
  });
  it("disables reasoning for Ollama Cloud but not for a local server", async () => {
    const oldFetch = globalThis.fetch; let cloudBody, localBody;
    globalThis.fetch = async (_url, init) => { cloudBody = JSON.parse(init.body); return new Response(bytes(['{"message":{"content":"ok"},"done":true}\n'])); };
    for await (const _ of streamOllama({ provider: "ollama-cloud", apiKey: "k", baseUrl: "https://ollama.com/api", model: "m", system: "s", text: "t" })) { /* drain */ }
    globalThis.fetch = async (_url, init) => { localBody = JSON.parse(init.body); return new Response(bytes(['{"message":{"content":"ok"},"done":true}\n'])); };
    for await (const _ of streamOllama({ baseUrl: "http://localhost:11434", model: "m", system: "s", text: "t" })) { /* drain */ }
    globalThis.fetch = oldFetch;
    expect(cloudBody.think).toBe(false);
    expect(localBody).not.toHaveProperty("think");
  });
  it("keeps a custom Ollama Cloud model from schema v2", () => { const s = migrateSettings({ schemaVersion: 2, ollamaCloud: { model: "qwen3:32b" } }); expect(s.schemaVersion).toBe(4); expect(s.ollamaCloud.model).toBe("qwen3:32b"); });
  it("migrates the old gemma3 Ollama Cloud default from schema v2 to deepseek-v4.1-flash:1017", () => { const s = migrateSettings({ schemaVersion: 2, ollamaCloud: { model: "gemma3" } }); expect(s.schemaVersion).toBe(4); expect(s.ollamaCloud.model).toBe("deepseek-v4.1-flash:1017"); });
  it("keeps gemma3 when a schema v3 user chose it on purpose", () => { expect(migrateSettings({ schemaVersion: 3, ollamaCloud: { model: "gemma3" } }).ollamaCloud.model).toBe("gemma3"); });
  it("migrates the untagged schema v3 default to deepseek-v4.1-flash:1017", () => { const s = migrateSettings({ schemaVersion: 3, ollamaCloud: { model: "deepseek-v4.1-flash" } }); expect(s.schemaVersion).toBe(4); expect(s.ollamaCloud.model).toBe("deepseek-v4.1-flash:1017"); });
  it("keeps other models and settings on the v3 to v4 migration", () => { const s = migrateSettings({ schemaVersion: 3, activeProvider: "ollama-cloud", ollamaCloud: { apiKey: "k", model: "deepseek-v4-pro:0813" }, defaultLevel: "extend" }); expect(s).toMatchObject({ schemaVersion: 4, activeProvider: "ollama-cloud", ollamaCloud: { apiKey: "k", model: "deepseek-v4-pro:0813" }, defaultLevel: "extend" }); });
  it("migrates a missing/empty Ollama Cloud model to deepseek-v4.1-flash:1017", () => { const s = migrateSettings({ schemaVersion: 2, ollamaCloud: { model: "" } }); expect(s.ollamaCloud.model).toBe("deepseek-v4.1-flash:1017"); expect(migrateSettings({ schemaVersion: 3 }).ollamaCloud.model).toBe("deepseek-v4.1-flash:1017"); });
  it("is idempotent on schema v4 and keeps an explicit untagged model there", () => { expect(migrateSettings({ schemaVersion: 4, ollamaCloud: { model: "deepseek-v4.1-flash" } }).ollamaCloud.model).toBe("deepseek-v4.1-flash"); const once = migrateSettings({ schemaVersion: 3 }); expect(migrateSettings(once)).toEqual(once); });
  it("defaults fresh settings to deepseek-v4.1-flash:1017 on schema v4", () => { expect(DEFAULTS.schemaVersion).toBe(4); expect(DEFAULTS.ollamaCloud.model).toBe("deepseek-v4.1-flash:1017"); const fresh = migrateSettings(undefined); expect(fresh.schemaVersion).toBe(4); expect(fresh.ollamaCloud.model).toBe("deepseek-v4.1-flash:1017"); });
});
