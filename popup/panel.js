// The popup panel: a view of the background job. The states idle → running →
// review are rendered here; the job itself runs in background.js and
// survives the panel being closed.
import { canShowDiff, streamPreview } from "../src/lib/limits.js";
import { wordDiff, diffStats, renderDiff } from "../src/lib/diff.js";
import {
  getSettings,
  getSessionChoices,
  saveSessionChoices
} from "../src/lib/settings.js";
import { hasHostPermission } from "../src/lib/host-permission.js";
import { warnsOnShortResult } from "../src/lib/replacement.js";

const t = (key, subs) => messenger.i18n.getMessage(key, subs);
const $ = (id) => document.getElementById(id);

const VIEWS = ["idle", "running", "review", "error", "applied"];

let tabId = null;
let port = null;
let draft = null; // from inspectDraft: {ownText, detected, inlineReplyDetected}
let currentJob = null;
let pendingPlainReplace = false;
let confirmedChars = null;
const choice = { level: "grammar", provider: "ollama", language: "auto" };
let settingsCache = null;

// ------------------------------------------------------------------ i18n

function localize() {
  document.documentElement.lang = messenger.i18n.getUILanguage?.().startsWith("sv") ? "sv" : "en";
  for (const el of document.querySelectorAll("[data-i18n]")) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll("[data-i18n-aria-label]")) {
    el.setAttribute("aria-label", t(el.dataset.i18nAriaLabel));
  }
  for (const el of document.querySelectorAll("[data-i18n-title]")) {
    el.title = t(el.dataset.i18nTitle);
  }
}

// ------------------------------------------------------------------- vyer

function showView(name) {
  for (const v of VIEWS) {
    $(`view-${v}`).hidden = v !== name;
  }
}

function setComplexFallback(required) {
  $("warn-complex-html").hidden = !required;
  $("btn-replace-plain").hidden = !required;
  $("btn-apply").disabled = required;
  $("btn-apply").setAttribute("aria-disabled", String(required));
  if (required) $("btn-apply").setAttribute("aria-describedby", "warn-complex-html");
  else $("btn-apply").removeAttribute("aria-describedby");
}

function renderJob(job) {
  currentJob = job;
  if (!job || job.state === "applied") {
    showView("idle");
    return;
  }
  if (job.state === "running") {
    $("running-status").textContent = `${job.provider} · ${job.model} · ${t("panelAttempt", [String(job.attempt || 1)])} · ${job.status || "streaming"}`;
    $("retry-status").hidden = !job.retryAnnouncement;
    $("retry-status").textContent = job.retryAnnouncement || "";
    $("stream-output").textContent = streamPreview(job.resultText || "");
    showView("running");
    return;
  }
  if (job.state === "review") {
    if (canShowDiff(job.ownSnapshot, job.resultText)) {
      const ops = wordDiff(job.ownSnapshot, job.resultText);
      renderDiff($("diff-view"), ops);
      const n = diffStats(ops);
      $("diff-stats").textContent = n === 0 ? t("reviewNoChanges") :
        n === 1 ? t("reviewOneChange") : t("reviewChanges", [String(n)]);
    } else {
      $("diff-view").textContent = streamPreview(job.resultText);
      $("diff-stats").textContent = t("reviewTooLong");
    }
    $("warn-draft-changed").hidden = true;
    $("apply-error").hidden = true;
    $("btn-apply-anyway").hidden = true;
    $("btn-proofread-again").hidden = true;
    $("confirm-replace-own").hidden = true;
    confirmedChars = null;
    $("btn-apply").hidden = false;
    setComplexFallback(!!job.requiresPlainFallback);
    $("warn-short-result").hidden = !warnsOnShortResult(job.ownSnapshot, job.resultText, job.level);
    showView("review");
    return;
  }
  if (job.state === "error") {
    $("diagnostics").textContent = JSON.stringify(job.diagnostics || { provider: job.provider, model: job.model, attempt: job.attempt, errorType: job.error?.code }, null, 2);
    renderError(job.error);
  }
}

