# Reseller

Web-App für Second-Hand-Reseller, die gebrauchte Kleidung einkaufen und auf Vinted, Kleinanzeigen, eBay oder Depop weiterverkaufen. Sie führt Buch über Einkauf, Verkauf und Gewinn, stellt Kleidungsfotos frei und hilft mit KI bei Beschreibungen, Einkaufsentscheidungen und dem eigenen Profil.

Jede Person meldet sich mit Google an und sieht nur ihre eigenen Daten.

## Funktionen

| Bereich | Was es macht |
|---|---|
| **Übersicht** | Umsatz und Gewinn pro Monat, Gewinn nach Marke und Zeitraum, Umsatz pro Plattform, letzte Verkäufe |
| **Artikel** | Liste aller Artikel mit Einkauf, Verkauf und Status (*Auf Lager*, *Online*, *Verkauft*). Import aus CSV/Excel, Export |
| **Fotos & Beschreibung** | Fotos eines Artikels reinziehen (JPG, PNG oder ZIP). Der Hintergrund wird im Browser freigestellt und der Boden gegen Beton mit Schatten getauscht (Perspektive wie im Foto, Finger der haltenden Hand bleiben dran). Der Post-it mit den Maßen (weiß oder gelb) wird schon beim Hochladen erkannt, nicht bearbeitet und nicht heruntergeladen; per Knopf „Post-it“/„Kein Post-it“ korrigierbar. Die KI liest ihn und schreibt daraus die Beschreibung. **KI ändern** am fertigen Foto: Wunsch eintippen (z. B. „Finger wieder dran“, „Streifen links weg“, „heller“), die KI malt Stellen dazu/weg und passt Helligkeit, Farbe, Drehung, Zuschnitt oder Boden an; jede Änderung lässt sich zurücknehmen |
| **Abgleichen** | Liest die Vinted-Verkaufsmails seit dem letzten Abgleich aus Gmail (nur lesen) und schlägt vor, welcher Artikel verkauft wurde. Die Marke muss dabei passen |
| **Account-Analyse** | Screenshots vom eigenen Vinted-Profil hochladen und konkrete Verbesserungsvorschläge bekommen |
| **Lohnt sich das?** | Fotos und Preis eines Artikels im Laden: Die KI schätzt den Verkaufspreis, einen maximalen Einkaufspreis und ein Angebot und empfiehlt *kaufen*, *handeln* oder *lassen*. Die eigenen bisherigen Verkäufe fließen ein |
| **KI-Coach** | Chat mit Tipps zum Reselling. Man kann der KI eigenes Wissen beibringen |
| **Account** | Gmail verbinden/trennen, Aussehen (System, Hell, Dunkel), Account zurücksetzen |
| **Snipebot** | Funde und Suchen des Vinted-Bots: Suchen an/aus, Preise, neue Suche per Link, Bot starten/stoppen (siehe unten) |
| Pläne | Nur Oberfläche: Bezahlung ist noch nicht gebaut (*bald*) |

## Aufbau

Die App ist eine statische Seite ohne Framework, dazu kommen Firebase und eine Netlify-Funktion.

```
Browser
 ├─ index.html          die ganze App (HTML, CSS, JS in einer Datei)
 ├─ shim.js             gebaut aus src/shim.js: stellt window.claude bereit
 │   ├─ Login + Datenbank → Firebase Auth (Google) + Firestore
 │   ├─ KI               → POST /api/ki
 │   └─ Gmail            → Gmail API direkt aus dem Browser (nur lesen)
 └─ foto-worker.js      Web Worker: Freistellen mit ONNX Runtime (U2-Net + ISNet)

Netlify
 ├─ netlify/functions/ki.mjs      /api/ki: prüft den Firebase-Login, Tageslimit, ruft die Anthropic-API (Stream)
 └─ netlify/functions/sniper.mjs  /api/sniper: Snipebot-Daten (Netlify Blobs) und Befehle an die Brücke
```

Die App wurde ursprünglich als Claude-Artifact gebaut und benutzt dessen Schnittstelle `window.claude.use('db' | 'sample' | 'mcp' | …)`. `src/shim.js` stellt dieselbe Schnittstelle nach, nur mit Firebase und dem eigenen KI-Server. Die App wird inzwischen direkt hier weiterentwickelt: `index.html` in diesem Repo ist die Quelle.

Alle Skripte kommen von der eigenen Domain, keins von einem fremden CDN.

### Dateien

