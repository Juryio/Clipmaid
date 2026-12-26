# Clipmaid — Elgato Stream Deck Plugin

Steuere **Clipmaid** direkt über dein Elgato Stream Deck (lokal über `http://127.0.0.1:47621`).

## Enthaltene Aktionen

| Aktion | Beschreibung | Status-Anzeige |
| --- | --- | --- |
| **Save Clip** | Speichert sofort einen Replay-Clip (Länge im Property Inspector wählbar: Standard, 15s, 30s, 60s, 2m, 5m) | OK / Alert |
| **Toggle Recording** | Startet oder stoppt eine manuelle Bildschirmaufnahme | Idle / Recording |
| **Toggle Replay Buffer** | Aktiviert oder deaktiviert den Replay-Buffer | Off / Armed |
| **Toggle Mic Mute** | Schaltet das Mikrofon stumm oder wieder aktiv | Live / Muted |
| **Take Screenshot** | Erstellt sofort einen 4K-Screenshot | OK / Alert |

## Lokal bauen & testen

```powershell
cd streamdeck-plugin
pnpm.cmd install
pnpm.cmd run build
pnpm.cmd run test
pnpm.cmd run validate
pnpm.cmd run pack
```

Nach `pnpm.cmd run pack` liegt das installierbare Paket unter:
`streamdeck-plugin/dist/com.clipmaid.streamdeck.streamDeckPlugin`

- **Lokal installieren:** Datei doppelt anklicken → Stream Deck Software installiert das Plugin automatisch.
- **Clipmaid starten:** Clipmaid muss laufen, damit die Befehle auf `127.0.0.1:47621` entgegengenommen werden.

## Eigene Bilder / Icons tauschen

Alle Platzhalter-Icons sind saubere SVGs und können direkt ersetzt werden (Dateiname und Ordner beibehalten):

- **Plugin & Kategorie:**
  - `com.clipmaid.streamdeck.sdPlugin/imgs/plugin/marketplace.png` (256×256) und `marketplace@2x.png` (512×512)
  - `com.clipmaid.streamdeck.sdPlugin/imgs/plugin/category-icon.svg`
- **Save Clip:** `imgs/actions/save-clip/{icon,key}.svg`
- **Toggle Recording:** `imgs/actions/toggle-recording/{icon,key-off,key-on}.svg`
- **Toggle Replay Buffer:** `imgs/actions/toggle-replay/{icon,key-off,key-on}.svg`
- **Toggle Mic Mute:** `imgs/actions/toggle-mic/{icon,key-live,key-muted}.svg`
- **Take Screenshot:** `imgs/actions/screenshot/{icon,key}.svg`

Danach erneut `pnpm.cmd run validate` und `pnpm.cmd run pack` ausführen.

## Auf dem Elgato Marketplace veröffentlichen

1. Auf **Elgato Maker Console** anmelden: https://maker.elgato.com
2. Neues Produkt → **Stream Deck Plugin** anlegen (UUID: `com.clipmaid.streamdeck`).
3. Die gebaute Datei `dist/com.clipmaid.streamdeck.streamDeckPlugin` hochladen.
4. Store-Bilder (Icon, Galerie-Screenshots, Banner), Beschreibung und Support-Link eintragen.
5. Zur Prüfung einreichen.
