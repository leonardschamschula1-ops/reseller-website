# Reseller – Website

Statische Seite (index.html) + Firebase (Google-Login, Datenbank) + Netlify-Funktion `/api/ki` (KI über die Anthropic-API).

- `firebase-config.js` – öffentliche Firebase-Werte eintragen
- `firestore.rules` – Regeln für die Datenbank (in Firebase einfügen)
- Netlify-Umgebungsvariablen: `ANTHROPIC_API_KEY`, `FIREBASE_API_KEY`, optional `ALLOWED_EMAILS` (Komma-getrennt), `KI_LIMIT_PRO_TAG` (Standard 60), `KI_MODEL`
- App aktualisieren: `python3 tools/sync_from_app.py <app>/index.html`
