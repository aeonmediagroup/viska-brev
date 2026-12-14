import { ProviderError, TIMEOUTS, classifyCompletion, classifyHttpStatus, requestProvider, normalizeBaseUrl, outputBudget, reasoningEffort, sseEvents } from "./common.js";

export function authHeaders(apiKey, extra = {}) {
  return { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), ...extra };
}

export async function fetchJson(url, { apiKey, headers, signal, provider, model } = {}) {
  return requestProvider(url, { headers: authHeaders(apiKey, headers), signal }, { provider, model });
}

/** Shared stream for OpenAI-compatible endpoints (OpenRouter and SGLang). */
export async function* streamOpenAi({ baseUrl, apiKey, model, system, text, signal, provider, routing, reasoning, modelMaxOutput, headers, attempt = 0 }) {
  const root = normalizeBaseUrl(baseUrl);
  const router = provider === "openrouter";
  const mandatoryReasoning = !router && /deepseek.*v?4/i.test(model);
  const usesReasoning = router ? Boolean(reasoning?.effort) : mandatoryReasoning || Boolean(reasoning && reasoning !== "off");
  const supportedEfforts = mandatoryReasoning ? ["high", "xhigh"] : reasoning?.supportedEfforts;
  const requestedEffort = typeof reasoning === "string" && !["auto", "true"].includes(reasoning) ? reasoning : null;
  const effort = /deepseek.*v?4.*flash/i.test(model) ? "high" : requestedEffort || reasoningEffort(model, supportedEfforts);
  const reasoningConfig = router ? { reasoning } : usesReasoning ? { reasoning: { effort } } : {};
  const body = {
    model, messages: [{ role: "system", content: system }, { role: "user", content: text }],
    temperature: 0, stream: true,
    max_tokens: outputBudget({ text, modelMaxOutput: modelMaxOutput || (mandatoryReasoning ? 32768 : 8192), reasoning: usesReasoning }),
    ...(routing ? { provider: routing } : {}), ...reasoningConfig
  };
  const { body: stream, signal: first } = await requestProvider(`${root}/chat/completions`, {
    method: "POST", headers: authHeaders(apiKey, headers), body: JSON.stringify(body), signal
  }, { provider, model }, true);
  let visible = ""; let thoughts = ""; let finishReason; let nativeFinishReason; let usage; let done = false;
  try {
    for await (const payload of sseEvents(stream, { signal: first, idleTimeoutMs: TIMEOUTS.remote.idleMs })) {
      if (payload === "[DONE]") { done = true; break; }
      let event;
      try { event = JSON.parse(payload); } catch { throw new ProviderError("incomplete_response", { provider, model }); }
      if (event.error) {
        const type = event.error.code || event.error.type || "generic";
        if (Number(type) >= 400) throw classifyHttpStatus(Number(type), { provider, model });
        const code = /auth|key/i.test(type) ? "auth" : /credit|payment|quota/i.test(type) ? "credits" : /rate/i.test(type) ? "rate-limit" : /model.*not.*found/i.test(event.error.message || "") ? "model-missing" : "generic";
        throw new ProviderError(code, { provider, model });
      }
      usage = event.usage || usage;
      const choice = event.choices?.[0];
      if (!choice) continue;
      finishReason = choice.finish_reason || finishReason;
      nativeFinishReason = choice.native_finish_reason || nativeFinishReason;
      const delta = choice.delta || {};
      const thinking = delta.reasoning ?? delta.reasoning_content ?? "";
      thoughts += thinking;
      const piece = delta.content ?? "";
      if (piece) { visible += piece; yield { piece, provider, model, attempt, usage, finishReason, nativeFinishReason }; }
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (signal?.aborted) throw new ProviderError("cancelled", { provider, model });
    throw error;
  } finally { first.dispose(); }
  if (!done && !finishReason) throw new ProviderError("interrupted", { provider, model, attempt, visible: Boolean(visible) });
  const classification = classifyCompletion({ visibleContent: visible, reasoningContent: thoughts, finishReason, nativeFinishReason });
  if (classification !== "partial") throw new ProviderError(classification === "budget-exhausted" ? "token-limit" : classification, { provider, model, attempt, finishReason, nativeFinishReason, usage });
}
