// Inställningssidan. Autosparar med kort fördröjning; "Sparat ✓" blinkar
// uppe till höger vid varje lyckad skrivning.
import {
  getSettings,
  saveSettings,
  DEFAULT_PROMPTS,
  LEVELS
} from "../src/lib/settings.js";
import * as ollama from "../src/providers/ollama.js";
import * as openrouter from "../src/providers/openrouter.js";
import { requestHostPermission } from "../src/lib/host-permission.js";

const t = (key, subs) => messenger.i18n.getMessage(key, subs);
const $ = (id) => document.getElementById(id);

const LEVEL_LABELS = {
  spelling: "levelSpelling",
  grammar: "levelGrammar",
  extend: "levelExtend"
};

const CORS_FIX_COMMAND =
  "sudo systemctl edit ollama --stdin <<<$'[Service]\\n" +
  'Environment="OLLAMA_ORIGINS=moz-extension://*"\' && sudo systemctl restart ollama';

let settings = null;
let promptLang = "sv";
let saveTimer = null;

function localize() {
  for (const el of document.querySelectorAll("[data-i18n]")) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  }
  document.title = t("optTitle");
}

function scheduleSave(patch) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    settings = await saveSettings(patch);
    const el = $("saved-indicator");
    el.classList.add("show");
    setTimeout(() => el.classList.remove("show"), 1400);
  }, 400);
}

// ------------------------------------------------------------------ Ollama

async function refreshOllamaModels(selected) {
  const select = $("ollama-model");
  try {
    const models = await ollama.listModels($("ollama-url").value.trim());
    select.textContent = "";
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.name;
      opt.textContent = m.name;
      select.appendChild(opt);
    }
    // Behåll vald modell även om den inte finns installerad ännu.
    if (selected && !models.some((m) => m.name === selected)) {
      const opt = document.createElement("option");
      opt.value = selected;
      opt.textContent = `${selected} (?)`;
      select.appendChild(opt);
    }
    select.value = selected || models[0]?.name || "";
    return models;
  } catch (err) {
    select.textContent = "";
    const opt = document.createElement("option");
    opt.value = selected || ollama.OLLAMA_DEFAULT_MODEL;
    opt.textContent = opt.value;
    select.appendChild(opt);
    select.value = opt.value;
    throw err;
  }
}

async function testOllama() {
  const status = $("ollama-status");
  const fixBox = $("ollama-fix");
  status.className = "";
  status.textContent = t("optTesting");
  fixBox.hidden = true;
  // Begär värdbehörighet för en icke-lokal server. Detta är en användargest
  // (knappklick) så request() får visa dialogen; localhost beviljas tyst.
  const granted = await requestHostPermission($("ollama-url").value.trim());
  if (!granted) {
    status.className = "err";
    status.textContent = t("errHostPermission");
    return;
  }
  try {
    const models = await refreshOllamaModels($("ollama-model").value);
    status.className = "ok";
    status.textContent = t("optTestOk", [String(models.length)]);
  } catch (err) {
    status.className = "err";
    if (err.code === "cors") {
      status.textContent = t("errCors");
      $("ollama-fix-text").textContent = t("errCorsHint");
      $("ollama-fix-command").textContent = CORS_FIX_COMMAND;
      fixBox.hidden = false;
    } else if (err.code === "ollama-down") {
      status.textContent = `${t("errOllamaDown")} ${t("errOllamaDownHint")}`;
    } else {
      status.textContent = t("errGeneric", [err.data?.detail || err.code || String(err)]);
    }
  }
}

// -------------------------------------------------------------- OpenRouter

async function refreshOpenrouterModels() {
  try {
    const models = await openrouter.listModels($("openrouter-key").value.trim());
    const list = $("openrouter-models");
    list.textContent = "";
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.id;
      list.appendChild(opt);
    }
  } catch {
    // Datalist är bara en bekvämlighet — fritext fungerar alltid.
  }
}

// Fyller datacenter-dropdownen från endpoints-API:t för aktuell modell.
async function refreshEndpoints(selected) {
  const select = $("openrouter-provider");
  const setOptions = (endpoints) => {
    select.textContent = "";
    const auto = document.createElement("option");
    auto.value = "";
    auto.textContent = t("optProviderAuto");
    select.appendChild(auto);
    for (const ep of endpoints) {
      const opt = document.createElement("option");
      opt.value = ep.tag;
      const price = Number(ep.pricing?.prompt) * 1e6;
      const parts = [ep.provider_name];
      if (ep.quantization && ep.quantization !== "unknown") parts.push(ep.quantization);
      if (Number.isFinite(price)) parts.push(`$${price.toFixed(2)}/M`);
      opt.textContent = parts.join(" · ");
      select.appendChild(opt);
    }
    // Bevara pinnad slug även om den inte finns i listan (t.ex. offline).
    if (selected && !endpoints.some((ep) => ep.tag === selected)) {
      const opt = document.createElement("option");
      opt.value = selected;
      opt.textContent = selected;
      select.appendChild(opt);
    }
    select.value = selected || "";
  };

  const model = $("openrouter-model").value.trim();
  if (!model) {
    setOptions([]);
    return;
  }
  try {
    const endpoints = await openrouter.listEndpoints(
      model,
      $("openrouter-key").value.trim()
    );
    setOptions(endpoints);
  } catch {
    setOptions([]); // Auto + ev. bevarad pin räcker; fritext via listan.
  }
}