function renderError(error) {
  const code = error?.code || "generic";
  const model = error?.data?.model || "";
  const detail = error?.data?.detail || "";

  const map = {
    "nothing-to-proofread": ["errNothingToProofread", null, null],
    "ollama-down": ["errOllamaDown", "errOllamaDownHint", null],
    "host-permission": ["errHostPermission", "errHostPermissionHint", null],
    cors: ["errCors", "errCorsHint",
      'sudo systemctl edit ollama --drop-in=viska-brev --stdin <<<$\'[Service]\\nEnvironment="OLLAMA_ORIGINS=moz-extension://*"\' && sudo systemctl restart ollama'],
    "model-missing": ["errRemoteModel", null, null],
    auth: ["errAuth", "errAuthHint", null],
    truncated: ["errTruncated", null, null],
    credits: ["errCredits", null, null],
    "rate-limit": ["errRateLimit", null, null],
    "provider-unavailable": ["errProviderUnavailable", "errProviderUnavailableHint", null],
    network: ["errNetwork", null, null],
    timeout: ["errTimeout", null, null],
    "missing-configuration": ["errMissingConfiguration", null, null],
    "first-token-timeout": ["errFirstTokenTimeout", null, null],
    "idle-timeout": ["errIdleTimeout", null, null],
    interrupted: ["errInterrupted", null, null],
    "token-limit": ["errTokenLimit", null, null],
    "reasoning-only": ["errReasoningOnly", null, null],
    overload: ["errOverload", null, null],
    empty: ["errEmpty", null, null],
    incomplete_response: ["errIncompleteResponse", null, null],
    "draft-too-long": ["errDraftTooLong", null, null]
  };

  if ((error?.data?.provider || currentJob?.provider) === "ollama") {
    map["model-missing"] = ["errModelMissing", "errModelMissingHint", /^[a-z0-9][a-z0-9._:/-]*$/i.test(model) ? `ollama pull ${model}` : null];
  }
  if (error?.data?.provider === "ollama-cloud") {
    if (code === "model-missing") map[code] = ["errCloudModelMissing", null, null];
    if (code === "rate-limit") map[code] = ["errCloudRateLimit", null, null];
  }
  const [msgKey, hintKey, command] = map[code] || [null, null, null];
  const providerNames = { ollama: "Ollama Server", "ollama-cloud": "Ollama Cloud", openrouter: "OpenRouter", sglang: "SGLang" };
  $("error-message").textContent =
    code === "model-missing" ? t(msgKey, [model]) :
    code === "auth" ? t(msgKey, [providerNames[error?.data?.provider || currentJob?.provider] || t("providerUnknown")]) :
    msgKey ? t(msgKey) : t("errGeneric", [detail || code]);
  $("error-hint").textContent = hintKey ? t(hintKey) : "";
  $("error-hint").hidden = !hintKey;
  $("error-command-box").hidden = !command;
  if (command) $("error-command").textContent = command;
  showView("error");
}

// --------------------------------------------------------------- segmented

function chooseSegment(id, key, btn, onChange) {
  if (!btn || btn.dataset.value === choice[key]) return;
  choice[key] = btn.dataset.value;
  updateSegmented(id, key);
  saveSessionChoices({ [key]: choice[key] });
  onChange?.();
}

function bindSegmented(id, key, onChange) {
  const seg = $(id);
  seg.addEventListener("click", (ev) => {
    const btn = ev.target.closest('button[role="radio"]');
    if (btn && seg.contains(btn)) chooseSegment(id, key, btn, onChange);
  });
  seg.addEventListener("keydown", (ev) => {
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) return;
    ev.preventDefault();
    const buttons = Array.from(seg.querySelectorAll('button[role="radio"]'));
    const current = buttons.indexOf(document.activeElement);
    const offset = ["ArrowRight", "ArrowDown"].includes(ev.key) ? 1 : -1;
    const index = ev.key === "Home" ? 0 : ev.key === "End" ? buttons.length - 1 :
      (current + offset + buttons.length) % buttons.length;
    chooseSegment(id, key, buttons[index], onChange);
    buttons[index].focus();
  });
}

function updateSegmented(id, key) {
  for (const btn of $(id).querySelectorAll('button[role="radio"]')) {
    const active = btn.dataset.value === choice[key];
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
    btn.tabIndex = active ? 0 : -1;
  }
}

function updateAutoLabel() {
  $("btn-lang-auto").textContent = draft?.detected
    ? t("langAutoDetected", [draft.detected.toUpperCase()])
    : t("langAuto");
}

// ----------------------------------------------------------------- actions

async function run() {
  $("idle-error").hidden = true;
  const job = await messenger.runtime.sendMessage({
    type: "run",
    tabId,
    level: choice.level,
    provider: choice.provider,
    language: choice.language
  });
  // The port drives rendering during the run; the final result arrives here
  // too, which covers the case where the port dropped a message.
  if (job) renderJob(job);
}

async function apply(force, plain = false) {
  pendingPlainReplace = plain;
  $("apply-error").hidden = true;
  let res;
  try {
    res = await messenger.runtime.sendMessage({ type: "apply", tabId, force, plain, confirmedChars });
  } catch {
    $("apply-error").hidden = false;
    return;
  }
  if (res?.ok) {
    pendingPlainReplace = false;
    showView("applied");
    setTimeout(() => window.close(), 1200);
  } else if (res?.reason === "draft-changed") {
    $("warn-draft-changed").hidden = false;
    confirmedChars = res.ownChars;
    $("confirm-replace-own").textContent = t("confirmReplaceOwn", [String(res.ownChars)]);
    $("confirm-replace-own").hidden = false;
    $("btn-proofread-again").hidden = false;
    $("btn-apply-anyway").hidden = false;
    $("btn-apply").hidden = true;
    $("btn-proofread-again").focus();
  } else if (res?.reason === "complex-html") {
    setComplexFallback(true);
  } else {
    $("apply-error").hidden = false;
  }
}

