import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";

const en = JSON.parse(await readFile("_locales/en/messages.json", "utf8"));
const translate = (key, subs = []) => (en[key]?.message || "").replace(/\$([A-Z]+)\$/g, (_, name) => String(subs[Object.keys(en[key]?.placeholders || {}).indexOf(name)] || ""));
let port, messages;
beforeEach(async () => {
  vi.resetModules();
  document.documentElement.innerHTML = await readFile("popup/panel.html", "utf8");
  const handlers = [];
  port = { onMessage: { addListener: (handler) => handlers.push(handler) }, emit: (message) => handlers.forEach((handler) => handler(message)) };
  messages = [];
  globalThis.browser = { permissions: { contains: vi.fn(async () => true) }, storage: { session: { get: vi.fn(async () => ({ sessionChoices: {} })), set: vi.fn(async () => {}) }, local: { get: vi.fn(async () => ({})) } } };
  globalThis.messenger = {
    i18n: { getMessage: translate },
    runtime: { connect: () => port, sendMessage: vi.fn(async (msg) => {
      messages.push(msg);
      if (msg.type === "inspectDraft") return { ownText: "Hello", detected: "en", inlineReplyDetected: false };
      if (msg.type === "getState") return null;
      if (msg.type === "apply") return { ok: false, reason: "draft-changed", ownChars: 9 };
      return null;
    }) },
    tabs: { query: vi.fn(async () => [{ id: 7 }]) }
  };
  await import("../popup/panel.js");
  await vi.waitFor(() => expect(document.querySelector("#seg-level [aria-checked=true]")).toBeTruthy());
});

const $ = (id) => document.getElementById(id);
const review = (overrides = {}) => port.emit({ type: "state", job: { state: "review", ownSnapshot: "Hello", resultText: "Hi", provider: "ollama", model: "m", ...overrides } });

describe("panel states", () => {
  it("keeps the review and copy action available after an apply failure", async () => {
    review();
    messenger.runtime.sendMessage.mockRejectedValueOnce(new Error());
    $("btn-apply").click();
    await vi.waitFor(() => expect($("apply-error").hidden).toBe(false));
    expect($("view-review").hidden).toBe(false);
    expect($("btn-copy-result").disabled).toBe(false);
  });

  it("keeps radio selection, tabindex and keyboard arrows synchronized", () => {
    const group = $("seg-level");
    expect(group.getAttribute("role")).toBe("radiogroup");
    expect(group.querySelector('[aria-checked="true"]').dataset.value).toBe("grammar");
    group.querySelector('[data-value="grammar"]').focus();
    group.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(group.querySelector('[aria-checked="true"]').dataset.value).toBe("extend");
    expect(group.querySelector('[data-value="extend"]').tabIndex).toBe(0);
    expect(group.querySelector('[data-value="grammar"]').tabIndex).toBe(-1);
    group.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(group.querySelector('[aria-checked="true"]').dataset.value).toBe("spelling");
  });
  it("shows no Replace button on an incomplete Ollama response", () => {
    port.emit({ type: "state", job: { state: "error", provider: "ollama", model: "m", error: { code: "incomplete_response", data: { provider: "ollama" } } } });
    expect($("error-message").textContent).toBe(translate("errIncompleteResponse"));
    expect($("view-review").hidden).toBe(true);
  });
  it.each([
    [404, "model-missing", "errCloudModelMissing"], [429, "rate-limit", "errCloudRateLimit"]
  ])("shows Cloud-specific error for HTTP %s", (_, code, key) => {
    port.emit({ type: "state", job: { state: "error", provider: "ollama-cloud", model: "m", error: { code, data: { provider: "ollama-cloud", model: "m" } } } });
    expect($("error-message").textContent).toBe(translate(key, ["m"]));
    expect($("error-command-box").hidden).toBe(true);
  });
  it.each(["ollama-cloud", "openrouter", "sglang"])('names the provider for authentication failures (%s)', (provider) => {
    port.emit({ type: "state", job: { state: "error", provider, error: { code: "auth", data: { provider } } } });
    const name = { "ollama-cloud": "Ollama Cloud", openrouter: "OpenRouter", sglang: "SGLang" }[provider];
    expect($("error-message").textContent).toBe(translate("errAuth", [name]));
  });
  it("offers the Ollama CORS command on local HTTP 403", () => {
    port.emit({ type: "state", job: { state: "error", provider: "ollama", error: { code: "cors", data: { provider: "ollama" } } } });
    expect($("error-message").textContent).toBe(translate("errCors"));
    expect($("error-command").textContent).toContain("OLLAMA_ORIGINS");
    expect($("error-command-box").hidden).toBe(false);
  });
  it("renders truncation as an error without Replace", () => {
    port.emit({ type: "state", job: { state: "error", error: { code: "truncated" } } });
    expect($("error-message").textContent).toBe(translate("errTruncated"));
    expect($("view-review").hidden).toBe(true);
  });
  it("warns on a short proofreading result, but not an extend result", () => {
    review({ ownSnapshot: "x".repeat(401), resultText: "x".repeat(240), level: "grammar" });
    expect($("warn-short-result").hidden).toBe(false);
    expect($("btn-apply").disabled).toBe(false);
    review({ ownSnapshot: "x".repeat(401), resultText: "x", level: "extend" });
    expect($("warn-short-result").hidden).toBe(true);
  });
  it("offers Proofread again first and confirms only current own text", async () => {
    review();
    $("btn-apply").click();
    await vi.waitFor(() => expect($("btn-proofread-again").hidden).toBe(false));
    expect($("confirm-replace-own").textContent).toBe(translate("confirmReplaceOwn", ["9"]));
    expect($("btn-proofread-again")).toBe(document.activeElement);
    $("btn-apply-anyway").click();
    await vi.waitFor(() => expect(messages.filter((msg) => msg.type === "apply")).toHaveLength(2));
    expect(messages.at(-1)).toMatchObject({ force: true, confirmedChars: 9 });
  });
  it("skips expensive diff and bounds rendering for oversized output", () => {
    review({ resultText: "x".repeat(61_000) });
    expect($("diff-view").textContent).toHaveLength(60_000);
    expect($("diff-stats").textContent).toBe(translate("reviewTooLong"));
    expect($("btn-apply").hidden).toBe(false);
  });
});
