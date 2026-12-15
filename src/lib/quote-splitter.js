import * as DiffModule from "../../vendor/diff.min.js";
import { canShowDiff } from "./limits.js";

// Separates the user's own text from quotes and signature, in both plain
// text and HTML. Quote/signature are returned untouched and reassembled
// exactly on Replace; they must never be sent to the model or damaged.

// Reply header: "Den 2 juli 2026 skrev Anna:" / "On July 2, 2026 ... wrote:"
const CITE_HEADER_RE = /^(?:Den .{3,120} skrev[^:]*:|On .{3,120} wrote:|Am .{3,120} schrieb[^:]*:|Le .{3,120} a écrit\s*:)\s*$/i;
const FORWARDED_RE = /^-{5,}\s*(?:Forwarded message|Vidarebefordrat meddelande)\s*-{5,}\s*$/i;
const ORIGINAL_RE = /^-{5,}\s*(?:Original Message|Ursprungligt meddelande)\s*-{5,}\s*$/i;
const OUTLOOK_FROM_RE = /^(?:Från|From):\s*\S/i;
const OUTLOOK_SENT_RE = /^(?:Skickat|Sent):\s*\S/i;
const MOBILE_SIG_RE = /^(?:Skickat från min iPhone|Sent from my iPhone|Skickat från Outlook för Android|Get Outlook for Android)$/i;
function quoteBoundary(lines, i) {
  if (CITE_HEADER_RE.test(lines[i]) || FORWARDED_RE.test(lines[i]) || ORIGINAL_RE.test(lines[i]) || lines[i].startsWith(">")) return true;
  return OUTLOOK_FROM_RE.test(lines[i]) && lines.slice(i + 1, i + 6).some((line) => OUTLOOK_SENT_RE.test(line));
}
function mobileSignature(lines, i) {
  return MOBILE_SIG_RE.test(lines[i].trim()) && lines.slice(i + 1).every((line) => !line.trim());
}
const SIG_RE = /^-- ?$/; // RFC 3676: "-- " (Thunderbird), also allow "--"

// ---------------------------------------------------------------- plain text

// → { ownText, prefix, suffix, tail, inlineReplyDetected }
// Originalet = prefix + ownText + suffix + tail (byte-exakt).
export function splitPlain(text) {
  const lines = (text || "").split("\n");
  let boundary = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (SIG_RE.test(line) || quoteBoundary(lines, i) || mobileSignature(lines, i)) {
      boundary = i;
      break;
    }
  }
  const ownRaw = lines.slice(0, boundary).join("\n") +
    (boundary < lines.length ? "\n" : "");
  const tail = lines.slice(boundary).join("\n");

  // Prefix/suffix = whitespace runt den trimmade egna texten, bevaras exakt.
  const ownText = ownRaw.trim();
  const start = ownRaw.length - ownRaw.trimStart().length;

  return {
    ownText,
    prefix: ownRaw.slice(0, start),
    suffix: ownRaw.slice(start + ownText.length),
    tail,
    inlineReplyDetected: detectInlinePlain(lines.slice(boundary))
  };
}

export function joinPlain(split, newText) {
  return split.prefix + newText + split.suffix + split.tail;
}

function detectInlinePlain(tailLines) {
  let inSignature = false;
  for (let i = 0; i < tailLines.length; i++) {
    const line = tailLines[i];
    if (SIG_RE.test(line)) inSignature = true;
    if (inSignature) continue;
    if (!line.trim()) continue;
    if (line.startsWith(">")) continue;
    if (quoteBoundary(tailLines, i)) {
      if (ORIGINAL_RE.test(line) || FORWARDED_RE.test(line) || OUTLOOK_FROM_RE.test(line)) return false;
      continue;
    }
    if (mobileSignature(tailLines, i)) continue;
    return true; // egen text nere bland citatet → inline-svar
  }
  return false;
}

// ------------------------------------------------------------------- HTML

const BOUNDARY_SELECTOR =
  'blockquote[type="cite"], .moz-cite-prefix, .moz-signature, ' +
  ".moz-forward-container";

// → { ownText, inlineReplyDetected }
export function splitHtml(html) {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  const boundary = firstBoundary(doc);
  const ownNodes = nodesBefore(doc.body, boundary);
  return {
    ownText: htmlNodesToText(ownNodes),
    inlineReplyDetected: detectInlineHtml(doc, boundary)
  };
}

// Builds new body HTML: the model's blank-line-separated paragraphs become
// semantic Thunderbird P elements, with no empty wrappers between them.
// Everything from the quote/signature boundary downwards is left untouched.
export function joinHtml(html, newText) {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  const boundary = firstBoundary(doc);
  replaceOwnHtmlRegion(doc, nodesBefore(doc.body, boundary), boundary, newText);
  return doc.body.innerHTML;
}

