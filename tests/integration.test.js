import { describe, expect, it, vi } from "vitest";
import { createAutosave } from "../src/lib/autosave.js";
import { joinHtml, joinPlain, patchHtmlText, splitHtml, splitPlain } from "../src/lib/quote-splitter.js";
import { streamChat as streamSglang } from "../src/providers/sglang.js";
import { streamChat as streamOllama } from "../src/providers/ollama.js";
import { streamOpenAi } from "../src/providers/openai-compatible.js";
import { classifyHttpStatus, streamLines } from "../src/providers/common.js";

const stream = (parts) => new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(new TextEncoder().encode(part)); controller.close(); } });

describe("state and message integration", () => {
  it("uses Alt+Shift shortcuts without AltGr conflicts", async () => {
    const manifest = JSON.parse(await (await import("node:fs/promises")).readFile("manifest.json", "utf8"));
    expect(Object.values(manifest.commands).map((command) => command.suggested_key.default))
      .toEqual(["Alt+Shift+P", "Alt+Shift+1", "Alt+Shift+2", "Alt+Shift+3"]);
  });
  it("merges rapid autosave changes into the complete latest form", async () => {
    const saved = [];
    const autosave = createAutosave(async (value) => saved.push(structuredClone(value)), { provider: "ollama", model: "a" });
    autosave.update({ provider: "sglang" }); autosave.update({ model: "qwen" }); autosave.update({ language: "sv" });
    await autosave.flush();
    expect(saved.at(-1)).toEqual({ provider: "sglang", model: "qwen", language: "sv" });
  });

  it("preserves plain signatures, quoted mail, and forwarded tails byte-for-byte", () => {
    for (const body of ["Hej fel\n\n-- \nAnna", "Hej fel\nOn July 2, 2026 Ada wrote:\n> old", "Hej fel\n> forwarded\n> body"]) {
      const split = splitPlain(body); const joined = joinPlain(split, "Hej rätt");
      expect(joined.slice(joined.indexOf("\n"))).toBe(body.slice(body.indexOf("\n")));
    }
  });

  it("patches links and bold text while retaining citations and signatures", () => {
    const html = '<div>Visit <a href="https://example.test">example</a> <b>now</b></div><div class="moz-signature">-- <br>Anna</div>';
    const oldText = splitHtml(html).ownText;
    const result = patchHtmlText(html, oldText, "Please visit example now");
    expect(result.ok).toBe(true); expect(result.html).toContain('href="https://example.test"'); expect(result.html).toContain("<b>now</b>"); expect(result.html).toContain("moz-signature");
  });

  it("uses semantic paragraphs and no extra separator before a protected signature", () => {
    const html = '<div style="font-family: sans-serif">Tjena Kalle, hur är läget idag? Jag tänkte att vi skulle ut och käka lite mat. Apropa golfbanan, den måste vi klippa nu.</div><div class="moz-signature">-- <br>Olle</div>';
    const corrected = "Tjena Kalle,\n\nHur är läget idag? Jag tänkte att vi skulle ut och käka lite mat.\n\nApropå golfbanan: den måste vi klippa nu.\n\nHälsningar från Olle.";
    const result = patchHtmlText(html, splitHtml(html).ownText, corrected);
    expect(result).toMatchObject({ ok: true, mode: "ordinary-paragraphs" });
    expect(result.html).toContain('<p style="font-family: sans-serif">Tjena Kalle,</p><p style="font-family: sans-serif">Hur är läget idag?');
    expect(result.html).not.toContain('<div style="font-family: sans-serif"><br></div>');
    expect(result.html).toContain('<p style="font-family: sans-serif">Hälsningar från Olle.</p><div class="moz-signature">');
    expect(result.html).not.toContain('Hälsningar från Olle.</p><div><br></div>');
    expect(result.html).toContain('<div class="moz-signature">-- <br>Olle</div>');
    expect(splitHtml(result.html).ownText).toBe(corrected.replace(/\n\n/g, "\n"));
  });

  it("turns a DIV draft into non-empty P siblings for each dictated paragraph", () => {
    const html = "<div>Tjena Kalle, hur är läget idag? Jag tänkte på två saker. Först behöver vi boka mötet. Sedan kan vi prata om budgeten. Hälsningar från Olle.</div>";
    const corrected = "Tjena Kalle,\n\nHur är läget idag? Jag tänkte på två saker.\n\nFörst behöver vi boka mötet. Sedan kan vi prata om budgeten.\n\nHälsningar från Olle.";
    const result = patchHtmlText(html, splitHtml(html).ownText, corrected);
    const doc = new DOMParser().parseFromString(result.html, "text/html");

    expect(result).toMatchObject({ ok: true, mode: "ordinary-paragraphs" });
    expect(Array.from(doc.body.children).map((node) => node.tagName)).toEqual(["P", "P", "P", "P"]);
    expect(Array.from(doc.body.children).map((node) => node.textContent)).toEqual([
      "Tjena Kalle,",
      "Hur är läget idag? Jag tänkte på två saker.",
      "Först behöver vi boka mötet. Sedan kan vi prata om budgeten.",
      "Hälsningar från Olle."
    ]);
    expect(Array.from(doc.body.querySelectorAll("div, p")).every((node) => node.textContent.trim())).toBe(true);
  });

  it("keeps P templates, safe attributes, and a soft newline inside one P", () => {
    const html = '<p dir="ltr" style="font-family: sans-serif">Hej Kalle, första raden.</p>';
    const corrected = "Hej Kalle, första raden.\nAndra raden.\n\nEtt nytt stycke.";
    const result = patchHtmlText(html, splitHtml(html).ownText, corrected);
    const doc = new DOMParser().parseFromString(result.html, "text/html");
    const paragraphs = Array.from(doc.body.children);

    expect(result).toMatchObject({ ok: true, mode: "ordinary-paragraphs" });
    expect(paragraphs.map((node) => node.tagName)).toEqual(["P", "P"]);
    expect(paragraphs[0].getAttribute("dir")).toBe("ltr");
    expect(paragraphs[0].getAttribute("style")).toBe("font-family: sans-serif");
    expect(paragraphs[0].innerHTML).toBe("Hej Kalle, första raden.<br>Andra raden.");
    expect(paragraphs.every((node) => node.textContent.trim())).toBe(true);
  });

  it("keeps a protected citation directly after the final generated P", () => {
    const html = '<div>Hej Kalle, vi ses snart.</div><blockquote type="cite">Citerad text</blockquote>';
    const corrected = "Hej Kalle,\n\nVi ses snart.";
    const result = patchHtmlText(html, splitHtml(html).ownText, corrected);
    const doc = new DOMParser().parseFromString(result.html, "text/html");

    expect(result).toMatchObject({ ok: true, mode: "ordinary-paragraphs" });
    expect(Array.from(doc.body.children).map((node) => node.tagName)).toEqual(["P", "P", "BLOCKQUOTE"]);
    expect(doc.body.lastElementChild.outerHTML).toBe('<blockquote type="cite">Citerad text</blockquote>');
    expect(result.html).not.toContain("</p><div><br></div><blockquote");
  });

  it("uses non-empty P siblings for the explicit plain fallback without a separator", () => {
    const html = '<div class="moz-signature">-- <br>Olle</div>';
    const result = joinHtml(html, "Korrigerad text.\n\nAndra stycket.");
    const doc = new DOMParser().parseFromString(result, "text/html");
    expect(Array.from(doc.body.children).map((node) => node.tagName)).toEqual(["P", "P", "DIV"]);
    expect(Array.from(doc.body.querySelectorAll("p")).map((node) => node.textContent)).toEqual([
      "Korrigerad text.",
      "Andra stycket."
    ]);
    expect(result).toContain("<p>Andra stycket.</p><div class=\"moz-signature\">");
    expect(result).not.toContain("<div><br></div><div class=\"moz-signature\">");
  });

  it("keeps the explicit fallback for structural reflow with rich inline HTML", () => {
    const html = '<div>Hej <a href="https://example.test">Kalle</a>, vi ses i morgon.</div><div class="moz-signature">-- <br>Olle</div>';
    const corrected = "Hej Kalle,\n\nVi ses i morgon.";
    expect(patchHtmlText(html, splitHtml(html).ownText, corrected))
      .toMatchObject({ ok: false, reason: "complex-html" });
  });

  it("blocks structural flattening for changed lists/paragraph counts", () => {
    const html = "<ul><li>One</li><li>Two</li></ul><blockquote type=\"cite\">Quote</blockquote>";
    expect(patchHtmlText(html, splitHtml(html).ownText, "One combined line")).toMatchObject({ ok: false, reason: "complex-html" });
  });

  it("detects inline replies after a protected citation", () => {
    expect(splitHtml('<div>Top</div><blockquote type="cite">Quote</blockquote><div>Inline reply</div>').inlineReplyDetected).toBe(true);
  });
});

