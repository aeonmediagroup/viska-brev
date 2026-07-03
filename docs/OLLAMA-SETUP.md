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

## Ollama på en annan dator i nätverket

Tillägget stöder en Ollama-server som inte kör på den här maskinen (t.ex. en
stationär GPU-burk eller en NAS). Tre saker måste stämma:

**1. Servern måste lyssna på nätverket, inte bara localhost.** Som standard
binder Ollama endast `127.0.0.1`. Sätt `OLLAMA_HOST=0.0.0.0` på servern:

```bash
sudo systemctl edit ollama --stdin <<<$'[Service]\nEnvironment="OLLAMA_HOST=0.0.0.0"\nEnvironment="OLLAMA_ORIGINS=moz-extension://*"' && sudo systemctl restart ollama
```

`OLLAMA_ORIGINS=moz-extension://*` behövs eftersom en fjärrvärd — till skillnad
från localhost — inte får kringgå CORS enbart via värdbehörigheten.

**2. Ange serverns adress i tillägget.** Inställningar → Lokal — Ollama →
Server-URL, t.ex. `http://192.168.1.50:11434`. Kontrollera brandväggen så att
port 11434 är öppen från din klient.

**3. Bevilja värdbehörighet.** Klicka **Testa anslutning**. Thunderbird frågar
då om tillägget får kontakta just den adressen — godkänn. (localhost är redan
förgodkänt och frågar aldrig.) Behörigheten begärs bara här, från knappen; kör
du korrektur mot en fjärrserver utan att först ha godkänt den visas felet
"Thunderbird saknar behörighet att nå den här Ollama-servern".

> **HTTP vs HTTPS:** en fjärr-`http://`-adress som beviljats värdbehörighet
> fungerar. Vill du undvika okrypterad trafik över nätverket, sätt en
> TLS-terminerande omvänd proxy framför Ollama och ange `https://…`-adressen
> i stället.

## Verifiera

Inställningar → Lokal — Ollama → **Testa anslutning**. Vid lyckat test visas
antalet installerade modeller.

## Rekommenderad modell

```bash
ollama pull gemma3
```

`gemma3` klarar både svenska och engelska bra. För svagare maskiner:
`gemma3:4b`; för bättre kvalitet: `gemma3:12b` eller `gpt-oss:20b`.
