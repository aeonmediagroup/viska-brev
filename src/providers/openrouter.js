import { ProviderError } from "./common.js";
import { fetchJson, streamOpenAi } from "./openai-compatible.js";
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_DEFAULT_MODEL = "google/gemma-3-12b-it";
export function buildProviderRouting({ provider, privacy, allowFallbacks } = {}) { const r = {}; if (provider) { r.order = [provider]; r.allow_fallbacks = allowFallbacks !== false; } if (privacy) { r.data_collection = "deny"; r.zdr = true; } return Object.keys(r).length ? r : undefined; }
export async function listModels(config = {}) { if (typeof config === "string") config = { apiKey: config }; const data = await fetchJson(`${OPENROUTER_BASE_URL}/models`, { ...config, provider: "openrouter" }); return data.data || []; }
export async function testConnection(config = {}) { if (!config.apiKey) throw new ProviderError("auth", { provider: "openrouter" }); const models = await listModels(config); return { ok: true, models }; }
export function streamChat(config) { if (!config.apiKey) return (async function* () { throw new ProviderError("auth", { provider: "openrouter" }); })(); return streamOpenAi({ ...config, baseUrl: OPENROUTER_BASE_URL, provider: "openrouter", routing: buildProviderRouting(config), headers: { "HTTP-Referer": "https://getviska.app", "X-Title": "Viska Brev" } }); }
export async function listEndpoints(model, apiKey) { const data = await fetchJson(`${OPENROUTER_BASE_URL}/models/${encodeURIComponent(model)}/endpoints`, { apiKey, provider: "openrouter", model }); return data.data?.endpoints || []; }
