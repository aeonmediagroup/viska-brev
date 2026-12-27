import { DEFAULT_PROMPTS, LEVELS, getSettings, saveSettings } from "../src/lib/settings.js";
import { getProvider } from "../src/providers/index.js";
import { requestHostPermission, validateBaseUrl } from "../src/lib/host-permission.js";

const $ = (id) => document.getElementById(id);
const PROVIDER_LABELS = { ollama: "Ollama Server", "ollama-cloud": "Ollama Cloud", openrouter: "OpenRouter", sglang: "SGLang" };
const i18n = (key, subs) => browser.i18n.getMessage(key, subs);
function localize() {
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = i18n(el.dataset.i18n);
  for (const el of document.querySelectorAll("[data-i18n-aria-label]")) el.setAttribute("aria-label", i18n(el.dataset.i18nAriaLabel));
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) el.placeholder = i18n(el.dataset.i18nPlaceholder);
  document.title = i18n("settingsUi0");
  document.documentElement.lang = browser.i18n.getUILanguage?.().startsWith("sv") ? "sv" : "en";
}

let state, promptLang = "sv", timer, queued = Promise.resolve();
let pendingSave = false;
function merge(base, patch) { const out = { ...base }; for (const [key, value] of Object.entries(patch || {})) out[key] = value && typeof value === "object" && !Array.isArray(value) ? merge(base[key] || {}, value) : value; return out; }
function saveStatus(text, kind = "") { const el = $("saved-indicator"); el.textContent = text; el.className = `${kind} show`; }
function flushSave() {
  if (!pendingSave) return queued;
  clearTimeout(timer);
  pendingSave = false;
  const snapshot = structuredClone(state);
  queued = queued.then(() => saveSettings(snapshot)).then((saved) => {
    state = merge(saved, state);
    if (!pendingSave) saveStatus(i18n("settingsUi1"), "ok");
  }, () => saveStatus(i18n("settingsSaveFailed"), "err"));
  return queued;
}
function schedule(patch) { state = merge(state, patch); pendingSave = true; saveStatus(i18n("settingsSaving"), "saving"); clearTimeout(timer); timer = setTimeout(flushSave, 250); }
document.addEventListener("visibilitychange", () => { if (document.hidden) void flushSave(); });
window.addEventListener("pagehide", () => { void flushSave(); });
function updateHttpWarning() { document.querySelector('[data-provider="sglang"] .http-warning').hidden = !($("sglang-key").value && $("sglang-url").value.startsWith("http://")); }
function config(id) { return id === "ollama-cloud" ? state.ollamaCloud : state[id]; }
function setModels(card, models) { const list = card.querySelector("datalist"); list.textContent = ""; for (const model of models) { const option = document.createElement("option"); option.value = model.id || model.name || model.model; list.append(option); } }
function connectionMessage(id, error) {
  const codes = { timeout: "errTimeout", network: "errNetwork", credits: "errCredits", incomplete_response: "errIncompleteResponse", auth: id === "ollama-cloud" ? "settingsCloudAuth" : "settingsAuth", "host-permission": "settingsHostPermission", "model-missing": id === "ollama-cloud" ? "errCloudModelMissing" : "settingsModelMissing", "rate-limit": id === "ollama-cloud" ? "errCloudRateLimit" : "settingsRateLimit", "ollama-down": "settingsOllamaDown", "provider-unavailable": id === "ollama-cloud" ? "settingsCloudUnavailable" : "settingsProviderUnavailable" };
  return codes[error.code] ? i18n(codes[error.code], [config(id)?.model || ""]) : i18n("settingsConnectionFailed", [error.code || error.message || i18n("settingsUnknownError")]);
}
async function connect(card, modelsOnly = false) { const id = card.dataset.provider; const line = card.querySelector(".connection-status"); const button = card.querySelector(`[data-action="${modelsOnly ? "models" : "test"}"]`); button.disabled = true; card.setAttribute("aria-busy", "true"); line.className = "connection-status running"; line.textContent = modelsOnly ? i18n("settingsRefreshing") : i18n("settingsTesting"); try { const cfg = config(id); if (cfg.baseUrl) { validateBaseUrl(cfg.baseUrl); if (!(await requestHostPermission(cfg.baseUrl))) throw Object.assign(new Error(), { code: "host-permission" }); } const provider = getProvider(id); const result = modelsOnly ? await provider.listModels(cfg) : await provider.testConnection(cfg); const models = Array.isArray(result) ? result : result?.models || []; setModels(card, models); line.textContent = modelsOnly ? i18n("settingsModelsRefreshed", [String(models.length)]) : i18n("settingsConnected", [PROVIDER_LABELS[id], String(models.length)]); line.className = "connection-status ok"; } catch (error) { line.textContent = connectionMessage(id, error); line.className = "connection-status err"; } finally { button.disabled = false; card.setAttribute("aria-busy", "false"); } }
function renderPrompts() { const root = $("prompt-fields"); const labels = { spelling: "levelSpelling", grammar: "levelGrammar", extend: "levelExtend" }; root.textContent = ""; for (const level of LEVELS) { const wrap = document.createElement("div"); const head = document.createElement("div"); const label = document.createElement("strong"); const reset = document.createElement("button"); const area = document.createElement("textarea"); wrap.className = "prompt-field"; head.className = "head"; label.textContent = i18n(labels[level]); reset.type = "button"; reset.textContent = i18n("settingsReset"); area.dataset.level = level; area.setAttribute("aria-label", i18n("settingsPromptLabel", [i18n(labels[level]), i18n(promptLang === "sv" ? "settingsUi17" : "settingsUi18")])); area.value = state.promptOverrides?.[promptLang]?.[level] || DEFAULT_PROMPTS[promptLang][level]; area.addEventListener("input", () => schedule({ promptOverrides: { [promptLang]: { [level]: area.value === DEFAULT_PROMPTS[promptLang][level] ? "" : area.value } } })); reset.addEventListener("click", () => { area.value = DEFAULT_PROMPTS[promptLang][level]; area.dispatchEvent(new Event("input")); }); head.append(label, reset); wrap.append(head, area); root.append(wrap); } }
function selectPromptLanguage(lang) { promptLang = lang; for (const candidate of ["sv", "en"]) { const tab = $("tab-" + candidate); const selected = candidate === lang; tab.classList.toggle("active", selected); tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1; } $("prompt-fields").setAttribute("aria-labelledby", "tab-" + lang); renderPrompts(); }
function bindPromptTabs() {
  const tabs = ["sv", "en"].map((lang) => $("tab-" + lang));
  const tablist = tabs[0].closest('[role="tablist"]');
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => selectPromptLanguage(index === 0 ? "sv" : "en"));
  }
  tablist.addEventListener("keydown", (event) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    const current = tabs.indexOf(document.activeElement);
    if (current < 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
      (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    selectPromptLanguage(next === 0 ? "sv" : "en");
  });
}
function bind(id, patcher) { const el = $(id); const event = el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input"; el.addEventListener(event, () => patcher(el.type === "checkbox" ? el.checked : el.value.trim())); }
function markRecommended() {
  const label = i18n("recommendedNoRetention");
  $("ollama-cloud-badge").textContent = label;
  const option = $("opt-ollama-cloud");
  option.textContent = `${option.textContent} — ${label}`;
}
async function init() {
  localize();
  markRecommended();
  state = await getSettings();
  const values = { "active-provider": state.activeProvider, "default-level": state.defaultLevel, "language-preference": state.languagePreference, "ollama-url": state.ollama.baseUrl, "ollama-model": state.ollama.model, "ollama-cloud-key": state.ollamaCloud.apiKey, "ollama-cloud-model": state.ollamaCloud.model, "openrouter-key": state.openrouter.apiKey, "openrouter-model": state.openrouter.model, "openrouter-provider": state.openrouter.provider || "", "sglang-url": state.sglang.baseUrl, "sglang-key": state.sglang.apiKey, "sglang-model": state.sglang.model };
  for (const [id, value] of Object.entries(values)) $(id).value = value;
  updateHttpWarning();
  for (const [id, group, key] of [["ollama-url", "ollama", "baseUrl"], ["ollama-model", "ollama", "model"], ["ollama-cloud-key", "ollamaCloud", "apiKey"], ["ollama-cloud-model", "ollamaCloud", "model"], ["openrouter-key", "openrouter", "apiKey"], ["openrouter-model", "openrouter", "model"], ["openrouter-provider", "openrouter", "provider"], ["sglang-url", "sglang", "baseUrl"], ["sglang-key", "sglang", "apiKey"], ["sglang-model", "sglang", "model"]]) bind(id, (value) => { schedule({ [group]: { [key]: value } }); if (group === "sglang") updateHttpWarning(); });
  bind("active-provider", (value) => schedule({ activeProvider: value })); bind("default-level", (value) => schedule({ defaultLevel: value })); bind("language-preference", (value) => schedule({ languagePreference: value }));
  for (const card of document.querySelectorAll(".provider-card")) { card.querySelector('[data-action="test"]').addEventListener("click", () => connect(card)); card.querySelector('[data-action="models"]').addEventListener("click", () => connect(card, true)); }
  for (const button of document.querySelectorAll("[data-show]")) button.addEventListener("click", () => { const input = $(button.dataset.show); input.type = input.type === "password" ? "text" : "password"; button.textContent = input.type === "password" ? i18n("settingsUi27") : i18n("settingsHide"); });
  for (const button of document.querySelectorAll("[data-clear]")) button.addEventListener("click", () => { const input = $(button.dataset.clear); input.value = ""; input.dispatchEvent(new Event("input")); input.focus(); });
  bindPromptTabs(); selectPromptLanguage(browser.i18n.getUILanguage?.()?.startsWith("sv") ? "sv" : "en"); saveStatus(i18n("settingsUi1"), "ok");
}
init().catch((error) => saveStatus(i18n("settingsFailed", [error.message]), "err"));
