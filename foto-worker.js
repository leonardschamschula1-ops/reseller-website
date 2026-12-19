/* Foto-Worker: Hintergrund freistellen (BiRefNet) und Boden gegen Beton tauschen.
   Läuft komplett im Browser. Nachrichten:
   -> {type:'init', base}            lädt Modell
   -> {type:'run', id, blob, opts}   bearbeitet ein Foto
   <- {type:'progress', loaded, total, phase}
   <- {type:'ready', backend}
   <- {type:'done', id, blob, ms}
   <- {type:'error', id, message} */
let BASE = '', sessions = null, backend = 'wasm', loading = null, DBG = {};
const NAH_SIM = 0.5;
const tex = {};
const MODELS = {
  u2net: { parts: 3, size: 44212603, key: 'u2net-q8-v1' },
  isnet: { parts: 3, size: 46360717, key: 'isnet-q8-v1' },
};
let LITE = false, TOTAL = MODELS.u2net.size + MODELS.isnet.size;
const MAXS = 2400;

function post(m, t) { self.postMessage(m, t || []); }

/* ---------- Modell laden (mit IndexedDB-Cache) ---------- */
function idb() {
  return new Promise((res) => {
    try {
      const r = indexedDB.open('reseller-foto', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('m');
      r.onsuccess = () => res(r.result);
      r.onerror = r.onblocked = () => res(null);
      setTimeout(() => res(null), 5000);
    } catch (e) { res(null); }
  });
}
function idbGet(db, k) {
  return new Promise((res) => {
    setTimeout(() => res(null), 15000);
    try { const q = db.transaction('m').objectStore('m').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }
    catch (e) { res(null); }
  });
}
function idbPut(db, k, v) {
  return new Promise((res) => {
    setTimeout(() => res(false), 20000);
    try { const t = db.transaction('m', 'readwrite'); t.objectStore('m').put(v, k); t.oncomplete = () => res(true); t.onerror = t.onabort = () => res(false); }
    catch (e) { res(false); }
  });
}
let loadedBytes = 0;
async function fetchModel(db, name) {
  const M = MODELS[name];
  if (db) {
    const c = await idbGet(db, M.key);
    if (c && c.byteLength === M.size) { loadedBytes += M.size; post({ type: 'progress', loaded: loadedBytes, total: TOTAL, phase: 'cache' }); return new Uint8Array(c); }
  }
  const buf = new Uint8Array(M.size);
  let off = 0;
  for (let i = 0; i < M.parts; i++) {
    const r = await fetch(BASE + 'modell/' + name + '-' + i + '.bin');
    if (!r.ok) throw new Error('Modell-Teil nicht ladbar (' + r.status + ')');
    const part = new Uint8Array(await r.arrayBuffer()), n = part.length;
    if (off + n > M.size) throw new Error('Modell unvollständig geladen');
    buf.set(part, off);
    off += n; loadedBytes += n;
    post({ type: 'progress', loaded: loadedBytes, total: TOTAL, phase: 'download' });
  }
  if (off !== M.size) throw new Error('Modell unvollständig geladen');
  if (db) idbPut(db, M.key, buf.buffer.slice(0));
  return buf;
}
async function init() {
  // onnxruntime-web 1.31.1 liegt komplett in ort/: kein fremder Server lädt Code in diese Seite
  const ORT = BASE + 'ort/';
  importScripts(ORT + 'ort.wasm.min.js');
  const wr = await fetch(BASE + 'ort/ort-wasm-simd-threaded.wasm');
  if (!wr.ok) throw new Error('KI-Laufzeit nicht ladbar (' + wr.status + ')');
  ort.env.wasm.wasmBinary = await wr.arrayBuffer();
  ort.env.wasm.wasmPaths = { mjs: ORT + 'ort-wasm-simd-threaded.mjs', wasm: BASE + 'ort/ort-wasm-simd-threaded.wasm' };
  ort.env.wasm.proxy = false;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
  const db = await idb();
  // Am Handy nur U2Net: ISNet (1024 px) braucht zu viel Speicher und der Browser lädt die Seite sonst neu
  const u = await fetchModel(db, 'u2net'), i = LITE ? null : await fetchModel(db, 'isnet');
  post({ type: 'progress', loaded: TOTAL, total: TOTAL, phase: 'start' });
  const o = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  sessions = { u2net: await ort.InferenceSession.create(u, o), isnet: i ? await ort.InferenceSession.create(i, o) : null };
  post({ type: 'ready', backend });
}

/* ---------- Bild-Helfer ---------- */
function blurInto(src, w, h, r, tmp, out) {
  // Box-Blur horizontal + vertikal, Radius r (gerundet)
  r = Math.max(0, Math.round(r));
  if (r === 0) { out.set(src); return out; }
  const d = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w; let s = 0;
    for (let x = -r; x <= r; x++) s += src[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s / d;
      s += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / d;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
function gauss(src, w, h, sigma) {
  // drei Box-Durchgänge ≈ Gauß
  const r = Math.max(0, Math.round(Math.sqrt(12 * sigma * sigma / 3 + 1) / 2 - 0.5));
  const a = new Float32Array(src.length), b = new Float32Array(src.length), t = new Float32Array(src.length);
  blurInto(src, w, h, r, t, a); blurInto(a, w, h, r, t, b); blurInto(b, w, h, r, t, a);
  return a;
}
function nconv(val, wt, w, h, sigma) {
  const n = val.length, vw = new Float32Array(n);
  for (let i = 0; i < n; i++) vw[i] = val[i] * wt[i];
  const A = gauss(vw, w, h, sigma), B = gauss(wt, w, h, sigma);
  for (let i = 0; i < n; i++) A[i] = B[i] > 1e-5 ? A[i] / B[i] : NaN;
  return A;
}
function resize(src, sw, sh, dw, dh) {
  // bilinear
  const out = new Float32Array(dw * dh), fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    let sy = (y + 0.5) * fy - 0.5; if (sy < 0) sy = 0; if (sy > sh - 1) sy = sh - 1;
    const y0 = sy | 0, y1 = Math.min(sh - 1, y0 + 1), wy = sy - y0;
    for (let x = 0; x < dw; x++) {
      let sx = (x + 0.5) * fx - 0.5; if (sx < 0) sx = 0; if (sx > sw - 1) sx = sw - 1;
      const x0 = sx | 0, x1 = Math.min(sw - 1, x0 + 1), wx = sx - x0;
      const a = src[y0 * sw + x0], b = src[y0 * sw + x1], c = src[y1 * sw + x0], d = src[y1 * sw + x1];
      out[y * dw + x] = (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
    }
  }
  return out;
}
function fillNaN(a, fallback) { for (let i = 0; i < a.length; i++) if (a[i] !== a[i]) a[i] = fallback; return a; }
function shift(src, w, h, dx, dy) {
  const out = new Float32Array(src.length); dx = Math.round(dx); dy = Math.round(dy);
  for (let y = 0; y < h; y++) {
    const sy = y - dy; if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) { const sx = x - dx; if (sx >= 0 && sx < w) out[y * w + x] = src[sy * w + sx]; }
  }
  return out;
}
// Zusammenhängende Flächen: kleine Inseln entfernen, kleine Löcher füllen
function cleanMask(m, w, h) {
  const n = w * h, lab = new Int32Array(n).fill(-1), sizes = [], stack = new Int32Array(n);
  const label = (fg) => {
    const ids = []; let cur = 0;
    for (let i = 0; i < n; i++) {
      if (lab[i] !== -1 || (m[i] > 0.5) !== fg) continue;
      let sp = 0, cnt = 0, border = false; stack[sp++] = i; lab[i] = cur;
      while (sp) {
        const p = stack[--sp]; cnt++;
        const x = p % w, y = (p / w) | 0;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
        const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
        for (const q of nb) if (q >= 0 && lab[q] === -1 && (m[q] > 0.5) === fg) { lab[q] = cur; stack[sp++] = q; }
      }
      ids.push({ id: cur, cnt, border }); cur++;
    }
    return ids;
  };
  const fgs = label(true);
  const keep = new Uint8Array(fgs.length);
  const big = fgs.reduce((a, c) => Math.max(a, c.cnt), 0);
  fgs.forEach((c) => { keep[c.id] = c.cnt >= big * 0.12 ? 1 : 0; });
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = lab[i] >= 0 && m[i] > 0.5 ? (keep[lab[i]] ? m[i] : 0) : m[i];
  // Weiche Ränder entfernter Inseln mit abtragen
  const removed = new Float32Array(n);
  for (let i = 0; i < n; i++) if (lab[i] >= 0 && m[i] > 0.5 && !keep[lab[i]]) removed[i] = 1;
  const rb = gauss(removed, w, h, 2);
  for (let i = 0; i < n; i++) if (rb[i] > 0.05 && out[i] <= 0.5) out[i] *= Math.max(0, 1 - rb[i] * 3);
  // kleine Löcher
  lab.fill(-1);
  const bgs = label(false);
  const hole = new Uint8Array(bgs.length);
  bgs.forEach((c) => { hole[c.id] = !c.border && c.cnt < n * 0.0003 ? 1 : 0; });
  for (let i = 0; i < n; i++) if (lab[i] >= 0 && hole[lab[i]]) out[i] = 1;
  return out;
}

async function loadTex(name) {
  if (tex[name]) return tex[name];
  const r = await fetch(BASE + 'beton/' + name + '.jpg');
  const bmp = await createImageBitmap(await r.blob());
  tex[name] = bmp; return bmp;
}

// Ersatz-Erkennung über Farben, wenn die KI den Artikel nicht findet (Artikel geht über den Bildrand)
function colorSeg(px, W, H, I, D) {
  const sc = Math.min(1, 200 / Math.max(W, H)), w = Math.max(16, Math.round(W * sc)), h = Math.max(16, Math.round(H * sc)), n = w * h;
  const ch = [0, 1, 2].map((c) => { const t = new Float32Array(W * H); for (let i = 0; i < t.length; i++) t[i] = px[i * 4 + c]; return resize(t, W, H, w, h); });
  const F = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = ch[0][i], g = ch[1][i], b = ch[2][i], y = 0.299 * r + 0.587 * g + 0.114 * b;
    F[i * 3] = y; F[i * 3 + 1] = (b - y) * 0.564 * 2.5; F[i * 3 + 2] = (r - y) * 0.713 * 2.5;
  }
  // k-means
  const K = 6, C = new Float32Array(K * 3), lab = new Uint8Array(n);
  const ord = Array.from({ length: n }, (_, i) => i).sort((p, q) => F[p * 3] - F[q * 3]);
  for (let k = 0; k < K; k++) { const i = ord[Math.floor((k + 0.5) / K * n)]; C[k * 3] = F[i * 3]; C[k * 3 + 1] = F[i * 3 + 1]; C[k * 3 + 2] = F[i * 3 + 2]; }
  for (let it = 0; it < 12; it++) {
    const S = new Float64Array(K * 3), cnt = new Uint32Array(K);
    for (let i = 0; i < n; i++) {
      let best = 0, bd = Infinity;
      for (let k = 0; k < K; k++) { const d0 = F[i * 3] - C[k * 3], d1 = F[i * 3 + 1] - C[k * 3 + 1], d2 = F[i * 3 + 2] - C[k * 3 + 2], d = d0 * d0 + d1 * d1 + d2 * d2; if (d < bd) { bd = d; best = k; } }
      lab[i] = best; cnt[best]++; S[best * 3] += F[i * 3]; S[best * 3 + 1] += F[i * 3 + 1]; S[best * 3 + 2] += F[i * 3 + 2];
    }
    for (let k = 0; k < K; k++) if (cnt[k]) { C[k * 3] = S[k * 3] / cnt[k]; C[k * 3 + 1] = S[k * 3 + 1] / cnt[k]; C[k * 3 + 2] = S[k * 3 + 2] / cnt[k]; }
  }
  // Anteil jeder Farbe in der Mitte und am Rand
  const pc = new Float32Array(K), pb = new Float32Array(K); let nc = 0, nb = 0;
  const cen = new Uint8Array(n), bw = Math.max(2, Math.round(Math.min(w, h) * 0.06));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, ex = (x / w - 0.5) / 0.22, ey = (y / h - 0.55) / 0.22;
    if (ex * ex + ey * ey < 1) { cen[i] = 1; pc[lab[i]]++; nc++; }
    // Hintergrund-Probe: oberer Rand und seitliche Ränder in der oberen Hälfte (Artikel ragt meist unten aus dem Bild)
    if (y < bw || ((x < bw || x >= w - bw) && y < h * 0.5)) { pb[lab[i]]++; nb++; }
  }
  const item = new Uint8Array(K); let any = false;
  for (let k = 0; k < K; k++) { pc[k] /= nc; pb[k] /= nb; if (pc[k] >= 0.05 && pc[k] > pb[k] * 2.5 + 0.02) { item[k] = 1; any = true; } }
  if (!any) return null;
  const m = new Uint8Array(n); for (let i = 0; i < n; i++) m[i] = item[lab[i]];
  // Zusammenhängende Fläche, die die Mitte am meisten abdeckt
  const comp = new Int32Array(n).fill(-1), st = []; let best = -1, bestC = 0, cid = 0;
  for (let i0 = 0; i0 < n; i0++) {
    if (!m[i0] || comp[i0] >= 0) continue;
    let cc = 0; st.push(i0); comp[i0] = cid;
    while (st.length) { const q = st.pop(); if (cen[q]) cc++; const x = q % w, y = (q / w) | 0;
      for (const v of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) if (v >= 0 && m[v] && comp[v] < 0) { comp[v] = cid; st.push(v); } }
    if (cc > bestC) { bestC = cc; best = cid; } cid++;
  }
  if (best < 0) return null;
  const sel = new Uint8Array(n); for (let i = 0; i < n; i++) sel[i] = comp[i] === best ? 1 : 0;
  // Löcher füllen (alles, was nicht mit dem Rand verbunden ist)
  const out = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (!sel[i] && (x === 0 || y === 0 || x === w - 1 || y === h - 1) && !out[i]) { out[i] = 1; st.push(i);
    while (st.length) { const q = st.pop(), qx = q % w, qy = (q / w) | 0;
      for (const v of [qx > 0 ? q - 1 : -1, qx < w - 1 ? q + 1 : -1, qy > 0 ? q - w : -1, qy < h - 1 ? q + w : -1]) if (v >= 0 && !sel[v] && !out[v]) { out[v] = 1; st.push(v); } } } }
  let fg = 0; const ms = new Float32Array(n); for (let i = 0; i < n; i++) { ms[i] = out[i] ? 0 : 1; fg += ms[i]; }
  if (fg < n * 0.1 || fg > n * 0.95) return null;
  // Auf volle Größe und Kanten am Bild ausrichten (Guided Filter)
  const N = W * H, p = resize(gauss(ms, w, h, 0.7), w, h, W, H), r = Math.max(2, Math.round(D * 0.006));
  const box = (x) => { const t = new Float32Array(N), o = new Float32Array(N); return blurInto(x, W, H, r, t, o); };
  const II = new Float32Array(N), Ip = new Float32Array(N);
  for (let i = 0; i < N; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * p[i]; }
  const mI = box(I), mp = box(p), mII = box(II), mIp = box(Ip), ga = new Float32Array(N), gb = new Float32Array(N);
  for (let i = 0; i < N; i++) { const v = mII[i] - mI[i] * mI[i], c = mIp[i] - mI[i] * mp[i], k = c / (v + 2e-3); ga[i] = k; gb[i] = mp[i] - k * mI[i]; }
  const ma = box(ga), mb = box(gb), res = new Float32Array(N);
  for (let i = 0; i < N; i++) { let v = ma[i] * I[i] + mb[i]; v = (v - 0.3) / 0.4; res[i] = v < 0 ? 0 : v > 1 ? 1 : v; }
  return res;
}