// Replaces text in the editable HTML region while retaining its element tree.
// This is intentionally conservative: a one-to-one text-node mapping is safe
// for ordinary paragraphs, links and inline formatting. Structural edits
// (changed paragraph/list counts or ambiguous whitespace) must be confirmed by
// the user through the explicit plain-paragraph replacement path above.
export function patchHtmlText(html, oldText, newText) {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  const boundary = firstBoundary(doc);
  const region = nodesBefore(doc.body, boundary);
  if (!canShowDiff(oldText, newText)) return { ok: false, reason: "complex-html" };
  if (htmlNodesToText(region) !== oldText) {
    return { ok: false, reason: "source-mismatch" };
  }

  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  if (oldLines.length !== newLines.length) {
    const template = ordinaryParagraphTemplate(doc, region);
    if (template) {
      replaceOwnHtmlRegion(doc, region, boundary, newText, template);
      return { ok: true, html: doc.body.innerHTML, mode: "ordinary-paragraphs" };
    }
    return { ok: false, reason: "complex-html" };
  }

  const textNodes = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (boundary && (node === boundary || boundary.contains(node))) break;
    if (region.some((root) => root === node || root.contains?.(node))) {
      textNodes.push(node);
    }
  }
  const joined = textNodes.map((item) => item.nodeValue).join("");
  const compactOld = oldLines.join("");
  const compactNew = newLines.join("");
  if (joined !== compactOld) {
    // Thunderbird may insert whitespace text nodes between otherwise ordinary
    // <div>s. It is safe to rebuild those text-only wrappers, but not rich
    // content such as links, bold text, lists, tables or inline replies.
    const template = ordinaryParagraphTemplate(doc, region);
    if (template) {
      replaceOwnHtmlRegion(doc, region, boundary, newText, template);
      return { ok: true, html: doc.body.innerHTML, mode: "ordinary-paragraphs" };
    }
    return { ok: false, reason: "complex-html" };
  }

  const ranges = [];
  let total = 0;
  for (const item of textNodes) { ranges.push({ start: total, end: total + item.nodeValue.length }); total += item.nodeValue.length; }
  const output = textNodes.map(() => "");
  let sourceOffset = 0;
  const nodeAt = (offset) => Math.min(ranges.length - 1, Math.max(0, ranges.findIndex((range) => offset < range.end)));
  const differ = globalThis.Diff || globalThis.self?.Diff || globalThis.window?.Diff || DiffModule.default || DiffModule;
  for (const op of differ.diffChars(compactOld, compactNew)) {
    if (op.removed) { sourceOffset += op.value.length; continue; }
    if (op.added) { output[nodeAt(sourceOffset)] += op.value; continue; }
    let remaining = op.value;
    while (remaining) {
      const index = nodeAt(sourceOffset);
      const take = Math.min(remaining.length, ranges[index].end - sourceOffset);
      if (take <= 0) return { ok: false, reason: "complex-html" };
      output[index] += remaining.slice(0, take);
      remaining = remaining.slice(take);
      sourceOffset += take;
    }
  }
  textNodes.forEach((item, index) => { item.nodeValue = output[index]; });
  return { ok: true, html: doc.body.innerHTML };
}

// Thunderbird's normal composer represents an unformatted draft as one or
// more DIV/P wrappers and BRs. Those wrappers have no semantic content of
// their own, so a model-created paragraph break can safely be represented by
// new wrappers. Deliberately keep this narrow: as soon as an inline element,
// list, table, unknown attribute or non-matching wrapper is present, callers
// must use the explicit plain-paragraph fallback instead.
function ordinaryParagraphTemplate(doc, region) {
  const wrappers = [];
  let hasTopLevelText = false;

  for (const node of region) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue.trim()) hasTopLevelText = true;
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    if (node.tagName === "BR") continue;
    if (node.tagName !== "DIV" && node.tagName !== "P") return null;
    if (!hasOnlyOrdinaryAttributes(node) || !hasOnlyTextAndBreaks(node)) return null;
    wrappers.push(node);
  }

  if (hasTopLevelText && wrappers.length) return null;
  if (!wrappers.length) return doc.createElement("div");
  const template = wrappers[0];
  return wrappers.every((node) =>
    node.tagName === template.tagName && node.attributes.length === template.attributes.length &&
    Array.from(node.attributes).every((attr) => template.getAttribute(attr.name) === attr.value)
  ) ? template : null;
}

function hasOnlyOrdinaryAttributes(node) {
  return Array.from(node.attributes).every((attr) =>
    ["style", "dir", "lang"].includes(attr.name.toLowerCase())
  );
}

function hasOnlyTextAndBreaks(node) {
  return Array.from(node.childNodes).every((child) =>
    child.nodeType === Node.TEXT_NODE ||
    (child.nodeType === Node.ELEMENT_NODE && child.tagName === "BR")
  );
}

