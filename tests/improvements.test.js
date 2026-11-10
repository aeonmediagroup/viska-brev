import { afterEach, describe, expect, it, vi } from "vitest";
import { streamLines } from "../src/providers/common.js";
import { streamChat, contextSize } from "../src/providers/ollama.js";
import { splitPlain, joinPlain } from "../src/lib/quote-splitter.js";
import { MAX_DRAFT_CHARS, isDraftTooLong, canShowDiff, streamPreview } from "../src/lib/limits.js";
import { createJob, persistJob, clearJob, purgeExpiredJobs, restoreJob } from "../src/lib/session.js";
import { warnsOnShortResult } from "../src/lib/replacement.js";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("Ollama context and truncation", () => {
  it("sizes local context to a bounded next power of two", () => {
    expect(contextSize("s", "t")).toBe(4096);
    expect(contextSize("x".repeat(6000), "")).toBe(8192);
    expect(contextSize("x".repeat(12000), "")).toBe(16384);
    expect(contextSize("x".repeat(60000), "")).toBe(32768);
  });
  it.each(["ollama", "ollama-cloud"])("rejects a %s response with done_reason length", async (provider) => {
    let body;
    vi.stubGlobal("fetch", async (_, init) => {
      body = JSON.parse(init.body);
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"message":{"content":"partial"},"done":true,"done_reason":"length"}\n')); c.close(); } }));
    });
    const config = { provider, apiKey: "key", model: "m", system: "x".repeat(6000), text: "t" };
    await expect((async () => { for await (const _ of streamChat(config)) { /* drain */ } })()).rejects.toMatchObject({ code: "truncated" });
    expect(body.options.num_ctx).toBe(provider === "ollama" ? 8192 : undefined);
  });
});

describe("incomplete and cancelled streams", () => {
  it("rejects Ollama output without done and never treats partial output as final", async () => {
    vi.stubGlobal("fetch", async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"message":{"content":"partial"}}\n')); c.close(); } })));
    const chunks = [];
    await expect((async () => { for await (const event of streamChat({ model: "m", system: "s", text: "t" })) chunks.push(event.piece); })()).rejects.toMatchObject({ code: "incomplete_response" });
    expect(chunks).toEqual(["partial"]);
  });
  it.each(["timeout", "user cancel"])("cancels and unlocks a stalled reader on %s", async (mode) => {
    let cancelled = false;
    const body = new ReadableStream({ pull() {}, cancel() { cancelled = true; } });
    const controller = new AbortController();
    if (mode === "user cancel") setTimeout(() => controller.abort(), 0);
    const drain = async () => { for await (const _ of streamLines(body, { signal: controller.signal, firstTokenTimeoutMs: mode === "timeout" ? 5 : 100 })) { /* drain */ } };
    await expect(drain()).rejects.toMatchObject({ code: mode === "timeout" ? "first-token-timeout" : "cancelled" });
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
  });
  it("aborts fetch and cancels the stalled Ollama body on user cancellation", async () => {
    let requestSignal, cancelled = false;
    vi.stubGlobal("fetch", async (_, opts) => { requestSignal = opts.signal; return new Response(new ReadableStream({ pull() {}, cancel() { cancelled = true; } })); });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 0);
    await expect((async () => { for await (const _ of streamChat({ model: "m", system: "s", text: "t", signal: controller.signal })) { /* drain */ } })()).rejects.toMatchObject({ code: "cancelled" });
    expect(requestSignal.aborted).toBe(true);
    expect(cancelled).toBe(true);
  });
});

describe("draft size and conservative quote detection", () => {
  it("limits own text after quotes, and caps the panel and diff independently", () => {
    const body = `${"a".repeat(MAX_DRAFT_CHARS)}\n> ${"x".repeat(200_000)}`;
    expect(splitPlain(body).ownText).toHaveLength(MAX_DRAFT_CHARS);
    expect(isDraftTooLong(splitPlain(body).ownText)).toBe(false);
    expect(isDraftTooLong(`${splitPlain(body).ownText}b`)).toBe(true);
    expect(canShowDiff(splitPlain(body).ownText, "b".repeat(MAX_DRAFT_CHARS))).toBe(true);
    expect(canShowDiff(splitPlain(body).ownText, "b".repeat(MAX_DRAFT_CHARS + 1))).toBe(false);
    expect(streamPreview("z".repeat(70_000))).toHaveLength(MAX_DRAFT_CHARS);
  });
  it.each([
    "Den 2 juli 2026 skrev Anna:", "On July 2, 2026 Ada wrote:",
    "Am 2. Juli 2026 schrieb Anna:", "Le 2 juillet 2026 Ada a écrit :",
    "-----Original Message-----", "-----Ursprungligt meddelande-----",
    "---------- Forwarded message ---------", "---------- Vidarebefordrat meddelande ---------",
    "From: Ada\nSent: yesterday", "Från: Anna\nSkickat: i går",
    "-- \nAnna"
  ])("preserves a protected tail starting at %s", (marker) => {
    const body = `My own words\n${marker}\n> quoted message`;
    const split = splitPlain(body);
    expect(split.ownText).toBe("My own words");
    expect(split.tail).toBe(`${marker}\n> quoted message`);
    expect(joinPlain(split, "Revised")).toBe(`Revised\n${marker}\n> quoted message`);
  });
  it("accepts a terminal mobile signature and ignores non-terminal or mid-paragraph mentions", () => {
    expect(splitPlain("Hello\nSent from my iPhone\n").ownText).toBe("Hello");
    expect(splitPlain("Hello\nSent from my iPhone\nmore text").ownText).toContain("more text");
    expect(splitPlain("I wrote: a new paragraph\nNext line").ownText).toContain("Next line");
    expect(splitPlain("From: a contact\nThis is my text").ownText).toContain("This is my text");
  });
});