function updateFallbacksState() {
  const pinned = !!$("openrouter-provider").value;
  $("fallbacks-row").classList.toggle("disabled", !pinned);
  $("openrouter-fallbacks").disabled = !pinned;
}

let endpointsTimer = null;
function debounceEndpoints() {
  clearTimeout(endpointsTimer);
  endpointsTimer = setTimeout(() => {
    // Behåll pinnat val om det fortfarande gäller; annars faller det tillbaka.
    refreshEndpoints($("openrouter-provider").value).then(updateFallbacksState);
  }, 500);
}

// ----------------------------------------------------------------- promptar

function renderPromptFields() {
  const container = $("prompt-fields");
  container.textContent = "";
  for (const level of LEVELS) {
    const field = document.createElement("div");
    field.className = "prompt-field";

    const head = document.createElement("div");
    head.className = "head";
    const title = document.createElement("strong");
    title.textContent = t(LEVEL_LABELS[level]);
    const reset = document.createElement("button");
    reset.textContent = t("optPromptReset");
    head.append(title, reset);

    const textarea = document.createElement("textarea");
    textarea.value =
      settings.promptOverrides[promptLang]?.[level] ||
      DEFAULT_PROMPTS[promptLang][level];

    textarea.addEventListener("input", () => {
      const value = textarea.value.trim();
      const isDefault = value === DEFAULT_PROMPTS[promptLang][level];
      scheduleSave({
        promptOverrides: { [promptLang]: { [level]: isDefault ? "" : value } }
      });
    });
    reset.addEventListener("click", () => {
      textarea.value = DEFAULT_PROMPTS[promptLang][level];
      scheduleSave({ promptOverrides: { [promptLang]: { [level]: "" } } });
    });

    field.append(head, textarea);
    container.appendChild(field);
  }
}

function bindPromptTabs() {
  for (const lang of ["sv", "en"]) {
    $(`tab-${lang}`).addEventListener("click", () => {
      promptLang = lang;
      $("tab-sv").classList.toggle("active", lang === "sv");
      $("tab-en").classList.toggle("active", lang === "en");
      renderPromptFields();
    });
  }
}

// -------------------------------------------------------------------- init

async function init() {
  localize();
  settings = await getSettings();

  $("default-backend").value = settings.backend;
  $("default-level").value = settings.defaultLevel;
  $("language-preference").value = settings.languagePreference;
  $("ollama-url").value = settings.ollama.baseUrl;
  $("openrouter-key").value = settings.openrouter.apiKey;
  $("openrouter-model").value = settings.openrouter.model;
  $("openrouter-privacy").checked = settings.openrouter.privacy;
  $("openrouter-fallbacks").checked = settings.openrouter.allowFallbacks;

  $("default-backend").addEventListener("change", (e) =>
    scheduleSave({ backend: e.target.value }));
  $("default-level").addEventListener("change", (e) =>
    scheduleSave({ defaultLevel: e.target.value }));
  $("language-preference").addEventListener("change", (e) =>
    scheduleSave({ languagePreference: e.target.value }));
  $("ollama-url").addEventListener("input", (e) =>
    scheduleSave({ ollama: { baseUrl: e.target.value.trim() } }));
  $("ollama-model").addEventListener("change", (e) => {
    scheduleSave({ ollama: { model: e.target.value } });
    $("pull-command").textContent = `ollama pull ${e.target.value}`;
  });
  $("openrouter-key").addEventListener("input", (e) =>
    scheduleSave({ openrouter: { apiKey: e.target.value.trim() } }));
  $("openrouter-model").addEventListener("input", (e) => {
    scheduleSave({ openrouter: { model: e.target.value.trim() } });
    debounceEndpoints();
  });
  $("openrouter-provider").addEventListener("change", (e) => {
    scheduleSave({ openrouter: { provider: e.target.value } });
    updateFallbacksState();
  });
  $("openrouter-privacy").addEventListener("change", (e) =>
    scheduleSave({ openrouter: { privacy: e.target.checked } }));
  $("openrouter-fallbacks").addEventListener("change", (e) =>
    scheduleSave({ openrouter: { allowFallbacks: e.target.checked } }));
  $("btn-refresh-endpoints").addEventListener("click", () =>
    refreshEndpoints($("openrouter-provider").value).then(updateFallbacksState));

  $("btn-refresh-models").addEventListener("click", () => testOllama());
  $("btn-test-ollama").addEventListener("click", () => testOllama());

  const bindCopy = (btnId, getText) => {
    $(btnId).addEventListener("click", async () => {
      await navigator.clipboard.writeText(getText());
      $(btnId).textContent = t("copied");
      setTimeout(() => { $(btnId).textContent = t("btnCopy"); }, 1500);
    });
  };
  bindCopy("btn-copy-pull", () => $("pull-command").textContent);
  bindCopy("btn-copy-fix", () => $("ollama-fix-command").textContent);

  $("pull-command").textContent = `ollama pull ${settings.ollama.model}`;

  bindPromptTabs();
  renderPromptFields();

  // Fyll modellistor i bakgrunden — sidan ska inte blockera på nätverk.
  refreshOllamaModels(settings.ollama.model).catch(() => {});
  refreshOpenrouterModels();
  refreshEndpoints(settings.openrouter.provider).then(updateFallbacksState);
  updateFallbacksState();
}

init();
