// Ersetzt die Claude-Laufzeit der App durch Firebase (Login + Datenbank) und den eigenen KI-Server.
import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from 'firebase/auth';
import { getFirestore, collection, doc, setDoc, deleteDoc, onSnapshot, getDocs } from 'firebase/firestore';

const cfg = window.FIREBASE_CONFIG || {};
const configured = !!(cfg.apiKey && cfg.projectId && !/DEIN/.test(cfg.apiKey));
let app, auth, fdb;
if (configured) { app = initializeApp(cfg); auth = getAuth(app); fdb = getFirestore(app); }

let resolveUser; const userP = new Promise((r) => { resolveUser = r; });
let current = null;

/* ---------- Anmelde-Bildschirm ---------- */
const css = `
#gate{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:radial-gradient(1200px 600px at 50% -10%,#1b2b52 0%,#0a0d14 60%);color:#e8ecf4;font-family:Inter,system-ui,sans-serif;padding:24px}
#gate .box{width:100%;max-width:380px;background:#111726;border:1px solid #232c40;border-radius:26px;padding:32px 28px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.45)}
#gate .lg{display:inline-grid;place-items:center;width:52px;height:52px;border-radius:15px;background:#3b82f6;color:#fff;font:700 24px/1 "Space Grotesk",Inter,sans-serif;margin-bottom:16px}
#gate h1{font:700 26px/1.2 "Space Grotesk",Inter,sans-serif;margin:0 0 8px}
#gate p{color:#9aa6bd;font-size:15px;line-height:1.5;margin:0 0 22px}
#gate button{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:50px;border-radius:999px;border:1px solid #2c3650;background:#fff;color:#1f2937;font:600 16px Inter,system-ui,sans-serif;cursor:pointer}
#gate button:disabled{opacity:.6;cursor:wait}
#gate .err{color:#fca5a5;font-size:14px;margin-top:14px;min-height:1em}
#gate .sm{font-size:12px;color:#6b7690;margin-top:18px}
.logoutb{display:flex;align-items:center;gap:8px;width:100%;min-height:38px;margin-top:8px;padding:0 10px;border-radius:12px;border:1px solid transparent;background:transparent;color:#9aa6bd;font:500 14px Inter,sans-serif;cursor:pointer;text-align:left;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.logoutb:hover{border-color:#232c40;color:#e8ecf4}
@media(max-width:900px){.logoutb{width:auto;margin:0;min-height:36px;font-size:13px}}`;
const G = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

function gate(show, msg) {
  let g = document.getElementById('gate');
  if (!show) { if (g) g.remove(); return; }
  if (!document.getElementById('gateCss')) { const s = document.createElement('style'); s.id = 'gateCss'; s.textContent = css; document.head.appendChild(s); }
  if (!g) {
    g = document.createElement('div'); g.id = 'gate';
    g.innerHTML = `<div class="box"><div class="lg">R</div><h1>Reseller</h1><p>Dein Dashboard für Einkauf, Verkauf, Gewinn und Fotos. Melde dich an, damit deine Artikel gespeichert werden.</p><button type="button" id="gateBtn">${G}<span>Mit Google anmelden</span></button><div class="err" id="gateErr"></div><div class="sm">Deine Daten sieht nur du.</div></div>`;
    (document.body || document.documentElement).appendChild(g);
    g.querySelector('#gateBtn').onclick = login;
  }
  g.querySelector('#gateErr').textContent = msg || '';
}
async function login() {
  const b = document.getElementById('gateBtn'); b.disabled = true;
  try { await signInWithPopup(auth, new GoogleAuthProvider()); }
  catch (e) {
    if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) { try { await signInWithRedirect(auth, new GoogleAuthProvider()); return; } catch (e2) { e = e2; } }
    if (!(e && e.code === 'auth/popup-closed-by-user')) gate(true, 'Anmelden hat nicht geklappt. Versuch es nochmal.' + (e && e.code ? ' (' + e.code + ')' : ''));
  }
  b.disabled = false;
}
function logoutButton(u) {
  if (document.getElementById('logoutB')) return;
  const side = document.querySelector('.side'); if (!side) return;
  const b = document.createElement('button'); b.id = 'logoutB'; b.type = 'button'; b.className = 'logoutb';
  b.textContent = 'Abmelden · ' + (u.email || ''); b.title = 'Abmelden';
  b.onclick = async () => { await signOut(auth); location.reload(); };
  side.appendChild(b);
}
const whenDom = (f) => document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', f) : f();

