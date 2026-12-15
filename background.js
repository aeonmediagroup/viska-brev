// Bakgrundsorkestrator (MV3 event page, klassiskt skript).
// Owns all network calls and job state; the popup is only a view.
// Modules are loaded with dynamic import (classic scripts cannot use static
// import, but import() works in Thunderbird event pages).
"use strict";

let modsPromise = null;
function mods() {
  modsPromise ??= (async () => {
    const [settings, session, splitter, detect, providers, common, hostPerm, diagnostics, limits, replacement] =
      await Promise.all([
        import("/src/lib/settings.js"),
        import("/src/lib/session.js"),
        import("/src/lib/quote-splitter.js"),
        import("/src/lib/language-detect.js"),
        import("/src/providers/index.js"),
        import("/src/providers/common.js"),
        import("/src/lib/host-permission.js"),
        import("/src/lib/diagnostics.js"),
        import("/src/lib/limits.js"),
        import("/src/lib/replacement.js")
      ]);
    return { settings, session, splitter, detect, providers, common, hostPerm, diagnostics, limits, replacement };
  })();
  return modsPromise;
}

const confirmedDrafts = new Map(); // tabId → user text shown in the confirmation
const ports = new Map(); // tabId → Port (open popup panel)

void mods().then(({ session }) => session.purgeExpiredJobs());

// ---------------------------------------------------------------- menyer

const MENU_LEVELS = [
  ["spelling", "menuRunSpelling"],
  ["grammar", "menuRunGrammar"],
  ["extend", "menuRunExtend"]
];

messenger.runtime.onInstalled.addListener(() => {
  for (const [level, msgKey] of MENU_LEVELS) {
    messenger.menus.create(
      {
        id: `run-${level}`,
        title: messenger.i18n.getMessage(msgKey),
        contexts: ["compose_action_menu"]
      },
      () => void messenger.runtime.lastError // "already exists" is harmless
    );
  }
  messenger.menus.create(
    {
      id: "open-settings",
      title: messenger.i18n.getMessage("menuOpenSettings"),
      contexts: ["compose_action_menu"]
    },
    () => void messenger.runtime.lastError
  );
});

messenger.menus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "open-settings") {
    messenger.runtime.openOptionsPage();
    return;
  }
  const match = /^run-(.+)$/.exec(info.menuItemId);
  if (match && tab?.id != null) {
    runWithDefaults(tab.id, match[1]);
  }
});

messenger.commands.onCommand.addListener(async (command) => {
  const match = /^proofread-level-(.+)$/.exec(command);
  if (!match) return;
  const [tab] = await messenger.tabs.query({
    type: "messageCompose",
    active: true,
    lastFocusedWindow: true
  });
  if (tab) runWithDefaults(tab.id, match[1]);
});

async function runWithDefaults(tabId, level) {
  const { settings } = await mods();
  const [prefs, choices] = await Promise.all([
    settings.getSettings(),
    settings.getSessionChoices()
  ]);
  runJob(tabId, {
    level,
    provider: choices.provider || prefs.activeProvider,
    language: choices.language || "auto"
  });
}

// ------------------------------------------------- popup-port (streaming)

messenger.runtime.onConnect.addListener((port) => {
  const match = /^panel-(\d+)$/.exec(port.name);
  if (!match) return;
  const tabId = Number(match[1]);
  ports.set(tabId, port);
  setBadge(tabId, "");
  port.onDisconnect.addListener(() => {
    if (ports.get(tabId) === port) ports.delete(tabId);
  });
});

function postToPanel(tabId, message) {
  const port = ports.get(tabId);
  if (!port) return;
  try {
    port.postMessage(message);
  } catch {
    ports.delete(tabId);
  }
}

// When the compose tab closes, no draft may remain in the extension storage.
messenger.tabs.onRemoved.addListener((tabId) => { void discardJob(tabId); });

// ------------------------------------------------------ meddelandeprotokoll

messenger.runtime.onMessage.addListener((msg) => {
  switch (msg?.type) {
    case "run":
      return runJob(msg.tabId, msg);
    case "cancel":
      return cancelJob(msg.tabId);
    case "apply":
      return applyJob(msg.tabId, msg.force === true, msg.plain === true, msg.confirmedChars);
    case "discard":
      return discardJob(msg.tabId);
    case "getState":
      return getState(msg.tabId);
    case "inspectDraft":
      return inspectDraft(msg.tabId);
    case "openOptions":
      return messenger.runtime.openOptionsPage();
  }
  return undefined;
});

