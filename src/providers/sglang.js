import { fetchJson, streamOpenAi } from "./openai-compatible.js";
export const SGLANG_DEFAULT_URL = "http://localhost:30000/v1";
export async function listModels(config = {}) { const data = await fetchJson(`${String(config.baseUrl || SGLANG_DEFAULT_URL).replace(/\/$/, "")}/models`, { ...config, provider: "sglang" }); return data.data || []; }
export async function testConnection(config = {}) { const models = await listModels(config); return { ok: true, models }; }
export function streamChat(config) { return streamOpenAi({ ...config, baseUrl: config.baseUrl || SGLANG_DEFAULT_URL, provider: "sglang" }); }