if (!configured) {
  whenDom(() => gate(true, 'Die Seite ist noch nicht eingerichtet: firebase-config.js fehlt.'));
} else {
  getRedirectResult(auth).catch(() => {});
  onAuthStateChanged(auth, (u) => {
    if (u) {
      if (current && current.uid !== u.uid) { location.reload(); return; }
      current = u; whenDom(() => { gate(false); logoutButton(u); }); resolveUser(u);
    } else { current = null; whenDom(() => gate(true)); }
  });
}

/* ---------- Datenbank ---------- */
const wrapSnap = (s) => ({ docs: s.docs.map((d) => ({ id: d.id, data: () => d.data() })), size: s.size, metadata: { fromCache: s.metadata.fromCache } });
const dbApi = {
  collection(path) {
    const own = current && path === 'data/users/' + current.uid;
    if (!own) return { onSnapshot: () => () => {}, get: async () => ({ docs: [], size: 0 }), doc: () => ({ set: async () => {}, delete: async () => {} }) };
    const ref = collection(fdb, path);
    return {
      onSnapshot: (cb, err) => onSnapshot(ref, (s) => cb(wrapSnap(s)), err),
      get: async () => wrapSnap(await getDocs(ref)),
      doc: (id) => ({ set: (data) => setDoc(doc(ref, id), JSON.parse(JSON.stringify(data))), delete: () => deleteDoc(doc(ref, id)) }),
    };
  },
};

/* ---------- Downloads ---------- */
const dlApi = {
  async save({ filename, data }) {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const u = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = u; a.download = filename || 'download'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
  },
};