// Quick look at the draft when the panel opens: own text + detected language.
async function inspectDraft(tabId) {
  const { splitter, detect } = await mods();
  const details = await messenger.compose.getComposeDetails(tabId);
  const isPlainText = details.isPlainText;
  const split = isPlainText
    ? splitter.splitPlain(details.plainTextBody)
    : splitter.splitHtml(details.body);
  return {
    ownText: split.ownText,
    detected: detect.detectLanguage(split.ownText),
    isPlainText,
    inlineReplyDetected: split.inlineReplyDetected
  };
}

async function getState(tabId) {
  const { session } = await mods();
  const job = await session.restoreJob(tabId);
  return session.jobSnapshot(job);
}

// ---------------------------------------------------------------- run

async function runJob(tabId, { level, provider: providerId, backend, language }) {
  const m = await mods();
  const { session, splitter, detect, settings: settingsMod, common, hostPerm } = m;

  // Cancel any running job for the same tab.
  const existing = session.getJob(tabId);
  existing?.controller?.abort();

  confirmedDrafts.delete(tabId);
  await session.clearJob(tabId);
  setBadge(tabId, "");
  const prefs = await settingsMod.getSettings();
  providerId ||= backend || prefs.activeProvider;
  const details = await messenger.compose.getComposeDetails(tabId);
  const isPlainText = details.isPlainText;
  const raw = isPlainText ? details.plainTextBody : details.body;
  const split = isPlainText
    ? splitter.splitPlain(raw)
    : splitter.splitHtml(raw);

  if (!split.ownText) {
    return recordError(tabId, "nothing-to-proofread", session);
  }

  if (m.limits.isDraftTooLong(split.ownText)) {
    return recordError(tabId, "draft-too-long", session);
  }

  let lang = language && language !== "auto" ? language : null;
  lang ??= detect.detectLanguage(split.ownText);
  lang ??= prefs.languagePreference !== "auto" ? prefs.languagePreference : null;
  lang ??= messenger.i18n.getUILanguage().startsWith("sv") ? "sv" : "en";

  const system = settingsMod.resolvePrompt(prefs, lang, level);
  const provider = m.providers.getProvider(providerId);
  const providerConfig = m.providers.configForProvider(prefs, providerId);
  const model = providerConfig.model;
  if (!provider || !model || (["ollama-cloud", "openrouter"].includes(providerId) && !providerConfig.apiKey)) {
    return recordError(tabId, "missing-configuration", session);
  }

  // An Ollama server on the network (not localhost) needs a runtime permission
  // that can only be requested from a user gesture, i.e. in the settings
  // "Test connection". If it is missing the call is blocked silently; give a clear error.
  if (
    providerConfig.baseUrl &&
    !(await hostPerm.hasHostPermission(providerConfig.baseUrl))
  ) {
    return recordError(tabId, "host-permission", session);
  }

  const job = session.createJob(tabId, {
    level,
    backend: providerId,
    language: lang,
    provider: providerId,
    model,
    attempt: 1,
    status: "connecting",
    isPlainText,
    ownSnapshot: split.ownText,
    warnInline: split.inlineReplyDetected
  });
  await session.persistJob(job);
  postToPanel(tabId, { type: "state", job: session.jobSnapshot(job) });
  setBadge(tabId, "…");

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      job.attempt = attempt + 1;
      job.status = attempt ? "retrying" : "waiting-for-first-token";
      await session.persistJob(job);
      postToPanel(tabId, { type: "state", job: session.jobSnapshot(job) });
      try {
        const stream = provider.streamChat({ ...providerConfig, model, system, text: split.ownText, signal: job.controller.signal, attempt, ...(attempt ? { reasoning: false, modelMaxOutput: (providerConfig.modelMaxOutput || 8192) * 2 } : {}) });
        let lastPush = 0;
        for await (const event of stream) {
          job.finishReason = event.finishReason || job.finishReason;
          job.tokenUsage = event.usage || job.tokenUsage;
          if (!event.piece) continue;
          job.status = "streaming";
          job.resultText += event.piece;
          const now = Date.now();
          if (now - lastPush > 100) { lastPush = now; postToPanel(tabId, { type: "chunk", text: job.resultText }); }
        }
        break;
      } catch (error) {
        const retryable = !job.resultText && attempt === 0 && ["token-limit", "reasoning-only"].includes(error.code);
        if (!retryable) throw error;
        job.retryAnnouncement = messenger.i18n.getMessage("retryAnnouncement");
        postToPanel(tabId, { type: "state", job: session.jobSnapshot(job) });
      }
    }

    job.resultText = job.resultText.trim();
    if (!job.resultText) {
      throw new common.ProviderError("empty");
    }

    // Pre-assess the replacement path for the review. The race guard still
    // runs at Replace, but the panel can show right away when only the
    // explicit plain-paragraph path is safe.
    if (!isPlainText) {
      job.requiresPlainFallback = !splitter.patchHtmlText(
        raw,
        split.ownText,
        job.resultText
      ).ok;
    }

    job.state = "review";
    job.status = "complete";
    job.diagnostics = m.diagnostics.sanitizeDiagnostics(job);
    await session.persistJob(job);
    setBadge(tabId, "✓");
    messenger.composeAction.setTitle({
      tabId,
      title: messenger.i18n.getMessage("resultReadyTitle")
    });
    postToPanel(tabId, { type: "state", job: session.jobSnapshot(job) });
    return session.jobSnapshot(job);
  } catch (err) {
    if (job.controller.signal.aborted) {
      // Cancelled by the user; the job has already been cleaned up by cancelJob.
      return null;
    }
    job.state = "error";
    job.error = {
      code: err.code || "generic",
      data: err.data || { detail: String(err.message || err) }
    };
    job.diagnostics = m.diagnostics.sanitizeDiagnostics({ ...job, error: job.error });
    await session.persistJob(job);
    setBadge(tabId, ports.has(tabId) ? "" : "!");
    postToPanel(tabId, { type: "state", job: session.jobSnapshot(job) });
    return session.jobSnapshot(job);
  }
}

