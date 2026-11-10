// Jobbtillstånd per compose-flik. Hålls i minnet (AbortController kan inte
// serialiseras) och speglas serialiserbart till storage.session så att ett
// färdigt resultat överlever att event-sidan somnar.
const jobs = new Map(); // tabId → job

const storageKey = (tabId) => `job-${tabId}`;
const jobKey = /^job-\d+$/;

// Thunderbird 128 has no storage.local.getKeys. Only this one-time legacy
// migration enumerates local storage; no new drafts are ever written there.
export async function purgeExpiredJobs() {
  if (browser.storage.session) return;
  const local = browser.storage.local;
  const keys = local.getKeys
    ? (await local.getKeys()).filter((key) => jobKey.test(key))
    : Object.keys(await local.get(null)).filter((key) => jobKey.test(key));
  for (const key of keys) await local.remove(key);
}

export function createJob(tabId, fields) {
  const job = {
    tabId,
    state: "running", // running | review | error | applied
    level: fields.level,
    backend: fields.backend,
    language: fields.language,
    provider: fields.provider,
    model: fields.model,
    attempt: fields.attempt || 1,
    status: fields.status || "connecting",
    retryAnnouncement: "",
    finishReason: "",
    tokenUsage: undefined,
    diagnostics: undefined,
    isPlainText: fields.isPlainText,
    ownSnapshot: fields.ownSnapshot,
    warnInline: fields.warnInline || false,
    requiresPlainFallback: fields.requiresPlainFallback || false,
    resultText: "",
    error: null,
    controller: new AbortController()
  };
  jobs.set(tabId, job);
  return job;
}

export function getJob(tabId) {
  return jobs.get(tabId) || null;
}

// Serialiserbar vy av jobbet — det som popupen behöver för att rita om sig.
export function jobSnapshot(job) {
  if (!job) return null;
  const { controller, ...rest } = job;
  return rest;
}

export async function persistJob(job) {
  if (browser.storage.session) {
    await browser.storage.session.set({ [storageKey(job.tabId)]: jobSnapshot(job) });
  }
}

// Hämta jobb även om event-sidan hunnit starta om (utan controller).
export async function restoreJob(tabId) {
  const inMemory = jobs.get(tabId);
  if (inMemory) return inMemory;
  if (!browser.storage.session) return null;
  const stored = await browser.storage.session.get(storageKey(tabId));
  const snap = stored[storageKey(tabId)];
  if (!snap) return null;
  // A persisted running snapshot cannot be resumed: the event-page restart
  // necessarily lost the live fetch and AbortController. Surface this as a
  // retryable interruption instead of leaving the panel stuck forever.
  const job = snap.state === "running"
    ? {
        ...snap,
        state: "error",
        error: { code: "interrupted", data: { retryable: true } },
        controller: null
      }
    : { ...snap, controller: null };
  jobs.set(tabId, job);
  if (snap.state === "running") await persistJob(job);
  return job;
}

export async function clearJob(tabId) {
  jobs.delete(tabId);
  if (browser.storage.session) await browser.storage.session.remove(storageKey(tabId));
}