// Farb-Wachstum: Was dieselbe Farbe hat wie der sicher erkannte Artikel und daran hängt, gehört dazu
// (z. B. weiße Hose auf hellem Boden, Detailfotos, bei denen die KI nur einen Teil erkennt)
// Pinselstriche (Bildkoordinaten 0..1, Radius relativ zur Bildbreite) in eine Maske w×h malen
// Bodenreste im Artikel: Flächen in Bodenfarbe, die an den Boden grenzen (z. B. Parkett-Keil zwischen den Hosenbeinen)
function floorSweep(px, W, H, a) {
  const s = Math.min(1, 320 / Math.max(W, H)), w = Math.max(16, Math.round(W * s)), h = Math.max(16, Math.round(H * s)), n = w * h;
  const ch = [0, 1, 2].map((c) => { const t = new Float32Array(W * H); for (let i = 0; i < t.length; i++) t[i] = px[i * 4 + c]; return resize(t, W, H, w, h); });
  const F = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const r = ch[0][i], g = ch[1][i], b = ch[2][i], y = 0.299 * r + 0.587 * g + 0.114 * b; F[i * 3] = y; F[i * 3 + 1] = (b - y) * 0.564 * 2.5; F[i * 3 + 2] = (r - y) * 0.713 * 2.5; }
  const am = resize(a, W, H, w, h), bin = new Float32Array(n); let nm = 0;
  for (let i = 0; i < n; i++) if (am[i] > 0.5) { bin[i] = 1; nm++; }
  if (nm < n * 0.03 || nm > n * 0.9) return null;
  const near = gauss(bin, w, h, Math.sqrt(n) * 0.04), inner = gauss(bin, w, h, Math.sqrt(n) * 0.015);
  const bgS = [], itS = [];
  for (let i = 0; i < n; i++) { if (am[i] < 0.05 && near[i] > 0.02) bgS.push(i); else if (am[i] > 0.95 && inner[i] > 0.97) itS.push(i); }
  if (bgS.length < 60 || itS.length < 60) return null;
  const km = (S, K) => {
    const st = S.slice().sort((p, q) => F[p * 3] - F[q * 3]), C = new Float32Array(K * 3);
    for (let k = 0; k < K; k++) { const i = st[Math.floor((k + 0.5) / K * st.length)]; C[k * 3] = F[i * 3]; C[k * 3 + 1] = F[i * 3 + 1]; C[k * 3 + 2] = F[i * 3 + 2]; }
    for (let it = 0; it < 10; it++) { const A = new Float64Array(K * 3), c = new Uint32Array(K);
      for (const i of S) { let b = 0, bd = Infinity; for (let k = 0; k < K; k++) { const d = (F[i * 3] - C[k * 3]) ** 2 + (F[i * 3 + 1] - C[k * 3 + 1]) ** 2 + (F[i * 3 + 2] - C[k * 3 + 2]) ** 2; if (d < bd) { bd = d; b = k; } } c[b]++; A[b * 3] += F[i * 3]; A[b * 3 + 1] += F[i * 3 + 1]; A[b * 3 + 2] += F[i * 3 + 2]; }
      for (let k = 0; k < K; k++) if (c[k] > S.length * 0.02) { C[k * 3] = A[k * 3] / c[k]; C[k * 3 + 1] = A[k * 3 + 1] / c[k]; C[k * 3 + 2] = A[k * 3 + 2] / c[k]; } else C[k * 3] = 1e6; }
    return C;
  };
  const md = (C, i) => { let bd = Infinity; for (let k = 0; k < C.length / 3; k++) { const d = (F[i * 3] - C[k * 3]) ** 2 + (F[i * 3 + 1] - C[k * 3 + 1]) ** 2 + (F[i * 3 + 2] - C[k * 3 + 2]) ** 2; if (d < bd) bd = d; } return Math.sqrt(bd); };
  const CB = km(bgS, 8);
  // Artikelfarben ohne Bodenfarbe; sieht der Artikel selbst wie der Boden aus, lieber nichts anfassen
  const itF = itS.filter((i) => md(CB, i) > 16);
  if (itF.length < itS.length * 0.6 || itF.length < 60) return null;
  const CI = km(itF, 6);
  const cand = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (am[i] > 0.3) { const dF = md(CB, i), dI = md(CI, i); if (dF < 36 && dF < dI * 0.62) cand[i] = 1; }
  const seen = new Uint8Array(n), rem = new Float32Array(n); let nr = 0;
  for (let i0 = 0; i0 < n; i0++) {
    if (!cand[i0] || seen[i0]) continue;
    const comp = [i0]; seen[i0] = 1; let touch = 0, itT = 0;
    for (let k = 0; k < comp.length; k++) { const q = comp[k], x = q % w, y = (q / w) | 0;
      for (const v of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) { if (v < 0) continue; if (am[v] <= 0.3) touch++; else if (cand[v]) { if (!seen[v]) { seen[v] = 1; comp.push(v); } } else itT++; } }
    // Lederpatch/Etikett in Bodenfarbe ist fast ganz vom Artikel umschlossen, ein Bodenkeil grenzt deutlich an den Boden
    
    if (touch > (touch + itT) * 0.3 && comp.length >= 8 && comp.length < nm * 0.12) { for (const q of comp) rem[q] = 1; nr += comp.length; }
  }
  if (!nr) return null;
  return resize(gauss(rem, w, h, 0.8), w, h, W, H);
}

