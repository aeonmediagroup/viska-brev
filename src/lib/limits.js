export const MAX_DRAFT_CHARS = 60_000;
export const isDraftTooLong = (ownText) => ownText.length > MAX_DRAFT_CHARS;
export const canShowDiff = (before, after) => before.length <= MAX_DRAFT_CHARS && after.length <= MAX_DRAFT_CHARS;
export const streamPreview = (text) => text.slice(0, MAX_DRAFT_CHARS);
