import { ProviderError } from "./common.js";
import { fetchJson, streamOpenAi } from "./openai-compatible.js";
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1214";
export function buildProviderRouting({ provider } = {}) {
  const pin = provider?.trim();
  return pin ? { zdr: true, only: [pin], allow_fallbacks: false } : { zdr: true };
}
export async function listModels(config = {}) { if (typeof config === "string") config = { apiKey: config }; const data = await fetchJson(`${OPENROUTER_BASE_URL}/models`, { ...config, provider: "openrouter" }); return data.data || []; }
export async function testConnection(config = {}) { if (!config.apiKey) throw new ProviderError("auth", { provider: "openrouter" }); await fetchJson(`${OPENROUTER_BASE_URL}/key`, { ...config, provider: "openrouter" }); const models = await listModels(config); return { ok: true, models }; }
export async function* streamChat(config) {
  if (!config.apiKey) throw new ProviderError("auth", { provider: "openrouter" });
  const request = {
    ...config, baseUrl: OPENROUTER_BASE_URL, provider: "openrouter", routing: buildProviderRouting(config),
    headers: { "HTTP-Referer": "https://getviska.app", "X-Title": "Viska Brev" }
  };
  try {
    yield* streamOpenAi({ ...request, reasoning: { enabled: false } });
  } catch (error) {
    if (error.code !== "reasoning-required" || config.signal?.aborted) throw error;
    yield* streamOpenAi({ ...request, reasoning: { effort: "low", exclude: true } });
  }
}
export async function listEndpoints(model, apiKey) { const data = await fetchJson(`${OPENROUTER_BASE_URL}/models/${encodeURIComponent(model)}/endpoints`, { apiKey, provider: "openrouter", model }); return data.data?.endpoints || []; }
