"""Übernimmt die App-Datei (index.html aus dem Dashboard) und baut sie für die Website um.
Aufruf: python3 tools/sync_from_app.py <pfad/zur/app/index.html>"""
import sys, re, pathlib
src = pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')
head = '<script src="firebase-config.js"></script>\n<script src="shim.js"></script>\n'
assert '<head>' in src
out = src.replace('<head>', '<head>\n' + head, 1)
extra = "gmail_api_off: 'Die Gmail-Schnittstelle ist im Google-Cloud-Projekt der Website noch ausgeschaltet. Der Betreiber muss dort die Gmail API aktivieren.', gmail_login: 'Die Anmeldung bei Google hat nicht geklappt. Lade die Seite neu und tipp nochmal.', popup_blocked: 'Das Google-Fenster wurde blockiert. Erlaube Pop-ups für diese Seite und tipp nochmal.', cancelled: 'Gmail-Verbindung abgebrochen.', not_granted: 'Ohne Erlaubnis für Gmail geht das nicht. Tipp nochmal und setz den Haken bei „E-Mails lesen“.', user_mismatch: 'Bitte wähl im Google-Fenster dasselbe Konto, mit dem du angemeldet bist.', "
out = out.replace('const MCP_ERR = { ', 'const MCP_ERR = { ' + extra, 1)
pathlib.Path('index.html').write_text(out, encoding='utf-8')
print('ok', len(out))
