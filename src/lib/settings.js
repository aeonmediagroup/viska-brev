import svPrompts from "../prompts/sv.js";
import enPrompts from "../prompts/en.js";
export const LEVELS = ["spelling", "grammar", "extend"];
export const DEFAULT_PROMPTS = { sv: svPrompts, en: enPrompts };
export const DEFAULTS = Object.freeze({ schemaVersion: 5, activeProvider: "ollama", ollama: { baseUrl: "http://localhost:11434", model: "gemma3" }, ollamaCloud: { baseUrl: "https://ollama.com/api", apiKey: "", model: "deepseek-v4.1-flash:1214" }, openrouter: { apiKey: "", model: "deepseek/deepseek-v4.1-flash-1214", provider: "" }, sglang: { baseUrl: "http://localhost:30000/v1", apiKey: "", model: "" }, defaultLevel: "grammar", languagePreference: "auto", promptOverrides: { sv: {}, en: {} } });
export function deepMerge(base, patch) { const out = { ...base }; for (const [k, v] of Object.entries(patch || {})) { if (v === undefined) continue; out[k] = v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k]) ? deepMerge(base[k], v) : v; } return out; }
/** Migrate only known defaults; keep custom models and the local-first backend. */
export function migrateSettings(stored = {}) {
  const version = stored?.schemaVersion || 1;
  const next = structuredClone(deepMerge(DEFAULTS, stored));
  if (version < 5) {
    next.schemaVersion = 5;
    if (!stored?.activeProvider && stored?.backend === "openrouter") next.activeProvider = "openrouter";
    const model = next.ollamaCloud.model;
    if (!model || model === "deepseek-v4.1-flash:1017" ||
        (version < 4 && model === "deepseek-v4.1-flash") || (version < 3 && model === "gemma3")) {
      next.ollamaCloud.model = DEFAULTS.ollamaCloud.model;
    }
    if (next.openrouter.model === "google/gemma-3-12b-it") next.openrouter.model = DEFAULTS.openrouter.model;
    delete next.openrouter.privacy;
    delete next.openrouter.allowFallbacks;
    delete next.openrouter.reasoning;
  }
  return next;
}
export async function getSettings() { const stored = await browser.storage.local.get("settings"); const next = migrateSettings(stored.settings); if (stored.settings && stored.settings.schemaVersion !== DEFAULTS.schemaVersion) await browser.storage.local.set({ settings: next }); return next; }
export async function saveSettings(patch) { const current = await getSettings(); const next = deepMerge(current, patch); await browser.storage.local.set({ settings: next }); return next; }
export function resolvePrompt(settings, language, level) { const lang = language in DEFAULT_PROMPTS ? language : "en"; const override = settings.promptOverrides?.[lang]?.[level]; return (override && override.trim()) || DEFAULT_PROMPTS[lang][level]; }
const sessionArea = () => browser.storage.session ?? browser.storage.local;
export async function getSessionChoices() { return (await sessionArea().get("sessionChoices")).sessionChoices || {}; }
export async function saveSessionChoices(patch) { const current = await getSessionChoices(); await sessionArea().set({ sessionChoices: { ...current, ...patch } }); }
