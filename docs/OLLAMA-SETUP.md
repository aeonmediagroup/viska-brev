# Ollama-inställning för Thunderbird-tillägget

Tillägget pratar med Ollama på `http://localhost:11434` och begär
värdbehörighet för den adressen, vilket normalt räcker för att kringgå
CORS i Thunderbird MV3.

## Om anslutningstestet ändå rapporterar CORS-fel

Ollama tillåter som standard bara anrop från vissa origins. Tillåt
Thunderbird-tillägg genom att sätta miljövariabeln `OLLAMA_ORIGINS`:

### Ollama som systemd-tjänst (vanligast på Ubuntu/Kubuntu)

```bash
sudo systemctl edit ollama --stdin <<<$'[Service]\nEnvironment="OLLAMA_ORIGINS=moz-extension://*"' && sudo systemctl restart ollama
```

Eller manuellt: `sudo systemctl edit ollama` och lägg till:

```ini
[Service]
Environment="OLLAMA_ORIGINS=moz-extension://*"
```

följt av `sudo systemctl restart ollama`.

### Ollama startad manuellt

```bash
OLLAMA_ORIGINS='moz-extension://*' ollama serve
```

## Verifiera

Inställningar → Lokal — Ollama → **Testa anslutning**. Vid lyckat test visas
antalet installerade modeller.

## Rekommenderad modell

```bash
ollama pull gemma3
```

`gemma3` klarar både svenska och engelska bra. För svagare maskiner:
`gemma3:4b`; för bättre kvalitet: `gemma3:12b` eller `gpt-oss:20b`.
