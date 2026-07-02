// Enkel sv/en-detektering via stoppordsfrekvens.
const SV = new Set([
  "och", "att", "det", "som", "är", "på", "inte", "jag", "har", "med",
  "för", "till", "den", "om", "vi", "ett", "kan", "du", "av", "ska",
  "vad", "här", "hej", "tack", "från", "vänliga", "hälsningar", "eller",
  "också", "bara", "när", "vill", "får", "mycket", "efter", "över"
]);
const EN = new Set([
  "the", "and", "to", "of", "a", "in", "that", "is", "it", "for",
  "you", "was", "with", "on", "are", "this", "have", "be", "i", "will",
  "hi", "hello", "thanks", "thank", "regards", "best", "from", "would",
  "please", "we", "your", "our", "at", "as", "if", "can"
]);

// Returnerar "sv", "en" eller null (för kort text eller oavgjort).
export function detectLanguage(text) {
  const words = (text || "").toLowerCase().match(/[a-zåäö']+/g) || [];
  if (words.length < 5) return null;
  let sv = 0;
  let en = 0;
  for (const w of words) {
    if (SV.has(w)) sv++;
    if (EN.has(w)) en++;
  }
  if (sv >= en + 2) return "sv";
  if (en >= sv + 2) return "en";
  // Åäö är en stark svensk signal även vid få stopporden.
  if (sv === 0 && en === 0 && /[åäö]/.test(text)) return "sv";
  return null;
}