function rasterStrokes(strokes, w, h, grow) {
  const M = new Uint8Array(w * h);
  for (const s of strokes) {
    const R = Math.max(1, s.r * grow * w), pts = (s.pts || []).map(([x, y]) => [x * (w - 1), y * (h - 1)]);
    const seg = pts.length > 1 ? pts.slice(1).map((q, k) => [pts[k], q]) : pts.map((q) => [q, q]);
    for (const [[ax, ay], [bx, by]] of seg) {
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - R)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + R));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - R)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + R));
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        let t = L ? ((x - ax) * dx + (y - ay) * dy) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = x - ax - t * dx, ey = y - ay - t * dy; if (ex * ex + ey * ey <= R * R) M[y * w + x] = 1;
      }
    }
  }
  return M;
}
function growSeg(px, W, H, I, D, a, seeds, paint) {
  const addS = (paint || []).filter((s) => s.m === 'add' && s.pts && s.pts.length);
  if (addS.length) { seeds = [...(seeds || [])]; for (const s of addS) { const st = Math.max(1, Math.floor(s.pts.length / 6)); for (let k = 0; k < s.pts.length; k += st) seeds.push({ x: s.pts[k][0], y: s.pts[k][1], lim: true }); } seeds = seeds.slice(-80); }
  const sc = Math.min(1, 220 / Math.max(W, H)), w = Math.max(16, Math.round(W * sc)), h = Math.max(16, Math.round(H * sc)), n = w * h;
  const ch = [0, 1, 2].map((c) => { const t = new Float32Array(W * H); for (let i = 0; i < t.length; i++) t[i] = px[i * 4 + c]; return resize(t, W, H, w, h); });
  const F = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const r = ch[0][i], g = ch[1][i], b = ch[2][i], y = 0.299 * r + 0.587 * g + 0.114 * b; F[i * 3] = y; F[i * 3 + 1] = (b - y) * 0.564 * 2.5; F[i * 3 + 2] = (r - y) * 0.713 * 2.5; }
  const K = 8, C = new Float32Array(K * 3), lab = new Uint8Array(n);
  const ord = Array.from({ length: n }, (_, i) => i).sort((p, q) => F[p * 3] - F[q * 3]);
  for (let k = 0; k < K; k++) { const i = ord[Math.floor((k + 0.5) / K * n)]; C[k * 3] = F[i * 3]; C[k * 3 + 1] = F[i * 3 + 1]; C[k * 3 + 2] = F[i * 3 + 2]; }
  for (let it = 0; it < 12; it++) {
    const S = new Float64Array(K * 3), cnt = new Uint32Array(K);
    for (let i = 0; i < n; i++) { let best = 0, bd = Infinity; for (let k = 0; k < K; k++) { const d0 = F[i * 3] - C[k * 3], d1 = F[i * 3 + 1] - C[k * 3 + 1], d2 = F[i * 3 + 2] - C[k * 3 + 2], d = d0 * d0 + d1 * d1 + d2 * d2; if (d < bd) { bd = d; best = k; } } lab[i] = best; cnt[best]++; S[best * 3] += F[i * 3]; S[best * 3 + 1] += F[i * 3 + 1]; S[best * 3 + 2] += F[i * 3 + 2]; }
    for (let k = 0; k < K; k++) if (cnt[k]) { C[k * 3] = S[k * 3] / cnt[k]; C[k * 3 + 1] = S[k * 3 + 1] / cnt[k]; C[k * 3 + 2] = S[k * 3 + 2] / cnt[k]; }
  }
  const as = resize(a, W, H, w, h), near = gauss(as, w, h, Math.sqrt(n) * 0.03);
  const fc = new Float32Array(K), bc = new Float32Array(K);
  for (let i = 0; i < n; i++) { if (as[i] > 0.85) fc[lab[i]]++; else if (as[i] < 0.05 && near[i] < 0.05) bc[lab[i]]++; }
  let nfg = 0; for (let i = 0; i < n; i++) if (as[i] > 0.5) nfg++;
  if (nfg < n * 0.02 && !(seeds && seeds.length)) return null;
  // Ist der Artikel komplett im Bild, darf das Wachstum den Bildrand nicht erreichen (sonst läuft es in den Boden)
  let aiBorder = false;
  for (let x = 0; x < w && !aiBorder; x++) if (as[x] > 0.5 || as[(h - 1) * w + x] > 0.5) aiBorder = true;
  for (let y = 0; y < h && !aiBorder; y++) if (as[y * w] > 0.5 || as[y * w + w - 1] > 0.5) aiBorder = true;
  const item = new Uint8Array(K);
  const tot = new Float32Array(K); for (let i = 0; i < n; i++) tot[lab[i]]++;
  // Artikelfarbe: ein guter Teil dieser Farbe ist sicher Artikel (Bodenfarben liegen fast nie im Artikel)
  let bcs = 0; for (let k = 0; k < K; k++) bcs += bc[k];
  // Ganzer Artikel im Bild: typische Bodenfarben (z. B. Parkett) nie als Artikel zählen
  for (let k = 0; k < K; k++) item[k] = fc[k] > 15 && fc[k] / tot[k] > 0.25 && bc[k] / tot[k] < 0.6 && (aiBorder || bc[k] < bcs * 0.12) ? 1 : 0;
  // Farben, die klar näher am Artikel als am Boden liegen (z. B. dunklere Jeans-Töne), auch dazunehmen
  if (aiBorder) {
    const dist = (a, b) => Math.hypot(C[a * 3] - C[b * 3], C[a * 3 + 1] - C[b * 3 + 1], C[a * 3 + 2] - C[b * 3 + 2]);
    const floorK = []; for (let k = 0; k < K; k++) if (!item[k] && bc[k] / tot[k] > 0.6 && bc[k] > bcs * 0.1) floorK.push(k);
    const add = [];
    for (let k = 0; k < K; k++) {
      if (item[k] || fc[k] < tot[k] * 0.1 || !floorK.length) continue;
      let di = Infinity, df = Infinity;
      for (let j = 0; j < K; j++) if (item[j]) di = Math.min(di, dist(k, j));
      for (const j of floorK) df = Math.min(df, dist(k, j));
      if (di < 60 && di < df * 0.6) add.push(k);
    }
    for (const k of add) item[k] = 1;
  }
  // Kante zwischen zwei Nachbarpunkten: nicht über deutliche Farbsprünge wachsen
  const edgeOk = (q, v) => { const d0 = F[q * 3] - F[v * 3], d1 = F[q * 3 + 1] - F[v * 3 + 1], d2 = F[q * 3 + 2] - F[v * 3 + 2]; return d0 * d0 + d1 * d1 + d2 * d2 < 40 * 40; };
  // vom sicheren Artikel aus durch Artikelfarben wachsen
  const m = new Uint8Array(n), st = [];
  for (let i = 0; i < n; i++) if (as[i] > 0.5) { m[i] = 1; st.push(i); }
  while (st.length) { const q = st.pop(), x = q % w, y = (q / w) | 0;
    for (const v of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) if (v >= 0 && !m[v] && item[lab[v]] && edgeOk(q, v) && (aiBorder || near[v] > 0.12)) { m[v] = 1; st.push(v); } }
  if (!aiBorder) {
    const seen = new Uint8Array(n);
    for (let i0 = 0; i0 < n; i0++) {
      if (!m[i0] || as[i0] > 0.5 || seen[i0]) continue;
      const comp = [i0]; seen[i0] = 1; let border = false;
      for (let k = 0; k < comp.length; k++) { const q = comp[k], x = q % w, y = (q / w) | 0; if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
        for (const v of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) if (v >= 0 && m[v] && as[v] <= 0.5 && !seen[v]) { seen[v] = 1; comp.push(v); } }
      if (border) for (const q of comp) m[q] = 0;
    }
  }
  // Vom Nutzer ausgemalte Stellen gehören sicher zum Artikel
  const lim = addS.length ? rasterStrokes(addS, w, h, 2.5) : null;
  if (addS.length) { const pm = rasterStrokes(addS, w, h, 1); for (let i = 0; i < n; i++) if (pm[i]) m[i] = 1; }
  // Vom Nutzer angetippte Stellen: ähnliche Farbe rund um den Punkt gehört zum Artikel
  if (seeds && seeds.length) for (const sd of seeds) {
    const sx = Math.max(0, Math.min(w - 1, Math.round(sd.x * (w - 1)))), sy = Math.max(0, Math.min(h - 1, Math.round(sd.y * (h - 1)))), s0 = sy * w + sx;
    const comp = [s0]; m[s0] = 1; const seen = new Uint8Array(n); seen[s0] = 1;
    for (let k = 0; k < comp.length; k++) { const q = comp[k], x = q % w, y = (q / w) | 0;
      for (const v of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) {
        if (v < 0 || seen[v]) continue; seen[v] = 1; if (sd.lim && !lim[v]) continue;
        const d0 = F[v * 3] - F[s0 * 3], d1 = F[v * 3 + 1] - F[s0 * 3 + 1], d2 = F[v * 3 + 2] - F[s0 * 3 + 2];
        if (d0 * d0 + d1 * d1 + d2 * d2 < 34 * 34 && edgeOk(q, v)) { m[v] = 1; comp.push(v); } } }
  }
  // kleine Löcher schließen (Nähte, Schatten in Falten)
  const out = new Uint8Array(n);
  const flood = (i0) => { const comp = [i0]; out[i0] = 2; let border = false; for (let k = 0; k < comp.length; k++) { const q = comp[k], x = q % w, y = (q / w) | 0; if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
    for (const v of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) if (v >= 0 && !m[v] && !out[v]) { out[v] = 2; comp.push(v); } } return { comp, border }; };
  for (let i = 0; i < n; i++) if (!m[i] && !out[i]) { const r = flood(i); if (!r.border && r.comp.length < n * (seeds && seeds.length ? 0.03 : 0.004)) for (const q of r.comp) m[q] = 1; }
  let added = 0; const ms = new Float32Array(n); for (let i = 0; i < n; i++) { ms[i] = m[i]; if (m[i] && as[i] <= 0.5) added++; }
  const hasSeeds = !!(seeds && seeds.length);
  if (added < n * 0.003 && !hasSeeds) return null;
  if (added > nfg * 3 && !hasSeeds) return null;   // wächst in den Boden: lieber lassen
  const N = W * H, p = resize(gauss(ms, w, h, 0.7), w, h, W, H), r = Math.max(2, Math.round(D * 0.006));
  const box = (x) => { const t = new Float32Array(N), o = new Float32Array(N); return blurInto(x, W, H, r, t, o); };
  const II = new Float32Array(N), Ip = new Float32Array(N);
  for (let i = 0; i < N; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * p[i]; }
  const mI = box(I), mp = box(p), mII = box(II), mIp = box(Ip), ga = new Float32Array(N), gb = new Float32Array(N);
  for (let i = 0; i < N; i++) { const v = mII[i] - mI[i] * mI[i], c = mIp[i] - mI[i] * mp[i], k = c / (v + 2e-3); ga[i] = k; gb[i] = mp[i] - k * mI[i]; }
  const ma = box(ga), mb = box(gb), res = new Float32Array(N);
  for (let i = 0; i < N; i++) { let v = ma[i] * I[i] + mb[i]; v = (v - 0.3) / 0.4; res[i] = v < 0 ? 0 : v > 1 ? 1 : v; }
  return res;
}

