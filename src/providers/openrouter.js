// OpenRouter-klient — port av Viskas viska/core/proofread/openai_compat.py.
// POST /chat/completions med SSE-streaming, GET /models för modellista.
import {
  ProviderError,
  streamLines,
  withTimeout,
  maxOutputTokens
} from "./common.js";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_DEFAULT_MODEL = "google/gemma-3-12b-it";

// Bygger OpenRouters `provider`-routingobjekt. Ren funktion (nätverksfri) så
// att den kan enhetstestas. Returnerar undefined när inget behöver styras.
export function buildProviderRouting({ provider, privacy, allowFallbacks } = {}) {
  const routing = {};
  if (provider) {
    routing.order = [provider];
    routing.allow_fallbacks = allowFallbacks !== false;
  }
  if (privacy) {
    routing.data_collection = "deny";
  }
  return Object.keys(routing).length ? routing : undefined;
}

export async function* streamChat({
  apiKey,
  model,
  system,
  text,
  signal,
  provider,
  privacy,
  allowFallbacks
}) {
  if (!apiKey) {
    throw new ProviderError("auth");
  }
  const routing = buildProviderRouting({ provider, privacy, allowFallbacks });
  let res;
  try {
    res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: "POST",
      signal: withTimeout(signal),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "HTTP-Referer": "https://github.com/aeonmediagroup/viska-brev",
        "X-Title": "Mail Proofreader for Thunderbird"
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: text }
        ],
        temperature: 0,
        stream: true,
        max_tokens: maxOutputTokens(text),
        ...(routing ? { provider: routing } : {})
      })
    });
  } catch (err) {
    if (err.name === "AbortError" || err.name === "TimeoutError") {
      throw new ProviderError("timeout");
    }
    throw new ProviderError("generic", { detail: String(err.message || err) });
  }

  if (res.status === 401 || res.status === 403) {
    throw new ProviderError("auth");
  }
  if (res.status === 402) {
    throw new ProviderError("credits");
  }
  if (res.status === 429) {
    throw new ProviderError("rate-limit");
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // Pinnad leverantör otillgänglig med allow_fallbacks:false → tydligt fel.
    if (res.status === 404 && /provider|endpoint/i.test(body)) {
      throw new ProviderError("provider-unavailable", { provider });
    }
    throw new ProviderError("generic", {
      detail: `OpenRouter HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ""}`
    });
  }

  for await (const line of streamLines(res.body)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") return;
    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      continue;
    }
    if (chunk.error) {
      throw new ProviderError("generic", {
        detail: chunk.error.message || JSON.stringify(chunk.error)
      });
    }
    const piece = chunk.choices?.[0]?.delta?.content ?? "";
    if (piece) yield { piece };
  }
}

// → [{id, name, ...}] från /models (kräver ingen nyckel men skickar den om satt)
export async function listModels(apiKey) {
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(`${OPENROUTER_BASE_URL}/models`, {
    headers,
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) {
    throw new ProviderError("generic", { detail: `OpenRouter HTTP ${res.status}` });
  }
  const data = await res.json();
  return data.data || [];
}

// Datacenter/leverantörer för en modell (author/slug):
// → [{tag, provider_name, quantization, pricing:{prompt,completion}, ...}]
// tag är routing-sluggen som stoppas i provider.order (t.ex. "deepinfra/fp4").
export async function listEndpoints(model, apiKey) {
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(
    `${OPENROUTER_BASE_URL}/models/${model}/endpoints`,
    { headers, signal: AbortSignal.timeout(15000) }
  );
  if (!res.ok) {
    throw new ProviderError("generic", { detail: `OpenRouter HTTP ${res.status}` });
  }
  const data = await res.json();
  return data.data?.endpoints || [];
}
