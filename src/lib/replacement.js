// Confirm only the currently displayed user-written region, never the quote or signature.
export function replacementDecision(ownText, snapshot, force, confirmedText) {
  if (ownText === snapshot) return { ok: true };
  if (!force || confirmedText !== ownText) return { ok: false, reason: "draft-changed", ownChars: ownText.length };
  return { ok: true };
}