/* ---------- Aus der PC-Bildbearbeitung übernommen ---------- */
// Kamerawinkel aus den Fugen von Fliesen/Parkett: Fluchtpunkt der nach hinten laufenden Linien
// auf dem Boden (RANSAC über Kantenpunkte). Neigung in Radiant, 0 = senkrecht von oben / nicht erkennbar.
function floorTilt(I, a, W, H) {
  // wie die PC-Version: gerade Kantenstücke (Fugen) auf dem Boden suchen, dann ihren Fluchtpunkt
  const s = Math.min(1, 600 / Math.max(W, H)), w = Math.max(16, Math.round(W * s)), h = Math.max(16, Math.round(H * s)), n = w * h;
  const g = resize(s < 1 ? gauss(I, W, H, 0.5 / s) : I, W, H, w, h), near = gauss(resize(a, W, H, w, h), w, h, Math.sqrt(n) * 0.012);
  const m = new Float32Array(n), an = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x; if (near[i] > 0.01) continue;   // nur Boden, mit Abstand zum Artikel
    const gx = g[i + 1] - g[i - 1] + 0.5 * (g[i - w + 1] - g[i - w - 1] + g[i + w + 1] - g[i + w - 1]);
    const gy = g[i + w] - g[i - w] + 0.5 * (g[i + w - 1] - g[i - w - 1] + g[i + w + 1] - g[i - w + 1]);
    m[i] = Math.hypot(gx, gy); an[i] = ((Math.atan2(gy, gx) + Math.PI / 2) % Math.PI + Math.PI) % Math.PI;
  }
  // Pixel mit gleicher Kantenrichtung zu Stücken verbinden (12 Richtungen, zweimal versetzt)
  const segs = [], bin = new Int8Array(n), seen = new Uint8Array(n), stack = new Int32Array(n), minL = Math.max(w, h) / 25;
  for (const off of [0, 0.5]) {
    for (let i = 0; i < n; i++) bin[i] = m[i] >= 0.04 ? Math.floor(an[i] / Math.PI * 12 + off) % 12 : -1;
    seen.fill(0);
    for (let i0 = 0; i0 < n; i0++) {
      if (bin[i0] < 0 || seen[i0]) continue;
      const k = bin[i0]; let top = 0, cnt = 0; stack[top++] = i0; seen[i0] = 1; const px = [];
      while (top) {
        const i = stack[--top], x = i % w, y = (i - x) / w; px.push(i); cnt++;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const j = Y * w + X; if (!seen[j] && bin[j] === k) { seen[j] = 1; stack[top++] = j; }
        }
      }
      if (cnt < 8) continue;
      let mx = 0, my = 0; for (const i of px) { mx += i % w; my += (i / w) | 0; } mx /= cnt; my /= cnt;
      let sxx = 0, syy = 0, sxy = 0; for (const i of px) { const X = i % w - mx, Y = ((i / w) | 0) - my; sxx += X * X; syy += Y * Y; sxy += X * Y; }
      sxx /= cnt - 1; syy /= cnt - 1; sxy /= cnt - 1;
      const tr = (sxx + syy) / 2, dq = Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy), l1 = tr + dq, l2 = tr - dq;
      let dx = sxy, dy = l1 - sxx; if (Math.abs(dx) + Math.abs(dy) < 1e-9) { dx = sxx >= syy ? 1 : 0; dy = 1 - dx; }
      const dl = Math.hypot(dx, dy); dx /= dl; dy /= dl;
      let lo = Infinity, hi = -Infinity; for (const i of px) { const p = (i % w - mx) * dx + (((i / w) | 0) - my) * dy; if (p < lo) lo = p; if (p > hi) hi = p; }
      const L = hi - lo; if (L < minL || l2 > (L / 8) ** 2) continue;
      const ang = ((Math.atan2(dy, dx) * 180 / Math.PI) % 180 + 180) % 180;
      if (ang > 30 && ang < 150) segs.push([mx, my, dx, dy, L]);   // nach hinten laufend; flachere Linien (z. B. Kabel) nicht
    }
  }
  if (segs.length < 2) return 0;
  let total = 0; for (const p of segs) total += p[4];
  let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tol = Math.sin(1.5 * Math.PI / 180);
  let best = null, bestS = 0;
  for (let it = 0; it < 300; it++) {
    const A = segs[Math.floor(rnd() * segs.length)], B = segs[Math.floor(rnd() * segs.length)];
    const d = A[2] * B[3] - A[3] * B[2]; if (Math.abs(d) < 1e-3) continue;
    const t = ((B[0] - A[0]) * B[3] - (B[1] - A[1]) * B[2]) / d, vx = A[0] + t * A[2], vy = A[1] + t * A[3];
    if (vy > 0) continue;   // Fluchtpunkt muss über dem Bild liegen
    let sc = 0;
    for (const p of segs) { const ex = vx - p[0], ey = vy - p[1]; if (Math.abs(p[2] * ey - p[3] * ex) / Math.hypot(ex, ey) < tol) sc += p[4]; }
    if (sc > bestS) { bestS = sc; best = [vx, vy]; }
  }
  if (!best || bestS < 0.25 * total) return 0;
  const tilt = Math.atan(0.7515 * Math.max(w, h) / (h / 2 - best[1]));
  return tilt > 0.05 && tilt < 1.1 ? tilt : 0;   // 3°..63°, sonst lieber flach
}
// Beton in Perspektive: wie das flache "cover"-Bild, aber nach hinten kleiner (gleicher Maßstab am unteren Rand)
function perspectiveFloor(T, W, H, zoom, tilt) {
  const tc = new OffscreenCanvas(T.width, T.height), tcx = tc.getContext('2d', { willReadFrequently: true });
  tcx.drawImage(T, 0, 0); const td = tcx.getImageData(0, 0, T.width, T.height).data, tw = T.width, th = T.height;
  const cover = Math.max(W / tw, H / th) * zoom, f = 0.7515 * Math.max(W, H), cx = W / 2, cy = H / 2;
  const c = Math.cos(tilt), s = Math.sin(tilt), by = H - 1 - cy, k = by * s + f * c, vb = (by * c - f * s) / k * k;
  const mir = (v, n) => { v = Math.abs(v) % (2 * n - 2); return v >= n - 1 ? 2 * n - 2 - v : v; };
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const Y = y - cy, rz = Math.max(Y * s + f * c, 1e-3), ty = mir(th / 2 + ((Y * c - f * s) / rz * k - vb + by) / cover, th);
    const y0 = ty | 0, y1 = Math.min(th - 1, y0 + 1), wy = ty - y0;
    for (let x = 0; x < W; x++) {
      const tx = mir(tw / 2 + (x - cx) / rz * k / cover, tw), x0 = tx | 0, x1 = Math.min(tw - 1, x0 + 1), wx = tx - x0, p = (y * W + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const A = td[(y0 * tw + x0) * 4 + ch], B = td[(y0 * tw + x1) * 4 + ch], C = td[(y1 * tw + x0) * 4 + ch], D = td[(y1 * tw + x1) * 4 + ch];
        out[p + ch] = (A * (1 - wx) + B * wx) * (1 - wy) + (C * (1 - wx) + D * wx) * wy;
      }
    }
  }
  return out;
}
// Nahaufnahme: nur gerade auf 3:4 zuschneiden und leicht aufhellen, Hintergrund bleibt
async function closeupResult(px, W, H, t0) {
  let cw = W, ch = H, ox = 0, oy = 0;
  if (W / H > 3 / 4) { cw = Math.round(H * 3 / 4); ox = (W - cw) >> 1; } else { ch = Math.round(W * 4 / 3); oy = (H - ch) >> 1; }
  const lut = new Uint8ClampedArray(256); for (let v = 0; v < 256; v++) lut[v] = Math.pow(v / 255, 0.95) * 255;
  const c = new OffscreenCanvas(cw, ch), x = c.getContext('2d'), o = x.createImageData(cw, ch), d = o.data;
  for (let y = 0; y < ch; y++) for (let k = 0; k < cw; k++) { const p = ((y + oy) * W + k + ox) * 4, q = (y * cw + k) * 4; d[q] = lut[px[p]]; d[q + 1] = lut[px[p + 1]]; d[q + 2] = lut[px[p + 2]]; d[q + 3] = 255; }
  x.putImageData(o, 0, 0);
  return { blob: await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), ms: Math.round(performance.now() - t0), kept: true };
}
// Kleine Löcher im Umriss (vom Boden umschlossen, winzig): zum Artikel zählen und mit Stofffarbe füllen statt mit altem Boden
function holeFill(px, a, W, H) {
  const s = Math.min(1, 480 / Math.max(W, H)), w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s)), n = w * h;
  const am = resize(a, W, H, w, h), lab = new Uint8Array(n), hole = new Float32Array(n); let fg = 0, nh = 0;
  for (let i = 0; i < n; i++) if (am[i] > 0.5) fg++;
  const maxHole = 0.004 * fg;
  for (let i0 = 0; i0 < n; i0++) {
    if (am[i0] > 0.5 || lab[i0]) continue;
    const comp = [i0]; lab[i0] = 1; let border = false;
    for (let k = 0; k < comp.length; k++) { const q = comp[k], x = q % w, y = (q / w) | 0; if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      for (const v of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) if (v >= 0 && !lab[v] && am[v] <= 0.5) { lab[v] = 1; comp.push(v); } }
    if (!border && comp.length <= maxHole) { for (const q of comp) hole[q] = 1; nh += comp.length; }
  }
  if (!nh) return;
  const wt = new Float32Array(n); for (let i = 0; i < n; i++) wt[i] = am[i] > 0.9 && !hole[i] ? 1 : 0;
  const col = [0, 1, 2].map((c) => { const t = new Float32Array(W * H); for (let i = 0; i < t.length; i++) t[i] = px[i * 4 + c]; return resize(fillNaN(nconv(resize(t, W, H, w, h), wt, w, h, Math.sqrt(n) * 0.01), 128), w, h, W, H); });
  const HF = resize(gauss(hole, w, h, 0.7), w, h, W, H);
  for (let i = 0; i < W * H; i++) if (HF[i] > 0.05) {
    const t = Math.min(1, HF[i] * 1.5);
    for (let c = 0; c < 3; c++) px[i * 4 + c] = px[i * 4 + c] * (1 - t) + col[c][i] * t;
    if (HF[i] > 0.3) a[i] = Math.max(a[i], Math.min(1, HF[i] * 2));
  }
}