/* ---------- KI ---------- */
async function toJpeg(file, max = 1280) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h); bmp.close && bmp.close();
  return c.toDataURL('image/jpeg', 0.82).split(',')[1];
}
const kiErr = (code, text) => Object.assign(new Error(code), { code, text });
async function sample(input, o = {}) {
  const u = current || await userP;
  const msgs = typeof input === 'string' ? [{ role: 'user', content: input }] : input.map((m) => ({ role: m.role, content: String(m.content) }));
  if (o.images && o.images.length) {
    const last = msgs.length - 1, blocks = [];
    for (const f of o.images.slice(0, 10)) { try { blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await toJpeg(f) } }); } catch (e) {} }
    msgs[last] = { role: 'user', content: [...blocks, { type: 'text', text: msgs[last].content }] };
  }
  let res;
  try {
    res = await fetch('/api/ki', { method: 'POST', signal: o.signal, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await u.getIdToken() }, body: JSON.stringify({ messages: msgs }) });
  } catch (e) { if (e && e.name === 'AbortError') throw kiErr('cancelled'); throw kiErr('network'); }
  if (!res.ok) { const c = res.status === 401 ? 'session_expired' : res.status === 403 ? 'not_granted' : res.status === 429 ? 'rate_limited' : res.status === 413 ? 'image_rejected' : 'server'; throw kiErr(c); }
  const rd = res.body.getReader(), dec = new TextDecoder(); let text = '';
  try {
    for (;;) { const { done, value } = await rd.read(); if (done) break; text += dec.decode(value, { stream: true }); const k = text.indexOf('\u0000'); if (o.onText) o.onText({ text: k >= 0 ? text.slice(0, k) : text }); }
  } catch (e) { if (e && e.name === 'AbortError') throw kiErr('cancelled', text); throw kiErr('network', text); }
  const k = text.indexOf('\u0000');
  if (k >= 0) { const code = text.slice(k + 1).replace(/^ERR:/, '').trim() || 'server'; throw kiErr(code, text.slice(0, k)); }
  return { text };
}
sample.json = async (input, o = {}) => {
  const p = (typeof input === 'string' ? input : '') + '\n\nAntworte ausschließlich mit gültigem JSON, ohne Markdown und ohne Text davor oder danach.';
  const { text } = await sample(typeof input === 'string' ? p : input, { ...o, onText: undefined });
  const t = text.replace(/^```(?:json)?/m, '').replace(/```\s*$/m, ''), a = t.indexOf('{'), b = t.lastIndexOf('}');
  try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { throw kiErr('invalid_json'); }
};
sample.limits = async () => ({ images: { maxCount: 10, maxInputBytes: 25e6, mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'] } });

/* ---------- Gmail (nur lesen) ---------- */
const GSCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
let gTok = null;
try { const t = JSON.parse(sessionStorage.getItem('gmailTok') || 'null'); if (t && t.exp > Date.now()) gTok = t; } catch (e) {}
// Eigene Firebase-Instanz nur für Gmail: so kann man ein anderes Google-Konto wählen als beim App-Login,
// ohne dass sich die Anmeldung in der App ändert.
let gAuth = null;
const gmailAuth = () => gAuth || (gAuth = getAuth(initializeApp(cfg, 'gmail')));
async function gmailToken(force) {
  if (gTok && gTok.exp > Date.now() && !force) return gTok.tok;
  // select_account: Kontoauswahl immer zeigen. consent: Haken für Gmail jedes Mal wieder abfragen.
  const pr = new GoogleAuthProvider(); pr.addScope(GSCOPE); pr.setCustomParameters({ prompt: 'select_account consent' });
  let r;
  try { const ga = gmailAuth(); r = await signInWithPopup(ga, pr); signOut(ga).catch(() => {}); }
  catch (e) { const c = e && e.code; console.warn('gmail login', c, e && e.message); throw Object.assign(new Error(c || 'gmail'), { code: c === 'auth/popup-blocked' ? 'popup_blocked' : c === 'auth/popup-closed-by-user' || c === 'auth/cancelled-popup-request' ? 'cancelled' : c === 'auth/user-mismatch' ? 'user_mismatch' : 'gmail_login' }); }
  const cr = GoogleAuthProvider.credentialFromResult(r);
  if (!cr || !cr.accessToken) throw Object.assign(new Error('gmail'), { code: 'not_granted' });
  // Prüfen, ob der Haken für Gmail wirklich gesetzt wurde, bevor der Schlüssel gemerkt wird
  try {
    const ti = await (await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(cr.accessToken))).json();
    if (ti && typeof ti.scope === 'string' && !ti.scope.split(' ').includes(GSCOPE)) throw Object.assign(new Error('gmail'), { code: 'not_granted' });
  } catch (e) { if (e && e.code === 'not_granted') throw e; }
  gTok = { tok: cr.accessToken, exp: Date.now() + 50 * 60e3, email: (r.user && r.user.email) || '' }; sessionStorage.setItem('gmailTok', JSON.stringify(gTok));
  return gTok.tok;
}
async function gmailGet(path) {
  for (let k = 0; k < 2; k++) {
    const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, { headers: { authorization: 'Bearer ' + await gmailToken(k > 0) } });
    if (r.status === 401 && k === 0) { gTok = null; continue; }
    if (r.status === 403) {
      let why = ''; try { why = JSON.stringify(await r.json()); } catch (e) {}
      if (/SERVICE_DISABLED|accessNotConfigured|has not been used|is disabled/i.test(why)) throw Object.assign(new Error('gmail'), { code: 'gmail_api_off' });
      // Schlüssel ohne Gmail-Erlaubnis vergessen, damit beim nächsten Tippen wieder das Google-Fenster kommt
      gTok = null; sessionStorage.removeItem('gmailTok');
      throw Object.assign(new Error('gmail'), { code: 'not_granted' });
    }
    if (!r.ok) throw Object.assign(new Error('Gmail ' + r.status), { code: 'tool_error' });
    return r.json();
  }
}
const b64u = (s) => { try { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return new TextDecoder().decode(Uint8Array.from(b, (c) => c.charCodeAt(0))); } catch (e) { return ''; } };
function plainOf(p) {
  if (!p) return '';
  if (p.mimeType === 'text/plain' && p.body && p.body.data) return b64u(p.body.data);
  for (const q of p.parts || []) { const t = plainOf(q); if (t) return t; }
  if (p.mimeType === 'text/html' && p.body && p.body.data) return b64u(p.body.data).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  return '';
}
const mcpApi = {
  async callTool(server, tool, args = {}) {
    if (server !== 'Gmail') throw Object.assign(new Error('server'), { code: 'tool_error' });
    if (tool === 'search_threads') {
      const j = await gmailGet('threads?maxResults=' + Math.min(100, args.pageSize || 50) + '&q=' + encodeURIComponent(args.query || ''));
      const threads = (j.threads || []).map((t) => ({ id: t.id }));
      // Kurzansicht: Datum und Empfänger der neuesten Mail (für „Welches Postfach, letzte Vinted-Mail“)
      if (args.view === 'THREAD_VIEW_SUMMARY') {
        for (const t of threads.slice(0, 5)) {
          try {
            const d = await gmailGet('threads/' + encodeURIComponent(t.id) + '?format=metadata&metadataHeaders=To');
            const ms = (d.messages || []).slice().reverse();
            t.messages = ms.map((m) => { const to = ((m.payload && m.payload.headers) || []).find((h) => /^to$/i.test(h.name)); const adr = to && (to.value.match(/[^<\s,]+@[^>\s,]+/) || [])[0];
              return { id: m.id, date: new Date(+m.internalDate).toISOString(), toRecipients: [adr || (gTok && gTok.email) || ''] }; });
          } catch (e) {}
        }
      }
      return { payload: { threads } };
    }
    if (tool === 'get_thread') {
      const j = await gmailGet('threads/' + encodeURIComponent(args.threadId) + '?format=full');
      return { payload: { messages: (j.messages || []).map((m) => ({ id: m.id, snippet: m.snippet || '', plaintextBody: plainOf(m.payload) })) } };
    }
    throw Object.assign(new Error('tool'), { code: 'tool_error' });
  },
};

/* ---------- Account ---------- */
const accountApi = {
  me: async () => { const u = await userP; return { id: u.uid, name: u.displayName || '', email: u.email || '' }; },
  gmailConnect: async () => { await userP; await gmailToken(true); },
  gmailEmail: () => (gTok && gTok.email) || '',
  gmailDisconnect: async () => {
    const t = gTok && gTok.tok; gTok = null; sessionStorage.removeItem('gmailTok');
    if (t) { try { await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), { method: 'POST' }); } catch (e) {} }
  },
  logout: async () => { sessionStorage.removeItem('gmailTok'); await signOut(auth); location.reload(); },
};

/* ---------- Snipebot (Abgleich mit dem Bot, siehe bot/bruecke.py im Bot-Repo) ---------- */
const sniperApi = {
  async call(body) {
    const u = current || await userP;
    const r = await fetch('/api/sniper', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await u.getIdToken() }, body: JSON.stringify(body) });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (!r.ok) throw Object.assign(new Error(j.error || String(r.status)), { code: j.error || String(r.status), status: r.status });
    return j;
  },
  website: () => location.origin,
};

/* ---------- window.claude ---------- */
const userApi = { id: async () => (await userP).uid, isOwner: async () => true, canEdit: async () => true, me: async () => { const u = await userP; return { id: u.uid, name: u.displayName || '', email: u.email || '' }; } };
window.claude = {
  use: async (name) => {
    if (!configured) return null;
    if (name === 'db') { await userP; return dbApi; }
    if (name === 'user') { await userP; return userApi; }
    if (name === 'sample') return sample;
    if (name === 'downloads') return dlApi;
    if (name === 'mcp') { await userP; return mcpApi; }
    if (name === 'account') { await userP; return accountApi; }
    if (name === 'sniper') { await userP; return sniperApi; }
    return null;
  },
};