describe("remaining provider contracts", () => {
  it("uses optional Bearer auth and /models-compatible SGLang chat endpoint", async () => {
    let request; vi.stubGlobal("fetch", async (url, init) => { request = { url, init }; return new Response(stream(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'])); });
    const result=[]; for await (const event of streamSglang({ baseUrl:"http://localhost:30000/v1", apiKey:"optional", model:"qwen", system:"s", text:"t" })) result.push(event.piece);
    expect(result).toEqual(["ok"]); expect(request.url).toBe("http://localhost:30000/v1/chat/completions"); expect(request.init.headers.Authorization).toBe("Bearer optional");
  });

  it("uses fixed Ollama Cloud paths and requires Bearer auth", async () => {
    let request; vi.stubGlobal("fetch", async (url, init) => { request={url,init}; return new Response(stream(['{"message":{"content":"ok"},"done":true}\n'])); });
    const result=[]; for await (const event of streamOllama({ provider:"ollama-cloud", baseUrl:"https://ollama.com/api", apiKey:"cloud", model:"m", system:"s", text:"t" })) result.push(event.piece);
    expect(result).toEqual(["ok"]); expect(request.url).toBe("https://ollama.com/api/chat"); expect(request.init.headers.Authorization).toBe("Bearer cloud");
  });

  it.each([
    [401, "auth"], [403, "auth"], [402, "credits"], [404, "model-missing"], [429, "rate-limit"], [503, "provider-unavailable"]
  ])("maps HTTP %i to an actionable typed error", (status, code) => expect(classifyHttpStatus(status).code).toBe(code));

  it("maps only local Ollama HTTP 403 to CORS, including model listing", async () => {
    expect(classifyHttpStatus(403, { provider: "ollama" }).code).toBe("cors");
    expect(classifyHttpStatus(401, { provider: "ollama" }).code).toBe("auth");
    expect(classifyHttpStatus(403, { provider: "ollama-cloud" }).code).toBe("auth");
    expect(classifyHttpStatus(403, { provider: "ollama", baseUrl: "https://ollama.com/api" }).code).toBe("auth");
    vi.stubGlobal("fetch", async () => new Response("Forbidden", { status: 403 }));
    const { listModels } = await import("../src/providers/ollama.js");
    await expect(listModels({ baseUrl: "http://localhost:11434" })).rejects.toMatchObject({ code: "cors" });
  });

  it.each([
    ['data: {"choices":[{"delta":{"reasoning":"thinking"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n', "token-limit"],
    ['data: {"choices":[{"delta":{"reasoning_content":"thinking"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', "reasoning-only"],
    ['data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', "empty"],
    ['data: {"error":{"type":"rate_limit","message":"slow down"}}\n\n', "rate-limit"],
    ['data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', "interrupted"]
  ])("classifies OpenAI stream terminal states without unsafe retry", async (payload, code) => {
    vi.stubGlobal("fetch", async () => new Response(stream([payload])));
    let caught; try { for await (const _ of streamOpenAi({ baseUrl:"https://api.test/v1", model:"m", system:"s", text:"t", provider:"test" })) { /* consume */ } } catch (error) { caught=error; }
    expect(caught?.code).toBe(code);
  });

  it("distinguishes first-token timeout from user cancellation", async () => {
    const stalled = () => new ReadableStream({ start() {} });
    let timedOut; try { for await (const _ of streamLines(stalled(), { firstTokenTimeoutMs: 5, idleTimeoutMs: 5 })) { /* wait */ } } catch (error) { timedOut=error; }
    expect(timedOut?.code).toBe("first-token-timeout");
    const paused = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("first\n")); } });
    let idle; try { for await (const _ of streamLines(paused, { firstTokenTimeoutMs: 100, idleTimeoutMs: 5 })) { /* wait */ } } catch (error) { idle=error; }
    expect(idle?.code).toBe("idle-timeout");
    const controller = new AbortController(); setTimeout(() => controller.abort(), 0);
    let cancelled; try { for await (const _ of streamLines(stalled(), { signal: controller.signal, firstTokenTimeoutMs: 100 })) { /* wait */ } } catch (error) { cancelled=error; }
    expect(cancelled?.code).toBe("cancelled");
  });
});
