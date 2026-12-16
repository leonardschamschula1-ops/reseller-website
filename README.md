# Reseller – Website

Statische Seite (index.html) + Firebase (Google-Login, Datenbank) + Netlify-Funktion `/api/ki` (KI über die Anthropic-API).

- `firebase-config.js` – öffentliche Firebase-Werte eintragen
- `firestore.rules` – Regeln für die Datenbank (in Firebase einfügen)
- Netlify-Umgebungsvariablen: `ANTHROPIC_API_KEY`, `FIREBASE_API_KEY`, optional `ALLOWED_EMAILS` (Komma-getrennt), `KI_LIMIT_PRO_TAG` (Standard 60), `KI_MODEL`
- App aktualisieren: `python3 tools/sync_from_app.py <app>/index.html`

## Snipebot

Der Bereich „Snipebot“ zeigt Funde und Suchen des Vinted-Bots ([VintedSniperBot](https://github.com/JustinHennig/VintedSniperBot)), der auf einem anderen PC läuft. Der Bot selbst bleibt unverändert.

- Netlify-Funktion `/api/sniper` (`netlify/functions/sniper.mjs`): speichert pro Nutzer Status, Suchen und Funde in Netlify Blobs und reicht Befehle aus der App weiter (Start/Stop, Suche an/aus, Preis, Suche per Link, Fund ausblenden). Kauft nichts, schreibt niemandem.
- Brücke `tools/snipebot-bruecke/bruecke.py` (nur Python, keine Pakete): läuft auf dem Bot-PC, fragt alle 15 s das Bot-Dashboard ab (Standard `http://127.0.0.1:5001`) und gleicht mit der Website ab. Zugang über einen Schlüssel, den die App als `bruecke.json` herunterlädt.
- Damit Funde ankommen, braucht der Bot in seiner `config.json` unter `settings` den Eintrag `"funde_in_app": true`.
