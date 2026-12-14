# Viska Brev

Viska Brev is a Thunderbird (128+) extension that proofreads and improves the
text of an email draft with a language model. Supported providers are Ollama
Server, Ollama Cloud, OpenRouter and SGLang. The Gecko ID is
`viska-brev@idealvision.se`. The landing page and the self-hosted update feed
live in the website repository.

## Provider defaults

Ollama Server stays local by default. For cloud use, we recommend Ollama Cloud
with `kimi-k3`. OpenRouter defaults to `moonshotai/kimi-k3`. Every OpenRouter
chat request requires zero data retention (`zdr: true`). Leave the provider ID
blank for automatic routing among eligible providers, or enter `river`, for
example, to disable fallback to other providers. A successful connection test
checks credentials and model listing, not availability for the selected route.

## Development

```sh
npm install
```

Load the directory as a temporary add-on in Thunderbird (Add-ons Manager,
Debug Add-ons, Load Temporary Add-on, pick `manifest.json`).

Default shortcuts: `Alt+Shift+P` opens the panel; `Alt+Shift+1`,
`Alt+Shift+2`, and `Alt+Shift+3` run spelling, grammar, and extend.

## Test

```sh
npm test
```

Runs the vitest suite (jsdom) in `tests/`.

## Build

```sh
npm run build
```

Writes `dist/viska-brev-<version>.xpi`, where the version comes from
`manifest.json`. The build (`scripts/build-xpi.mjs`) has no dependencies, packs
an explicit allowlist (`_locales`, `background.js`, `icons`, `manifest.json`,
`options`, `popup`, `src`, `vendor`), and uses sorted entries, fixed
timestamps and deflate level 9, so output is reproducible. Byte-identical
output depends on the Node.js zlib version: Node 22.22 reproduces the released
0.4.6 XPI exactly, while Node 24 produces a different (equally valid) deflate
stream. Build releases with the same Node major as the previous release, or
accept that the hash changes.

## Release

1. Bump `version` in `manifest.json` and `package.json`, run `npm test`.
2. `npm run build` in this repository.
3. In the website repository run `npm run release:brev`. It reads
   `../brev/dist/` (override with `BREV_DIR`), copies the XPI to `downloads/`
   under the versioned and `latest` names, and updates the Gecko update
   manifest, `data/versions.json` and `downloads/SHA256SUMS`.
4. Update the version and SHA256 on the website pages and commit there.

## License

GPL-3.0-or-later. See `LICENSE`. The bundled jsdiff library (BSD-3-Clause) is listed in
`NOTICE.md`.

## Related repositories

- website: `../website`, gitlab `getviska.app`
- desktop: `../desktop`, `aeonmediagroup/viska`
- voice: `../voice`, `aeonmediagroup/viska-voice`
- brev: this repo, `aeonmediagroup/viska-brev`
