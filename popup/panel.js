// Popup-panelen: vy över bakgrundsjobbet. Tillstånden idle → running →
// review renderas här; själva jobbet kör i background.js och överlever
// att panelen stängs.
import { wordDiff, diffStats, renderDiff } from "../src/lib/diff.js";
import {
  getSettings,
  getSessionChoices,
  saveSessionChoices
} from "../src/lib/settings.js";

const t = (key, subs) => messenger.i18n.getMessage(key, subs);
const $ = (id) => document.getElementById(id);

const VIEWS = ["idle", "running", "review", "error", "applied"];

let tabId = null;
let port = null;
let draft = null; // från inspectDraft: {ownText, detected, inlineReplyDetected}
let currentJob = null;
const choice = { level: "grammar", backend: "ollama", language: "auto" };

// ------------------------------------------------------------------ i18n

function localize() {
  for (const el of document.querySelectorAll("[data-i18n]")) {
    el.textContent = t(el.dataset.i18n);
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

function renderJob(job) {
  currentJob = job;
  if (!job || job.state === "applied") {
    showView("idle");
    return;
  }
  if (job.state === "running") {
    $("running-status").textContent = t("statusStreaming", [job.model || ""]);
    $("stream-output").textContent = job.resultText || "";
    showView("running");
    return;
  }
  if (job.state === "review") {
    const ops = wordDiff(job.ownSnapshot, job.resultText);
    renderDiff($("diff-view"), ops);
    const n = diffStats(ops);
    $("diff-stats").textContent =
      n === 0 ? t("reviewNoChanges") :
      n === 1 ? t("reviewOneChange") : t("reviewChanges", [String(n)]);
    $("warn-draft-changed").hidden = true;
    $("btn-apply-anyway").hidden = true;
    $("btn-apply").hidden = false;
    showView("review");
    return;
  }
  if (job.state === "error") {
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
      'sudo systemctl edit ollama --stdin <<<$\'[Service]\\nEnvironment="OLLAMA_ORIGINS=moz-extension://*"\' && sudo systemctl restart ollama'],
    "model-missing": [null, "errModelMissingHint", `ollama pull ${model}`],
    auth: ["errAuth", "errAuthHint", null],
    credits: ["errCredits", null, null],
    "rate-limit": ["errRateLimit", null, null],
    "provider-unavailable": ["errProviderUnavailable", "errProviderUnavailableHint", null],
    timeout: ["errTimeout", null, null],
    empty: ["errEmpty", null, null]
  };

  const [msgKey, hintKey, command] = map[code] || [null, null, null];
  $("error-message").textContent =
    code === "model-missing" ? t("errModelMissing", [model]) :
    msgKey ? t(msgKey) : t("errGeneric", [detail || code]);
  $("error-hint").textContent = hintKey ? t(hintKey) : "";
  $("error-hint").hidden = !hintKey;
  $("error-command-box").hidden = !command;
  if (command) $("error-command").textContent = command;
  showView("error");
}

// --------------------------------------------------------------- segmented

function bindSegmented(id, key, onChange) {
  const seg = $(id);
  seg.addEventListener("click", (ev) => {
    const btn = ev.target.closest("button");
    if (!btn) return;
    choice[key] = btn.dataset.value;
    updateSegmented(id, key);
    saveSessionChoices({ [key]: choice[key] });
    onChange?.();
  });
}

function updateSegmented(id, key) {
  for (const btn of $(id).querySelectorAll("button")) {
    btn.classList.toggle("active", btn.dataset.value === choice[key]);
  }
}

function updateAutoLabel() {
  $("btn-lang-auto").textContent = draft?.detected
    ? t("langAutoDetected", [draft.detected.toUpperCase()])
    : t("langAuto");
}

// ----------------------------------------------------------------- åtgärder

async function run() {
  $("idle-error").hidden = true;
  const job = await messenger.runtime.sendMessage({
    type: "run",
    tabId,
    level: choice.level,
    backend: choice.backend,
    language: choice.language
  });
  // Porten driver renderingen under körning; slutresultatet kommer här
  // också, vilket täcker fallet där porten hann tappa ett meddelande.
  if (job) renderJob(job);
}

async function apply(force) {
  const res = await messenger.runtime.sendMessage({ type: "apply", tabId, force });
  if (res?.ok) {
    showView("applied");
    setTimeout(() => window.close(), 1200);
  } else if (res?.reason === "draft-changed") {
    $("warn-draft-changed").hidden = false;
    $("btn-apply-anyway").hidden = false;
    $("btn-apply").hidden = true;
  } else {
    showView("idle");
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
      $("stream-output").textContent = msg.text;
      $("stream-output").scrollTop = $("stream-output").scrollHeight;
    } else if (msg.type === "state") {
      renderJob(msg.job);
    }
  });

  // Förval: inställningar + sessionens senaste val.
  const [settings, choices] = await Promise.all([
    getSettings(),
    getSessionChoices()
  ]);
  choice.level = choices.level || settings.defaultLevel;
  choice.backend = choices.backend || settings.backend;
  choice.language = choices.language || "auto";
  updateSegmented("seg-level", "level");
  updateSegmented("seg-backend", "backend");
  updateSegmented("seg-language", "language");

  bindSegmented("seg-level", "level");
  bindSegmented("seg-backend", "backend");
  bindSegmented("seg-language", "language");

  $("btn-run").addEventListener("click", run);
  $("btn-cancel").addEventListener("click", async () => {
    await messenger.runtime.sendMessage({ type: "cancel", tabId });
    showView("idle");
  });
  $("btn-apply").addEventListener("click", () => apply(false));
  $("btn-apply-anyway").addEventListener("click", () => apply(true));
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

  // Pågående/färdigt jobb? Annars idle med språkdetektering.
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
