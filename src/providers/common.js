// Delat mellan providers: feltyp, streamläsning och timeout-hantering.

// code: ollama-down | cors | model-missing | auth | credits | rate-limit |
//       timeout | empty | generic
export class ProviderError extends Error {
  constructor(code, data = {}) {
    super(code);
    this.code = code;
    this.data = data;
  }
}

// Kombinerar användarens abort-signal med 120 s total-timeout
// (samma gräns som Viska använder).
export function withTimeout(signal, ms = 120000) {
  const signals = [AbortSignal.timeout(ms)];
  if (signal) signals.push(signal);
  return AbortSignal.any(signals);
}

// Läser en byteström rad för rad (JSONL/SSE).
export async function* streamLines(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (line.trim()) yield line;
      }
    }
    if (buffer.trim()) yield buffer;
  } finally {
    reader.releaseLock();
  }
}

export const jsonlLines = streamLines;

// Maxlängd på svaret i förhållande till indata (port av Viskas heuristik).
export function maxOutputTokens(text) {
  return Math.min(8192, Math.max(64, Math.floor(text.length / 3)) + 256);
}
