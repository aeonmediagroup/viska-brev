import * as DiffModule from "../../vendor/diff.min.js";

// Separerar användarens egen text från citat och signatur, i både
// ren text och HTML. Citat/signatur returneras orörda och återmonteras
// exakt vid Ersätt — de får aldrig skickas till modellen eller skadas.

// Svarshuvud: "Den 2 juli 2026 skrev Anna:" / "On July 2, 2026 ... wrote:"
const CITE_HEADER_RE = /^(Den .{3,120} skrev[^:]*:|On .{3,120} wrote:)\s*$/;
const SIG_RE = /^-- ?$/; // RFC 3676: "-- " (Thunderbird), tillåt även "--"

// ---------------------------------------------------------------- ren text

// → { ownText, prefix, suffix, tail, inlineReplyDetected }
// Originalet = prefix + ownText + suffix + tail (byte-exakt).
export function splitPlain(text) {
  const lines = (text || "").split("\n");
  let boundary = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (SIG_RE.test(line) || CITE_HEADER_RE.test(line) || line.startsWith(">")) {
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
  for (const line of tailLines) {
    if (SIG_RE.test(line)) inSignature = true;
    if (inSignature) continue;
    if (!line.trim()) continue;
    if (line.startsWith(">")) continue;
    if (CITE_HEADER_RE.test(line)) continue;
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
  const boundary = findBoundary(doc);
  const ownNodes = nodesBefore(doc.body, boundary);
  return {
    ownText: htmlNodesToText(ownNodes),
    inlineReplyDetected: detectInlineHtml(doc, boundary)
  };
}

// Bygger ny body-HTML: egen region ersätts av newText (en <div> per rad,
// tom rad → <div><br></div>), allt från gränsen och nedåt lämnas orört.
export function joinHtml(html, newText) {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  const boundary = findBoundary(doc);
  for (const node of nodesBefore(doc.body, boundary)) {
    node.remove();
  }
  const frag = doc.createDocumentFragment();
  for (const line of newText.split("\n")) {
    const div = doc.createElement("div");
    if (line === "") {
      div.appendChild(doc.createElement("br"));
    } else {
      div.textContent = line;
    }
    frag.appendChild(div);
  }
  if (boundary) {
    // Blankrad mellan egen text och citat/signatur, som Thunderbird gör.
    const sep = doc.createElement("div");
    sep.appendChild(doc.createElement("br"));
    frag.appendChild(sep);
    doc.body.insertBefore(frag, boundary);
  } else {
    doc.body.appendChild(frag);
  }
  return doc.body.innerHTML;
}

// Replaces text in the editable HTML region while retaining its element tree.
// This is intentionally conservative: a one-to-one text-node mapping is safe
// for ordinary paragraphs, links and inline formatting. Structural edits
// (changed paragraph/list counts or ambiguous whitespace) must be confirmed by
// the user through the explicit plain-paragraph replacement path above.
export function patchHtmlText(html, oldText, newText) {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  const boundary = findBoundary(doc);
  const region = nodesBefore(doc.body, boundary);
  if (htmlNodesToText(region) !== oldText) {
    return { ok: false, reason: "source-mismatch" };
  }

  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  if (oldLines.length !== newLines.length) {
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
  if (joined !== compactOld) return { ok: false, reason: "complex-html" };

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

// Första citat-/signaturnodens förfader som är direkt barn till body.
function findBoundary(doc) {
  const el = doc.body.querySelector(BOUNDARY_SELECTOR);
  if (!el) return null;
  let node = el;
  while (node.parentNode && node.parentNode !== doc.body) {
    node = node.parentNode;
  }
  return node;
}

function nodesBefore(body, boundary) {
  const out = [];
  for (const node of Array.from(body.childNodes)) {
    if (node === boundary) break;
    out.push(node);
  }
  return out;
}

// DOMParser-dokument saknar layout (ingen innerText) — konvertera manuellt:
// <br> → radbrytning, blockelement → egen rad.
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