| Pfad | Inhalt |
|---|---|
| `index.html` | Die App |
| `src/shim.js` | Quelle für `shim.js` (Login-Bildschirm, Datenbank, KI, Gmail, Downloads) |
| `shim.js` | Gebautes Bundle, wird von `npm run build` erzeugt (nicht im Repo, Netlify baut es beim Deploy) |
| `firebase-config.js` | Öffentliche Firebase-Werte |
| `firestore.rules` | Datenbank-Regeln: jeder liest und schreibt nur `data/users/{uid}/…` |
| `netlify/functions/ki.mjs` | KI-Endpunkt `/api/ki` |
| `foto-worker.js` | Freistellen und Beton-Boden, läuft komplett im Browser |
| `modell/` | Die Modelle U2-Net und ISNet (quantisiert, je 3 Binär-Teile, zusammen ca. 90 MB). Werden im Browser in IndexedDB zwischengespeichert |
| `ort/` | ONNX Runtime Web 1.31.1 (JS und WebAssembly), lokal ausgeliefert |
| `lib/` | SheetJS `xlsx` 0.20.3 für den Excel-Import |
| `beton/` | Beton-Texturen: `neu` (hellgrau fein, Standard), `hell2`, `mittel2`, `dunkel2` |
| `thumbs/` | Vorschaubilder für Artikel |

## Einrichten

### 1. Firebase

1. Projekt in der [Firebase-Konsole](https://console.firebase.google.com) anlegen und eine Web-App hinzufügen.
2. **Authentication** → Anbieter **Google** einschalten. Die Netlify-Domain unter *Autorisierte Domains* eintragen.
3. **Firestore** anlegen und den Inhalt von `firestore.rules` unter *Regeln* einfügen.
4. Die Werte der Web-App (`apiKey`, `authDomain`, `projectId`, `appId`) in `firebase-config.js` eintragen. Die Werte sind nicht geheim.
5. Nur für den Gmail-Abgleich: Im zugehörigen Google-Cloud-Projekt die **Gmail API** aktivieren und den Scope `gmail.readonly` im OAuth-Zustimmungsbildschirm eintragen.

### 2. Netlify

Repo mit Netlify verbinden. Build-Befehl und Ordner stehen schon in `netlify.toml`. Umgebungsvariablen:

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `ANTHROPIC_API_KEY` | ja | Schlüssel für die Anthropic-API |
| `FIREBASE_API_KEY` | ja | Derselbe `apiKey` wie in `firebase-config.js`, zum Prüfen des Logins |
| `ALLOWED_EMAILS` | ja | Komma-getrennte Liste der Adressen, die die KI nutzen dürfen. Leer = niemand |
| `KI_LIMIT_PRO_TAG` | nein | KI-Anfragen pro Person und Tag, Standard `60` |
| `KI_MODEL` | nein | Claude-Modell, Standard `claude-opus-5-5` |

Das Tageslimit wird in Netlify Blobs gezählt (Store `ki-limit`). Ist der Speicher nicht erreichbar, antwortet `/api/ki` mit 503 statt ohne Limit weiterzumachen.

### 3. Lokal entwickeln

```bash
npm install
npm run build          # baut shim.js aus src/shim.js
npx netlify dev        # Seite und /api/ki lokal, liest Umgebungsvariablen aus Netlify oder .env (steht in .gitignore)
```

Ohne `netlify dev` lädt die Seite zwar, aber die KI-Funktionen geben Fehler, weil `/api/ki` fehlt. Für den Google-Login muss `localhost` in Firebase als autorisierte Domain eingetragen sein (ist standardmäßig drin).

## Datenschutz

- Artikel liegen in Firestore unter der Nutzer-ID. Die Regeln lassen nur den Besitzer lesen und schreiben.
- Fotos werden im Browser freigestellt und nicht hochgeladen. Nur für KI-Funktionen gehen verkleinerte Fotos (max. 1280 px, JPEG) über `/api/ki` an die Anthropic-API.
- Gmail wird nur gelesen. Der Zugriffsschlüssel bleibt im `sessionStorage` des Browsers, läuft nach etwa 50 Minuten ab und wird beim Trennen widerrufen. Gmail kann mit einem anderen Google-Konto verbunden werden als dem Login-Konto.

## Snipebot

Der Bereich „Snipebot“ zeigt Funde und Suchen des Vinted-Bots ([VintedSniperBot](https://github.com/JustinHennig/VintedSniperBot)), der auf einem anderen PC oder dem Raspberry Pi läuft.

- Netlify-Funktion `/api/sniper` (`netlify/functions/sniper.mjs`): speichert pro Nutzer Status, Suchen und Funde in Netlify Blobs und reicht Befehle aus der App weiter (Start/Stop, Suche an/aus, Preis, Suche per Link, Fund ausblenden). Kauft nichts, schreibt niemandem.
- Der Bot meldet sich selbst alle 15 s bei `/api/sniper` (`bot/bruecke.py` im Bot-Repo), denn der Pi ist aus dem Internet nicht erreichbar. Zugang über einen Schlüssel, den die App als `bruecke.json` herunterlädt; `website` und `schluessel` daraus kommen in die `credentials.json` des Bots als Block `"bruecke"`.
- Damit Funde ankommen, braucht der Bot in seiner `config.json` unter `settings` den Eintrag `"funde_in_app": true`.