// ------------------------------------------------------------------- init

async function init() {
  localize();

  const [tab] = await messenger.tabs.query({
    active: true,
    currentWindow: true
  });
  tabId = tab.id;

  port = messenger.runtime.connect({ name: `panel-${tabId}` });
  port.onMessage.addListener((msg) => {
    if (msg.type === "chunk") {
      $("stream-output").textContent = streamPreview(msg.text);
      $("stream-output").scrollTop = $("stream-output").scrollHeight;
    } else if (msg.type === "state") {
      renderJob(msg.job);
    }
  });

  // Defaults: settings + the session's latest choices.
  const [settings, choices] = await Promise.all([
    getSettings(),
    getSessionChoices()
  ]);
  settingsCache = settings;
  choice.level = choices.level || settings.defaultLevel;
  choice.provider = choices.provider || settings.activeProvider;
  choice.language = choices.language || "auto";
  updateSegmented("seg-level", "level");
  updateSegmented("seg-language", "language");

  bindSegmented("seg-level", "level");
  bindSegmented("seg-language", "language");

  const providerLabels = { ollama: "Ollama Server", "ollama-cloud": "Ollama Cloud", openrouter: "OpenRouter", sglang: "SGLang" };
  for (const id of Object.keys(providerLabels)) {
    const cfg = id === "ollama-cloud" ? settings.ollamaCloud : settings[id];
    const option = document.createElement("option"); option.value = id;
    option.textContent = `${providerLabels[id]} · ${cfg.model || t("panelNoModel")} · ${id === "ollama" || id === "sglang" ? t("panelLocalCustom") : t("panelCloud")}`;
    $("provider-select").append(option);
  }
  $("provider-select").value = choice.provider;
  const validateChoice = async () => {
    choice.provider = $("provider-select").value;
    const cfg = choice.provider === "ollama-cloud" ? settingsCache.ollamaCloud : settingsCache[choice.provider];
    $("btn-run").disabled = true;
    const missingConfig = !cfg?.model || (["ollama-cloud", "openrouter"].includes(choice.provider) && !cfg.apiKey);
    const missingPermission = !missingConfig && cfg.baseUrl ? !(await hasHostPermission(cfg.baseUrl)) : false;
    const missing = missingConfig || missingPermission;
    $("btn-run").disabled = missing;
    $("config-warning").hidden = !missing;
    $("config-warning").textContent = missing ? t("errMissingConfiguration") : "";
    saveSessionChoices({ provider: choice.provider });
  };
  $("provider-select").addEventListener("change", validateChoice);
  validateChoice();

  $("btn-run").addEventListener("click", run);
  $("btn-cancel").addEventListener("click", async () => {
    await messenger.runtime.sendMessage({ type: "cancel", tabId });
    showView("idle");
  });
  $("btn-apply").addEventListener("click", () => apply(false));
  $("btn-apply-anyway").addEventListener("click", () => apply(true, pendingPlainReplace));
  $("btn-proofread-again").addEventListener("click", run);
  $("btn-replace-plain").addEventListener("click", () => apply(false, true));
  $("btn-copy-result").addEventListener("click", () => navigator.clipboard.writeText(currentJob?.resultText || ""));
  $("btn-discard").addEventListener("click", async () => {
    await messenger.runtime.sendMessage({ type: "discard", tabId });
    showView("idle");
  });
  $("btn-retry").addEventListener("click", run);
  $("btn-error-back").addEventListener("click", async () => {
    await messenger.runtime.sendMessage({ type: "discard", tabId });
    showView("idle");
  });
  $("btn-settings").addEventListener("click", () => {
    messenger.runtime.sendMessage({ type: "openOptions" });
    window.close();
  });
  $("btn-copy-command").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("error-command").textContent);
    $("btn-copy-command").textContent = t("copied");
    setTimeout(() => {
      $("btn-copy-command").textContent = t("btnCopy");
    }, 1500);
  });
  $("btn-copy-diagnostics").addEventListener("click", () => navigator.clipboard.writeText($("diagnostics").textContent));

  // A running or finished job? Otherwise idle with language detection.
  const [job, draftInfo] = await Promise.all([
    messenger.runtime.sendMessage({ type: "getState", tabId }),
    messenger.runtime.sendMessage({ type: "inspectDraft", tabId })
  ]);
  draft = draftInfo;
  updateAutoLabel();
  $("warn-inline").hidden = !draft?.inlineReplyDetected;

  if (job && (job.state === "running" || job.state === "review" || job.state === "error")) {
    renderJob(job);
  } else {
    showView("idle");
  }
}

init().catch((err) => {
  document.body.textContent = String(err);
});