describe("session snapshots", () => {
  function storage() { const values = {}; return { values, get: vi.fn(async (key) => key == null ? { ...values } : { [key]: values[key] }), set: vi.fn(async (entries) => Object.assign(values, entries)), remove: vi.fn(async (key) => { delete values[key]; }) }; }
  it("uses session storage when available and removes snapshots after apply/discard", async () => {
    const session = storage(), local = storage();
    vi.stubGlobal("browser", { storage: { session, local } });
    const job = createJob(201, { ownSnapshot: "Hello" });
    await persistJob(job);
    expect(session.values["job-201"].ownSnapshot).toBe("Hello");
    expect(local.set).not.toHaveBeenCalled();
    await clearJob(201);
    expect(session.values["job-201"]).toBeUndefined();
  });
  it("keeps fallback jobs only in memory and removes legacy disk snapshots", async () => {
    const local = storage(); vi.stubGlobal("browser", { storage: { local } });
    local.values["job-203"] = { state: "review", ownSnapshot: "old draft" };
    local.values.preferences = { unrelated: true };
    const job = createJob(202, { ownSnapshot: "Private draft" });
    job.resultText = "Private result";
    await persistJob(job);
    expect(local.set).not.toHaveBeenCalled();
    expect(await restoreJob(202)).toBe(job);
    await purgeExpiredJobs();
    expect(local.values["job-203"]).toBeUndefined();
    expect(local.values.preferences).toEqual({ unrelated: true });
    await clearJob(202);
    expect(await restoreJob(202)).toBeNull();
  });
  it("uses only local job keys when getKeys is supported", async () => {
    const local = storage(); local.getKeys = vi.fn(async () => ["job-17", "preferences"]);
    vi.stubGlobal("browser", { storage: { local } });
    await purgeExpiredJobs();
    expect(local.get).not.toHaveBeenCalled();
    expect(local.remove).toHaveBeenCalledWith("job-17");
  });
});

describe("short result warning", () => {
  it("requires a trimmed original longer than 400 and a result strictly below 60 percent", () => {
    expect(warnsOnShortResult("x".repeat(400), "", "grammar")).toBe(false);
    expect(warnsOnShortResult(" x".repeat(201), "x".repeat(240), "grammar")).toBe(true);
    expect(warnsOnShortResult("x".repeat(500), "x".repeat(300), "grammar")).toBe(false);
    expect(warnsOnShortResult("x".repeat(500), "x".repeat(299), "spelling")).toBe(true);
    expect(warnsOnShortResult("x".repeat(500), "x", "extend")).toBe(false);
    expect(warnsOnShortResult("  " + "x".repeat(401) + "  ", "x".repeat(240) + "  ", "grammar")).toBe(true);
  });
});

describe("replacement decision", async () => {
  const { replacementDecision } = await import("../src/lib/replacement.js");
  it("keeps unchanged text replaceable without a confirmation", () => {
    expect(replacementDecision("Original", "Original", false, null)).toEqual({ ok: true });
  });
  it("requires proofread again or explicit confirmation before overwriting edited text", () => {
    expect(replacementDecision("Changed", "Original", false, null)).toEqual({ ok: false, reason: "draft-changed", ownChars: 7 });
    expect(replacementDecision("Changed", "Original", true, null).ok).toBe(false);
    expect(replacementDecision("Changed", "Original", true, "Changed").ok).toBe(true);
    expect(replacementDecision("Another", "Original", true, "Changed").ok).toBe(false);
  });
});

describe("HTML quote and signature markers", async () => {
  const { splitHtml, joinHtml } = await import("../src/lib/quote-splitter.js");
  it.each([
    "On July 2, 2026 Ada wrote:", "Den 2 juli 2026 skrev Anna:",
    "Am 2. Juli 2026 schrieb Anna:", "Le 2 juillet 2026 Ada a écrit :",
    "-----Original Message-----", "-----Ursprungligt meddelande-----",
    "---------- Forwarded message ---------", "---------- Vidarebefordrat meddelande ---------"
  ])("preserves a top-level HTML marker %s", (marker) => {
    const html = `<div>My text</div><div>${marker}</div><div>Quoted original</div>`;
    expect(splitHtml(html).ownText).toBe("My text");
    expect(joinHtml(html, "Revised")).toContain(`<div>${marker}</div><div>Quoted original</div>`);
  });
  it("detects Outlook From/Sent headers across HTML paragraphs", () => {
    expect(splitHtml("<div>My text</div><div>From: Ada</div><div>Sent: yesterday</div><div>Quote</div>").ownText).toBe("My text");
  });
  it("protects a terminal mobile HTML signature but not one followed by text", () => {
    expect(splitHtml("<div>My text</div><div>Sent from my iPhone</div>").ownText).toBe("My text");
    expect(splitHtml("<div>My text</div><div>Sent from my iPhone</div><div>More text</div>").ownText).toContain("More text");
  });
  it("keeps marker-like words in a paragraph editable", () => {
    expect(splitHtml("<div>Anna wrote: we should meet</div><div>My second line</div>").ownText).toContain("My second line");
  });
});

describe("boundary ordering", async () => {
  const { splitHtml } = await import("../src/lib/quote-splitter.js");
  it("never sends text after the first marker when an HTML quote appears later", () => {
    const html = '<div>Own text</div><div>On July 2, 2026 Ada wrote:</div><div>old text</div><blockquote type="cite">old quote</blockquote>';
    expect(splitHtml(html).ownText).toBe("Own text");
  });
});
