# V2-design: Viska-bryggan (diktering + keyring)

Mål: en mikrofonknapp i panelen som startar/stoppar diktering via
[Viska](../../viska-speech-to-text/) och möjlighet att läsa API-nycklar ur
systemets keyring i stället för `storage.local`.

Fungerar eftersom målmaskinerna kör Thunderbird som deb/binär (ej Snap/
Flatpak, som blockerar native messaging).

## Arkitektur

```
Thunderbird-tillägg ── native messaging (stdio) ── viska-bridge (Python)
                                                      ├── D-Bus → Viska (diktering)
                                                      └── keyring (API-nycklar)
```

## Native messaging-värd

Manifest: `~/.mozilla/native-messaging-hosts/se.idealvision.viska_bridge.json`

```json
{
  "name": "se.idealvision.viska_bridge",
  "description": "Brygga till Viska (D-Bus) och systemets keyring",
  "path": "/home/USER/.local/bin/viska-bridge",
  "type": "stdio",
  "allowed_extensions": ["proofreader@idealvision.se"]
}
```

`viska-bridge`: litet Python-skript (stdlib + `keyring`; D-Bus via `gdbus`-
subprocess eller `dbus-next`) med native messaging-framing (4 byte LE-längd
+ JSON-payload).

## Protokoll

| Begäran | Svar | Implementation |
|---|---|---|
| `{"cmd":"ping"}` | `{"ok":true,"viska":<bool>}` | D-Bus NameHasOwner `se.idealvision.viska` |
| `{"cmd":"toggle"}` | `{"ok":true}` | Metod `Toggle()` på `/se/idealvision/viska` |
| `{"cmd":"start"}` | `{"ok":true}` | `StartListening("toggle")` |
| `{"cmd":"stop"}` | `{"ok":true}` | `StopListening()` |
| `{"cmd":"state"}` | `{"ok":true,"state":"idle\|listening\|transcribing"}` | Egenskap `State` |
| `{"cmd":"get_key","provider":"openrouter"}` | `{"ok":true,"key":"..."}` | `keyring.get_password("se.idealvision.viska", provider)` |

Händelser (push från bryggan): prenumerera på D-Bus-signalen
`StateChanged(state)` och vidarebefordra som `{"event":"state","state":...}`
så att mikrofonknappen kan visa inspelningsläge live.

Viskas D-Bus-API är verifierat i
`viska-speech-to-text/repo/src/viska/dbusapi.py` (tjänst
`se.idealvision.viska`, objekt `/se/idealvision/viska`). CLI-fallback om
D-Bus saknas: `viska --toggle | --start | --stop` (går via Viskas lokala
socket).

## Tilläggssidan

- `"optional_permissions": ["nativeMessaging"]` i manifestet; begärs först
  när användaren aktiverar Viska-integrationen i inställningarna.
- Vid panelöppning: `runtime.connectNative("se.idealvision.viska_bridge")`
  → `ping`. Svarar bryggan och Viska kör visas mikrofonknappen; annars döljs
  den helt (ingen brusig felruta).
- Mikrofonknappen skickar `toggle`; `StateChanged`-händelser styr
  knappens utseende (röd puls vid inspelning). Viska skriver själv in den
  dikterade texten i composern via sin injektionsstege (ydotool/IBus/…),
  så tillägget behöver inte hantera själva texten.
- Inställning "Använd systemets keyring via Viska-bryggan": när aktiv
  hämtas OpenRouter-nyckeln med `get_key` i stället för `storage.local`.

## Distribution

Ett `install-bridge.sh` i repot som kopierar skriptet till
`~/.local/bin/viska-bridge`, skriver manifestet med korrekt absolut sökväg
och `chmod +x`. På sikt: låt Viskas .deb-paket installera bryggan och
manifestet systemvitt (`/usr/lib/mozilla/native-messaging-hosts/`).
