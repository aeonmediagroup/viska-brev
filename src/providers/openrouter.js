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

export async function* streamChat({ apiKey, model, system, text, signal }) {
  if (!apiKey) {
    throw new ProviderError("auth");
  }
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
        max_tokens: maxOutputTokens(text)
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
