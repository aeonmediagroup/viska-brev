const SECRET = /(?:bearer\s+|api[_-]?key[=:]\s*|sk-)[^\s,;]+|\b[A-Za-z0-9_-]{24,}\b/gi;
/** Safe, copyable diagnostics: never includes request text, prompts or API keys. */
export function sanitizeDiagnostics(input = {}) {
  const error = input.error || {};
  return {
    provider: input.provider || error.data?.provider || "",
    model: input.model || error.data?.model || "",
    attempt: Number(input.attempt || error.data?.attempt || 0),
    finishReason: input.finishReason || error.data?.finishReason || "",
    tokenUsage: input.tokenUsage || error.data?.usage || undefined,
    errorType: input.errorType || error.code || "",
    detail: String(input.detail || error.data?.detail || "").replace(SECRET, "[redacted]").slice(0, 240)
  };
}
export const formatDiagnostics = (input) => JSON.stringify(sanitizeDiagnostics(input), null, 2);
