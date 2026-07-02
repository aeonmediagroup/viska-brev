#!/usr/bin/env bash
# Paketerar tillägget till en installerbar .xpi (zip med manifest.json i roten).
set -euo pipefail
cd "$(dirname "$0")"

VERSION=$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")
OUT="thunderbird-proofreader-${VERSION}.xpi"

rm -f "$OUT"
zip -r "$OUT" \
  manifest.json background.js src popup options vendor _locales icons \
  -x 'vendor/README.md' >/dev/null

echo "Skapade $OUT ($(du -h "$OUT" | cut -f1))"
echo "Installera: Thunderbird → Tillägg och teman → ⚙ → Installera tillägg från fil"
