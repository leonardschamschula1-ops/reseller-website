"""Snipebot-Brücke: verbindet den Vinted-Bot (VintedSniperBot) mit deiner Reseller-Website.

Läuft auf dem PC, auf dem der Bot läuft (oder auf einem PC im selben WLAN).
Alle 15 Sekunden:
  1. Status, Suchen und Funde beim Bot abfragen (sein Dashboard, Standard http://127.0.0.1:5001)
  2. an die Website schicken
  3. Befehle aus der App ausführen (Start/Stop, Suche an/aus, Preis ändern, Suche per Link, Fund ausblenden)

Die Brücke kauft nichts und schreibt niemandem. Sie redet nur mit dem Bot und mit deiner Website.
Nur Python 3.9+ nötig, keine Zusatzpakete.

Start:  python bruecke.py            (liest bruecke.json im selben Ordner)
"""
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

VERSION = "1"
HERE = Path(__file__).resolve().parent
CONFIG_FILE = HERE / "bruecke.json"
INTERVAL = 15          # Sekunden zwischen zwei Abgleichen
MAX_FUNDE = 120


def log(msg: str) -> None:
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def load_config() -> dict:
    if not CONFIG_FILE.exists():
        sys.exit(f"{CONFIG_FILE.name} fehlt. Lade sie in der App unter Snipebot → „PC verbinden“ herunter "
                 f"und leg sie neben bruecke.py.")
    cfg = json.loads(CONFIG_FILE.read_text(encoding="utf-8-sig"))
    for k in ("website", "schluessel"):
        if not cfg.get(k):
            sys.exit(f"In {CONFIG_FILE.name} fehlt „{k}“.")
    cfg["website"] = cfg["website"].rstrip("/")
    cfg["bot"] = (cfg.get("bot") or "http://127.0.0.1:5001").rstrip("/")
    return cfg


def http(method: str, url: str, body=None, headers=None, timeout=20):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method, headers={
        "content-type": "application/json", "user-agent": "snipebot-bruecke/" + VERSION, **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8") or "{}"
            return r.status, json.loads(raw)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode("utf-8") or "{}")
        except ValueError:
            return e.code, {}


# ---------------------------------------------------------------------------
# Bot (lokales Dashboard des VintedSniperBot)
# ---------------------------------------------------------------------------

def read_bot(bot: str) -> dict:
    state = {"bot_online": False, "bruecke": VERSION}
    try:
        _, status = http("GET", bot + "/api/status", timeout=8)
        _, searches = http("GET", bot + "/api/searches", timeout=8)
    except (OSError, ValueError) as e:
        state["bot_error"] = f"Bot nicht erreichbar unter {bot} ({e.__class__.__name__})"
        return state
    state["bot_online"] = True
    state["status"] = status if isinstance(status, dict) else {}
    state["searches"] = searches if isinstance(searches, list) else []
    try:
        code, f = http("GET", bot + "/api/funde", timeout=8)
        if code == 200 and isinstance(f, dict):
            state["funde_aktiv"] = bool(f.get("enabled"))
            state["funde"] = [
                {k: x.get(k) for k in ("id", "suche", "title", "brand", "size", "condition", "price",
                                       "kosten", "url", "image", "seen", "status")}
                for x in (f.get("funde") or [])[:MAX_FUNDE]
            ]
        else:
            state["funde_aktiv"] = False
    except (OSError, ValueError):
        state["funde_aktiv"] = False
    return state


def run_cmd(bot: str, c: dict) -> tuple[bool, str]:
    t = c.get("type")
    try:
        if t == "start":
            code, r = http("POST", bot + "/api/start", {})
            return (True, "Bot gestartet") if code == 200 else (code == 409, "Bot lief schon")
        if t == "stop":
            code, r = http("POST", bot + "/api/stop", {})
            return (True, "Bot gestoppt") if code == 200 else (code == 409, "Bot war schon gestoppt")
        if t == "toggle":
            code, r = http("POST", bot + "/api/searches/toggle", {"name": c.get("name")})
            if r.get("ok"):
                return True, f"„{c.get('name')}“ ist jetzt {'an' if r.get('enabled') else 'aus'}"
            return False, r.get("error") or f"Fehler {code}"
        if t == "price":
            body = {"name": c.get("name")}
            for k in ("min_price", "max_price"):
                if c.get(k) is not None:
                    body[k] = c[k]
            code, r = http("POST", bot + "/api/searches/price", body)
            return (True, f"Preis für „{c.get('name')}“ gespeichert") if r.get("ok") else (False, r.get("error") or f"Fehler {code}")
        if t == "add":
            code, r = http("POST", bot + "/api/searches/add", {"url": c.get("url"), "name": c.get("name") or ""})
            return bool(r.get("ok")), (r.get("message") or r.get("error") or f"Fehler {code}").strip()
        if t == "fund_status":
            fid = urllib.parse.quote(str(c.get("fid")), safe="")
            code, r = http("POST", f"{bot}/api/funde/{fid}/status", {"status": c.get("status")})
            text = {"ausgeblendet": "Fund ausgeblendet", "gesehen": "Fund als gesehen markiert"}.get(c.get("status"), "Fund geändert")
            return (True, text) if r.get("ok") else (False, f"Fund nicht gefunden (Fehler {code})")
    except (OSError, ValueError) as e:
        return False, f"Bot nicht erreichbar ({e.__class__.__name__})"
    return False, f"Unbekannter Befehl {t}"


# ---------------------------------------------------------------------------
# Schleife
# ---------------------------------------------------------------------------

def main() -> None:
    cfg = load_config()
    site = cfg["website"] + "/api/sniper"
    head = {"x-sniper-key": cfg["schluessel"]}
    log(f"Snipebot-Brücke läuft. Bot: {cfg['bot']} · Website: {cfg['website']}")
    log("Fenster offen lassen. Beenden mit Strg+C.")
    done, results, warned = [], [], set()
    while True:
        quick = False
        try:
            state = read_bot(cfg["bot"])
            if not state["bot_online"] and "offline" not in warned:
                log(state.get("bot_error", "Bot nicht erreichbar")); warned.add("offline")
            if state["bot_online"]:
                warned.discard("offline")
                if not state.get("funde_aktiv") and "funde" not in warned:
                    log('Hinweis: Funde sind im Bot aus. In config.json des Bots unter "settings" '
                        '"funde_in_app": true eintragen und den Bot neu starten.')
                    warned.add("funde")
            state["results"] = results[-20:]
            code, r = http("POST", site, {"state": state, "done": done}, head)
            if code == 401:
                log("Die Website kennt diesen Schlüssel nicht (mehr). In der App neu verbinden und bruecke.json ersetzen.")
                time.sleep(60); continue
            if code != 200:
                log(f"Website antwortet mit {code}"); time.sleep(INTERVAL); continue
            done = []
            if "web" in warned:
                log("Verbindung zur Website wieder da."); warned.discard("web")
            for c in r.get("cmds") or []:
                ok, msg = run_cmd(cfg["bot"], c)
                log(("✓ " if ok else "✗ ") + msg)
                done.append(c.get("id")); results.append({"id": c.get("id"), "ok": ok, "msg": msg})
                quick = True
            results = results[-20:]
        except (OSError, ValueError) as e:
            if "web" not in warned:
                log(f"Website nicht erreichbar ({e.__class__.__name__}), versuche es weiter …"); warned.add("web")
        time.sleep(1 if quick else INTERVAL)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        log("Beendet.")