function replaceOwnHtmlRegion(doc, region, boundary, newText, template = null) {
  for (const node of region) node.remove();
  const frag = doc.createDocumentFragment();
  const paragraphs = htmlParagraphs(newText);
  let lastWrapper = null;
  for (const text of paragraphs) {
    const paragraph = createParagraphElement(doc, template);
    appendParagraphText(doc, paragraph, text);
    frag.appendChild(paragraph);
    lastWrapper = paragraph;
  }
  if (boundary) {
    // P elements have Thunderbird's natural paragraph spacing before the
    // protected signature/quote. An extra empty DIV would double the spacing.
    // Keep a separator only as a safeguard for an empty replacement result.
    if (lastWrapper?.tagName !== "P") {
      const sep = doc.createElement("div");
      sep.appendChild(doc.createElement("br"));
      frag.appendChild(sep);
    }
    doc.body.insertBefore(frag, boundary);
  } else {
    doc.body.appendChild(frag);
  }
}

function createParagraphElement(doc, template) {
  if (!template) return doc.createElement("p");
  if (template?.tagName === "P") return template.cloneNode(false);
  const paragraph = doc.createElement("p");
  if (template) {
    for (const attr of template.attributes) {
      if (["style", "dir", "lang"].includes(attr.name.toLowerCase())) {
        paragraph.setAttribute(attr.name, attr.value);
      }
    }
  }
  return paragraph;
}

// Models conventionally use one empty line to mark a paragraph in plain text.
// Thunderbird already gives neighbouring DIV/P elements normal paragraph
// spacing, so emitting another empty DIV/P would turn one logical paragraph
// break into two Enters and visibly excessive whitespace.
function htmlParagraphs(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .split(/\n[\t ]*\n+/)
    .filter((paragraph) => paragraph.length > 0);
}

function appendParagraphText(doc, paragraph, text) {
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    if (index) paragraph.appendChild(doc.createElement("br"));
    paragraph.appendChild(doc.createTextNode(lines[index]));
  }
}

// The ancestor of the first quote/signature node that is a direct child of body.
function findBoundary(doc) {
  const el = doc.body.querySelector(BOUNDARY_SELECTOR);
  if (!el) return null;
  let node = el;
  while (node.parentNode && node.parentNode !== doc.body) {
    node = node.parentNode;
  }
  return node;
}

function firstBoundary(doc) {
  const structural = findBoundary(doc);
  const textual = findTextBoundary(doc);
  if (!structural || !textual) return structural || textual;
  return structural.compareDocumentPosition(textual) & Node.DOCUMENT_POSITION_PRECEDING
    ? textual : structural;
}

function findTextBoundary(doc) {
  const nodes = Array.from(doc.body.childNodes);
  const texts = nodes.map((node) => node.textContent?.trim() || "");
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].nodeType !== Node.ELEMENT_NODE) continue;
    // Only entire top-level paragraphs may be a marker; never search within
    // rich text, nested containers or the middle of a paragraph.
    if (!["DIV", "P"].includes(nodes[i].tagName)) continue;
    if (nodes[i].querySelector("div, p, blockquote, table, ul, ol")) continue;
    const headerBlock = OUTLOOK_FROM_RE.test(texts[i]) && texts.slice(i + 1, i + 6).some((line) => OUTLOOK_SENT_RE.test(line));
    if (SIG_RE.test(texts[i]) || quoteBoundary(texts, i) || headerBlock || mobileSignature(texts, i)) return nodes[i];
  }
  return null;
}

function nodesBefore(body, boundary) {
  const out = [];
  for (const node of Array.from(body.childNodes)) {
    if (node === boundary) break;
    out.push(node);
  }
  return out;
}

// DOMParser documents have no layout (no innerText), so convert manually:
// <br> → line break, block element → its own line.
const BLOCK_TAGS = new Set([
  "DIV", "P", "LI", "TR", "BLOCKQUOTE", "PRE", "H1", "H2", "H3", "H4",
  "H5", "H6", "UL", "OL", "TABLE", "SECTION", "ARTICLE", "HEADER", "FOOTER"
]);

function htmlNodesToText(nodes) {
  let out = "";
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.tagName === "BR") {
      out += "\n";
      return;
    }
    const block = BLOCK_TAGS.has(node.tagName);
    if (block && out && !out.endsWith("\n")) out += "\n";
    for (const child of node.childNodes) walk(child);
    if (block && !out.endsWith("\n")) out += "\n";
  };
  for (const node of nodes) walk(node);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function detectInlineHtml(doc, boundary) {
  if (!boundary) return false;
  let node = boundary.nextSibling;
  while (node) {
    const isBoundaryish =
      node.nodeType === Node.ELEMENT_NODE &&
      (node.matches?.(BOUNDARY_SELECTOR) ||
        node.querySelector?.(BOUNDARY_SELECTOR));
    const text = (node.textContent || "").trim();
    if (text && !isBoundaryish) return true;
    node = node.nextSibling;
  }
  return false;
}
