// Confirm only the currently displayed user-written region, never the quote or signature.
export function warnsOnShortResult(original, result, level) {
  const before = String(original || "").trim().length;
  return level !== "extend" && before > 400 && String(result || "").trim().length < before * 0.6;
}

export function replacementDecision(ownText, snapshot, force, confirmedText) {
  if (ownText === snapshot) return { ok: true };
  if (!force || confirmedText !== ownText) return { ok: false, reason: "draft-changed", ownChars: ownText.length };
  return { ok: true };
}
