// Runtime-värdbehörighet för användardefinierad Ollama-server.
//
// localhost/127.0.0.1:11434 täcks av manifestets required host_permissions.
// Alla andra värdar (LAN/fjärr) är okända vid bygget och kräver därför en
// körlägesbehörighet — annars blockeras anropet av både mixed-content-spärren
// (endast localhost räknas som "potentially trustworthy") och CORS.
//
// optional_host_permissions: ["*://*/*"] i manifestet gör att vilken värd som
// helst KAN begäras; den faktiska beviljningen sker per origin när användaren
// trycker "Testa anslutning".

// → "http://host:port/*" eller null om URL:en inte går att tolka.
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

// Har vi redan behörighet för värden? Kräver ingen användargest (contains).
export async function hasHostPermission(baseUrl) {
  const pattern = originPattern(baseUrl);
  if (!pattern) return false;
  try {
    return await browser.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

// Begär behörighet för värden. MÅSTE anropas från en användargest (knappklick)
// — request() är därför första await:en i anroparen så att aktiveringen lever.
// Redan beviljade origins (t.ex. localhost) returnerar true utan dialog.
// Returnerar false om användaren nekar eller URL:en är ogiltig.
export async function requestHostPermission(baseUrl) {
  const pattern = originPattern(baseUrl);
  if (!pattern) return false;
  try {
    return await browser.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}