/* ---------- Hauptablauf ---------- */
async function run(blob, opts) {
  const t0 = performance.now();
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const sc = Math.min(1, (opts.maxs || MAXS) / Math.max(bmp.width, bmp.height));
  const W = Math.round(bmp.width * sc), H = Math.round(bmp.height * sc), N = W * H, D = Math.sqrt(N);
  const cv = new OffscreenCanvas(W, H), cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0, W, H);
  const img = cx.getImageData(0, 0, W, H), px = img.data;

  // 1) Maske: U2Net (was gehört dazu, auch die Hose) + ISNet (feine Kanten), mit Guided Filter verfeinert
  const grab = (res) => { const c = new OffscreenCanvas(res, res), x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, res, res); return x.getImageData(0, 0, res, res).data; };
  const infer = async (sess, res, mean, std) => {
    const d = grab(res), P = res * res, inp = new Float32Array(3 * P);
    for (let i = 0; i < P; i++) for (let c = 0; c < 3; c++) inp[c * P + i] = (d[i * 4 + c] / 255 - mean[c]) / std[c];
    const f = {}; f[sess.inputNames[0]] = new ort.Tensor('float32', inp, [1, 3, res, res]);
    const r = await sess.run(f), o = r[sess.outputNames[0]].data;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < P; i++) { if (o[i] < lo) lo = o[i]; if (o[i] > hi) hi = o[i]; }
    const m = new Float32Array(P), k = 1 / (hi - lo + 1e-8);
    for (let i = 0; i < P; i++) m[i] = (o[i] - lo) * k;
    return m;
  };
  let cu = await infer(sessions.u2net, 320, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
  cu = cleanMask(cu, 320, 320);
  const ci = sessions.isnet ? await infer(sessions.isnet, 1024, [0.5, 0.5, 0.5], [1, 1, 1]) : null;
  bmp.close();
  const CU = resize(cu, 320, 320, W, H), CI = ci ? resize(ci, 1024, 1024, W, H) : CU;
  const I = new Float32Array(N);
  for (let i = 0; i < N; i++) I[i] = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 765;
  const gr = Math.max(2, Math.round(D * 0.008));
  const box = (x, r) => { const t = new Float32Array(N), o = new Float32Array(N); return blurInto(x, W, H, r, t, o); };
  const II = new Float32Array(N), Ip = new Float32Array(N);
  for (let i = 0; i < N; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * CU[i]; }
  const mI = box(I, gr), mp = box(CU, gr), mII = box(II, gr), mIp = box(Ip, gr);
  const ga = new Float32Array(N), gb = new Float32Array(N);
  for (let i = 0; i < N; i++) { const v = mII[i] - mI[i] * mI[i], c = mIp[i] - mI[i] * mp[i], k = c / (v + 1e-3); ga[i] = k; gb[i] = mp[i] - k * mI[i]; }
  const ma = box(ga, gr), mb = box(gb, gr);
  const bin = new Float32Array(N); for (let i = 0; i < N; i++) bin[i] = CU[i] > 0.5 ? 1 : 0;
  const zone = box(bin, Math.round(D * 0.01)), core = box(bin, Math.round(D * 0.012));
  // Bodenfarbe aus der Umgebung schätzen: Stellen, die wie Boden aussehen und laut ISNet Hintergrund sind, fliegen raus
  const fw = Math.min(1, 300 / Math.max(W, H)), fw2 = Math.max(8, Math.round(W * fw)), fh2 = Math.max(8, Math.round(H * fw)), fd = Math.sqrt(fw2 * fh2);
  const cuS = resize(CU, W, H, fw2, fh2), wS = new Float32Array(fw2 * fh2);
  for (let i = 0; i < wS.length; i++) { const g = 1 - cuS[i]; wS[i] = g * g * g * g; }
  const FL = [0, 1, 2].map((c) => { const ch = new Float32Array(N); for (let i = 0; i < N; i++) ch[i] = px[i * 4 + c]; return resize(fillNaN(nconv(resize(ch, W, H, fw2, fh2), wS, fw2, fh2, fd * 0.04), 128), fw2, fh2, W, H); });
  const a = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let g = ma[i] * I[i] + mb[i]; g = g < 0 ? 0 : g > 1 ? 1 : g;
    const r0 = px[i * 4], g0 = px[i * 4 + 1], b0 = px[i * 4 + 2], s0 = r0 + g0 + b0 + 1, sF = FL[0][i] + FL[1][i] + FL[2][i] + 1;
    const dr = r0 - FL[0][i], dg = g0 - FL[1][i], db = b0 - FL[2][i];
    const dc = Math.abs(r0 / s0 - FL[0][i] / sF) + Math.abs(g0 / s0 - FL[1][i] / sF);
    const flc = s0 > 90 && s0 < sF * 1.25 ? Math.exp(-(dc / 0.035) * (dc / 0.035)) : 0;
    const fl = Math.max(Math.exp(-(dr * dr + dg * dg + db * db) / (2 * 24 * 24)), flc) * (1 - CI[i]);
    let v = core[i] > 0.999 ? Math.max(CI[i], 1 - fl * 1.1) : Math.max(g * (1 - fl * 0.9), zone[i] > 0.001 ? CI[i] : 0);
    v = (v - 0.15) / 0.7; a[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }

  // 1·) Artikel über Farbe vervollständigen
  { const g = growSeg(px, W, H, I, D, a, opts.seeds, opts.paint); if (g) for (let i = 0; i < N; i++) if (g[i] > a[i]) a[i] = g[i]; }

  // 1·b) Artikel füllt fast das Bild (z. B. Hose angeschnitten): U2Net erkennt die Form nur schwach, der Rest verwirft sie.
  //      Bleibt viel weniger übrig als U2Net sieht, dessen Form nehmen.
  if (!opts.force) {
    let nu = 0, na = 0; for (let i = 0; i < N; i++) { if (CU[i] > 0.35) nu++; if (a[i] > 0.5) na++; }
    if (nu > N * 0.15 && na < nu * 0.6) for (let i = 0; i < N; i++) { let v = (CU[i] - 0.25) / 0.2; v = v < 0 ? 0 : v > 1 ? 1 : v; if (v > a[i]) a[i] = v; }
  }

  // 1a) Kleine Einbuchtungen am Rand schließen (z. B. Lederpatch am Bund, Etiketten in Bodenfarbe)
  {
    const cs = Math.min(1, 480 / Math.max(W, H)), qw = Math.max(8, Math.round(W * cs)), qh = Math.max(8, Math.round(H * cs));
    const am = resize(a, W, H, qw, qh), bn = new Float32Array(qw * qh);
    for (let i = 0; i < bn.length; i++) bn[i] = am[i] > 0.5 ? 1 : 0;
    const rr = Math.max(2, Math.round(Math.sqrt(qw * qh) * 0.03));
    const t1 = new Float32Array(bn.length), o1 = new Float32Array(bn.length), t2 = new Float32Array(bn.length), o2 = new Float32Array(bn.length);
    const dl = blurInto(bn, qw, qh, rr, t1, o1), dil = new Float32Array(bn.length);
    for (let i = 0; i < bn.length; i++) dil[i] = dl[i] > 0.02 ? 1 : 0;
    const er = blurInto(dil, qw, qh, rr, t2, o2), fill = new Float32Array(bn.length);
    for (let i = 0; i < bn.length; i++) if (er[i] > 0.98 && !bn[i]) fill[i] = 1;
    // Nur rechteckige Lücken (Patch, Etikett) füllen, keine Keile (z. B. zwischen den Hosenbeinen)
    let nf = 0; const seen = new Uint8Array(bn.length), st = [];
    for (let i0 = 0; i0 < bn.length; i0++) {
      if (!fill[i0] || seen[i0]) continue;
      const comp = []; st.push(i0); seen[i0] = 1;
      let x0 = qw, x1 = 0, y0 = qh, y1 = 0;
      while (st.length) {
        const q = st.pop(); comp.push(q); const x = q % qw, y = (q / qw) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const n of [x > 0 ? q - 1 : -1, x < qw - 1 ? q + 1 : -1, y > 0 ? q - qw : -1, y < qh - 1 ? q + qw : -1]) if (n >= 0 && fill[n] && !seen[n]) { seen[n] = 1; st.push(n); }
      }
      const box = (x1 - x0 + 1) * (y1 - y0 + 1);
      // Wie stark ist die Lücke vom Artikel umschlossen? (Patch: 3 Seiten, Lücke zwischen Hosenbeinen: nur 2)
      let nm = 0, nb = 0;
      for (const q of comp) { const x = q % qw, y = (q / qw) | 0;
        for (const n of [x > 0 ? q - 1 : -1, x < qw - 1 ? q + 1 : -1, y > 0 ? q - qw : -1, y < qh - 1 ? q + qw : -1]) { if (n < 0) { nb++; continue; } if (fill[n]) continue; if (bn[n]) nm++; else nb++; } }
      if (comp.length < 6 || comp.length / box < 0.7 || nm / Math.max(1, nm + nb) < 0.6) for (const q of comp) fill[q] = 0; else nf += comp.length;
    }
    if (nf) {
      const F = gauss(resize(fill, qw, qh, W, H), W, H, D * 0.0015);
      for (let i = 0; i < N; i++) if (F[i] > a[i]) a[i] = F[i] > 0.5 ? 1 : F[i] * 2;
    }
  }

  // 1b) Prüfen, ob das Freistellen geklappt hat: Was als Boden gilt, muss einheitlich aussehen.
  //     Sonst (helle Artikel, Nahaufnahmen) erst beide Masken vereinen, notfalls das Original behalten.
  const cw = Math.max(8, Math.round(W * Math.min(1, 160 / Math.max(W, H)))), chh = Math.max(8, Math.round(H * Math.min(1, 160 / Math.max(W, H))));
  const Ls = resize(I, W, H, cw, chh);
  const bgCheck = (m) => {
    const ms = resize(m, W, H, cw, chh), v = [];
    // Nur der Boden direkt um den Artikel zählt: Wände, Türen und Möbel weiter weg sind egal
    const near = gauss(ms, cw, chh, Math.sqrt(cw * chh) * 0.035);
    let nb = 0;
    for (let i = 0; i < ms.length; i++) if (ms[i] < 0.3) { nb++; if (near[i] > 0.03) v.push(Ls[i] * 255); }
    if (nb < ms.length * 0.02 || v.length < 20) return { bad: 0, frac: nb / ms.length, med: 0 };
    v.sort((x, y) => x - y); const med = v[v.length >> 1];
    let o = 0; for (const x of v) if (Math.abs(x - med) > 38) o++;
    return { bad: o / v.length, frac: nb / ms.length, med };
  };
  // Fehlerbild: Die KI hält nur ein Etikett o. Ä. für den Artikel, der Stoff drumherum würde zu Boden
  const looksWrong = (c) => !opts.force && (c.frac > 0.94 || (c.frac > 0.88 && c.med > 185));
  let chk = bgCheck(a);
  if (looksWrong(chk)) {
    const u = new Float32Array(N);
    for (let i = 0; i < N; i++) { let v = (Math.max(CU[i], CI[i]) - 0.15) / 0.7; v = v < 0 ? 0 : v > 1 ? 1 : v; u[i] = Math.max(a[i], v); }
    const c2 = bgCheck(u);
    if (!looksWrong(c2)) { a.set(u); chk = c2; }
    else {
      // Angeschnittene Nahaufnahme: Artikel über Farben finden (was in der Bildmitte liegt, aber kaum am Rand)
      const cs = colorSeg(px, W, H, I, D);
      if (cs) a.set(cs);
      else if (opts.nahaufnahme === false) return { blob, ms: Math.round(performance.now() - t0), kept: true };
      else return closeupResult(px, W, H, t0);
    }
  }

  // 1b··) Nahaufnahme erkennen: Was als "Boden" gilt, hat dieselbe Farbe wie der Artikel (z. B. Patch oder Etikett auf Jeans,
  //       der Stoff drumherum würde sonst zu Beton). Dann nur gerade zuschneiden und leicht aufhellen.
  if (!opts.force && opts.nahErkennen !== false) {
    const s = Math.min(1, 200 / Math.max(W, H)), w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s)), n = w * h;
    const am = resize(a, W, H, w, h), ch = [0, 1, 2].map((c) => { const t = new Float32Array(N); for (let i = 0; i < N; i++) t[i] = px[i * 4 + c]; return resize(t, W, H, w, h); });
    const cb = new Float32Array(n), cr = new Float32Array(n), ly = new Float32Array(n);
    let sb = 0, sr = 0, sb2 = 0, sr2 = 0, ng = 0, nbg = 0;
    for (let i = 0; i < n; i++) { const y = 0.299 * ch[0][i] + 0.587 * ch[1][i] + 0.114 * ch[2][i]; ly[i] = y; cb[i] = (ch[2][i] - y) * 0.564; cr[i] = (ch[0][i] - y) * 0.713;
      if (am[i] > 0.9 && y > 35) { sb += cb[i]; sr += cr[i]; sb2 += cb[i] * cb[i]; sr2 += cr[i] * cr[i]; ng++; } if (am[i] < 0.1) nbg++; }
    if (ng > n * 0.02 && nbg > n * 0.15) {
      const mb = sb / ng, mr = sr / ng, tb = Math.max(5, 1.5 * Math.sqrt(Math.max(0, sb2 / ng - mb * mb))), tr = Math.max(5, 1.5 * Math.sqrt(Math.max(0, sr2 / ng - mr * mr)));
      const colorful = Math.hypot(mb, mr) > 10;   // nur bei farbigem Stoff (z. B. blau): grauer Artikel auf grauem Boden ist keine Nahaufnahme
      let sim = 0; for (let i = 0; i < n; i++) if (am[i] < 0.1 && Math.abs(cb[i] - mb) < tb && Math.abs(cr[i] - mr) < tr) sim++;
      DBG.nah = { sim: +(sim / nbg).toFixed(3), bg: +(nbg / n).toFixed(3), colorful, mb: +mb.toFixed(1), mr: +mr.toFixed(1) };
      if (colorful && (sim / nbg > NAH_SIM || (nbg / n > 0.85 && sim / nbg > 0.2))) return closeupResult(px, W, H, t0);
    }
  }

  // 1b·) Hand/Arm, die den Artikel hält, entfernen: hautfarbene Fläche, die vom Bildrand kommt
  if (opts.removeSkin && !opts.force) {   // aus: Leonard möchte die Hand behalten
    const hs = Math.min(1, 320 / Math.max(W, H)), hw = Math.max(8, Math.round(W * hs)), hh = Math.max(8, Math.round(H * hs)), hn = hw * hh;
    const cr = [0, 1, 2].map((c) => { const t = new Float32Array(N); for (let i = 0; i < N; i++) t[i] = px[i * 4 + c]; return resize(t, W, H, hw, hh); });
    const am = resize(a, W, H, hw, hh), sk = new Uint8Array(hn); let nfg = 0;
    for (let i = 0; i < hn; i++) {
      if (am[i] <= 0.5) continue; nfg++;
      const R0 = cr[0][i], G0 = cr[1][i], B0 = cr[2][i], Y = 0.299 * R0 + 0.587 * G0 + 0.114 * B0, Cb = 128 + (B0 - Y) * 0.564, Cr = 128 + (R0 - Y) * 0.713;
      if (Y > 70 && Cr >= 138 && Cr <= 170 && Cb >= 88 && Cb <= 122 && R0 > G0 && G0 > B0 && R0 - B0 > 25) sk[i] = 1;
    }
    const seen = new Uint8Array(hn), rem = new Float32Array(hn); let nrem = 0;
    for (let i0 = 0; i0 < hn; i0++) {
      if (!sk[i0] || seen[i0]) continue;
      const comp = [i0]; seen[i0] = 1; let border = false;
      for (let k = 0; k < comp.length; k++) { const q = comp[k], x = q % hw, y = (q / hw) | 0; if (x === 0 || y === 0 || x === hw - 1 || y === hh - 1) border = true;
        for (const v of [x > 0 ? q - 1 : -1, x < hw - 1 ? q + 1 : -1, y > 0 ? q - hw : -1, y < hh - 1 ? q + hw : -1]) if (v >= 0 && sk[v] && !seen[v]) { seen[v] = 1; comp.push(v); } }
      if (border && comp.length > hn * 0.015) { for (const q of comp) rem[q] = 1; nrem += comp.length; }
    }
    // Nur wenn danach noch genug Artikel übrig ist (sonst ist es wohl ein hautfarbener Artikel)
    if (nrem && nrem < nfg * 0.45) {
      // Fingerspitzen usw.: hautfarbene Reste direkt neben der Hand auch weg
      const nearR = gauss(rem, hw, hh, Math.sqrt(hn) * 0.02);
      for (let i = 0; i < hn; i++) if (sk[i] && nearR[i] > 0.04) rem[i] = 1;
      // Kleine Inseln, die nach dem Entfernen übrig bleiben (helle Stellen der Hand), auch weg
      const keep = new Uint8Array(hn); for (let i = 0; i < hn; i++) keep[i] = am[i] > 0.5 && !rem[i] ? 1 : 0;
      const lab2 = new Int32Array(hn).fill(-1), sizes = [];
      for (let i0 = 0; i0 < hn; i0++) { if (!keep[i0] || lab2[i0] >= 0) continue; const id = sizes.length, st = [i0]; lab2[i0] = id; let c = 0;
        while (st.length) { const q = st.pop(); c++; const x = q % hw, y = (q / hw) | 0; for (const v of [x > 0 ? q - 1 : -1, x < hw - 1 ? q + 1 : -1, y > 0 ? q - hw : -1, y < hh - 1 ? q + hw : -1]) if (v >= 0 && keep[v] && lab2[v] < 0) { lab2[v] = id; st.push(v); } }
        sizes.push(c); }
      const big = Math.max(0, ...sizes);
      for (let i = 0; i < hn; i++) if (lab2[i] >= 0 && sizes[lab2[i]] < big * 0.03) rem[i] = 1;
      const Rm = resize(gauss(rem, hw, hh, 1.2), hw, hh, W, H);
      for (let i = 0; i < N; i++) if (Rm[i] > 0.05) a[i] *= Math.max(0, 1 - Rm[i] * 1.8);
    }
  }

  // 1d) Bodenreste (Parkett zwischen den Beinen o. Ä.) entfernen, nicht bei "Trotzdem tauschen"/Korrigieren
  if (!opts.force) { const R = floorSweep(px, W, H, a); if (R) for (let i = 0; i < N; i++) if (R[i] > 0.05) a[i] *= Math.max(0, 1 - R[i] * 1.8); }

  // 1d·) Finger/Hand, die den Artikel hält, behalten: das Freistellen schneidet sie sonst oft ab.
  //      Hautfarbene Fläche, die vom Bildrand kommt und den Artikel berührt (große beige Fliesenböden sind zu groß und zählen nicht).
  if (opts.hand !== false && !opts.removeSkin) {
    const hs = Math.min(1, 320 / Math.max(W, H)), hw = Math.max(8, Math.round(W * hs)), hh = Math.max(8, Math.round(H * hs)), hn = hw * hh;
    const cr = [0, 1, 2].map((c) => { const t = new Float32Array(N); for (let i = 0; i < N; i++) t[i] = px[i * 4 + c]; return resize(t, W, H, hw, hh); });
    const am = resize(a, W, H, hw, hh), fg = new Float32Array(hn); for (let i = 0; i < hn; i++) fg[i] = am[i] > 0.5 ? 1 : 0;
    const adj = gauss(fg, hw, hh, 1.5), sk = new Uint8Array(hn);
    for (let i = 0; i < hn; i++) {
      const R0 = cr[0][i], G0 = cr[1][i], B0 = cr[2][i], Y = 0.299 * R0 + 0.587 * G0 + 0.114 * B0, Cb = 128 + (B0 - Y) * 0.564, Cr = 128 + (R0 - Y) * 0.713;
      if (Y > 50 && Cr >= 140 && Cr <= 180 && Cb >= 80 && Cb <= 130 && R0 > G0 && R0 - B0 > 20) sk[i] = 1;
    }
    const seen = new Uint8Array(hn), keep = new Float32Array(hn); let nk = 0;
    for (let i0 = 0; i0 < hn; i0++) {
      if (!sk[i0] || seen[i0]) continue;
      const comp = [i0]; seen[i0] = 1; let border = false, touch = false, inA = 0;
      for (let k = 0; k < comp.length; k++) { const q = comp[k], x = q % hw, y = (q / hw) | 0; if (x === 0 || y === 0 || x === hw - 1 || y === hh - 1) border = true; if (adj[q] > 0.05) touch = true; if (fg[q]) inA++;
        for (const v of [x > 0 ? q - 1 : -1, x < hw - 1 ? q + 1 : -1, y > 0 ? q - hw : -1, y < hh - 1 ? q + hw : -1]) if (v >= 0 && sk[v] && !seen[v]) { seen[v] = 1; comp.push(v); } }
      if (border && touch && comp.length > hn * 0.0008 && comp.length < hn * 0.08 && inA < comp.length * 0.95) { for (const q of comp) keep[q] = 1; nk += comp.length; }
    }
    if (nk) { const K = resize(gauss(keep, hw, hh, 0.8), hw, hh, W, H); for (let i = 0; i < N; i++) if (K[i] > 0.15) a[i] = Math.max(a[i], Math.min(1, K[i] * 1.6)); }
  }

  // 1c) Vom Nutzer weggemalte Stellen sind sicher Boden
  { const del = (opts.paint || []).filter((s) => s.m === 'del' && s.pts && s.pts.length);
    if (del.length) {
      const qs = Math.min(1, 600 / Math.max(W, H)), qw = Math.max(8, Math.round(W * qs)), qh = Math.max(8, Math.round(H * qs));
      const dm = rasterStrokes(del, qw, qh, 1), df = new Float32Array(qw * qh); for (let i = 0; i < df.length; i++) df[i] = dm[i];
      const F = resize(gauss(df, qw, qh, Math.max(1, Math.sqrt(qw * qh) * 0.003)), qw, qh, W, H);
      for (let i = 0; i < N; i++) if (F[i] > 0.02) a[i] *= Math.max(0, 1 - F[i] * 1.6);
    } }

  // 1f) Lose Teile am Bildrand (Pappe, Kabel, Fliesenstück), die nicht am Artikel hängen, werden Beton
  if (!opts.force && opts.reste !== false) {
    const s = Math.min(1, 400 / Math.max(W, H)), w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s)), n = w * h;
    const am = resize(a, W, H, w, h), lab = new Int32Array(n).fill(-1), comps = [];
    for (let i0 = 0; i0 < n; i0++) {
      if (am[i0] <= 0.5 || lab[i0] >= 0) continue;
      const id = comps.length, st = [i0]; lab[i0] = id; let c = 0, border = false;
      while (st.length) { const q = st.pop(); c++; const x = q % w, y = (q / w) | 0; if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
        for (const v of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) if (v >= 0 && am[v] > 0.5 && lab[v] < 0) { lab[v] = id; st.push(v); } }
      comps.push({ c, border, sb: 0, sr: 0 });
    }
    // Farbe je Teil: nur Teile, die anders aussehen als der Artikel (z. B. beige Pappe neben blauer Jeans), fliegen raus
    const ch = [0, 1, 2].map((c) => { const t = new Float32Array(N); for (let i = 0; i < N; i++) t[i] = px[i * 4 + c]; return resize(t, W, H, w, h); });
    for (let i = 0; i < n; i++) if (lab[i] >= 0) { const o = comps[lab[i]], y = 0.299 * ch[0][i] + 0.587 * ch[1][i] + 0.114 * ch[2][i]; o.sb += (ch[2][i] - y) * 0.564; o.sr += (ch[0][i] - y) * 0.713; }
    const big = Math.max(0, ...comps.map((o) => o.c)), B = comps.find((o) => o.c === big);
    const far = (o) => B && Math.hypot(o.sb / o.c - B.sb / B.c, o.sr / o.c - B.sr / B.c) > 10;
    const drop = comps.map((o) => o.c < big * 0.25 && o.c > n * 0.0005 && (o.border || o.c < n * 0.003) && far(o));
    let dropped = 0, fgAll = 0; comps.forEach((o, k) => { fgAll += o.c; if (drop[k]) dropped += o.c; });
    if (dropped && dropped < fgAll * 0.15) {
      const R = new Float32Array(n); for (let i = 0; i < n; i++) if (lab[i] >= 0 && drop[lab[i]]) R[i] = 1;
      const Rf = resize(gauss(R, w, h, 1), w, h, W, H);
      for (let i = 0; i < N; i++) if (Rf[i] > 0.05) a[i] *= Math.max(0, 1 - Rf[i] * 2);
      DBG.reste = drop.filter(Boolean).length;
    }
  }

  // 1e) Kleine Löcher im Umriss mit Stoff füllen (aus der PC-Version)
  if (!opts.force && opts.loecher !== false) holeFill(px, a, W, H);

  // 2) Kleine Arbeitsauflösung für Licht, Schatten und Bodenfarbe
  const ss = Math.min(1, 600 / Math.max(W, H)), sw = Math.max(8, Math.round(W * ss)), sh = Math.max(8, Math.round(H * ss)), sn = sw * sh, sd = Math.sqrt(sn);
  const R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N);
  for (let i = 0; i < N; i++) { R[i] = px[i * 4]; G[i] = px[i * 4 + 1]; B[i] = px[i * 4 + 2]; }
  const as = resize(a, W, H, sw, sh), Rs = resize(R, W, H, sw, sh), Gs = resize(G, W, H, sw, sh), Bs = resize(B, W, H, sw, sh);
  const near = gauss(as, sw, sh, sd * 0.02);
  const wf = new Float32Array(sn), wb = new Float32Array(sn), lum = new Float32Array(sn);
  for (let i = 0; i < sn; i++) {
    const f = 1 - Math.min(1, near[i] * 1.6); wf[i] = f * f * (1 - as[i]);
    const g = 1 - as[i]; wb[i] = g * g * g * g;
    lum[i] = 0.299 * Rs[i] + 0.587 * Gs[i] + 0.114 * Bs[i];
  }
  // Wände/Türen (deutlich heller oder dunkler als der Boden) nicht als Boden zählen
  { const v = []; for (let i = 0; i < sn; i += 3) if (wf[i] > 0.5) v.push(lum[i]); v.sort((x, y) => x - y);
    const med = v.length ? v[v.length >> 1] : 128;
    for (let i = 0; i < sn; i++) if (lum[i] > med * 1.45 || lum[i] < med * 0.55) wf[i] = 0; }
  // Lichtverlauf des Originalbodens
  let L = fillNaN(nconv(lum, wf, sw, sh, sd * 0.09), NaN);
  let sum = 0, cnt = 0; for (let i = 0; i < sn; i++) if (L[i] === L[i]) { sum += L[i]; cnt++; }
  const Lm = cnt ? sum / cnt : 1;
  for (let i = 0; i < sn; i++) { let v = L[i] === L[i] ? L[i] / Lm : 1; v = 1 + (v - 1) * 0.45; L[i] = Math.min(1.1, Math.max(0.86, v)); }
  // Lichtrichtung: Schatten fällt vom Hellen weg
  let gx = 0, gy = 0;
  for (let y = 1; y < sh - 1; y++) for (let x = 1; x < sw - 1; x++) { const i = y * sw + x; gx += L[i + 1] - L[i - 1]; gy += L[i + sw] - L[i - sw]; }
  let gl = Math.hypot(gx, gy), dirx = 0, diry = 1;
  if (gl > 1e-6) { dirx = -gx / gl; diry = -gy / gl; }
  // Bodenfarbe direkt am Rand (für Kantenreinigung)
  const Bf = [Rs, Gs, Bs].map((c) => fillNaN(nconv(c, wb, sw, sh, sd * 0.03), 128));
  // Farbton im Inneren der Kleidung
  const inner = gauss(as, sw, sh, sd * 0.012), wi = new Float32Array(sn);
  for (let i = 0; i < sn; i++) { const v = Math.max(0, inner[i] - 0.5) * 2; wi[i] = v * v * v * v; }
  const cbS = new Float32Array(sn), crS = new Float32Array(sn);
  for (let i = 0; i < sn; i++) { const y = lum[i]; cbS[i] = (Bs[i] - y) * 0.564; crS[i] = (Rs[i] - y) * 0.713; }
  const cbI = fillNaN(nconv(cbS, wi, sw, sh, sd * 0.04), 0), crI = fillNaN(nconv(crS, wi, sw, sh, sd * 0.04), 0);

  // Schatten (mehrstufig)
  const S = opts.schatten == null ? 1 : opts.schatten;
  const contact = gauss(as, sw, sh, sd * 0.004);
  const ao = gauss(as, sw, sh, sd * 0.016);
  const dir = gauss(shift(as, sw, sh, dirx * sd * 0.012, diry * sd * 0.012), sw, sh, sd * 0.022);
  const wide = gauss(as, sw, sh, sd * 0.06);
  const shade = new Float32Array(sn);
  for (let i = 0; i < sn; i++) {
    const o = 0.5 * contact[i] + 0.35 * ao[i] + 0.4 * dir[i] + 0.25 * wide[i];
    shade[i] = Math.max(0.3, 1 - S * 0.42 * o) * L[i];
  }
  // Hochskalieren
  const shadeF = resize(shade, sw, sh, W, H);
  const BfF = Bf.map((c) => resize(c, sw, sh, W, H));
  const cbF = resize(cbI, sw, sh, W, H), crF = resize(crI, sw, sh, W, H);

  // Randband innen (für Holz-Widerschein)
  const inv = new Float32Array(N); for (let i = 0; i < N; i++) inv[i] = 1 - a[i];
  const band = gauss(inv, W, H, D * 0.0035);

  // Weißabgleich über graue/weiße Stoffstellen
  let wr = 0, wg = 0, wbb = 0, wn = 0;
  if (opts.neutral !== false) {
    for (let i = 0; i < N; i += 3) {
      if (a[i] < 0.97) continue;
      const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], y = 0.299 * r + 0.587 * g + 0.114 * b;
      if (y < 70) continue;
      const cb = (b - y) * 0.564, cr = (r - y) * 0.713;
      if (Math.abs(cb) > 14 || Math.abs(cr) > 14) continue;
      wr += r; wg += g; wbb += b; wn++;
    }
  }
  let kr = 1, kg = 1, kb = 1;
  if (wn > N / 3 * 0.01) {
    const mr = wr / wn, mg = wg / wn, mb = wbb / wn, my = (mr + mg + mb) / 3;
    const lim = (v) => Math.min(1.12, Math.max(0.9, v));
    kr = 1 + (lim(my / mr) - 1) * 0.7; kg = 1 + (lim(my / mg) - 1) * 0.7; kb = 1 + (lim(my / mb) - 1) * 0.7;
  }

  // 3) Beton vorbereiten
  const T = await loadTex(opts.boden || 'neu');
  const zoom = opts.nah ? 1.8 : 1;
  // Perspektive aus den Bodenfugen (aus der PC-Version); ohne erkennbare Fugen flach wie bisher
  const tilt = opts.perspektive === false ? 0 : floorTilt(I, a, W, H);
  let tp;
  if (tilt) tp = perspectiveFloor(T, W, H, zoom, tilt);
  else {
    const tc = new OffscreenCanvas(W, H), tx = tc.getContext('2d', { willReadFrequently: true });
    const cover = Math.max(W / T.width, H / T.height) * zoom;
    const tw = W / cover, th = H / cover;
    tx.drawImage(T, (T.width - tw) / 2, (T.height - th) / 2, tw, th, 0, 0, W, H);
    tp = tx.getImageData(0, 0, W, H).data;
  }

  // Retusche (aus der PC-Version): leicht aufhellen, etwas weniger Sättigung, rote Hände auf blauen Artikeln dämpfen, leicht schärfen
  const RET = opts.retusche !== false;
  let Yb = null, skinF = null;
  const G93 = new Float32Array(1021); for (let v = 0; v < 1021; v++) G93[v] = Math.pow(v / 1020, 0.93) * 255;
  if (RET) {
    const Y = new Float32Array(N); for (let i = 0; i < N; i++) Y[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    Yb = gauss(Y, W, H, 1.5);
    const hue = (r, g, b) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (!d) return -1;
      const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };
    let nb = 0, ni = 0;
    for (let i = 0; i < N; i += 5) if (a[i] > 0.5) { ni++; const h = hue(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]); if (h >= 180 && h <= 260) nb++; }
    if (opts.handGrau && ni && nb / ni > 0.4) {   // nur auf Wunsch: hautfarbene (rote) Stellen entsättigen (färbt sonst Finger und Kupfernieten grau)
      const sk = new Float32Array(N);
      for (let i = 0; i < N; i++) { const r = px[i * 4] / 255, g = px[i * 4 + 1] / 255, b = px[i * 4 + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), L = (mx + mn) / 2, S = mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * L - 1)), h = hue(r, g, b);
        if (h >= 0 && (h < 30 || h > 340) && S > 0.25) sk[i] = 1; }
      skinF = gauss(sk, W, H, 3);
    }
  }

  // 4) Zusammensetzen
  const out = img.data;
  for (let y = 0; y < H; y++) {
    const vy = (y / H - 0.5) * 2;
    for (let x = 0; x < W; x++) {
      const i = y * W + x, p = i * 4, al = a[i];
      const vx = (x / W - 0.5) * 2;
      const vig = 1 - 0.1 * (vx * vx + vy * vy);
      const sh_ = shadeF[i] * vig * 0.96;
      let br = tp[p] * sh_ * 1.02, bg = tp[p + 1] * sh_, bb = tp[p + 2] * sh_ * 0.975;
      let r = px[p], g = px[p + 1], b = px[p + 2];
      if (al > 0.002) {
        // Vordergrundfarbe zurückrechnen (alten Boden aus Halbtransparenz entfernen)
        if (al < 0.98) {
          const k = 1 / Math.max(al, 0.3);
          r = (r - (1 - al) * BfF[0][i]) * k + (1 - k) * 0 ; g = (g - (1 - al) * BfF[1][i]) * k; b = (b - (1 - al) * BfF[2][i]) * k;
          if (al < 0.3) { const t = al / 0.3; r = r * t + px[p] * (1 - t); g = g * t + px[p + 1] * (1 - t); b = b * t + px[p + 2] * (1 - t); }
        }
        r *= kr; g *= kg; b *= kb;
        if (RET) {
          r = G93[Math.max(0, Math.min(1020, Math.round(r * 4)))]; g = G93[Math.max(0, Math.min(1020, Math.round(g * 4)))]; b = G93[Math.max(0, Math.min(1020, Math.round(b * 4)))];
          const L = (Math.max(r, g, b) + Math.min(r, g, b)) / 2, k = 0.92 * (skinF ? 1 - 0.4 * skinF[i] : 1);
          r = L + (r - L) * k; g = L + (g - L) * k; b = L + (b - L) * k;
          const d = 0.35 * (0.299 * px[p] + 0.587 * px[p + 1] + 0.114 * px[p + 2] - Yb[i]); r += d; g += d; b += d;
        }
        // Holz-Widerschein am Rand: Farbton zum Inneren ziehen, Helligkeit behalten
        const bd = Math.min(1, band[i] * 2.2);
        if (bd > 0.02) {
          const Y = 0.299 * r + 0.587 * g + 0.114 * b;
          let cb = (b - Y) * 0.564, cr = (r - Y) * 0.713;
          const warm = (cr - crF[i]) - (cb - cbF[i]);
          if (warm > 0) {
            const t = bd * 0.9;
            cb += (cbF[i] - cb) * t; cr += (crF[i] - cr) * t;
            r = Y + 1.403 * cr; b = Y + 1.773 * cb; g = Y - 0.344 * cb - 0.714 * cr;
          }
        }
        r = r < 0 ? 0 : r > 255 ? 255 : r; g = g < 0 ? 0 : g > 255 ? 255 : g; b = b < 0 ? 0 : b > 255 ? 255 : b;
      }
      const n = (Math.random() + Math.random() + Math.random() - 1.5) * 2.2;
      out[p] = r * al + br * (1 - al) + n;
      out[p + 1] = g * al + bg * (1 - al) + n;
      out[p + 2] = b * al + bb * (1 - al) + n;
      out[p + 3] = 255;
    }
  }
  cx.putImageData(img, 0, 0);
  const result = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  return { blob: result, ms: Math.round(performance.now() - t0) };
}

let queue = Promise.resolve();
self.onmessage = (e) => {
  const d = e.data;
  if (d.type === 'init') {
    BASE = d.base; if (d.lite) { LITE = true; TOTAL = MODELS.u2net.size; }
    if (!loading) loading = init().catch((err) => { loading = null; post({ type: 'fatal', message: String(err && err.message || err) }); });
    return;
  }
  if (d.type === 'run') {
    queue = queue.then(async () => {
      try {
        if (loading) await loading;
        if (!sessions) throw new Error('KI nicht geladen');
        DBG = {}; const r = await run(d.blob, d.opts || {});
        post({ type: 'done', id: d.id, blob: r.blob, ms: r.ms, kept: !!r.kept, dbg: DBG });
      } catch (err) { post({ type: 'error', id: d.id, message: String(err && err.message || err) }); }
    });
  }
};
