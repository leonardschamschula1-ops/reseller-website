// Snipebot-Abgleich: Die Website und die „Brücke“ auf dem PC, auf dem der Vinted-Bot läuft,
// tauschen hier Daten aus. Die Brücke schickt Status, Suchen und Funde und holt sich Befehle
// (Start/Stop, Suche an/aus, Preis, neue Suche). Gespeichert wird in Netlify Blobs, getrennt pro Nutzer.
// Es wird nichts gekauft und nichts auf Vinted angeboten.
import { getStore } from '@netlify/blobs';
import { createHash, randomBytes } from 'node:crypto';

const ALLOWED = (process.env.ALLOWED_EMAILS || '').split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
const MAX_FUNDE = 150;
const MAX_CMDS = 40;
const CMD_TYPES = ['start', 'stop', 'toggle', 'price', 'add', 'fund_status'];
const FUND_STATUS = ['neu', 'gesehen', 'ausgeblendet'];

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const store = () => getStore({ name: 'sniper', consistency: 'strong' });
const str = (v, n = 300) => (v == null ? '' : String(v)).slice(0, n);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

async function whoIs(req) {
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!tok || !process.env.FIREBASE_API_KEY) return null;
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + process.env.FIREBASE_API_KEY, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: tok }),
  });
  if (!r.ok) return null;
  const j = await r.json(), u = j.users && j.users[0];
  return u && u.email ? { uid: u.localId, email: u.email.toLowerCase() } : null;
}

async function pendingCmds(s, uid) {
  const { blobs } = await s.list({ prefix: `user/${uid}/cmd/` });
  const out = [];
  for (const b of blobs.sort((a, c) => (a.key < c.key ? -1 : 1))) {
    const c = await s.get(b.key, { type: 'json' });
    if (c) out.push(c);
  }
  return out;
}

// Befehl aus der App prüfen und auf erlaubte Felder kürzen
function cleanCmd(c) {
  if (!c || !CMD_TYPES.includes(c.type)) return null;
  const out = { type: c.type };
  if (c.type === 'toggle' || c.type === 'price') {
    out.name = str(c.name, 200); if (!out.name) return null;
  }
  if (c.type === 'price') {
    for (const f of ['min_price', 'max_price']) {
      if (c[f] === '' || c[f] == null) continue;
      const v = num(c[f]); if (v == null || v < 0 || v > 100000) return null;
      out[f] = v;
    }
    if (out.min_price == null && out.max_price == null) return null;
  }
  if (c.type === 'add') {
    out.url = str(c.url, 2000).trim();
    let u; try { u = new URL(out.url); } catch (e) { return null; }
    if (u.protocol !== 'https:' || !/(^|\.)vinted\.[a-z.]+$/i.test(u.hostname)) return null;
    out.name = str(c.name, 120).trim();
  }
  if (c.type === 'fund_status') {
    out.fid = str(c.fid, 40); out.status = c.status;
    if (!/^\d+$/.test(out.fid) || !FUND_STATUS.includes(out.status)) return null;
  }
  return out;
}

// Was die Brücke schickt, auf das Nötige kürzen (keine Texte von Telegram, keine Zugangsdaten)
function cleanState(st) {
  const s = st && typeof st === 'object' ? st : {};
  const status = s.status && typeof s.status === 'object' ? s.status : {};
  return {
    bot_online: !!s.bot_online,
    bot_error: str(s.bot_error, 300),
    funde_aktiv: s.funde_aktiv !== false,
    status: { running: !!status.running, interval: num(status.interval), next_run_in: num(status.next_run_in), last_run: str(status.last_run, 40) },
    searches: (Array.isArray(s.searches) ? s.searches : []).slice(0, 200).map((x) => ({
      name: str(x.name, 200), min_price: num(x.min_price), max_price: num(x.max_price), enabled: x.enabled !== false,
    })),
    funde: (Array.isArray(s.funde) ? s.funde : []).slice(0, MAX_FUNDE).map((f) => ({
      id: str(f.id, 40), suche: str(f.suche, 200), title: str(f.title, 200), brand: str(f.brand, 80), size: str(f.size, 40),
      condition: str(f.condition, 60), price: num(f.price), kosten: num(f.kosten), url: /^https:\/\//.test(f.url || '') ? str(f.url, 500) : '',
      image: /^https:\/\//.test(f.image || '') ? str(f.image, 500) : '', seen: num(f.seen), status: str(f.status, 20),
    })),
    results: (Array.isArray(s.results) ? s.results : []).slice(-20).map((r) => ({ id: str(r.id, 60), ok: !!r.ok, msg: str(r.msg, 300) })),
    bruecke: str(s.bruecke, 20),
  };
}

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'bad_json' }, 400); }
  const s = store();

  // --- Brücke auf dem Bot-PC ---
  const key = req.headers.get('x-sniper-key');
  if (key) {
    const uid = await s.get('key/' + sha(key));
    if (!uid) return json({ error: 'unknown_key' }, 401);
    const state = cleanState(body.state);
    state.seen = Date.now();
    await s.setJSON(`user/${uid}/state`, state);
    for (const id of (Array.isArray(body.done) ? body.done : []).slice(0, MAX_CMDS)) {
      if (/^[\w-]{1,60}$/.test(String(id))) await s.delete(`user/${uid}/cmd/${id}`);
    }
    return json({ cmds: await pendingCmds(s, uid) });
  }

  // --- App (angemeldet mit Google) ---
  const u = await whoIs(req);
  if (!u) return json({ error: 'login' }, 401);
  if (ALLOWED.length && !ALLOWED.includes(u.email)) return json({ error: 'not_allowed' }, 403);
  const base = `user/${u.uid}`;

  if (body.op === 'get') {
    const keyHash = await s.get(base + '/key');
    const state = keyHash ? await s.get(base + '/state', { type: 'json' }) : null;
    return json({ paired: !!keyHash, state, pending: keyHash ? await pendingCmds(s, u.uid) : [], now: Date.now() });
  }

  if (body.op === 'pair') {
    const old = await s.get(base + '/key');
    if (old) await s.delete('key/' + old);
    const k = 'sn_' + randomBytes(24).toString('base64url');
    await s.set('key/' + sha(k), u.uid);
    await s.set(base + '/key', sha(k));
    return json({ key: k });
  }

  if (body.op === 'unpair') {
    const old = await s.get(base + '/key');
    if (old) await s.delete('key/' + old);
    await s.delete(base + '/key');
    await s.delete(base + '/state');
    for (const c of await pendingCmds(s, u.uid)) await s.delete(`${base}/cmd/${c.id}`);
    return json({ ok: true });
  }

  if (body.op === 'cmd') {
    if (!(await s.get(base + '/key'))) return json({ error: 'not_paired' }, 409);
    const c = cleanCmd(body.cmd);
    if (!c) return json({ error: 'bad_cmd' }, 400);
    const { blobs } = await s.list({ prefix: base + '/cmd/' });
    if (blobs.length >= MAX_CMDS) return json({ error: 'queue_full' }, 429);
    c.id = Date.now().toString(36) + '-' + randomBytes(4).toString('hex');
    c.at = Date.now();
    await s.setJSON(`${base}/cmd/${c.id}`, c);
    return json({ ok: true, cmd: c });
  }

  return json({ error: 'op' }, 400);
};

export const config = { path: '/api/sniper' };
