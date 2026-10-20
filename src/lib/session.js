// Jobbtillstånd per compose-flik. Hålls i minnet (AbortController kan inte
// serialiseras) och speglas serialiserbart till storage.session så att ett
// färdigt resultat överlever att event-sidan somnar.
const jobs = new Map(); // tabId → job

const area = () => browser.storage.session ?? browser.storage.local;
const storageKey = (tabId) => `job-${tabId}`;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
export async function purgeExpiredJobs() {
  if (browser.storage.session) return;
  const entries = await browser.storage.local.get(null);
  for (const [key, value] of Object.entries(entries)) {
    if (/^job-\d+$/.test(key) && (!value?.savedAt || Date.now() - value.savedAt > MAX_AGE_MS)) {
      jobs.delete(Number(key.slice(4)));
      await browser.storage.local.remove(key);
    }
  }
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
  if (!browser.storage.session) job.savedAt ??= Date.now();
  await area().set({ [storageKey(job.tabId)]: jobSnapshot(job) });
  await purgeExpiredJobs();
}

// Hämta jobb även om event-sidan hunnit starta om (utan controller).
export async function restoreJob(tabId) {
  const inMemory = jobs.get(tabId);
  if (inMemory) {
    if (browser.storage.session || (inMemory.savedAt && Date.now() - inMemory.savedAt <= MAX_AGE_MS)) return inMemory;
    await clearJob(tabId);
  }
  const stored = await area().get(storageKey(tabId));
  const snap = stored[storageKey(tabId)];
  if (!snap) return null;
  if (!browser.storage.session && (!snap.savedAt || Date.now() - snap.savedAt > MAX_AGE_MS)) {
    await area().remove(storageKey(tabId));
    return null;
  }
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
  await area().remove(storageKey(tabId));
  await purgeExpiredJobs();
}
