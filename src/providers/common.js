/** Shared provider primitives. These deliberately never retain request text. */
export class ProviderError extends Error {
  constructor(code, data = {}) {
    super(code);
    this.name = "ProviderError";
    this.code = code;
    this.data = data;
  }
}

export const TIMEOUTS = {
  local: { firstTokenMs: 30_000, idleMs: 45_000 },
  remote: { firstTokenMs: 45_000, idleMs: 60_000 }
};

/** Combine caller cancellation with a timeout without replacing it. */
export function withTimeout(signal, ms = 45_000) {
  const controller = new AbortController();
  let timedOut = false;
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, ms);
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  controller.signal.timeoutReason = () => timedOut;
  controller.signal.clearTimeout = () => clearTimeout(timer);
  controller.signal.dispose = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
  controller.signal.abortRequest = () => controller.abort();
  controller.signal.addEventListener("abort", () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }, { once: true });
  return controller.signal;
}

export function isAbortError(error) {
  return error?.name === "AbortError" || error?.name === "TimeoutError";
}

/** Reads CRLF/LF byte streams; chunks can end at any character. */
export async function* streamLines(body, { signal, firstTokenTimeoutMs = 45_000, idleTimeoutMs = 60_000 } = {}) {
  if (!body) throw new ProviderError("provider-unavailable");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let timer;
  let rejectIdle;
  const idlePromise = new Promise((_, reject) => { rejectIdle = reject; });
  // Keep-alive bytes must not keep an abandoned job running indefinitely.
  const deadline = setTimeout(() => rejectIdle(new ProviderError("timeout")), 300_000);
  let rejectAbort;
  const abortPromise = new Promise((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(new ProviderError("cancelled"));
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  let received = false;
  const reset = () => {
    clearTimeout(timer);
    const phase = received ? "idle" : "first-token";
    timer = setTimeout(() => { rejectIdle(new ProviderError(`${phase}-timeout`, { phase })); }, received ? idleTimeoutMs : firstTokenTimeoutMs);
  };
  reset();
  try {
    while (true) {
      let result;
      try { result = await Promise.race([reader.read(), idlePromise, abortPromise]); }
      catch (error) {
        if (signal?.aborted) throw new ProviderError("cancelled");
        throw error instanceof ProviderError ? error : new ProviderError("network");
      }
      if (result.done) break;
      received = true;
      reset();
      buffer += decoder.decode(result.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const raw of lines) yield raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    }
    buffer += decoder.decode();
    if (buffer) yield buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
  } finally {
    clearTimeout(timer);
    clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
    if (signal?.aborted) signal.abortRequest?.();
    try { await reader.cancel(); } catch { /* no-op */ }
    try { reader.releaseLock(); } catch { /* no-op */ }
  }
}

export const jsonlLines = streamLines;

/** Parse blank-line delimited SSE records, including multiple data fields. */
export async function* sseEvents(body, options) {
  let data = [];
  for await (const line of streamLines(body, options)) {
    if (!line) {
      if (data.length) yield data.join("\n");
      data = [];
    } else if (line.startsWith("data:")) {
      data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (data.length) yield data.join("\n");
}

export function normalizeBaseUrl(baseUrl, fallback) {
  const candidate = String(baseUrl || fallback || "").trim().replace(/\/+$/, "");
  let url;
  try { url = new URL(candidate); } catch { throw new ProviderError("invalid-url"); }
  if (!/^https?:$/.test(url.protocol)) throw new ProviderError("invalid-url");
  return url.toString().replace(/\/$/, "");
}

export function classifyHttpStatus(status, { model, provider, baseUrl, detail } = {}) {
  if (status === 403 && provider === "ollama" && (!baseUrl || new URL(baseUrl).hostname !== "ollama.com")) {
    return new ProviderError("cors", { model, provider });
  }
  if (status === 401 || status === 403) return new ProviderError("auth", { model, provider });
  if (status === 402) return new ProviderError("credits", { model, provider });
  if (status === 404) return new ProviderError("model-missing", { model, provider });
  if (status === 408 || status === 504) return new ProviderError("timeout", { model, provider });
  if (status === 429 && /quota|insufficient.credit|usage limit/i.test(detail)) return new ProviderError("credits", { model, provider });
  if (status === 429) return new ProviderError("rate-limit", { model, provider });
  if (status === 502 || status === 503) return new ProviderError("provider-unavailable", { model, provider });
  if (provider === "openrouter" && status === 400 && /reasoning/i.test(detail) &&
      /mandatory|required|cannot be disabled|not supported/i.test(detail)) return new ProviderError("reasoning-required", { model, provider });
  return new ProviderError("generic", { model, provider, status });
}

/** Model-aware output budget. Reasoning reserves at least 4096 output tokens. */
export function outputBudget({ text = "", modelMaxOutput = 8192, reasoning = false } = {}) {
  const expected = Math.max(256, Math.ceil(String(text).length / 3) + 384);
  const reserve = reasoning ? 4096 : 0;
  const max = Math.max(1, Number(modelMaxOutput) || 8192);
  return Math.min(max, Math.max(reserve, expected + reserve));
}

export function reasoningEffort(model, supported = []) {
  const values = supported.length ? supported : ["low", "medium", "high", "xhigh"];
  if (/deepseek.*v?4.*flash/i.test(model)) return values.includes("high") ? "high" : values[0];
  return values.includes("low") ? "low" : values[0];
}

// Compatibility export while 0.3.x callers migrate.
export const maxOutputTokens = (text) => outputBudget({ text });

export function classifyCompletion({ visibleContent = "", reasoningContent = "", finishReason, nativeFinishReason, interrupted = false } = {}) {
  if (interrupted) return "interrupted";

  const reason = `${finishReason || ""} ${nativeFinishReason || ""}`.toLowerCase();
  if (/length|token|budget|max/.test(reason)) return visibleContent ? "truncated" : "budget-exhausted";
  if (/filter|error|cancel|abort/.test(reason)) return "interrupted";
  if (visibleContent) return "partial";
  if (reasoningContent) return "reasoning-only";
  return "empty";
}

export function shouldRetry({ attempt = 0, visibleContent = "", classification, cancelled = false } = {}) {
  return !cancelled && attempt === 0 && !visibleContent &&
    (classification === "budget-exhausted" || classification === "reasoning-only");
}

/** Keep the deadline active through JSON and HTTP error bodies, not just headers. */
export async function requestProvider(url, options, { provider, model, baseUrl }, stream = false) {
  const local = provider === "ollama";
  const signal = withTimeout(options.signal, stream ? TIMEOUTS[local ? "local" : "remote"].firstTokenMs : 15_000);
  try {
    const response = await fetch(url, { ...options, signal, redirect: "error" });
    if (!response.ok) {
      const detail = await response.text();
      throw classifyHttpStatus(response.status, { provider, model, baseUrl, detail });
    }
    if (!stream) {
      const data = await response.json();
      signal.dispose();
      return data;
    }
    signal.clearTimeout();
    return { body: response.body, signal };
  } catch (error) {
    signal.dispose();
    if (error instanceof ProviderError) throw error;
    const code = options.signal?.aborted ? "cancelled" : signal.timeoutReason() ? "timeout" :
      error instanceof SyntaxError ? "incomplete_response" : local ? "ollama-down" : "network";
    throw new ProviderError(code, { provider, model });
  }
}
