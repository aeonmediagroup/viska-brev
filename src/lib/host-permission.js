// Runtime host permission for a user-defined Ollama server.
//
// localhost/127.0.0.1:11434 is covered by the manifest's required host_permissions.
// All other hosts (LAN/remote) are unknown at build time and therefore need a
// runtime permission, otherwise the call is blocked by both the mixed-content
// rule (only localhost counts as "potentially trustworthy") and CORS.
//
// optional_host_permissions: ["*://*/*"] in the manifest means any host CAN be
// requested; the actual grant happens per origin when the user presses
// "Test connection".

// → "http://host:port/*" or null if the URL cannot be parsed.
export function originPattern(baseUrl) {
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}

export function validateProviderUrl(baseUrl) {
  const pattern = originPattern(baseUrl);
  return { valid: !!pattern, origin: pattern, insecure: !!pattern && pattern.startsWith("http://") };
}

// Strict variant for callers that want one consistent typed validation error.
export function validateBaseUrl(baseUrl) {
  if (!validateProviderUrl(baseUrl).valid) {
    const error = new Error("invalid-url");
    error.code = "invalid-url";
    throw error;
  }
  return String(baseUrl).replace(/\/$/, "");
}

// UI can present this before sending a credential. Local HTTP remains allowed.
export function warnsOnInsecureKey(baseUrl, apiKey) {
  return Boolean(apiKey && validateProviderUrl(baseUrl).insecure);
}

// Do we already have permission for the host? Needs no user gesture (contains).
export async function hasHostPermission(baseUrl) {
  const pattern = originPattern(baseUrl);
  if (!pattern) return false;
  try {
    return await browser.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

// Request permission for the host. MUST be called from a user gesture (button
// click), so request() is the first await in the caller to keep the activation alive.
// Origins that are already granted (e.g. localhost) return true without a dialog.
// Returns false if the user denies or the URL is invalid.
export async function requestHostPermission(baseUrl) {
  const pattern = originPattern(baseUrl);
  if (!pattern) return false;
  try {
    return await browser.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}
