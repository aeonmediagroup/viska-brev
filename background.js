// Bakgrundsorkestrator (MV3 event page, klassiskt skript).
// Äger alla nätverksanrop och jobbtillstånd; popupen är bara en vy.
// Moduler laddas med dynamisk import (klassiska skript kan inte använda
// statisk import, men import() fungerar i Thunderbirds event pages).
"use strict";

let modsPromise = null;
function mods() {
  modsPromise ??= (async () => {
    const [settings, session, splitter, detect, ollama, openrouter, common, hostPerm] =
      await Promise.all([
        import("/src/lib/settings.js"),
        import("/src/lib/session.js"),
        import("/src/lib/quote-splitter.js"),
        import("/src/lib/language-detect.js"),
        import("/src/providers/ollama.js"),
        import("/src/providers/openrouter.js"),
        import("/src/providers/common.js"),
        import("/src/lib/host-permission.js")
      ]);
    return { settings, session, splitter, detect, ollama, openrouter, common, hostPerm };
  })();
  return modsPromise;
}

const ports = new Map(); // tabId → Port (öppen popup-panel)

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
      () => void messenger.runtime.lastError // "already exists" är ofarligt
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
    backend: choices.backend || prefs.backend,
    language: choices.language || "auto"
  });
}

// ------------------------------------------------- popup-port (streaming)

messenger.runtime.onConnect.addListener((port) => {
  const match = /^panel-(\d+)$/.exec(port.name);
  if (!match) return;
  const tabId = Number(match[1]);
  ports.set(tabId, port);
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

// ------------------------------------------------------ meddelandeprotokoll

messenger.runtime.onMessage.addListener((msg) => {
  switch (msg?.type) {
    case "run":
      return runJob(msg.tabId, msg);
    case "cancel":
      return cancelJob(msg.tabId);
    case "apply":
      return applyJob(msg.tabId, msg.force === true);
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

// Snabbtitt på utkastet när panelen öppnas: egen text + detekterat språk.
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

// ---------------------------------------------------------------- körning

async function runJob(tabId, { level, backend, language }) {
  const m = await mods();
  const { session, splitter, detect, settings: settingsMod, common, hostPerm } = m;

  // Avbryt ev. pågående jobb för samma flik.
  const existing = session.getJob(tabId);
  existing?.controller?.abort();

  const prefs = await settingsMod.getSettings();
  const details = await messenger.compose.getComposeDetails(tabId);
  const isPlainText = details.isPlainText;
  const split = isPlainText
    ? splitter.splitPlain(details.plainTextBody)
    : splitter.splitHtml(details.body);

  if (!split.ownText) {
    const snapshot = errorSnapshot(tabId, "nothing-to-proofread");
    postToPanel(tabId, { type: "state", job: snapshot });
    return snapshot;
  }

  let lang = language && language !== "auto" ? language : null;
  lang ??= detect.detectLanguage(split.ownText);
  lang ??= prefs.languagePreference !== "auto" ? prefs.languagePreference : null;
  lang ??= messenger.i18n.getUILanguage().startsWith("sv") ? "sv" : "en";

  const system = settingsMod.resolvePrompt(prefs, lang, level);
  const provider = backend === "openrouter" ? m.openrouter : m.ollama;
  const model =
    backend === "openrouter" ? prefs.openrouter.model : prefs.ollama.model;

  // En Ollama-server på nätverket (ej localhost) kräver körlägesbehörighet som
  // bara kan begäras från en användargest — alltså i inställningarnas
  // "Testa anslutning". Saknas den blockeras anropet tyst; ge tydligt fel.
  if (
    backend === "ollama" &&
    !(await hostPerm.hasHostPermission(prefs.ollama.baseUrl))
  ) {
    const snapshot = errorSnapshot(tabId, "host-permission");
    setBadge(tabId, "!");
    postToPanel(tabId, { type: "state", job: snapshot });
    return snapshot;
  }

  const job = session.createJob(tabId, {
    level,
    backend,
    language: lang,
    provider: backend,
    model,
    isPlainText,
    ownSnapshot: split.ownText,
    warnInline: split.inlineReplyDetected
  });
  await session.persistJob(job);
  postToPanel(tabId, { type: "state", job: session.jobSnapshot(job) });
  setBadge(tabId, "…");

  try {
    const stream = provider.streamChat({
      baseUrl: prefs.ollama.baseUrl,
      apiKey: prefs.openrouter.apiKey,
      model,
      system,
      text: split.ownText,
      signal: job.controller.signal,
      provider: prefs.openrouter.provider,
      privacy: prefs.openrouter.privacy,
      allowFallbacks: prefs.openrouter.allowFallbacks
    });

    let lastPush = 0;
    for await (const { piece } of stream) {
      job.resultText += piece;
      const now = Date.now();
      if (now - lastPush > 100) {
        lastPush = now;
        postToPanel(tabId, { type: "chunk", text: job.resultText });
      }
    }

    job.resultText = job.resultText.trim();
    if (!job.resultText) {
      throw new common.ProviderError("empty");
    }

    job.state = "review";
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
      // Avbrutet av användaren — jobbet är redan städat av cancelJob.
      return null;
    }
    job.state = "error";
    job.error = {
      code: err.code || "generic",
      data: err.data || { detail: String(err.message || err) }
    };
    await session.persistJob(job);
    setBadge(tabId, "!");
    postToPanel(tabId, { type: "state", job: session.jobSnapshot(job) });
    return session.jobSnapshot(job);
  }
}

function errorSnapshot(tabId, code) {
  return {
    tabId,
    state: "error",
    error: { code, data: {} },
    resultText: "",
    ownSnapshot: ""
  };
}

async function cancelJob(tabId) {
  const { session } = await mods();
  const job = session.getJob(tabId);
  job?.controller?.abort();
  await session.clearJob(tabId);
  setBadge(tabId, "");
  postToPanel(tabId, { type: "state", job: null });
  return null;
}

async function discardJob(tabId) {
  const { session } = await mods();
  await session.clearJob(tabId);
  setBadge(tabId, "");
  return null;
}

// --------------------------------------------------------------- Ersätt

async function applyJob(tabId, force) {
  const { session, splitter } = await mods();
  const job = await session.restoreJob(tabId);
  if (!job || job.state !== "review") {
    return { ok: false, reason: "no-job" };
  }

  // Racevakt: hämta utkastet på nytt och jämför med snapshot från körningen.
  const details = await messenger.compose.getComposeDetails(tabId);
  const isPlainText = details.isPlainText;
  const raw = isPlainText ? details.plainTextBody : details.body;
  const freshSplit = isPlainText
    ? splitter.splitPlain(raw)
    : splitter.splitHtml(raw);

  if (!force && freshSplit.ownText !== job.ownSnapshot) {
    return { ok: false, reason: "draft-changed" };
  }

  if (isPlainText) {
    await messenger.compose.setComposeDetails(tabId, {
      plainTextBody: splitter.joinPlain(freshSplit, job.resultText)
    });
  } else {
    await messenger.compose.setComposeDetails(tabId, {
      body: splitter.joinHtml(raw, job.resultText)
    });
  }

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
      color: "#16a34a"
    });
  } else if (text === "!") {
    messenger.composeAction.setBadgeBackgroundColor({
      tabId,
      color: "#dc2626"
    });
  }
}