async function recordError(tabId, code, session) {
  const job = session.createJob(tabId, { ownSnapshot: "" });
  job.state = "error";
  job.error = { code, data: {} };
  await session.persistJob(job);
  setBadge(tabId, ports.has(tabId) ? "" : "!");
  const snapshot = session.jobSnapshot(job);
  postToPanel(tabId, { type: "state", job: snapshot });
  return snapshot;
}

async function cancelJob(tabId) {
  const { session } = await mods();
  const job = session.getJob(tabId);
  job?.controller?.abort();
  confirmedDrafts.delete(tabId);
  await session.clearJob(tabId);
  setBadge(tabId, "");
  postToPanel(tabId, { type: "state", job: null });
  return null;
}

async function discardJob(tabId) {
  const { session } = await mods();
  session.getJob(tabId)?.controller?.abort();
  confirmedDrafts.delete(tabId);
  await session.clearJob(tabId);
  setBadge(tabId, "");
  return null;
}

// --------------------------------------------------------------- Replace

async function applyJob(tabId, force, plain, confirmedChars) {
  const { session, splitter, replacement } = await mods();
  const job = await session.restoreJob(tabId);
  if (!job || job.state !== "review") {
    return { ok: false, reason: "no-job" };
  }

  // Race guard: fetch the draft again and compare it with the snapshot from the run.
  const details = await messenger.compose.getComposeDetails(tabId);
  const isPlainText = details.isPlainText;
  const raw = isPlainText ? details.plainTextBody : details.body;
  const freshSplit = isPlainText
    ? splitter.splitPlain(raw)
    : splitter.splitHtml(raw);

  const decision = replacement.replacementDecision(
    freshSplit.ownText, job.ownSnapshot, force,
    confirmedChars === freshSplit.ownText.length ? confirmedDrafts.get(tabId) : null
  );
  if (!decision.ok) {
    confirmedDrafts.set(tabId, freshSplit.ownText);
    return decision;
  }

  if (isPlainText) {
    await messenger.compose.setComposeDetails(tabId, {
      plainTextBody: splitter.joinPlain(freshSplit, job.resultText)
    });
  } else {
    const patched = splitter.patchHtmlText(raw, freshSplit.ownText, job.resultText);
    if (!patched.ok && !plain) return { ok: false, reason: "complex-html" };
    await messenger.compose.setComposeDetails(tabId, {
      body: patched.ok ? patched.html : splitter.joinHtml(raw, job.resultText)
    });
  }

  confirmedDrafts.delete(tabId);
  await session.clearJob(tabId);
  setBadge(tabId, "");
  messenger.composeAction.setTitle({ tabId, title: null });
  return { ok: true };
}

function setBadge(tabId, text) {
  messenger.composeAction.setBadgeText({ tabId, text: text || null });
  if (text === "✓") {
    messenger.composeAction.setBadgeBackgroundColor({
      tabId,
      color: "#2e7d32"
    });
  } else if (text === "!") {
    messenger.composeAction.setBadgeBackgroundColor({
      tabId,
      color: "#b00020"
    });
  }
}
