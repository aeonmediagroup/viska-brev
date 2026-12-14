import { ProviderError, TIMEOUTS, jsonlLines, normalizeBaseUrl, requestProvider } from "./common.js";
export const OLLAMA_DEFAULT_URL = "http://localhost:11434";
export const OLLAMA_CLOUD_URL = "https://ollama.com/api";
export const OLLAMA_DEFAULT_MODEL = "gemma3";
const cloud = (c) => c.provider === "ollama-cloud" || c.cloud === true;
const endpoint = (c, path) => `${normalizeBaseUrl(c.baseUrl, cloud(c) ? OLLAMA_CLOUD_URL : OLLAMA_DEFAULT_URL)}${path}`;
const headers = (c) => ({ "Content-Type": "application/json", ...(cloud(c) && c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}) });
export function contextSize(system, text) {
  const estimated = Math.ceil((String(system || "") + String(text || "")).length / 3);
  return Math.min(32768, Math.max(4096, 2 ** Math.ceil(Math.log2(2 * estimated + 512))));
}
function providerFor(config) {
  if (cloud(config) && !config.apiKey) throw new ProviderError("auth", { provider: "ollama-cloud" });
  return cloud(config) ? "ollama-cloud" : "ollama";
}

export async function listModels(config = {}) {
  if (typeof config === "string") config = { baseUrl: config };
  const provider = providerFor(config);
  const data = await requestProvider(endpoint(config, cloud(config) ? "/tags" : "/api/tags"),
    { headers: headers(config), signal: config.signal }, { provider, baseUrl: config.baseUrl });
  return data.models || [];
}
export async function testConnection(config = {}) { const models = await listModels(config); return { ok: true, models }; }

export async function* streamChat(config) {
  const provider = providerFor(config);
  const { model, system, text, baseUrl } = config;
  const timeouts = cloud(config) ? TIMEOUTS.remote : TIMEOUTS.local;
  const { body, signal } = await requestProvider(endpoint(config, cloud(config) ? "/chat" : "/api/chat"), {
    method: "POST", headers: headers(config), signal: config.signal,
    body: JSON.stringify({
      model, messages: [{ role: "system", content: system }, { role: "user", content: text }],
      stream: true, think: false,
      options: { temperature: 0, ...(!cloud(config) ? { num_ctx: contextSize(system, text) } : {}) }
    })
  }, { provider, model, baseUrl }, true);
  try {
    for await (const line of jsonlLines(body, { signal, firstTokenTimeoutMs: timeouts.firstTokenMs, idleTimeoutMs: timeouts.idleMs })) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { throw new ProviderError("incomplete_response", { provider, model }); }
      if (event.error) throw new ProviderError(/not found/i.test(event.error) ? "model-missing" : "generic", { provider, model });
      const piece = event.message?.content;
      if (piece) yield { piece, provider, model };
      if (event.done) {
        if (event.done_reason === "length") throw new ProviderError("truncated", { provider, model });
        return;
      }
    }
    throw new ProviderError("incomplete_response", { provider, model });
  } finally { signal.dispose(); }
}
