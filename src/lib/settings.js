import svPrompts from "../prompts/sv.js";
import enPrompts from "../prompts/en.js";
export const LEVELS = ["spelling", "grammar", "extend"];
export const DEFAULT_PROMPTS = { sv: svPrompts, en: enPrompts };
export const DEFAULTS = Object.freeze({ schemaVersion: 2, activeProvider: "ollama", ollama: { baseUrl: "http://localhost:11434", model: "gemma3" }, ollamaCloud: { baseUrl: "https://ollama.com/api", apiKey: "", model: "gemma3" }, openrouter: { apiKey: "", model: "google/gemma-3-12b-it", provider: "", privacy: true, allowFallbacks: true, reasoning: false }, sglang: { baseUrl: "http://localhost:30000/v1", apiKey: "", model: "" }, defaultLevel: "grammar", languagePreference: "auto", promptOverrides: { sv: {}, en: {} } });
export function deepMerge(base, patch) { const out = { ...base }; for (const [k, v] of Object.entries(patch || {})) { if (v === undefined) continue; out[k] = v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k]) ? deepMerge(base[k], v) : v; } return out; }
/** Convert 0.3.x settings without dropping user backend, models, prompts or routing. */
export function migrateSettings(stored) { const old = stored || {}; if (old.schemaVersion >= 2) return deepMerge(DEFAULTS, old); const activeProvider = old.activeProvider || (old.backend === "openrouter" ? "openrouter" : "ollama"); return deepMerge(DEFAULTS, { ...old, schemaVersion: 2, activeProvider, ollama: old.ollama, openrouter: old.openrouter, ollamaCloud: old.ollamaCloud, sglang: old.sglang }); }
export async function getSettings() { const stored = await browser.storage.local.get("settings"); const next = migrateSettings(stored.settings); if (stored.settings && stored.settings.schemaVersion !== 2) await browser.storage.local.set({ settings: next }); return next; }
export async function saveSettings(patch) { const current = await getSettings(); const next = deepMerge(current, patch); await browser.storage.local.set({ settings: next }); return next; }
export function resolvePrompt(settings, language, level) { const lang = language in DEFAULT_PROMPTS ? language : "en"; const override = settings.promptOverrides?.[lang]?.[level]; return (override && override.trim()) || DEFAULT_PROMPTS[lang][level]; }
const sessionArea = () => browser.storage.session ?? browser.storage.local;
export async function getSessionChoices() { return (await sessionArea().get("sessionChoices")).sessionChoices || {}; }
export async function saveSessionChoices(patch) { const current = await getSessionChoices(); await sessionArea().set({ sessionChoices: { ...current, ...patch } }); }
