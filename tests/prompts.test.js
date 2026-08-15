import { describe, expect, it } from "vitest";
import sv from "../src/prompts/sv.js";
import en from "../src/prompts/en.js";

describe("email prompt defaults", () => {
  for (const [language, prompts] of [["sv", sv], ["en", en]]) {
    it(`${language} grammar and extend format dictated emails without touching protected text`, () => {
      for (const level of ["grammar", "extend"]) {
        expect(prompts[level]).toMatch(/(?:tom rad|blank line)/i);
        expect(prompts[level]).toMatch(/(?:extra tomrader|extra empty lines)/i);
        expect(prompts[level]).toMatch(/(?:hälsningsfras|greeting)/i);
        expect(prompts[level]).toMatch(/(?:citerad text|quoted text)/i);
        expect(prompts[level]).toMatch(/(?:signatur|signature)/i);
      }
    });
  }
});
