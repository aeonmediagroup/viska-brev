# Viska Brev — AI-korrektur för Thunderbird

Ett Thunderbird-tillägg (MailExtension, Manifest V3) som korrekturläser dina
e-postutkast direkt i skrivfönstret — med en **lokal AI-modell via Ollama**
(inget lämnar din dator) eller **molnet via OpenRouter**. Linux-först
(Ubuntu/Kubuntu), svenska och engelska.

Viska Brev är en del av **[Viska](https://getviska.app)**-familjen — samma
Linux-först-filosofi och visuella uttryck som Viska, appen för tal-till-text.
Utgivet av Ideal Vision / Aeon Media Group. Licens: GPL-3.0-only.

## Funktioner

- **Tre korrekturnivåer**, växlas direkt i panelen:
  - **Stavning** — rättar endast stavfel och interpunktion
  - **Grammatik** — rättar även grammatik och hackigt meningsflyt
  - **Utöka** — utvecklar och polerar korthuggna utkast
- **Diff-förhandsvisning** — se exakt vad som ändrats (grönt/rött) innan du
  ersätter. Ctrl+Z i editorn ångrar även efteråt.
- **Citat och signatur rörs aldrig** — endast din egen text ovanför citatet
  korrekturläses.
- **Språk autodetekteras** (svenska/engelska) med manuell override.
- **Lokal eller moln** med en knapptryckning; promptar per nivå och språk är
  redigerbara i inställningarna.
- Högerklicka på knappen för enklicksgenvägar per nivå; Ctrl+Alt+P öppnar
  panelen, Ctrl+Alt+1/2/3 kör respektive nivå.

## Installation (utveckling)

1. Thunderbird 128+ → Verktyg → Utvecklarverktyg → **Felsök tillägg**
2. **Ladda tillfälligt tillägg** → välj `manifest.json` i denna mapp

För permanent installation: paketera (`./package.sh`) och installera
`.xpi`-filen via Verktyg → Tillägg och teman → kugghjulet →
**Installera tillägg från fil**.

## Lokal modell (Ollama)

```bash
curl -fsSL https://ollama.com/install.sh | sh   # installera Ollama
ollama pull gemma3                              # hämta standardmodellen
```

Tillägget begär värdbehörighet för `localhost:11434` vilket normalt räcker.
Om anslutningstestet i inställningarna rapporterar CORS-fel, se
[docs/OLLAMA-SETUP.md](docs/OLLAMA-SETUP.md).

Kör Ollama på en **annan dator i nätverket**? Ange serverns adress (t.ex.
`http://192.168.1.50:11434`) under Server-URL och klicka **Testa anslutning** —
Thunderbird ber då om åtkomst till just den värden. Servern måste startas med
`OLLAMA_HOST=0.0.0.0` och `OLLAMA_ORIGINS=moz-extension://*`; se
[docs/OLLAMA-SETUP.md](docs/OLLAMA-SETUP.md).

## Molnmodell (OpenRouter)

Skapa en API-nyckel på [openrouter.ai/keys](https://openrouter.ai/keys) och
klistra in den under Inställningar → Moln — OpenRouter. Standardmodell:
`google/gemma-3-12b-it`.

> **Obs:** nyckeln lagras okrypterad i Thunderbirds tilläggslagring.
> Keyring-lagring kommer i v2 via Viska-bryggan.

## Testmatris (manuell verifiering)

- [ ] Nytt mejl, ren text (sv och en)
- [ ] Nytt mejl, HTML
- [ ] Svar med citat, ren text (`>`-rader) — citatet orört efter Ersätt
- [ ] Svar med citat, HTML (`blockquote type="cite"` + `.moz-cite-prefix`) — orört
- [ ] Signatur `-- ` (ren text) resp. `.moz-signature` (HTML) — orörd
- [ ] Inline-svar (egen text under citatet) → varning visas
- [ ] Kort/blandad text → språk faller tillbaka på inställd preferens
- [ ] Ollama igång + modell installerad → fungerar
- [ ] Ollama igång + modell saknas → `ollama pull`-hjälp
- [ ] Ollama stoppad → felmeddelande med startguide
- [ ] OpenRouter med giltig/ogiltig nyckel
- [ ] Avbryt mitt i streamning
- [ ] Stäng popupen under streamning → badge ✓ → öppna igen → granska
- [ ] Redigera utkastet före Ersätt → varning "Ersätt ändå?"
- [ ] Ersätt + Ctrl+Z i editorn återställer

## Arkitektur

- `background.js` — orkestrator (event page): jobbtillstånd, nätverksanrop,
  Ersätt-logik med racevakt
- `popup/` — panelen: nivå/språk/backend-val, streamning, diffgranskning
- `options/` — inställningssida
- `src/lib/quote-splitter.js` — separerar egen text från citat/signatur
- `src/providers/` — Ollama (JSONL-stream) och OpenRouter (SSE-stream)
- `src/prompts/` — standardpromptar sv/en (adapterade från
  [Viska-appen](../repo/))
- `vendor/diff.min.js` — [jsdiff](https://github.com/kpdecker/jsdiff) 5.2.0
  (BSD-3), vendorerad för ord-diffen

v2-planen (dikteringsknapp via Viskas D-Bus-API och keyring-delning) finns i
[docs/V2-VISKA-BRIDGE.md](docs/V2-VISKA-BRIDGE.md).
