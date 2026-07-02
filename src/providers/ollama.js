// Ollama-klient — port av Viskas viska/core/proofread/ollama.py.
// POST /api/chat med JSONL-streaming, GET /api/tags för modellista/test.
import { ProviderError, jsonlLines, withTimeout } from "./common.js";

export const OLLAMA_DEFAULT_URL = "http://localhost:11434";
export const OLLAMA_DEFAULT_MODEL = "gemma3";

export async function* streamChat({ baseUrl, model, system, text, signal }) {
  let res;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      signal: withTimeout(signal),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: text }
        ],
        stream: true,
        options: { temperature: 0 }
      })
    });
  } catch (err) {
    throw await classifyNetworkError(err, baseUrl);
  }

  if (res.status === 404) {
    throw new ProviderError("model-missing", { model });
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (/model/i.test(body) && /not found/i.test(body)) {
      throw new ProviderError("model-missing", { model });
    }
    throw new ProviderError("generic", { detail: `Ollama HTTP ${res.status}` });
  }

  for await (const line of jsonlLines(res.body)) {
    let chunk;
    try {
      chunk = JSON.parse(line);
    } catch {
      continue;
    }
    if (chunk.error) {
      if (/not found/i.test(chunk.error)) {
        throw new ProviderError("model-missing", { model });
      }
      throw new ProviderError("generic", { detail: chunk.error });
    }
    const piece = chunk.message?.content ?? "";
    if (piece) yield { piece };
    if (chunk.done) return;
  }
}

// → [{name, size, ...}] från /api/tags
export async function listModels(baseUrl) {
  let res;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/tags`, {
      signal: AbortSignal.timeout(10000)
    });
  } catch (err) {
    throw await classifyNetworkError(err, baseUrl);
  }
  if (!res.ok) {
    throw new ProviderError("generic", { detail: `Ollama HTTP ${res.status}` });
  }
  const data = await res.json();
  return data.models || [];
}

// Skiljer "Ollama nere" från "Ollama uppe men CORS blockerar": en
// no-cors-probe lyckas (opakt svar) om servern svarar över huvud taget.
async function classifyNetworkError(err, baseUrl) {
  if (err.name === "AbortError" || err.name === "TimeoutError") {
    return new ProviderError("timeout");
  }
  try {
    await fetch(`${baseUrl.replace(/\/$/, "")}/api/version`, {
      mode: "no-cors",
      signal: AbortSignal.timeout(3000)
    });
    return new ProviderError("cors");
  } catch {
    return new ProviderError("ollama-down");
  }
}
