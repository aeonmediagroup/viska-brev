import * as ollama from "./ollama.js";
import * as openrouter from "./openrouter.js";
import * as sglang from "./sglang.js";
export const PROVIDERS = Object.freeze({ ollama, "ollama-cloud": { ...ollama, streamChat: (c) => ollama.streamChat({ ...c, provider: "ollama-cloud", cloud: true }), listModels: (c) => ollama.listModels({ ...c, provider: "ollama-cloud", cloud: true }), testConnection: (c) => ollama.testConnection({ ...c, provider: "ollama-cloud", cloud: true }) }, openrouter, sglang });
export const registry = PROVIDERS;
export const getProvider = (id) => PROVIDERS[id];
export function configForProvider(settings, id = settings?.activeProvider) { const key = id || "ollama"; const map = { ollama: "ollama", "ollama-cloud": "ollamaCloud", openrouter: "openrouter", sglang: "sglang" }; if (key === "openrouter") return { ...settings.openrouter }; return { ...(settings?.[map[key]] || {}), provider: key }; }
