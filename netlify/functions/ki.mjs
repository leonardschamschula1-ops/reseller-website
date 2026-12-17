// KI-Server für die Website: prüft den Login und reicht die Anfrage an Claude weiter (als Stream).
import Anthropic from '@anthropic-ai/sdk';
import { getStore } from '@netlify/blobs';

const client = new Anthropic(); // liest ANTHROPIC_API_KEY aus den Netlify-Umgebungsvariablen
const MODEL = process.env.KI_MODEL || 'claude-opus-5-5';
const LIMIT = Number(process.env.KI_LIMIT_PRO_TAG || 60);
const ALLOWED = (process.env.ALLOWED_EMAILS || '').split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
const SYSTEM = 'Du bist die KI in einer App für Second-Hand-Reseller. Antworte auf Deutsch, klar und konkret.';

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

const plain = (status) => new Response(String(status), { status });

// Zähler um 1 erhöhen, nur wenn er seit dem Lesen unverändert ist: gleichzeitige Anfragen zählen alle mit
async function countUse(store, key) {
  for (let k = 0; k < 5; k++) {
    const cur = await store.getWithMetadata(key);
    const used = cur ? Number(cur.data) || 0 : 0;
    if (used >= LIMIT) return false;
    const r = await store.set(key, String(used + 1), cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
    if (r.modified) return true;
  }
  return false; // zu viele gleichzeitige Anfragen
}

export default async (req) => {
  if (req.method !== 'POST') return plain(405);
  const u = await whoIs(req);
  if (!u) return plain(401);
  // Ohne ALLOWED_EMAILS darf niemand die KI nutzen: sonst zahlt der Betreiber für jedes Google-Konto
  if (!ALLOWED.includes(u.email)) return plain(403);

  let body;
  try { body = await req.json(); } catch (e) { return plain(400); }
  const messages = Array.isArray(body.messages) ? body.messages.slice(-30) : [];
  if (!messages.length || messages[0].role !== 'user') return plain(400);

  // Tageslimit pro Person (schützt vor hohen Kosten). Ohne Zähler keine KI.
  const day = new Date().toISOString().slice(0, 10);
  let ok;
  try { ok = await countUse(getStore({ name: 'ki-limit', consistency: 'strong' }), `${day}/${u.uid}`); } catch (e) { console.error('ki-limit', e && e.message); return plain(503); }
  if (!ok) return plain(429);

  const enc = new TextEncoder();
  const out = new ReadableStream({
    async start(ctl) {
      try {
        const stream = client.beta.messages.stream({
          model: MODEL,
          max_tokens: 16000,
          system: SYSTEM,
          output_config: { effort: 'low' },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          messages,
        });
        for await (const ev of stream) {
          if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') ctl.enqueue(enc.encode(ev.delta.text));
        }
        const fin = await stream.finalMessage();
        if (fin.stop_reason === 'refusal') ctl.enqueue(enc.encode('\u0000ERR:refused'));
      } catch (e) {
        const code = e instanceof Anthropic.RateLimitError ? 'rate_limited'
          : e instanceof Anthropic.BadRequestError ? 'image_rejected'
          : e instanceof Anthropic.AuthenticationError ? 'sampling_disabled'
          : 'server';
        console.error('ki error', e && e.status, e && e.message);
        ctl.enqueue(enc.encode('\u0000ERR:' + code));
      }
      ctl.close();
    },
  });
  return new Response(out, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
};

export const config = { path: '/api/ki' };
