// Inställningsschema och lagring (browser.storage.local).
import svPrompts from "../prompts/sv.js";
import enPrompts from "../prompts/en.js";

export const LEVELS = ["spelling", "grammar", "extend"];
export const DEFAULT_PROMPTS = { sv: svPrompts, en: enPrompts };

export const DEFAULTS = {
  schemaVersion: 1,
  backend: "ollama", // "ollama" | "openrouter"
  ollama: { baseUrl: "http://localhost:11434", model: "gemma3" },
  openrouter: {
    apiKey: "",
    model: "google/gemma-3-12b-it",
    provider: "", // routing-slug (tag); "" = auto (OpenRouter väljer)
    privacy: true, // → data_collection: "deny"
    allowFallbacks: true // gäller endast när provider är pinnad
  },
  defaultLevel: "grammar",
  languagePreference: "auto", // "auto" | "sv" | "en"
  promptOverrides: { sv: {}, en: {} }
};

function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] =
      v && typeof v === "object" && !Array.isArray(v) &&
      base[k] && typeof base[k] === "object" && !Array.isArray(base[k])
        ? deepMerge(base[k], v)
        : v;
  }
  return out;
}

export async function getSettings() {
  const stored = await browser.storage.local.get("settings");
  return deepMerge(DEFAULTS, stored.settings);
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = deepMerge(current, patch);
  await browser.storage.local.set({ settings: next });
  return next;
}

// Prompt för (språk, nivå): användaroverride före bundlad default.
// Okänt språk faller tillbaka på engelska (som Viska).
export function resolvePrompt(settings, language, level) {
  const lang = language in DEFAULT_PROMPTS ? language : "en";
  const override = settings.promptOverrides?.[lang]?.[level];
  return (override && override.trim()) || DEFAULT_PROMPTS[lang][level];
}

// Session-minne (senast använda val i panelen). storage.session kräver TB 115+;
// faller tillbaka på storage.local under en separat nyckel om det saknas.
const sessionArea = () => browser.storage.session ?? browser.storage.local;

export async function getSessionChoices() {
  const stored = await sessionArea().get("sessionChoices");
  return stored.sessionChoices || {};
}

export async function saveSessionChoices(patch) {
  const current = await getSessionChoices();
  await sessionArea().set({ sessionChoices: { ...current, ...patch } });
}
