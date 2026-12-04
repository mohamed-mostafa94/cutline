"use strict";
// Cutline: a video editor that runs entirely in the browser. No server, no uploads.
const $ = (s, r = document) => r.querySelector(s);
const cv = $("#cv"); let ctx = cv.getContext("2d");

// ---------- i18n ----------
const L = window.L10N;
const LANGS = { ar: "العربية", en: "English", fr: "Français", hi: "हिन्दी", es: "Español", pt: "Português", tr: "Türkçe", de: "Deutsch", id: "Indonesia", ru: "Русский", ur: "اردو" };
const RTL = ["ar", "ur"];
let lang = localStorage.getItem("cutline.lang");
if (!lang || !L10N[lang]) { const nav = (navigator.language || "en").slice(0, 2).toLowerCase(); lang = L10N[nav] ? nav : "en"; }
const t = k => (L[lang] && L[lang][k]) || L.en[k] || k;
function applyLang() {
  document.documentElement.dir = RTL.includes(lang) ? "rtl" : "ltr";
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-i]").forEach(e => e.textContent = t(e.dataset.i));
  document.title = t("appTitle");
  const md = document.querySelector("meta[name=description]"); if (md) md.content = t("appDesc");
  const ls = $("#langSel"); if (ls && ls.value !== lang) ls.value = lang;
  $("#btnPQ").title = t("pqTip");
  const bu = $("#btnUndo"), br = $("#btnRedo"); if (bu) bu.title = t("tbUndo"); if (br) br.title = t("tbRedo");
  if (window.__tbReady) buildToolBar();
  renderAssets(); renderProps();
  if (toolOpen) { $("#tpTitle").textContent = t(TOOLS.find(x => x[0] === toolOpen)[2]); renderToolBody(); }
}

// ---------- state ----------
const S = { assets: {}, clips: [], sel: null, sels: [], t: 0, playing: false, pps: 60, pvFast: localStorage.getItem("cutline.pvFast") === "1",
  enhQ: localStorage.getItem("cutline.enhQ") === "1", poster: null, coverFirst: false }; // enhancement is opt-in: it costs export time
function setSel(id, add) {
  const was = S.sel;
  if (!add) S.sels = id ? [id] : [];
  else if (S.sels.includes(id)) S.sels = S.sels.filter(x => x !== id);
  else S.sels = [...S.sels, id];
  S.sel = S.sels.length ? S.sels[S.sels.length - 1] : null;
  if (S.sel !== was && toolOpen && toolOpen !== "media" && toolOpen !== "props") renderToolBody();
}
function selSet() { return new Set(S.sels && S.sels.includes(S.sel) ? S.sels : (S.sel ? [S.sel] : [])); }
let exporting = false, expCancel = false, exportRec = null;
let uid = 1; const id = () => "i" + uid++;
const FILTERS = {
  none: "", gray: "grayscale(1)", sepia: "sepia(.85)", vivid: "saturate(1.7) contrast(1.1)",
  cool: "hue-rotate(-18deg) saturate(1.2)", warm: "sepia(.35) saturate(1.3) hue-rotate(-8deg)", blur: "blur(4px)", fade: "contrast(.8) brightness(1.1) saturate(.8)",
  noir: "grayscale(1) contrast(1.3) brightness(.95)", vintage: "sepia(.5) contrast(.9) brightness(1.05) saturate(.9)", dramatic: "contrast(1.35) saturate(1.2) brightness(.9)",
  sunny: "brightness(1.15) saturate(1.25) sepia(.15)", teal: "hue-rotate(25deg) saturate(1.3)", rose: "hue-rotate(-40deg) saturate(1.2) brightness(1.05)"
};
const adjStr = c => { let s = ""; if (c.adjC != null && c.adjC !== 100) s += ` contrast(${c.adjC / 100})`; if (c.adjS != null && c.adjS !== 100) s += ` saturate(${c.adjS / 100})`; const tp = c.adjT || 0; if (tp > 0) s += ` sepia(${(tp / 100 * .4).toFixed(3)}) hue-rotate(${(-tp / 100 * 8).toFixed(1)}deg)`; else if (tp < 0) s += ` hue-rotate(${(tp / 100 * 25).toFixed(1)}deg)`; if (c.adjH) s += ` hue-rotate(${c.adjH}deg)`; return s; };
let maskSc = null;
function maskPath(g, m) {
  g.beginPath(); const r = m.s / 100 * cv.height;
  if (m.t === "circle") g.arc(0, 0, r, 0, Math.PI * 2);
  else if (m.t === "rect") g.rect(-r * 1.3, -r, r * 2.6, r * 2);
  else if (m.t === "heart") { const q = r * 1.05; g.moveTo(0, q * .9); g.bezierCurveTo(-q * 1.5, -q * .1, -q * .8, -q * 1.1, 0, -q * .45); g.bezierCurveTo(q * .8, -q * 1.1, q * 1.5, -q * .1, 0, q * .9); g.closePath(); }
  else { const B = Math.max(cv.width, cv.height) * 3; g.rect(-B, -B, B, B * 2); }
}
function applyMask(g, m) {
  g.save(); g.globalCompositeOperation = m.inv ? "destination-out" : "destination-in";
  const fe = (m.f || 0) / 100 * cv.height * 0.08; g.filter = fe > 0.5 ? `blur(${fe.toFixed(1)}px)` : "none";
  g.translate(cv.width * (.5 + (m.x || 0) / 100), cv.height * (.5 + (m.y || 0) / 100)); g.rotate((m.r || 0) * Math.PI / 180);
  maskPath(g, m); g.fillStyle = "#000"; g.fill(); g.restore();
}
const total = () => S.clips.reduce((m, c) => Math.max(m, c.start + c.dur), 0);
const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return m + ":" + (s % 60).toFixed(1).padStart(4, "0"); };
const clipById = i => S.clips.find(c => c.id === i);
const isV = c => c.track === "v" || c.track === "v2";
const trackEnd = tr => S.clips.filter(c => c.track === tr).reduce((m, c) => Math.max(m, c.start + c.dur), 0);

// ---------- audio graph ----------
let AC = null, exportDest = null;
function audio() {
  if (!AC) { AC = new (window.AudioContext || window.webkitAudioContext)(); exportDest = AC.createMediaStreamDestination(); }
  if (AC.state === "suspended") AC.resume();
  return AC;
}
const els = {}; // clipId -> {el, gain}
const badClip = {}; // clipId -> 1 when the media element failed (export/preview skips it)
function elFor(c) {
  if (els[c.id]) return els[c.id];
  const a = S.assets[c.asset];
  if (!a || a.kind === "image") return null;
  const el = document.createElement(a.kind === "video" ? "video" : "audio");
  el.src = a.url; el.preload = "auto"; el.playsInline = true;
  el.addEventListener("loadeddata", () => { if (!S.playing) render(S.t); });
  el.addEventListener("seeked", () => { if (!S.playing) render(S.t); });
  const ac = audio(), src = ac.createMediaElementSource(el), gain = ac.createGain();
  gain.connect(ac.destination); gain.connect(exportDest);
  const e = els[c.id] = { el, gain, src };
  wireA(c, e);
  return e;
}
// Per-clip audio chain: source -> [noise cleanup] -> gain -> out. Rebuilt when the cleanup toggle changes.
function wireA(c, e) {
  try { e.src.disconnect(); } catch (_) {}
  if (e.nr) { e.nr.forEach(n => { try { n.disconnect(); } catch (_) {} }); }
  e.nr = null;
  let node = e.src;
  if (c.aNR) {
    const ac = e.src.context;
    const hp = ac.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 100;
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 9000;
    const cp = ac.createDynamicsCompressor(); cp.threshold.value = -24; cp.knee.value = 12; cp.ratio.value = 2.5; cp.attack.value = 0.004; cp.release.value = 0.25;
    node.connect(hp); hp.connect(lp); lp.connect(cp); node = cp;
    e.nr = [hp, lp, cp];
  }
  node.connect(e.gain);
}

// ---------- import ----------
const withTo = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r("__to"), ms))]);
function makeThumb(a, m) { // async, never blocks import. Own video element + blank-frame check: some WebViews give a black first frame.
  (async () => {
    try {
      const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = a.url;
      await withTo(new Promise(r => { v.onloadeddata = () => r(1); v.onerror = () => r(0); }), 6000);
      const d = a.dur || v.duration || 1, w = 160, h = Math.max(40, Math.round(w * (v.videoHeight || 9) / (v.videoWidth || 16)));
      const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d");
      for (const f of [0.15, 0.5, 0.3]) {
        v.currentTime = Math.min(Math.max(0.05, d * f), Math.max(0.05, d - 0.1));
        await withTo(new Promise(r => { v.onseeked = r; }), 3000);
        g.drawImage(v, 0, 0, w, h);
        const px = g.getImageData(0, 0, w, h).data; let s = 0; for (let k = 0; k < px.length; k += 64) s += px[k] + px[k + 1] + px[k + 2];
        if (s > 400) break;
      }
      a.thumb = c.toDataURL("image/jpeg", .7); renderAssets(); if (toolOpen === "media") renderPicker();
      v.removeAttribute("src"); v.load();
    } catch (e) {}
  })();
}
function ensureFilm(a) { // filmstrip frames for timeline thumbs; async, never blocks
  if (!a || a.kind !== "video" || a.thumbs || a._thX) return;
  a._thX = true;
  (async () => {
    try {
      const v = document.createElement("video"); v.muted = true; v.preload = "auto"; v.src = a.url;
      const lr = await withTo(new Promise(r => { v.onloadedmetadata = () => r(1); v.onerror = () => r(0); }), 8000);
      if (lr !== 1 || !v.videoWidth) { v.remove(); return; }
      const d = a.dur || v.duration; if (!isFinite(d) || d <= 0) { v.remove(); return; }
      const n = Math.max(2, Math.min(40, Math.ceil(d))), step = d / n;
      const cvs = document.createElement("canvas"); cvs.width = 96;
      cvs.height = Math.max(40, Math.min(96, Math.round(96 * v.videoHeight / v.videoWidth)));
      const g = cvs.getContext("2d"), out = [];
      for (let i = 0; i < n; i++) {
        v.currentTime = Math.min(Math.max(0, d - 0.05), i * step + step / 2);
        const r = await withTo(new Promise(rr => { v.onseeked = () => rr(1); }), 2500);
        if (r !== 1) break;
        g.drawImage(v, 0, 0, cvs.width, cvs.height);
        out.push({ t: i * step, u: cvs.toDataURL("image/jpeg", .55) });
      }
      v.removeAttribute("src"); v.load(); v.remove();
      if (out.length >= 2) { a.thumbs = out; a.thumbStep = step; renderTimeline(); }
    } catch (e) {}
  })();
}
async function addFiles(files, ids) {
  const bad = [], dups = [], added = [];
  const fresh = !S.clips.length && !Object.keys(S.assets).length;
  const isLoad = !!ids;
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    const kind = f.type.startsWith("video") ? "video" : f.type.startsWith("audio") ? "audio" : f.type.startsWith("image") ? "image" : null;
    if (!kind) { bad.push(f.name); continue; }
    if (!ids && Object.values(S.assets).some(x => x.name === f.name && x.file.size === f.size)) { dups.push(f.name); continue; }
    const a = { id: ids ? ids[fi] : id(), name: f.name, kind, file: f, url: URL.createObjectURL(f), dur: 5, thumb: null };
    S.assets[a.id] = a; renderAssets(); // visible in the tray immediately
    let ok = true;
    if (kind === "image") {
      a.img = new Image(); a.img.src = a.url;
      const r = await withTo(a.img.decode().then(() => "ok").catch(() => "err"), 8000);
      if (r !== "ok" || !a.img.naturalWidth) ok = false; else { a.w = a.img.naturalWidth; a.h = a.img.naturalHeight; a.thumb = a.url; }
    } else {
      const m = document.createElement(kind === "video" ? "video" : "audio"); m.preload = "metadata"; m.src = a.url;
      const r = await withTo(new Promise(res => { m.onloadedmetadata = () => res("ok"); m.onerror = () => res("err"); }), 8000);
      if (r !== "ok") ok = false;
      else {
        a.dur = isFinite(m.duration) ? m.duration : 5;
        if (kind === "video") { a.w = m.videoWidth; a.h = m.videoHeight; makeThumb(a, m); }
      }
    }
    if (!ok) { URL.revokeObjectURL(a.url); delete S.assets[a.id]; renderAssets(); bad.push(f.name); continue; }
    added.push(a.id); renderAssets();
    if (kind !== "image") peaks(a);
    if (fresh && !isLoad) { // first import: straight onto the timeline, no hunting
      if (a.kind === "video" && a.w && !S.clips.some(c => isV(c))) { const sz = a.h > a.w ? "720x1280" : Math.abs(a.w - a.h) < a.w * 0.2 ? "1080x1080" : "1280x720"; const [w, h] = sz.split("x"); cv.width = +w; cv.height = +h; $("#aspect").value = sz; }
      addToTimeline(a.id);
      seek(0); render(0);
    }
  }
  if (fresh && added.length && !isLoad) { document.body.classList.remove("showMedia"); if (isMob()) showTool(null); }
  else if (added.length && !isLoad) { added.forEach(id => pick.add(id)); toast(added.length + " " + t("impPick")); if (isMob()) showTool("media"); else { document.body.classList.add("showMedia"); document.body.classList.remove("showProps"); } } // existing project: open the tray so new files are seen
  const note = []; if (bad.length) note.push(t("badMedia") + bad.join(", ")); if (dups.length) note.push(t("dupMedia") + dups.join(", "));
  if (note.length) { const m = $("#exportMsg"); m.hidden = false; m.textContent = note.join(" | "); }
  renderAssets(); scheduleSave();
}
function addToTimeline(aid, overlay) {
  const a = S.assets[aid], tr = a.kind === "audio" ? "a" : overlay && a.kind !== "audio" ? "v2" : "v";
  const c = { id: id(), track: tr, asset: aid, start: trackEnd(tr), in: 0, dur: a.kind === "image" ? 5 : a.dur, speed: 1, vol: 1, filter: "none", bright: 1, scale: tr === "v2" ? 0.4 : 1, px: tr === "v2" ? 28 : 0, py: tr === "v2" ? 26 : 0, opacity: 1 };
  if (tr === "v2") c.start = S.t;
  S.clips.push(c); S.sel = c.id; changed();
}
function addText(text, start, dur, pos) {
  const c = { id: id(), track: "t", text: text || t("newText"), start: start ?? S.t, dur: dur ?? 3, size: 6, color: "#ffffff", pos: pos || "bottom" };
  S.clips.push(c); S.sel = c.id; changed();
}
function parseSrt(txt) {
  const ts = s => { const m = s.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, "0")) / 1000 : 0; };
  let n = 0;
  txt.replace(/\r/g, "").split(/\n\n+/).forEach(b => {
    const ln = b.split("\n").filter(x => x.trim() !== "");
    const i = ln.findIndex(x => x.includes("-->")); if (i < 0) return;
    const [a, z] = ln[i].split("-->"); const s = ts(a), e = ts(z);
    if (e > s) { S.clips.push({ id: id(), track: "t", text: ln.slice(i + 1).join("\n"), start: s, dur: e - s, size: 5, color: "#ffffff", pos: "bottom" }); n++; }
  });
  changed();
}

// ---------- editing ----------
function split() {
  const t0 = S.t;
  let c = clipById(S.sel);
  if (!c || t0 <= c.start + 0.1 || t0 >= c.start + c.dur - 0.1) {
    c = [...S.clips].reverse().find(x => isV(x) && t0 > x.start + 0.1 && t0 < x.start + x.dur - 0.1)
      || S.clips.find(x => t0 > x.start + 0.1 && t0 < x.start + x.dur - 0.1);
  }
  if (!c) { toast(t("splitNone"), true); return; }
  const d = t0 - c.start, n = { ...c, id: id(), start: t0, dur: c.dur - d };
  if (c.kf) { // keep each half's motion: sample the path at the cut
    const m = kfAt(c, t0), a1 = c.kf.filter(p => p.t < d - 1e-3).concat([{ t: d, s: m.s, x: m.x, y: m.y }]), b1 = [{ t: 0, s: m.s, x: m.x, y: m.y }].concat(c.kf.filter(p => p.t > d + 1e-3).map(p => ({ ...p, t: p.t - d })));
    c.kf = a1; n.kf = b1;
  }
  if (c.track !== "t") { if (c.rev) { n.in = c.in; c.in = c.in + (c.dur - d) * c.speed; } else n.in = c.in + d * c.speed; }
  c.dur = d; delete c.tr; S.clips.push(n); S.sel = n.id; changed(); toast("\u2713 " + t("splitDone") + " " + t0.toFixed(1) + "s");
}
function del() {
  const ids = [...selSet()];
  if (!ids.length) return;
  S.clips = S.clips.filter(x => !ids.includes(x.id));
  ids.forEach(id => { if (els[id]) { try { els[id].el.pause(); } catch (e) {} delete els[id]; } delete pcv[id]; });
  S.sel = null; S.sels = []; changed();
}
function closeGaps() {
  ["v", "v2", "a"].forEach(tr => { let p = 0; S.clips.filter(c => c.track === tr).sort((a, b) => a.start - b.start).forEach(c => { c.start = p; p += c.dur; }); });
  changed();
}
function maxDur(c) { const a = S.assets[c.asset]; return (!a || a.kind === "image") ? Infinity : (a.dur - c.in) / c.speed; }

// ---------- render ----------
function targetTime(c, t) { return c.rev ? Math.max(0, c.in + Math.max(0, c.dur - (t - c.start)) * c.speed) : c.in + (t - c.start) * c.speed; }
// keyframes: c.kf = [{t (seconds from clip start), s (zoom), x, y (percent of canvas)}], eased between points
function kfAt(c, tl) {
  const b = { s: c.scale || 1, x: c.px || 0, y: c.py || 0 }, k = c.kf;
  if (!k || !k.length) return b;
  const r = tl - c.start;
  if (r <= k[0].t) return { s: k[0].s, x: k[0].x, y: k[0].y };
  const L = k[k.length - 1]; if (r >= L.t) return { s: L.s, x: L.x, y: L.y };
  for (let i = 1; i < k.length; i++) if (r <= k[i].t) {
    const A = k[i - 1], B = k[i], u0 = (r - A.t) / Math.max(1e-6, B.t - A.t), u = u0 * u0 * (3 - 2 * u0);
    return { s: A.s + (B.s - A.s) * u, x: A.x + (B.x - A.x) * u, y: A.y + (B.y - A.y) * u };
  }
  return b;
}
const fadeF = (c, t) => { let f = 1; if (c.fin > 0) f = Math.min(f, (t - c.start) / c.fin); if (c.fout > 0) f = Math.min(f, (c.start + c.dur - t) / c.fout); return Math.max(0, Math.min(1, f)); };
const ease = p => 1 - Math.pow(1 - p, 3);
function animFx(c, t) {
  const r = { a: 1, dx: 0, dy: 0, s: 1 }; if (!c.aIn && !c.aOut && !c.aLoop) return r;
  const d = Math.min(c.aDur || 0.6, c.dur / 2), tl = t - c.start;
  if (c.aIn && c.aIn !== "none" && tl < d) { const p = ease(Math.max(0, tl / d)), q = 1 - p, k = c.aIn;
    if (k === "fade") r.a = p; else if (k === "slideL") r.dx = -q; else if (k === "slideR") r.dx = q; else if (k === "slideU") r.dy = q; else if (k === "zoom") { r.s = 0.4 + 0.6 * p; r.a = p; } else if (k === "pop") { r.s = p < 1 ? Math.max(0, 1 + 0.25 * Math.sin(p * Math.PI) - q * 1.0) : 1; r.a = Math.min(1, p * 2); } }
  const te = c.start + c.dur - t;
  if (c.aOut && c.aOut !== "none" && te < d) { const p = ease(Math.max(0, te / d)), q = 1 - p, k = c.aOut;
    if (k === "fade") r.a *= p; else if (k === "slideL") r.dx += -q; else if (k === "slideR") r.dx += q; else if (k === "slideD") r.dy += q; else if (k === "zoom") { r.s *= 1 + 0.5 * q; r.a *= p; } }
  if (c.aLoop && c.aLoop !== "none") { const w = tl * 2 * Math.PI;
    if (c.aLoop === "pulse") r.s *= 1 + 0.06 * Math.sin(w * 1.2); else if (c.aLoop === "shake") r.dx += 0.012 * Math.sin(w * 6); else if (c.aLoop === "float") r.dy += 0.025 * Math.sin(w * 0.8); }
  return r;
}
const active = (c, t) => t >= c.start && t < c.start + c.dur;

// ---------- transitions (overlap crossfade between a clip and the next one on its track) ----------
function nextOnTrack(c) {
  const nx = S.clips.filter(o => o !== c && o.track === c.track && o.start >= c.start + 0.05).sort((a, b) => a.start - b.start);
  return nx[0] || null;
}
function transIn(c) { // window where c is the incoming clip of a transition
  if (!isV(c)) return null;
  const A = S.clips.filter(o => o !== c && o.track === c.track && o.tr && o.tr.t !== "none" && o.tr.d > 0 && o.start < c.start && o.start + o.dur > c.start + 0.03)
    .sort((a, b) => b.start - a.start)[0];
  if (!A) return null;
  const w1 = Math.min(A.start + A.dur, c.start + A.tr.d, c.start + c.dur);
  return w1 - c.start > 0.03 ? { A, w0: c.start, w1, type: A.tr.t } : null;
}
function transOut(c) { // window where c is the outgoing clip of a transition
  if (!isV(c) || !c.tr || c.tr.t === "none" || !(c.tr.d > 0)) return null;
  const B = nextOnTrack(c);
  if (!B || B.start >= c.start + c.dur - 0.03) return null;
  const w1 = Math.min(c.start + c.dur, B.start + c.tr.d, B.start + B.dur);
  return w1 - B.start > 0.03 ? { B, w0: B.start, w1, type: c.tr.t } : null;
}
function transGain(c, t) { // audio multiplier during transitions
  let m = 1;
  const i = transIn(c);
  if (i && t >= i.w0 && t < i.w1) { const p = (t - i.w0) / (i.w1 - i.w0); m *= i.type === "black" ? Math.max(0, 2 * p - 1) : p; }
  const o = transOut(c);
  if (o && t >= o.w0 && t < o.w1) { const p = (t - o.w0) / (o.w1 - o.w0); m *= o.type === "black" ? 1 - Math.min(1, 2 * p) : 1 - p; }
  return m;
}
function applyTrans(c, type, d, quiet) {
  const B = nextOnTrack(c); if (!B) return;
  if (type === "none") { delete c.tr; renderTimeline(); if (!quiet) renderProps(); render(S.t); return; }
  d = Math.min(d, c.dur - 0.2, B.dur - 0.2, 3);
  if (!(d >= 0.3)) return;
  c.tr = { t: type, d };
  B.start = Math.max(0, c.start + c.dur - d);
  renderTimeline(); if (!quiet) renderProps(); render(S.t);
}
// Per-clip sharpening: 3x3 unsharp convolution on a capped-size working canvas (preview and export share it).
const pcv = {};
function sharpCanvas(c, src, w, h, cap) {
  const k = Math.min(1, (cap || 1280) / Math.max(w, h));
  const W = Math.max(2, Math.round(w * k)), H = Math.max(2, Math.round(h * k));
  let e = pcv[c.id];
  if (!e || e.W !== W || e.H !== H) {
    const cnv = (e && e.cnv) || document.createElement("canvas");
    cnv.width = W; cnv.height = H;
    e = pcv[c.id] = { cnv, W, H, x: cnv.getContext("2d", { willReadFrequently: true }), buf: new Uint8ClampedArray(W * H * 4) };
  }
  e.x.drawImage(src, 0, 0, W, H);
  const id = e.x.getImageData(0, 0, W, H);
  const s = e.buf; s.set(id.data); const d = id.data;
  for (let y = 1; y < H - 1; y++) { const yw = y * W;
    for (let x = 1; x < W - 1; x++) { const i = (yw + x) * 4;
      for (let ch = 0; ch < 3; ch++) d[i + ch] = 5 * s[i + ch] - s[i - 4 + ch] - s[i + 4 + ch] - s[i - W * 4 + ch] - s[i + W * 4 + ch];
    }
  }
  e.x.putImageData(id, 0, 0);
  return e.cnv;
}
// Blur/pixelate a canvas-fraction region (logo/watermark cover). Applied right after the owning clip is drawn.
const covC = document.createElement("canvas"), covX = covC.getContext("2d");
function coverRect(r) {
  const x = r.x * cv.width, y = r.y * cv.height, w = Math.max(2, r.w * cv.width), h = Math.max(2, r.h * cv.height);
  if (r.mode === "pix") {
    const tw = Math.max(2, Math.round(w / 24)), th = Math.max(2, Math.round(h / 24));
    covC.width = tw; covC.height = th;
    covX.drawImage(cv, x, y, w, h, 0, 0, tw, th);
    ctx.save(); ctx.imageSmoothingEnabled = false; ctx.drawImage(covC, 0, 0, tw, th, x, y, w, h); ctx.restore();
  } else {
    covC.width = w; covC.height = h;
    covX.drawImage(cv, x, y, w, h, 0, 0, w, h);
    ctx.save(); ctx.filter = `blur(${Math.max(6, Math.round(cv.height / 60))}px)`; ctx.drawImage(covC, 0, 0, w, h, x, y, w, h); ctx.restore(); ctx.filter = "none";
  }
}
function render(t, ov) {
  const pq = S.pvFast && !ov && !exporting; // fast preview: skip heavy per-pixel work while editing, never during export
  const enh = exporting && S.enhQ; // export enhancement: sharpen frames + high quality resampling
  ctx.imageSmoothingQuality = enh ? "high" : "low";
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, cv.width, cv.height);
  const vs = S.clips.filter(c => isV(c) && active(c, t)).sort((a, b) => (a.track === b.track ? a.start - b.start : a.track === "v" ? -1 : 1));
  const tm = {}, tsh = {}, twp = {}; // transition alpha, x-shift (fraction of width), wipe reveal (0..1)
  for (const c of vs) {
    const tw = transIn(c); if (!tw || t < tw.w0 || t >= tw.w1) continue;
    const p = (t - tw.w0) / (tw.w1 - tw.w0);
    if (tw.type === "dissolve") tm[c.id] = (tm[c.id] ?? 1) * p;
    else if (tw.type === "black") { tm[c.id] = (tm[c.id] ?? 1) * Math.max(0, 2 * p - 1); tm[tw.A.id] = (tm[tw.A.id] ?? 1) * (1 - Math.min(1, 2 * p)); }
    else if (tw.type === "slide") { tsh[c.id] = 1 - p; tsh[tw.A.id] = -p; }
    else if (tw.type === "wipe") twp[c.id] = p;
  }
  for (const c of vs) {
    const a = S.assets[c.asset]; if (!a) continue; let src = null, w, h, rot = 0;
    const fr = ov && ov[c.id];
    if (fr) { src = fr; rot = a.dmx.rot; w = fr.displayWidth; h = fr.displayHeight; }
    else if (a.kind === "image") { src = a.img; w = a.w; h = a.h; }
    else { const e = elFor(c); if (e && !e.el.error && !badClip[c.id]) { src = e.el; if (!S.playing && Math.abs(src.currentTime - targetTime(c, t)) > 0.04) src.currentTime = targetTime(c, t); w = src.videoWidth; h = src.videoHeight; } }
    if (!src || !w) continue;
    if ((c.vSharp || enh) && !pq) { src = sharpCanvas(c, src, w, h, enh ? 1600 : 1280); w = src.width; h = src.height; }
    const cl = c.cropL || 0, ct = c.cropT || 0, crr = c.cropR || 0, cb = c.cropB || 0;
    const cw = w * (1 - cl - crr), chh = h * (1 - ct - cb);
    if (cw < 2 || chh < 2) continue;
    const km0 = kfAt(c, t), an = animFx(c, t), km = { s: km0.s * an.s, x: km0.x + an.dx * 100, y: km0.y + an.dy * 100 }, sw = rot % 180 ? chh : cw, sh = rot % 180 ? cw : chh, k = Math.min(cv.width / sw, cv.height / sh) * km.s;
    ctx.globalAlpha = fadeF(c, t) * an.a * (c.opacity ?? 1) * (tm[c.id] ?? 1);
    ctx.filter = (((FILTERS[c.filter] || "") + (c.bright !== 1 ? ` brightness(${c.bright})` : "")) + adjStr(c) + (c.vAuto && !pq ? " contrast(1.12) saturate(1.18) brightness(1.02)" : "") + (c.vDenoise && !pq ? " blur(0.5px)" : "")).trim() || "none";
    if (twp[c.id] != null) { ctx.save(); ctx.beginPath(); ctx.rect(0, 0, cv.width * twp[c.id], cv.height); ctx.clip(); }
    const mk = c.mask && c.mask.t && c.mask.t !== "none" ? c.mask : null, mainCtx = ctx;
    if (mk) { if (!maskSc) maskSc = document.createElement("canvas"); if (maskSc.width !== cv.width || maskSc.height !== cv.height) { maskSc.width = cv.width; maskSc.height = cv.height; } ctx = maskSc.getContext("2d"); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1; ctx.clearRect(0, 0, cv.width, cv.height); ctx.filter = mainCtx.filter; }
    ctx.save(); ctx.translate(cv.width / 2 + km.x / 100 * cv.width + (tsh[c.id] || 0) * cv.width, cv.height / 2 + km.y / 100 * cv.height); ctx.rotate(rot * Math.PI / 180);
    ctx.drawImage(src, w * cl, h * ct, cw, chh, -cw * k / 2, -chh * k / 2, cw * k, chh * k); ctx.restore();
    if (mk) { ctx.filter = "none"; applyMask(ctx, mk); ctx = mainCtx; const f0 = ctx.filter; ctx.filter = "none"; ctx.drawImage(maskSc, 0, 0); ctx.filter = f0; }
    if (twp[c.id] != null) ctx.restore();
    if (c.cover) coverRect(c.cover);
    ctx.filter = "none"; ctx.globalAlpha = 1;
  }
  for (const c of S.clips.filter(c => c.track === "t" && active(c, t))) {
    const px = Math.round(cv.height * c.size / 100); ctx.font = `700 ${px}px system-ui,"Segoe UI",Tahoma,sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round"; ctx.lineWidth = px / 6;
    const an = animFx(c, t); ctx.globalAlpha = fadeF(c, t) * an.a; ctx.strokeStyle = "#000"; ctx.fillStyle = c.color; ctx.direction = /[\u0600-\u06FF]/.test(c.text) ? "rtl" : "ltr";
    const lines = c.text.split("\n"), lh = px * 1.25;
    const y0 = c.pos === "top" ? cv.height * .1 : c.pos === "mid" ? cv.height / 2 - lh * (lines.length - 1) / 2 : cv.height * .9 - lh * (lines.length - 1);
    ctx.save(); const ay = y0 + (lines.length - 1) * lh / 2; ctx.translate(cv.width / 2 + an.dx * cv.width, ay + an.dy * cv.height); ctx.scale(an.s, an.s); ctx.translate(-cv.width / 2, -ay);
    lines.forEach((l, i) => { ctx.strokeText(l, cv.width / 2, y0 + i * lh); ctx.fillText(l, cv.width / 2, y0 + i * lh); });
    ctx.restore(); ctx.globalAlpha = 1;
  }
}
function syncMedia(t) {
  for (const c of S.clips) {
    if (c.track === "t") continue;
    const a = S.assets[c.asset]; if (!a || a.kind === "image") continue;
    if (active(c, t)) {
      const e = elFor(c), tt = targetTime(c, t); if (e.el.error) continue;
      if (c.rev) { e.gain.gain.value = 0; if (!e.el.paused) e.el.pause(); if (Math.abs(e.el.currentTime - tt) > 0.03 && !e.el.seeking) e.el.currentTime = tt; continue; } // reverse: step frames by seeking (sound is reversed in the export only)
      e.gain.gain.value = c.vol * fadeF(c, t) * transGain(c, t); e.el.playbackRate = c.speed;
      // never re-seek while a seek is still running: on a phone a seek can take longer than the drift check, and re-seeking every time restarts it forever (no picture, no sound while the clock runs)
      const nowT = performance.now();
      if (e.el.paused) {
        if (nowT - (e.tPlay || 0) > 400) { e.tPlay = nowT; if (!e.el.seeking && Math.abs(e.el.currentTime - tt) > 0.05) { e.el.currentTime = tt; e.tSeek = nowT; } e.el.play().catch(() => { e.tPlay = nowT; }); }
      } else if (!e.el.seeking && nowT - (e.tSeek || 0) > 1200 && Math.abs(e.el.currentTime - tt) > 0.3) { e.el.currentTime = tt; e.tSeek = nowT; }
    } else if (els[c.id] && !els[c.id].el.paused) els[c.id].el.pause();
  }
}
let wall0 = 0, t0 = 0, onEnd = null;
let stallAt = 0;
function mediaStalled(t) { // an active clip is still seeking or has no frame yet: hold the clock so picture, sound and playhead stay together
  for (const c of S.clips) {
    if (c.track === "t" || c.rev) continue;
    const a = S.assets[c.asset]; if (!a || a.kind === "image" || !active(c, t)) continue;
    const e = els[c.id]; if (e && !e.el.error && (e.el.seeking || e.el.readyState < 2)) return true;
  }
  return false;
}
function tick() {
  if (!S.playing) return;
  if (!exporting && mediaStalled(S.t)) {
    const n = performance.now(); if (!stallAt) stallAt = n;
    if (n - stallAt < 6000) { t0 = S.t; wall0 = n; syncMedia(S.t); render(S.t); requestAnimationFrame(tick); return; }
  } else stallAt = 0;
  S.t = t0 + (performance.now() - wall0) / 1000;
  if (S.t >= total()) { S.t = total(); stop(); if (onEnd) onEnd(); return; }
  syncMedia(S.t); render(S.t); updateHead(); requestAnimationFrame(tick);
}
function play() { if (!S.clips.length) return; audio(); if (S.t >= total() - 0.05) S.t = 0; S.playing = true; t0 = S.t; wall0 = performance.now(); $("#btnPlay").innerHTML = "&#10074;&#10074;"; requestAnimationFrame(tick); }
function stop() { S.playing = false; $("#btnPlay").innerHTML = "&#9654;"; Object.values(els).forEach(e => e.el.pause()); render(S.t); updateHead(); }
function seek(t) { S.t = Math.max(0, Math.min(t, Math.max(total(), 0))); if (S.playing) { t0 = S.t; wall0 = performance.now(); } else render(S.t); updateHead(); }

// ---------- UI: assets ----------
function renderAssets() {
  const box = $("#assets"), list = Object.values(S.assets);
  box.className = list.length ? "" : "empty"; box.innerHTML = "";
  if (!list.length) { box.textContent = t("drop"); return; }
  list.forEach(a => {
    const d = document.createElement("div"); d.className = "asset"; d.title = t("moveTip");
    d.innerHTML = (a.thumb ? `<img src="${a.thumb}" draggable="false">` : `<div class="ph">${a.kind === "audio" ? "&#9835;" : "&#9654;"}</div>`) + `<div><div class="nm"></div><small>${a.kind} ${a.kind === "image" ? "" : fmt(a.dur)}</small></div>`;
    d.querySelector(".nm").textContent = a.name;
    const del = document.createElement("button"); del.className = "ovb delA"; del.textContent = "\u{1F5D1}"; del.title = t("delAsset");
    del.onclick = ev => { ev.stopPropagation(); delAsset(a.id); };
    d.appendChild(del);
    d.addEventListener("contextmenu", ev => { ev.preventDefault(); delAsset(a.id); });
    if (a.kind !== "audio") {
      const ab = document.createElement("button"); ab.className = "ovb main"; ab.textContent = "+ " + t("add");
      ab.onclick = ev => { ev.stopPropagation(); addToTimeline(a.id); document.body.classList.remove("showMedia"); }; d.appendChild(ab);
      const ob = document.createElement("button"); ob.className = "ovb"; ob.textContent = "+" + t("overlay");
      ob.onclick = ev => { ev.stopPropagation(); addToTimeline(a.id, true); document.body.classList.remove("showMedia"); }; d.appendChild(ob);
    }
    d.onclick = () => { addToTimeline(a.id); document.body.classList.remove("showMedia"); }; box.appendChild(d);
  });
  if (toolOpen === "media") renderPicker();
}
function delAsset(aid) {
  const used = S.clips.filter(c => c.asset === aid);
  if (used.length && !confirm(t("delAssetC"))) return;
  if (used.length) { S.clips = S.clips.filter(c => c.asset !== aid); if (!clipById(S.sel)) { S.sel = null; S.sels = []; } }
  const a = S.assets[aid];
  if (a) { try { URL.revokeObjectURL(a.url); } catch (e) {} a.buf = null; a.peaks = null; delete S.assets[aid]; }
  for (const k in els) if (!S.clips.some(c => c.id === k)) { try { els[k].el.pause(); } catch (e) {} delete els[k]; }
  changed(); renderAssets(); render(S.t);
}

// ---------- UI: timeline ----------
let toolOpen = null;
const mqMob = matchMedia("(max-width:820px)");
const isMob = () => mqMob.matches;
function renderTimeline() {
  tlLayout();
  const pps = S.pps, W = Math.max(total() + 10, 30) * pps;
  $("#tlInner").style.width = (W + 60) + "px";
  const ru = $("#ruler"); ru.style.width = W + "px"; ru.innerHTML = "";
  const step = pps >= 100 ? 1 : pps >= 50 ? 2 : 5;
  for (let s = 0; s * pps < W; s += step) { const e = document.createElement("span"); e.style.left = s * pps + "px"; e.textContent = fmt(s).replace(".0", ""); ru.appendChild(e); }
  document.querySelectorAll(".track").forEach(tr => {
    tr.style.width = W + "px"; tr.querySelectorAll(".clip,.tjb").forEach(x => x.remove());
    const sel = selSet();
    tr.classList.toggle("tsel", S.clips.some(c => c.track === tr.dataset.track && sel.has(c.id)));
    S.clips.filter(c => c.track === tr.dataset.track).forEach(c => {
      const e = document.createElement("div"); e.className = "clip " + c.track + (sel.has(c.id) ? " sel" : "");
      e.style.left = c.start * pps + "px"; e.style.width = Math.max(8, c.dur * pps) + "px";
      const a = S.assets[c.asset];
      if (a && a.kind === "video" && (c.track === "v" || c.track === "v2")) {
        ensureFilm(a);
        if (a.thumbs) {
          const strip = document.createElement("div"); strip.className = "thumbs";
          const clipW = c.dur * pps, tw = Math.max(20, a.thumbStep / c.speed * pps);
          for (let x = 0; x < clipW; x += tw) {
            const st = c.in + (x / pps) * c.speed;
            const idx = Math.min(a.thumbs.length - 1, Math.max(0, Math.round(st / a.thumbStep)));
            const im = document.createElement("img"); im.src = a.thumbs[idx].u; im.draggable = false;
            im.style.left = x + "px"; im.style.width = Math.ceil(Math.min(tw, clipW - x)) + 1 + "px";
            strip.appendChild(im);
          }
          e.appendChild(strip);
        }
      } else if (a && a.kind === "image" && a.thumb) { e.style.backgroundImage = "url(" + a.thumb + ")"; e.style.backgroundSize = "cover"; }
      const nm = document.createElement("span"); nm.className = "nm";
      nm.textContent = c.track === "t" ? c.text.replace(/\n/g, " ") : ((a ? a.name : "?") + " \u00B7 " + fmt(c.dur));
      e.appendChild(nm);
      e.insertAdjacentHTML("beforeend", '<i class="h l"></i><i class="h r"></i>');
      if (a && a.peaks) { const w = document.createElement("canvas"); w.className = "wf"; e.appendChild(w); drawWave(c, w); }
      e.dataset.id = c.id; tr.appendChild(e);
    });
    if (tr.dataset.track === "v" || tr.dataset.track === "v2") {
      const cs = S.clips.filter(c => c.track === tr.dataset.track).sort((a, b) => a.start - b.start);
      for (let i = 0; i + 1 < cs.length; i++) {
        const A = cs[i], B = cs[i + 1], end = A.start + A.dur;
        if (B.start < A.start + 0.05 || B.start - end > 0.25) continue;
        const on = A.tr && A.tr.t && A.tr.t !== "none";
        const b = document.createElement("button");
        b.className = "tjb" + (on ? " on" : ""); b.title = t("trans"); b.textContent = on ? "◆" : "◇";
        b.style.left = ((on ? (B.start + Math.min(end, B.start + A.tr.d)) / 2 : Math.min(end, B.start)) * pps - 9) + "px";
        b.addEventListener("pointerdown", ev => ev.stopPropagation());
        b.addEventListener("click", ev => {
          ev.stopPropagation();
          const cur = A.tr && A.tr.t !== "none" ? A.tr.t : "none";
          const ord = ["none", "dissolve", "black", "slide", "wipe"];
          applyTrans(A, ord[(ord.indexOf(cur) + 1) % ord.length], (A.tr && A.tr.d) || 1);
          commit();
        });
        tr.appendChild(b);
      }
    }
  });
  updateHead(); updateToolState();
}
// moving playhead: the strip scrolls freely, the playhead line sits at its time
const TLX = 44; // label gutter width
let tlDrag = false, scrollProg = 0;
function tlLayout() { const ti = $("#tlInner"); if (ti) { ti.style.paddingLeft = "0px"; ti.style.paddingRight = "0px"; } }
function tlGo(t) { // keep the playhead in view while playing or scrubbing
  const sc = $("#tlScroll"); if (!sc || !sc.clientWidth) return;
  const x = TLX + t * S.pps;
  let to = null;
  if (x < sc.scrollLeft + 20) to = x - 20;
  else if (x > sc.scrollLeft + sc.clientWidth - 40) to = x - sc.clientWidth + 40;
  if (to === null) return;
  scrollProg++; sc.scrollLeft = Math.max(0, to);
  requestAnimationFrame(() => { scrollProg = Math.max(0, scrollProg - 1); });
}
function updateHead() {
  const ph = $("#playhead"); if (ph) ph.style.left = (TLX + S.t * S.pps) + "px";
  $("#time").textContent = fmt(S.t) + " / " + fmt(total());
  if (!sbDrag && sb) { const T = total(); sb.value = T > 0 ? Math.round(S.t / T * 1000) : 0; }
  if (!tlDrag) tlGo(S.t);
  syncGutter();
  pinLabels();
  if (toolOpen === "poster") posterPreview();
}
function pinLabels() { // track labels stay at the left edge while the strip scrolls sideways
  const sc = $("#tlScroll"); if (!sc) return;
  const sl = sc.scrollLeft;
  document.querySelectorAll(".track .lbl").forEach(l => { l.style.transform = sl ? "translateX(" + sl + "px)" : ""; });
}
{
  const sc = $("#tlScroll");
  sc.addEventListener("scroll", pinLabels, { passive: true });
  sc.addEventListener("pointerdown", e => { if (e.pointerType === "touch") tlDrag = true; }, { capture: true, passive: true });
  const tlUp = () => { tlDrag = false; };
  window.addEventListener("pointerup", tlUp); window.addEventListener("pointercancel", tlUp);
  window.addEventListener("resize", () => tlGo(S.t));
}
function syncGutter() { // selected clip's cover + mute toggle in the label gutter
  const g = $("#clipGutter"); if (!g) return;
  const c = clipById(S.sel);
  if (!c) { g.hidden = true; return; }
  const tr = [...document.querySelectorAll(".track")].find(x => x.dataset.track === c.track);
  if (!tr) { g.hidden = true; return; }
  const wrap = $("#tlWrap").getBoundingClientRect(), r = tr.getBoundingClientRect();
  g.hidden = false; g.style.top = (r.top - wrap.top) + "px"; g.style.height = r.height + "px";
  const a = S.assets[c.asset], img = g.querySelector("img");
  if (a && a.thumb) { img.src = a.thumb; img.style.visibility = "visible"; } else img.style.visibility = "hidden";
  const mb = g.querySelector("button"), on = (c.vol || 0) > 0;
  mb.textContent = on ? "\u{1F50A}" : "\u{1F507}";
  mb.title = t(on ? "muteClip" : "unmuteClip");
  mb.classList.toggle("muted", !on);
}
// drag / trim
let drag = null, clipDownAt = 0;
$("#tlInner").addEventListener("pointerdown", ev => {
  const ce = ev.target.closest(".clip");
  if (!ce) return;
  clipDownAt = Date.now();
  const c = clipById(ce.dataset.id);
  if (selSet().has(c.id) && (ev.ctrlKey || ev.metaKey)) setSel(c.id, true); else if (!selSet().has(c.id)) setSel(c.id, false);
  let mode = ev.target.classList.contains("l") ? "l" : ev.target.classList.contains("r") ? "r" : "m";
  if (mode === "m" && ev.pointerType === "touch") mode = "maybe"; // touch: drag scrolls the strip, long-press moves the clip
  drag = { c, mode, x: ev.clientX, o: { ...c } };
  if (mode === "maybe") drag.lp = setTimeout(() => { if (drag && drag.mode === "maybe") { drag.mode = "m"; drag.moved = false; } }, 350);
  // mark selection in place: re-rendering here would destroy the node under the finger and Chrome cancels the pointer
  document.querySelectorAll(".clip.sel").forEach(x => x.classList.remove("sel"));
  ce.classList.add("sel");
  renderProps();
});
function snap(v, c) {
  const pts = [0, S.t]; S.clips.forEach(o => { if (o !== c) { pts.push(o.start, o.start + o.dur); } });
  const th = 8 / S.pps; let best = v, bd = th; for (const p of pts) if (Math.abs(p - v) < bd) { bd = Math.abs(p - v); best = p; } return best;
}
window.addEventListener("pointermove", ev => {
  if (!drag) return;
  if (twoFinger()) return;
  if (drag.mode === "maybe") {
    if (Math.abs(ev.clientX - drag.x) > 10) { clearTimeout(drag.lp); drag.mode = "scroll"; drag.sl = S.t; }
    else return;
  }
  if (drag.mode === "scroll") { seek(drag.sl + (drag.x - ev.clientX) / S.pps); return; } // drag the strip to scrub
  const { c, o } = drag, mode = drag.mode, d = (ev.clientX - drag.x) / S.pps;
  if (Math.abs(ev.clientX - drag.x) > 8) drag.moved = true;
  const isT = c.track === "t";
  if (mode === "m") c.start = Math.max(0, snap(snapEnd(o.start + d, c, o), c));
  else if (mode === "l") {
    let ns = Math.max(0, snap(o.start + d, c)); let dd = ns - o.start;
    if (!isT) dd = Math.max(dd, -o.in / o.speed);
    dd = Math.min(dd, o.dur - 0.1); c.start = o.start + dd; c.dur = o.dur - dd; if (!isT && !o.rev) c.in = o.in + dd * o.speed;
  } else { c.dur = Math.max(0.1, Math.min(snap(o.start + o.dur + d, c) - o.start, maxDur({ ...o }))); if (o.rev) { c.in = o.in + (o.dur - c.dur) * o.speed; if (c.in < 0) { c.dur += c.in / o.speed; c.in = 0; } } }
  renderTimeline(); renderProps(true); if (!S.playing) render(S.t);
});
function snapEnd(v, c, o) { const e = snap(v + o.dur, c); return e !== v + o.dur ? e - o.dur : v; }
window.addEventListener("pointerup", ev => {
  if (!drag) return;
  clearTimeout(drag.lp);
  const tap = (drag.mode === "maybe") || (drag.mode === "m" && !drag.moved && ev.pointerType === "touch");
  const dirty = drag.moved && (drag.mode === "m" || drag.mode === "l" || drag.mode === "r");
  drag = null;
  if (dirty) commit();
  renderProps();
  if (tap) { if (!isMob()) { document.body.classList.add("showProps"); document.body.classList.remove("showMedia"); } else if (toolOpen) renderToolBody(); } // phones: the tap only selects; tools live in the bottom bar
});
let bgScrubUntil = 0;
const touchPts = new Map(), pinch = { on: false, d0: 0, z0: 0 };
const twoFinger = () => touchPts.size > 1;
$("#tlScroll").addEventListener("pointerdown", ev => {
  if (twoFinger()) return;
  if (ev.target.closest(".clip,.tjb,button,input,select,.addrow")) return;
  const onRuler = !!ev.target.closest("#ruler");
  const x0 = ev.clientX, tA = S.t, rr = $("#ruler").getBoundingClientRect();
  const mv = e => {
    if (twoFinger()) return; // two fingers zoom, they never scrub
    if (Math.abs(e.clientX - x0) > 4) bgScrubUntil = Date.now() + 150;
    if (onRuler) seek((e.clientX - rr.left) / S.pps); else seek(tA + (x0 - e.clientX) / S.pps); // ruler = jump, strip = drag
  };
  mv(ev);
  const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
});

document.querySelectorAll(".track").forEach(tr => tr.addEventListener("click", ev => {
  if (Date.now() < bgScrubUntil) return;
  if (Date.now() - clipDownAt < 700) return; // the tap that selected a clip must not deselect it after the layout shifts under the finger
  if (ev.target === tr) { setSel(null, false); seek((ev.clientX - tr.getBoundingClientRect().left) / S.pps); renderTimeline(); renderProps(); }
}));

// ---------- UI: properties ----------
function row(label, html) { return `<div class="row"><label>${label}</label>${html}</div>`; }
function renderProps(light) {
  if (isMob() && toolOpen !== "props") return;
  const c = clipById(S.sel), box = isMob() ? $("#tpBody") : $("#propBody");
  if (!c) { box.className = "empty"; box.textContent = t("selectClip"); return; }
  if (light && box.dataset.for === c.id) { const s = $("#p_start"), d = $("#p_dur"); if (s) s.value = c.start.toFixed(2); if (d) d.value = c.dur.toFixed(2); return; }
  box.className = ""; box.dataset.for = c.id;
  const a = S.assets[c.asset]; let h = "";
  h += row(t("start"), `<input id="p_start" type="text" value="${c.start.toFixed(2)}">`) + row(t("duration"), `<input id="p_dur" type="text" value="${c.dur.toFixed(2)}">`);
  if (c.track === "t") {
    h += row(t("text"), `<textarea id="p_text" rows="3"></textarea>`) + row(t("size"), `<input id="p_size" type="range" min="2" max="16" step=".5" value="${c.size}">`) +
      row(t("color"), `<input id="p_color" type="color" value="${c.color}">`) +
      row(t("pos"), `<select id="p_pos">${["top", "mid", "bottom"].map(p => `<option value="${p}" ${c.pos === p ? "selected" : ""}>${t(p)}</option>`).join("")}</select>`);
  } else {
    if (a.kind !== "image") {
      h += row(t("speed"), `<select id="p_speed">${[.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4].map(s => `<option ${c.speed === s ? "selected" : ""}>${s}</option>`).join("")}</select>`);
      h += row(t("volume") + " " + Math.round(c.vol * 100) + "%", `<input id="p_vol" type="range" min="0" max="3" step=".05" value="${c.vol}">`);
      h += `<label class="chk"><input type="checkbox" id="p_aNR" ${c.aNR ? "checked" : ""}> <span>${t("aNR")}</span></label>`;
      h += `<button id="p_norm">${t("normBtn")}</button>`;
    }
    if (a.kind !== "audio") {
      h += row(t("trackSel"), `<select id="p_track"><option value="v" ${c.track === "v" ? "selected" : ""}>${t("main")}</option><option value="v2" ${c.track === "v2" ? "selected" : ""}>${t("overlay")}</option></select>`);
      h += row(t("scale"), `<input id="p_scale" type="range" min=".1" max="2" step=".05" value="${c.scale ?? 1}">`) + row(t("posx"), `<input id="p_px" type="range" min="-60" max="60" step="1" value="${c.px || 0}">`) + row(t("posy"), `<input id="p_py" type="range" min="-60" max="60" step="1" value="${c.py || 0}">`) + row(t("opacity"), `<input id="p_op" type="range" min="0" max="1" step=".05" value="${c.opacity ?? 1}">`);
      h += row(t("filter"), `<select id="p_filter">${Object.keys(FILTERS).map(f => `<option value="${f}" ${c.filter === f ? "selected" : ""}>${t(f)}</option>`).join("")}</select>`);
      h += row(t("brightness"), `<input id="p_bright" type="range" min=".4" max="1.8" step=".05" value="${c.bright}">`);
      h += `<div class="ptitle">${t("enhV")}</div>`;
      h += `<label class="chk"><input type="checkbox" id="p_sharp" ${c.vSharp ? "checked" : ""}> <span>${t("vSharp")}</span></label>`;
      h += `<label class="chk"><input type="checkbox" id="p_autoV" ${c.vAuto ? "checked" : ""}> <span>${t("vAuto")}</span></label>`;
      h += `<label class="chk"><input type="checkbox" id="p_denoise" ${c.vDenoise ? "checked" : ""}> <span>${t("vDenoise")}</span></label>`;
      h += `<div class="ptitle">${t("coverT")}</div>`;
      h += `<button id="p_coverPick">${t(c.cover ? "coverRe" : "coverPick")}</button>`;
      if (c.cover) {
        h += row(t("coverMode"), `<select id="p_coverMode"><option value="blur" ${c.cover.mode !== "pix" ? "selected" : ""}>${t("blur")}</option><option value="pix" ${c.cover.mode === "pix" ? "selected" : ""}>${t("pix")}</option></select>`);
        h += `<button id="p_coverDel">${t("coverDel")}</button>`;
      }
      h += `<div class="ptitle">${t("cropT")}</div>`;
      h += row(t("cropL"), `<input id="p_cropL" type="range" min="0" max="40" step="1" value="${Math.round((c.cropL || 0) * 100)}">`);
      h += row(t("cropR"), `<input id="p_cropR" type="range" min="0" max="40" step="1" value="${Math.round((c.cropR || 0) * 100)}">`);
      h += row(t("cropT2"), `<input id="p_cropT2" type="range" min="0" max="40" step="1" value="${Math.round((c.cropT || 0) * 100)}">`);
      h += row(t("cropB"), `<input id="p_cropB" type="range" min="0" max="40" step="1" value="${Math.round((c.cropB || 0) * 100)}">`);
      const nx = nextOnTrack(c);
      if (nx && nx.start < c.start + c.dur + 0.25) {
        const tr = c.tr || { t: "none", d: 1 };
        h += row(t("trans"), `<select id="p_tr">${["none", "dissolve", "black", "slide", "wipe"].map(x => `<option value="${x}" ${tr.t === x ? "selected" : ""}>${t(x)}</option>`).join("")}</select>`);
        if (tr.t !== "none") h += row(t("transDur"), `<input id="p_trd" type="range" min=".3" max="3" step=".1" value="${tr.d}">`);
      }
    }
  }
  h += row(t("fadeIn"), `<input id="p_fin" type="range" min="0" max="3" step=".1" value="${c.fin || 0}">`) + row(t("fadeOut"), `<input id="p_fout" type="range" min="0" max="3" step=".1" value="${c.fout || 0}">`);
  h += `<div class="btnrow"><button id="p_split">${t("split")}</button><button id="p_del2">${t("del")}</button></div>`;
  h += `<button id="p_gaps">${t("gaps")}</button>`;
  box.innerHTML = h;
  if ($("#p_text")) $("#p_text").value = c.text;
  const on = (i, f, ev = "input") => { const e = $("#" + i); if (e) e.addEventListener(ev, () => { f(e.value); render(S.t); renderTimeline(); }); };
  on("p_start", v => c.start = Math.max(0, parseFloat(v) || 0), "change");
  on("p_dur", v => c.dur = Math.max(0.1, Math.min(parseFloat(v) || c.dur, maxDur(c))), "change");
  on("p_text", v => c.text = v); on("p_size", v => c.size = +v); on("p_color", v => c.color = v); on("p_pos", v => c.pos = v, "change");
  on("p_vol", v => { c.vol = +v; if (els[c.id]) els[c.id].gain.gain.value = c.vol; e = $("#p_vol"); e.previousElementSibling.textContent = t("volume") + " " + Math.round(c.vol * 100) + "%"; });
  on("p_speed", v => { const ns = +v, srcLen = c.dur * c.speed; c.speed = ns; c.dur = Math.min(srcLen / ns, maxDur(c)); renderProps(); }, "change");
  on("p_filter", v => c.filter = v, "change"); on("p_bright", v => c.bright = +v);
  on("p_track", v => { c.track = v; renderProps(); }, "change"); on("p_scale", v => c.scale = +v); on("p_px", v => c.px = +v); on("p_py", v => c.py = +v); on("p_op", v => c.opacity = +v);
  on("p_fin", v => c.fin = +v); on("p_fout", v => c.fout = +v);
  on("p_tr", v => { applyTrans(c, v, (c.tr && c.tr.d) || 1); commit(); }, "change");
  on("p_trd", v => applyTrans(c, c.tr.t, +v, true));
  const cb = (i, f) => { const el = $("#" + i); if (el) el.addEventListener("change", () => { f(el.checked); render(S.t); renderTimeline(); }); };
  cb("p_sharp", v => c.vSharp = v); cb("p_autoV", v => c.vAuto = v); cb("p_denoise", v => c.vDenoise = v);
  cb("p_aNR", v => { c.aNR = v; if (els[c.id]) wireA(c, els[c.id]); });
  on("p_cropL", v => c.cropL = +v / 100); on("p_cropR", v => c.cropR = +v / 100); on("p_cropT2", v => c.cropT = +v / 100); on("p_cropB", v => c.cropB = +v / 100);
  on("p_coverMode", v => { if (c.cover) c.cover.mode = v; }, "change");
  const pk = $("#p_coverPick"); if (pk) pk.onclick = () => startCoverPick(c);
  const pd2 = $("#p_coverDel"); if (pd2) pd2.onclick = () => { delete c.cover; changed(); renderProps(); };
  const nb = $("#p_norm"); if (nb) nb.onclick = () => normClip(c);
  $("#p_gaps").onclick = closeGaps;
  $("#p_split").onclick = split; $("#p_del2").onclick = del;
}
// Drag a rectangle on the preview to pick the area to cover. Tiny drags cancel.
let coverPick = null;
function startCoverPick(c) {
  coverPick = c.id;
  const ov = $("#coverSel"), r = cv.getBoundingClientRect(), sr = $("#stage").getBoundingClientRect();
  ov.hidden = false;
  ov.style.left = (r.left - sr.left) + "px"; ov.style.top = (r.top - sr.top) + "px";
  ov.style.width = r.width + "px"; ov.style.height = r.height + "px";
  document.body.classList.remove("showProps");
  say(t("coverTip"));
}
{
  const ov = () => $("#coverSel"), box = () => $("#coverBox");
  let sx = 0, sy = 0, live = false;
  document.addEventListener("pointerdown", ev => {
    if (ev.target !== ov()) return;
    const r = ov().getBoundingClientRect();
    sx = ev.clientX - r.left; sy = ev.clientY - r.top; live = true;
    box().style.display = "block"; box().style.left = sx + "px"; box().style.top = sy + "px"; box().style.width = "0"; box().style.height = "0";
    ev.preventDefault();
  });
  document.addEventListener("pointermove", ev => {
    if (!live) return;
    const r = ov().getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top;
    box().style.left = Math.min(sx, mx) + "px"; box().style.top = Math.min(sy, my) + "px";
    box().style.width = Math.abs(mx - sx) + "px"; box().style.height = Math.abs(my - sy) + "px";
  });
  document.addEventListener("pointerup", ev => {
    if (!live) return; live = false;
    const o = ov(), r = o.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top;
    o.hidden = true; box().style.display = "none";
    const c = clipById(coverPick); coverPick = null;
    if (!c) return;
    const x = Math.min(sx, mx) / r.width, y = Math.min(sy, my) / r.height, w = Math.abs(mx - sx) / r.width, h = Math.abs(my - sy) / r.height;
    if (w < 0.02 || h < 0.02) return;
    c.cover = { x: Math.max(0, x), y: Math.max(0, y), w: Math.min(1 - Math.max(0, x), w), h: Math.min(1 - Math.max(0, y), h), mode: (c.cover && c.cover.mode) || "blur" };
    changed(); renderProps();
  });
}
var e; // legacy scratch used in volume label
const say = s => { const m = $("#exportMsg"); m.hidden = false; m.textContent = s; };
// Approximate BS.1770 loudness (K-weighting lite: high-shelf + high-pass, mono sum, no gating).
async function loudnessLUFS(buf) {
  const oc = new OfflineAudioContext(1, buf.length, buf.sampleRate);
  const s = oc.createBufferSource(); s.buffer = buf;
  const shelf = oc.createBiquadFilter(); shelf.type = "highshelf"; shelf.frequency.value = 1500; shelf.gain.value = 4;
  const hp = oc.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 38;
  s.connect(shelf); shelf.connect(hp); hp.connect(oc.destination); s.start();
  const out = await oc.startRendering();
  const d = out.getChannelData(0); let sum = 0;
  for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
  const ms = sum / Math.max(1, d.length);
  return ms > 0 ? -0.691 + 10 * Math.log10(ms) : -70;
}
// One-tap loudness normalization: measures the clip, sets its volume so it lands near -16 LUFS.
let normBusy = false;
function toast(msg, bad) { let el = $("#coverToast"); if (!el) { el = document.createElement("div"); el.id = "coverToast"; document.body.appendChild(el); } el.textContent = msg; el.classList.toggle("bad", !!bad); el.classList.add("show"); clearTimeout(coverToast.t); coverToast.t = setTimeout(() => el.classList.remove("show"), bad ? 4500 : 3200); }
async function normClip(c, btn) {
  const a = S.assets[c.asset]; if (!a || a.kind === "image" || normBusy) return;
  normBusy = true;
  const btns = [...document.querySelectorAll("#p_norm, #q_norm")], lab = t("normBtn");
  btns.forEach(x => { x.disabled = true; x.textContent = t("normBusy"); x.classList.add("busy"); });
  toast(t("normBusy"));
  await new Promise(r => setTimeout(r, 30)); // let the busy state paint before the heavy work
  try {
    if (!a.buf) {
      if (a.file && a.file.size > MAXDECODE()) throw new Error("big");
      a.buf = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await (await fetch(a.url)).arrayBuffer());
    }
    if (!a.buf || !a.buf.length) throw new Error("noaudio");
    const lufs = await loudnessLUFS(a.buf);
    if (!(lufs > -69)) throw new Error("silent");
    const old = c.vol;
    c.vol = Math.min(3, Math.max(0.05, Math.round(Math.pow(10, (-16 - lufs) / 20) * 20) / 20));
    if (els[c.id]) els[c.id].gain.gain.value = c.vol;
    commit();
    toast("\u2713 " + t("normDone") + Math.round(c.vol * 100) + "% (" + Math.round(old * 100) + "% \u2192 " + Math.round(c.vol * 100) + "%)");
    say(t("normDone") + Math.round(c.vol * 100) + "%");
  } catch (err) {
    console.warn("normalize failed", err);
    toast(t(err.message === "big" ? "normBig" : err.message === "silent" ? "normSilent" : "normFail"), true);
    say(t("normFail"));
  } finally {
    normBusy = false;
    document.querySelectorAll("#p_norm, #q_norm").forEach(x => { x.disabled = false; x.textContent = lab; x.classList.remove("busy"); });
    renderProps(); if (toolOpen === "audio") renderToolBody(); // refresh slider + label so the change is visible
  }
}

const H = { stack: [JSON.stringify([])], i: 0 };
function commit() { scheduleSave(); const j = JSON.stringify(S.clips); if (j === H.stack[H.i]) return; H.stack = H.stack.slice(0, H.i + 1); H.stack.push(j); if (H.stack.length > 100) H.stack.shift(); H.i = H.stack.length - 1; }
function undoTo(i) { if (i < 0 || i >= H.stack.length) return; stop(); H.i = i; S.clips = JSON.parse(H.stack[i]); if (!clipById(S.sel)) { S.sel = null; S.sels = []; } renderTimeline(); renderProps(); render(S.t); }
function changed() { commit(); renderTimeline(); renderProps(); render(S.t); }

// ---------- export ----------
async function doExport() {
  if (!S.clips.length) return;
  stop(); audio(); exporting = true;
  const types = ["video/mp4;codecs=avc1,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
  const mime = types.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)); if (!mime) { alert(t("noSupport")); return; }
  const stream = cv.captureStream(30); exportDest.stream.getAudioTracks().forEach(tk => stream.addTrack(tk));
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 }), chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const msg = $("#exportMsg"); msg.hidden = false; msg.textContent = t("exporting");
  exportRec = rec; const fin = new Promise(r => rec.onstop = r);
  S.t = 0; rec.start(250);
  onEnd = () => { onEnd = null; setTimeout(() => rec.stop(), 400); };
  const prog = setInterval(() => msg.textContent = t("exporting") + " " + Math.round(100 * S.t / total()) + "%", 500);
  play(); await fin; clearInterval(prog); exporting = false; exportRec = null;
  if (expCancel) { onEnd = null; stop(); return; }
  const ext = mime.startsWith("video/mp4") ? "mp4" : "webm"; let blob = new Blob(chunks, { type: mime.split(";")[0] });
  if (ext === "webm" && window.ysFixWebmDuration) blob = await new Promise(r => ysFixWebmDuration(blob, total() * 1000, r, { logger: false }));
  const u = URL.createObjectURL(blob), a = document.createElement("a"); a.href = u; a.download = "cutline-export." + ext; a.click();
  msg.textContent = t("done") + " (" + ext + ", " + (blob.size / 1e6).toFixed(1) + " MB)";
  window.__lastExport = { ext, size: blob.size, url: u, w: cv.width, h: cv.height };
}

// ---------- wiring ----------
$("#btnImport").onclick = () => $("#file").click();
$("#file").onchange = e => { addFiles([...e.target.files]); e.target.value = ""; };
$("#btnText").onclick = () => addText();
$("#btnSrt").onclick = () => $("#srtFile").click();
$("#btnCover").onclick = () => { document.body.classList.remove("showMore"); showTool("poster"); };
$("#coverFile").onchange = $("#coverFile").oninput = e => { const f = e.target.files && e.target.files[0]; if (!f || coverPending) return; readCoverFile(f).finally(() => { try { e.target.value = ""; } catch (x) {} }); };
$("#srtFile").onchange = async e => { const f = e.target.files[0]; if (f) parseSrt(await f.text()); e.target.value = ""; };
$("#propBody").addEventListener("change", commit);
$("#btnUndo").onclick = () => undoTo(H.i - 1); $("#btnRedo").onclick = () => undoTo(H.i + 1);
$("#btnFull").onclick = () => { const el = $("#stage"); if (document.fullscreenElement) document.exitFullscreen(); else { const rq = el.requestFullscreen || el.webkitRequestFullscreen; if (rq) rq.call(el); } };
$("#btnPlay").onclick = () => S.playing ? stop() : play();
const updPQ = () => $("#btnPQ").classList.toggle("on", S.pvFast);
$("#btnPQ").onclick = () => { S.pvFast = !S.pvFast; localStorage.setItem("cutline.pvFast", S.pvFast ? "1" : "0"); updPQ(); render(S.t); };
updPQ();
$("#btnSplit").onclick = split; $("#btnDel").onclick = del; $("#btnExport").onclick = ev => openExpMenu(ev.currentTarget);
const langSel = $("#langSel");
for (const [code, name] of Object.entries(LANGS)) { const o = document.createElement("option"); o.value = code; o.textContent = name; langSel.appendChild(o); }
langSel.value = lang;
langSel.onchange = () => { lang = langSel.value; localStorage.setItem("cutline.lang", lang); applyLang(); document.body.classList.remove("showMore"); };
$("#btnMore").onclick = e => { e.stopPropagation(); document.body.classList.toggle("showMore"); document.body.classList.remove("showTrMore"); };
$("#btnTrMore").onclick = e => { e.stopPropagation(); document.body.classList.toggle("showTrMore"); document.body.classList.remove("showMore"); };
document.addEventListener("pointerdown", e => { if (!e.target.closest("#hdrMore,#btnMore")) document.body.classList.remove("showMore"); if (!e.target.closest("#trMore,#btnTrMore")) document.body.classList.remove("showTrMore"); });
$("#aspect").onchange = e => { const [w, h] = e.target.value.split("x"); cv.width = +w; cv.height = +h; render(S.t); };
window.addEventListener("keydown", e => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undoTo(e.shiftKey ? H.i + 1 : H.i - 1); return; }
  if (e.code === "Space") { e.preventDefault(); S.playing ? stop() : play(); }
  else if (e.key === "s" || e.key === "S") split();
  else if (e.key === "Delete" || e.key === "Backspace") del();
  else if (e.key === "ArrowLeft") seek(S.t - 1 / 30); else if (e.key === "ArrowRight") seek(S.t + 1 / 30);
});
document.body.addEventListener("dragover", e => e.preventDefault());
document.body.addEventListener("drop", e => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });
window.__S = S; window.__proj = { kfAt, targetTime, freezeFrame, loadProject, saveAuto, setZoom, buildProjectBlob, openProjectFile, applyTrans, transIn, transOut }; // for tests
applyLang(); tlLayout(); renderTimeline(); render(0);

// ---------- waveform ----------
const MAXDECODE = () => (window.__maxDecodeMB || 400) * 1e6;
async function peaks(a) {
  try {
    if (a.file && a.file.size > MAXDECODE()) return;
    const buf = await (await fetch(a.url)).arrayBuffer(); if (buf.byteLength > 300e6) return;
    const d = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf), ch = d.getChannelData(0), n = Math.min(4000, Math.ceil(d.duration * 40)), out = new Float32Array(n), step = ch.length / n;
    for (let i = 0; i < n; i++) { let m = 0; const e = Math.min(ch.length, (i + 1) * step | 0); for (let j = i * step | 0; j < e; j += 8) m = Math.max(m, Math.abs(ch[j])); out[i] = m; }
    a.peaks = out; a.pd = d.duration; a.buf = d; renderTimeline();
  } catch (e) { /* no audio track */ }
}
function drawWave(c, cvs) {
  const a = S.assets[c.asset]; if (!a || !a.peaks) return;
  const w = cvs.width = Math.max(8, c.dur * S.pps | 0), h = cvs.height = 48, g = cvs.getContext("2d"), n = a.peaks.length;
  g.fillStyle = "#ffffffa0";
  for (let x = 0; x < w; x++) { const ts = c.in + (x / S.pps) * c.speed, k = Math.min(n - 1, ts / a.pd * n | 0), v = Math.min(1, a.peaks[k] * 1.4 * (c.vol || 1)); g.fillRect(x, h / 2 - v * h / 2, 1, Math.max(1, v * h)); }
}

// ---------- fast export (WebCodecs, faster than real time when the device allows) ----------
window.addEventListener("beforeunload", e => { if (exporting) { e.preventDefault(); e.returnValue = ""; } });
async function pickFormat() {
  if (!window.VideoEncoder || !window.AudioEncoder || !window.OffscreenCanvas) return null;
  const W = cv.width, H = cv.height, vb = Math.round(W * H * 30 * 0.12);
  const vcfg = c => ({ codec: c, width: W, height: H, bitrate: vb, framerate: 30 });
  const ok = async (kind, cfg) => { try { return (await (kind === "v" ? VideoEncoder : AudioEncoder).isConfigSupported(cfg)).supported; } catch (e) { return false; } };
  const aac = { codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 }, opus = { codec: "opus", sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 };
  const force = window.__forceFmt;
  if (force !== "webm") for (const c of ["avc1.640034", "avc1.640028", "avc1.64001f", "avc1.42001f"])
    if (await ok("v", vcfg(c)) && await ok("a", aac)) return { ext: "mp4", v: vcfg(c), a: aac, vc: "avc", ac: "aac" };
  if (force === "mp4opus") for (const c of ["avc1.640028", "avc1.64001f"]) if (await ok("v", vcfg(c)) && await ok("a", opus)) return { ext: "mp4", v: vcfg(c), a: opus, vc: "avc", ac: "opus" };
  for (const c of ["vp09.00.40.08", "vp09.00.10.08", "vp8"]) if (await ok("v", vcfg(c)) && await ok("a", opus)) return { ext: "webm", v: vcfg(c), a: opus, vc: c.startsWith("vp09") ? "vp9" : "vp8", ac: "opus" };
  return null;
}
let expH = 0; // 0 = project size, otherwise target height in px
function expDims(h) {
  if (!h) return [cv.width, cv.height];
  const k = h / cv.height, w = Math.max(2, Math.round(cv.width * k / 2) * 2);
  return [w, h];
}
function openExpMenu(anchor) {
  const m = $("#expMenu"); if (!m) return;
  const opts = [[0, t("qProject")], [1080, "1080p"], [720, "720p"], [480, "480p"], [360, "360p"]];
  m.innerHTML = `<div class="emTitle">${t("expQ")}</div>` + opts.map(([h, label]) => {
    const [w2, h2] = expDims(h);
    return `<button class="emOpt${h === expH ? " on" : ""}" data-h="${h}"><span>${label}</span><small>${w2}\u00D7${h2}</small></button>`;
  }).join("") + `<button class="emOpt emChk${S.enhQ ? " on" : ""}" data-enh="1"><span>${t("enhQ")}</span><small>${S.enhQ ? "ON" : "OFF"}</small></button>` + (S.enhQ ? `<div class="emNote">${t("enhSlow")}</div>` : "") +
    `<button class="emOpt emCover" data-cover="1"><span>${t("poster")}</span><small>${S.poster ? (S.poster.img ? "\u2713" : fmt(S.poster.t)) : "+"}</small></button>`;
  m.hidden = false;
  const r = anchor.getBoundingClientRect(), mh = m.offsetHeight || 200;
  m.style.left = Math.max(8, Math.min(window.innerWidth - (m.offsetWidth || 220) - 8, r.left + r.width / 2 - (m.offsetWidth || 220) / 2)) + "px";
  if (r.bottom + 6 + mh > window.innerHeight) m.style.top = Math.max(8, r.top - mh - 6) + "px"; else m.style.top = (r.bottom + 6) + "px";
  m.querySelectorAll(".emOpt").forEach(b => b.onclick = ev => {
    ev.stopPropagation();
    if (b.dataset.enh) { S.enhQ = !S.enhQ; localStorage.setItem("cutline.enhQ", S.enhQ ? "1" : "0"); openExpMenu(anchor); return; }
    if (b.dataset.cf) { S.coverFirst = !S.coverFirst; scheduleSave(); openExpMenu(anchor); return; }
    if (b.dataset.cover) { m.hidden = true; showTool("poster"); return; }
    expH = +b.dataset.h; m.hidden = true; exportAuto();
  });
}
document.addEventListener("pointerdown", ev => { const m = $("#expMenu"); if (m && !m.hidden && !ev.target.closest("#expMenu")) m.hidden = true; }, true);
async function _exportAuto() {
  if (exporting || !S.clips.length) return;
  const ow = cv.width, oh = cv.height;
  if (expH) { const [w2, h2] = expDims(expH); cv.width = w2; cv.height = h2; render(S.t); }
  try {
    stop(); const f = await pickFormat();
    if (!f) { const m = $("#exportMsg"); m.hidden = false; m.textContent = t("noFast"); return await doExport(); }
    exporting = true;
    try { await fastExport(f); } catch (e) {
      if (!expCancel) { console.error(e); $("#exportMsg").textContent = t("exportFail") + (e.message || e); }
    }
    exporting = false;
  } finally { if (expH) { cv.width = ow; cv.height = oh; render(S.t); } }
}
const mixNotes = { big: 0, bad: 0 };
async function mixAudio(dur) {
  const SR = 48000, oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(dur * SR)), SR);
  mixNotes.big = 0; mixNotes.bad = 0;
  for (const c of S.clips) {
    if (c.track === "t") continue; const a = S.assets[c.asset]; if (!a || a.kind === "image") continue;
    if (a.file && a.file.size > MAXDECODE()) { mixNotes.big++; continue; }
    if (!a.buf) { try { a.buf = await new OfflineAudioContext(2, 1, SR).decodeAudioData(await (await fetch(a.url)).arrayBuffer()); } catch (e) { mixNotes.bad++; continue; } }
    const src = oc.createBufferSource(), g = oc.createGain(), end = c.start + c.dur;
    if (!c.rev) src.buffer = a.buf; src.playbackRate.value = c.speed;
    const inc = transIn(c), out = transOut(c);
    let lt = -1;
    const setV = (v, tm) => { tm = Math.max(tm, lt + .001); g.gain.setValueAtTime(v, tm); lt = tm; };
    const ramp = (v, tm) => { tm = Math.max(tm, lt + .001); g.gain.linearRampToValueAtTime(v, tm); lt = tm; };
    setV(inc || c.fin > 0 ? 0 : c.vol, inc ? inc.w0 : c.start);
    if (inc) { if (inc.type === "black") { setV(0, (inc.w0 + inc.w1) / 2); ramp(c.vol, inc.w1); } else ramp(c.vol, inc.w1); }
    else if (c.fin > 0) ramp(c.vol, c.start + c.fin);
    if (out) { setV(c.vol, out.w0); if (out.type === "black") ramp(0, (out.w0 + out.w1) / 2); else ramp(0, out.w1); }
    else if (c.fout > 0) { setV(c.vol, Math.max(c.start + (c.fin || 0), end - c.fout)); ramp(0, end); }
    let node = src;
    if (c.aNR) {
      const hp = oc.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 100;
      const lp = oc.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 9000;
      const cp = oc.createDynamicsCompressor(); cp.threshold.value = -24; cp.knee.value = 12; cp.ratio.value = 2.5;
      src.connect(hp); hp.connect(lp); lp.connect(cp); node = cp;
    }
    let inOff = c.in;
    if (c.rev) { // reversed copy of just this clip's slice
      const sr = a.buf.sampleRate, s0 = Math.floor(c.in * sr), nn = Math.max(1, Math.min(a.buf.length - s0, Math.floor(c.dur * c.speed * sr)));
      const rb = oc.createBuffer(a.buf.numberOfChannels, nn, sr);
      for (let ch = 0; ch < rb.numberOfChannels; ch++) { const sd = a.buf.getChannelData(ch), dd = rb.getChannelData(ch); for (let i = 0; i < nn; i++) dd[i] = sd[s0 + nn - 1 - i] || 0; }
      src.buffer = rb; inOff = 0;
    }
    node.connect(g); g.connect(oc.destination); src.start(c.start, inOff, c.dur * c.speed);
  }
  return oc.startRendering();
}
async function seekAll(tm, skip) {
  const jobs = [];
  for (const c of S.clips) {
    if (!isV(c) || !active(c, tm)) continue; const a = S.assets[c.asset]; if (!a || a.kind !== "video" || (skip && skip[c.id]) || badClip[c.id]) continue;
    const el = elFor(c).el, tt = targetTime(c, tm);
    for (let k = 0; el.readyState < 2 && !el.error && k < 500; k++) { if (k === 0) el.load(); await new Promise(r => setTimeout(r, 10)); }
    if (el.readyState < 2 || el.error) { badClip[c.id] = 1; continue; }
    if (Math.abs(el.currentTime - tt) > 0.0005) jobs.push(new Promise(r => { const d = () => r(); el.addEventListener("seeked", d, { once: true }); setTimeout(r, 3000); el.currentTime = tt; }));
  }
  await Promise.all(jobs);
}
async function fastExport(f) {
  const msg = $("#exportMsg"); msg.hidden = false;
  const fps = 30, dur = total(), n = Math.ceil(dur * fps), W = cv.width, H = cv.height, t0w = performance.now();
  const lead = 0, /* a chosen cover is never rendered into the video */ LF = lead * fps; // cover shown as the first second of the video
  msg.textContent = t("rendering") + " (audio)...";
  const ab = await mixAudio(dur);
  let muxer;
  if (f.ext === "mp4") muxer = new Mp4Muxer.Muxer({ target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: "avc", width: W, height: H }, audio: { codec: f.ac, numberOfChannels: 2, sampleRate: 48000 }, fastStart: "in-memory" });
  else muxer = new WebMMuxer.Muxer({ target: new WebMMuxer.ArrayBufferTarget(), video: { codec: f.vc === "vp9" ? "V_VP9" : "V_VP8", width: W, height: H, frameRate: fps }, audio: { codec: "A_OPUS", numberOfChannels: 2, sampleRate: 48000 } });
  let err = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => err = e });
  venc.configure(f.v);
  const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => err = e });
  aenc.configure(f.a);
  const srcs = {}, used = { dec: 0, seek: 0 };
  const ch = [ab.getChannelData(0), ab.getChannelData(ab.numberOfChannels > 1 ? 1 : 0)], CH = 48000;
  if (lead) { const ad = new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: 48000 * lead, numberOfChannels: 2, timestamp: 0, data: new Float32Array(48000 * lead * 2) }); aenc.encode(ad); ad.close(); }
  for (let o = 0; o < ab.length; o += CH) {
    const len = Math.min(CH, ab.length - o), d = new Float32Array(len * 2); d.set(ch[0].subarray(o, o + len), 0); d.set(ch[1].subarray(o, o + len), len);
    const ad = new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: len, numberOfChannels: 2, timestamp: Math.round((o + 48000 * lead) * 1e6 / 48000), data: d });
    aenc.encode(ad); ad.close();
  }
  if (lead) { // paint the cover once, encode it for the first second
    if (S.poster.img) { const im = coverImg(); for (let k = 0; im && k < 200 && !(im.complete && im.naturalWidth); k++) await new Promise(r => setTimeout(r, 10)); ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H); if (im && im.naturalWidth) drawCoverFit(ctx, im, W, H); }
    else { await seekAll(S.poster.t, {}); render(S.poster.t); }
    for (let k = 0; k < LF; k++) { const fr = new VideoFrame(cv, { timestamp: Math.round(k * 1e6 / fps), duration: Math.round(1e6 / fps) }); venc.encode(fr, { keyFrame: k === 0 }); fr.close(); while (venc.encodeQueueSize > 8) await new Promise(r => setTimeout(r, 5)); }
  }
  const cl = () => { try { Object.values(srcs).forEach(x => x && x.close()); } catch (e) {} try { venc.close(); } catch (e) {} try { aenc.close(); } catch (e) {} try { muxer = null; } catch (e) {} };
  for (let i = 0; i < n; i++) {
    if (expCancel) { cl(); throw new Error("cancel"); }
    if (err) throw err;
    const tm = i / fps, ov = {}, skip = {};
    for (const c of S.clips) {
      if (!isV(c) || !active(c, tm)) continue; const a = S.assets[c.asset]; if (!a || a.kind !== "video") continue;
      if (srcs[c.id] === undefined) { const dm = c.rev ? null : await demux(a); srcs[c.id] = dm ? new FrameSrc(c, dm) : null; if (dm) used.dec++; else used.seek++; }
      if (srcs[c.id]) { skip[c.id] = 1; ov[c.id] = await srcs[c.id].frameAt(targetTime(c, tm)); }
    }
    for (const k in srcs) if (srcs[k] && !skip[k] && !srcs[k].closed && tm >= clipById(k)?.start + clipById(k)?.dur) srcs[k].close();
    await seekAll(tm, skip); render(tm, ov);
    const fr = new VideoFrame(cv, { timestamp: Math.round((i + LF) * 1e6 / fps), duration: Math.round(1e6 / fps) });
    venc.encode(fr, { keyFrame: i % 60 === 0 }); fr.close();
    while (venc.encodeQueueSize > 8) await new Promise(r => setTimeout(r, 5));
    if (i % 5 === 0) { msg.textContent = t("rendering") + " " + Math.round(100 * i / n) + "%"; S.t = tm; updateHead(); await new Promise(r => setTimeout(r)); }
  }
  Object.values(srcs).forEach(x => x && x.close());
  await venc.flush(); await aenc.flush(); venc.close(); aenc.close(); muxer.finalize();
  if (expCancel) { cl(); throw new Error("cancel"); }
  const blob = new Blob([muxer.target.buffer], { type: f.ext === "mp4" ? "video/mp4" : "video/webm" });
  const u = URL.createObjectURL(blob), a = document.createElement("a"); a.href = u; a.download = "cutline-export." + f.ext; a.click();
  const secs = (performance.now() - t0w) / 1000;
  const notes = [];
  const nb = Object.keys(badClip).length; if (nb) notes.push(nb + " " + t("skipped"));
  if (mixNotes.big) notes.push(mixNotes.big + " " + t("skipBig"));
  if (mixNotes.bad) notes.push(mixNotes.bad + " " + t("skipBad"));
  msg.textContent = t("done") + " (" + f.ext.toUpperCase() + ", " + (blob.size / 1e6).toFixed(1) + " MB, " + secs.toFixed(1) + "s for " + dur.toFixed(1) + "s video)" + (notes.length ? " - " + notes.join("; ") : "");
  window.__lastExport = { used, lead, ext: f.ext, size: blob.size, url: u, secs, dur, ac: f.ac, vc: f.vc, w: W, h: H };
}

// ---------- demux + WebCodecs decode (MP4/MOV sources) ----------
let MB = null;
async function demux(a) {
  if (a.dmx !== undefined) return a.dmx;
  a.dmx = null;
  try {
    if (!window.VideoDecoder || !a.file || a.file.size > 1.5e9) return null;
    MB = MB || await import("./mp4box.all.mjs");
    const ab = await a.file.arrayBuffer(); ab.fileStart = 0;
    const f = MB.createFile(), samples = []; let tr = null;
    await new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error("demux timeout")), 20000);
      f.onError = e => { clearTimeout(to); rej(e); }; f.onSamples = (id, u, ss) => { for (const x of ss) samples.push(x); };
      f.onReady = info => { tr = info.videoTracks[0]; if (!tr) { clearTimeout(to); return rej(new Error("no video track")); } f.setExtractionOptions(tr.id, null, { nbSamples: 1e7 }); f.start(); clearTimeout(to); res(); };
      f.appendBuffer(ab); f.flush();
    });
    if (!tr || samples.length < tr.nb_samples) return null;
    const trak = f.getTrackById(tr.id), e = trak.mdia.minf.stbl.stsd.entries[0], box = e.avcC || e.hvcC;
    let desc; if (box) { const ds = new MB.DataStream(); box.write(ds); desc = new Uint8Array(ds.buffer, 8); }
    const cfg = { codec: tr.codec, codedWidth: tr.video.width, codedHeight: tr.video.height }; if (desc) cfg.description = desc;
    if (!(await VideoDecoder.isConfigSupported(cfg)).supported) return null;
    const m = trak.tkhd.matrix, ang = Math.round(Math.atan2(m[1], m[0]) * 180 / Math.PI), rot = ((ang % 360) + 360) % 360;
    let org = Infinity; for (const x of samples) org = Math.min(org, x.cts);
    return a.dmx = { samples, cfg, rot: [0, 90, 180, 270].includes(rot) ? rot : 0, org: org / samples[0].timescale, ts: samples[0].timescale };
  } catch (e) { console.warn("demux failed, using seek fallback", e); return null; }
}
class FrameSrc {
  constructor(c, dm) {
    this.dm = dm; this.q = []; this.done = false; this.closed = false; this.flushed = false; this.wake = null;
    const sm = dm.samples, ts = dm.ts, s0 = (c.in + dm.org) * ts; this.endTs = (c.in + c.dur * c.speed + dm.org + 1) * ts; this.org = dm.org;
    let p = 0, best = -Infinity; sm.forEach((x, i) => { if (x.cts <= s0 + 1 && x.cts > best) { best = x.cts; p = i; } });
    let j = p; while (j > 0 && !sm[j].is_sync) j--; this.i = j;
    this.dec = new VideoDecoder({ output: fr => { if (this.closed) fr.close(); else { this.q.push(fr); if (this.wake) this.wake(); } }, error: e => { this.err = e; this.done = true; } });
    this.dec.configure(dm.cfg);
  }
  async pump() {
    const sm = this.dm.samples; let fed = 0;
    while (this.i < sm.length && this.dec.decodeQueueSize < 6 && fed < 4) {
      const x = sm[this.i];
      if (x.dts > this.endTs) { this.i = sm.length; break; }
      this.dec.decode(new EncodedVideoChunk({ type: x.is_sync ? "key" : "delta", timestamp: Math.round(x.cts * 1e6 / x.timescale), duration: Math.round(x.duration * 1e6 / x.timescale), data: x.data })); this.i++; fed++;
    }
    if (this.i >= sm.length && !this.flushed) { this.flushed = true; try { await this.dec.flush(); } catch (e) {} this.done = true; return; }
    await new Promise(r => { this.wake = r; setTimeout(r, 15); });
  }
  async frameAt(sec) {
    const tgt = (sec + this.org) * 1e6;
    for (;;) {
      while (this.q.length > 1 && this.q[1].timestamp <= tgt) this.q.shift().close();
      if (this.q.length > 1 || this.done) break;
      await this.pump();
    }
    return this.q[0] || null;
  }
  close() { if (this.closed) return; this.closed = true; this.q.forEach(f => f.close()); this.q = []; try { this.dec.close(); } catch (e) {} }
}

// ---------- save / open project (single .cutline file on the device) ----------
const MAGIC = "CUTLINE1";
async function buildProjectBlob() {
  const assets = Object.values(S.assets); let off = 0;
  const meta = assets.map(a => { const m = { id: a.id, name: a.name, kind: a.kind, type: a.file.type, size: a.file.size, off }; off += a.file.size; return m; });
  const hb = new TextEncoder().encode(JSON.stringify({ v: 1, clips: S.clips, assets: meta, size: [cv.width, cv.height], poster: S.poster || null, coverFirst: !!S.coverFirst }));
  const len = new Uint8Array(8); new DataView(len.buffer).setUint32(0, hb.length, true);
  return new Blob([new TextEncoder().encode(MAGIC), len, hb, ...assets.map(a => a.file)], { type: "application/octet-stream" });
}
async function openProjectFile(file) {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (new TextDecoder().decode(head.slice(0, 8)) !== MAGIC) throw new Error("bad");
  const hl = new DataView(head.buffer, 8, 8).getUint32(0, true);
  const P = JSON.parse(await file.slice(16, 16 + hl).text()), base = 16 + hl;
  const files = P.assets.map(m => new File([file.slice(base + m.off, base + m.off + m.size)], m.name, { type: m.type }));
  return loadProject(P, files);
}
async function loadProject(P, files) {
  stop(); Object.values(els).forEach(e => e.el.pause()); for (const k in els) delete els[k];
  S.assets = {}; S.clips = []; S.sel = null; S.t = 0;
  await addFiles(files, P.assets.map(m => m.id));
  S.clips = P.clips; S.clips.forEach(c => { const n = parseInt(String(c.id).slice(1)); if (n >= uid) uid = n + 1; });
  Object.keys(S.assets).forEach(k => { const n = parseInt(k.slice(1)); if (n >= uid) uid = n + 1; });
  if (P.size) { cv.width = P.size[0]; cv.height = P.size[1]; $("#aspect").value = P.size.join("x"); }
  S.poster = P.poster || null; S.coverFirst = false;
  H.stack = [JSON.stringify(S.clips)]; H.i = 0;
  renderAssets(); renderTimeline(); renderProps(); render(0);
}
$("#btnSave").onclick = async () => {
  const b = await buildProjectBlob(), u = URL.createObjectURL(b), a = document.createElement("a");
  a.href = u; a.download = "project.cutline"; a.click(); const m = $("#exportMsg"); m.hidden = false; m.textContent = t("saved") + " (" + (b.size / 1e6).toFixed(1) + " MB)";
};
$("#btnOpen").onclick = () => $("#projFile").click();
$("#projFile").onchange = async e => { const f = e.target.files[0]; e.target.value = ""; if (!f) return; const m = $("#exportMsg"); m.hidden = false; try { await openProjectFile(f); m.textContent = t("opened"); } catch (err) { m.textContent = t("badFile"); } };
// ---------- mobile tool bar + docked panels ----------
const TOOLS = [
  ["media", "\u25A4", "mediaBtn"], ["split", "\u2702", "split", "act"], ["speed", "\u23E9", "speed"], ["delete", "\u{1F5D1}", "del", "act"],
  ["start", "\u21E5", "tStart"], ["dur", "\u2194", "tDur"], ["pos", "\u271B", "tPos"], ["opacity", "\u25D0", "tOpa"],
  ["audio", "\u266B", "tbAudio"], ["text", "T", "text"], ["overlay", "\u29C9", "overlay"], ["trans", "\u25C7", "trans"],
  ["motion", "\u2922", "motionT"], ["time", "\u23EA", "timeT"], ["fx", "\u263C", "filter"], ["adj", "\u{1F39A}", "tAdj"], ["mask", "\u25D0", "tMask"], ["anim", "\u2728", "tAnim"], ["cap", "\u{1F4AC}", "tCap"], ["enh", "\u26A1", "enhV"], ["crop", "\u2B1A", "cropT"], ["cover", "\u25A9", "coverT"], ["poster", "\u{1F5BC}", "poster"],
  ["aspect", "\u25AD", "aspectT"], ["props", "\u2261", "props"], ["view", "\u26F6", "tbView"], ["export", "\u2912", "export", "act"]
];
function buildToolBar() {
  const bar = $("#toolBar"); if (!bar) return; bar.innerHTML = "";
  for (const [id, ic, k, kind] of TOOLS) {
    const b = document.createElement("button"); b.dataset.tool = id;
    b.innerHTML = `<span class="ti">${ic}</span><span class="tl">${t(k)}</span>`;
    b.onclick = () => toolTap(id, kind);
    bar.appendChild(b);
  }
  updateToolState();
}
function toolTap(id, kind) {
  if (kind === "act") {
    if (id === "delete") { if (S.sel) del(); }
    else if (id === "split") { split(); }
    else if (id === "export") { const b = document.querySelector('#toolBar button[data-tool="export"]'); openExpMenu(b || $("#btnExport")); }
    return;
  }
  // desktop already shows the full Properties panel on the right, so the tool points at it
  if (id === "props" && !isMob()) { showTool(null); flashProps(); return; }
  showTool(toolOpen === id ? null : id);
}
function flashProps() {
  const p = $("#props"); if (!p) return;
  p.classList.add("flash"); clearTimeout(flashProps.tm);
  flashProps.tm = setTimeout(() => p.classList.remove("flash"), 1400);
}
function updateToolState() {
  const b = document.querySelector('#toolBar button[data-tool="delete"]');
  if (b) b.disabled = !S.sel;
}
function showTool(id) {
  toolOpen = id;
  document.querySelectorAll("#toolBar button").forEach(b => b.classList.toggle("on", b.dataset.tool === id));
  const p = $("#toolPanel");
  if (!id) { p.hidden = true; return; }
  p.hidden = false;
  $("#tpTitle").textContent = t(TOOLS.find(x => x[0] === id)[2]);
  renderToolBody();
}
const on2 = (i, f, ev = "input") => { const e = $("#" + i); if (e) e.addEventListener(ev, () => { f(e.value); render(S.t); renderTimeline(); }); };

// ---------- voiceover + extract audio ----------
let voRec = null, voTick = null;
const voHtml = () => `<div class="btnrow"><button id="q_vo" class="${voRec ? "rec" : ""}">${voRec ? "\u23F9 " + t("voStop") + " " + fmtDur((Date.now() - voRec.t0) / 1000) : "\u23FA " + t("voRec")}</button></div>`;
function bindVo() {
  const b = $("#q_vo"); if (!b) return; b.onclick = toggleVO;
  clearInterval(voTick); if (voRec) voTick = setInterval(() => { const e = $("#q_vo"); if (!e || !voRec) { clearInterval(voTick); return; } e.textContent = "\u23F9 " + t("voStop") + " " + fmtDur((Date.now() - voRec.t0) / 1000); }, 500);
}
async function toggleVO() {
  if (voRec) { voRec.mr.stop(); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { toast(t("voNoMic"), true); return; }
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { toast(t("voDenied"), true); return; }
  stop();
  const mt = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find(x => MediaRecorder.isTypeSupported(x)) || "", chunks = [];
  const mr = new MediaRecorder(stream, mt ? { mimeType: mt } : {}); const st = S.t;
  voRec = { mr, t0: Date.now() };
  mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.onstop = async () => {
    stream.getTracks().forEach(x => x.stop()); const el = (Date.now() - voRec.t0) / 1000; voRec = null; clearInterval(voTick);
    const type = (mr.mimeType || mt || "audio/webm").split(";")[0], ext = type.includes("mp4") ? "m4a" : "webm";
    if (!chunks.length || el < 0.3) { toast(t("voDenied"), true); if (toolOpen === "audio") renderToolBody(); return; }
    const f = new File([new Blob(chunks, { type })], "voice-" + Date.now().toString(36) + "." + ext, { type });
    const before = new Set(Object.keys(S.assets)); await addFiles([f]);
    const aid = Object.keys(S.assets).find(k => !before.has(k)); if (!aid) { toast(t("badFile"), true); return; }
    S.assets[aid].dur = el; addToTimeline(aid); const c = clipById(S.sel); c.start = st; c.dur = el; commit(); renderTimeline(); render(S.t);
    toast("\u2713 " + t("voAdded") + " (" + fmtDur(el) + ")"); if (toolOpen === "audio") renderToolBody();
  };
  mr.start(); toast("\u23FA " + t("voRec")); if (toolOpen === "audio") renderToolBody();
}
function wavFile(buf, from, secs, name) {
  const ch = Math.min(2, buf.numberOfChannels), sr = buf.sampleRate, n = Math.max(1, Math.min(buf.length - Math.floor(from * sr), Math.floor(secs * sr))), o0 = Math.floor(from * sr);
  const ab = new ArrayBuffer(44 + n * ch * 2), v = new DataView(ab), w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + n * ch * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * ch * 2, true);
  const d = []; for (let k = 0; k < ch; k++) d.push(buf.getChannelData(k)); let p = 44;
  for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) { const s = Math.max(-1, Math.min(1, d[k][o0 + i] || 0)); v.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true); p += 2; }
  return new File([ab], name, { type: "audio/wav" });
}
let exBusy = false;
async function extractAudio(c) {
  if (exBusy) return; const a = S.assets[c.asset]; if (!a || a.kind !== "video") return;
  if (a.file.size > 200e6) { toast(t("exTooBig"), true); return; }
  exBusy = true; const btn = $("#q_ex"); if (btn) btn.disabled = true; toast(t("exWork"));
  try {
    const AC = window.AudioContext || window.webkitAudioContext, ac = new AC(); let buf;
    try { buf = await ac.decodeAudioData(await a.file.arrayBuffer()); } finally { try { ac.close(); } catch (e) {} }
    const sp = c.speed || 1, f = wavFile(buf, c.in || 0, c.dur * sp, a.name.replace(/\.[^.]+$/, "") + "-audio-" + Date.now().toString(36) + ".wav");
    const before = new Set(Object.keys(S.assets)); await addFiles([f]);
    const aid = Object.keys(S.assets).find(k => !before.has(k)); if (!aid) throw new Error("add");
    addToTimeline(aid); const n = clipById(S.sel); n.start = c.start; n.dur = c.dur; n.speed = sp; c.prevVol = c.vol || 1; c.vol = 0;
    commit(); renderTimeline(); render(S.t); toast("\u2713 " + t("exDone"));
  } catch (e) { toast(t("exNoAudio"), true); }
  exBusy = false; if (toolOpen === "audio") renderToolBody();
}

// ---------- auto captions (experiment): speech to text on the device, using Whisper via transformers.js (Apache-2.0) ----------
const CAP_LIB = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/+esm";
const CAP_MODELS = { fast: "onnx-community/whisper-tiny", better: "onnx-community/whisper-base", best: "onnx-community/whisper-small" };
const CAP_LANGS = [["auto", ""], ["ar", "arabic"], ["en", "english"], ["fr", "french"], ["de", "german"], ["es", "spanish"], ["pt", "portuguese"], ["hi", "hindi"], ["ru", "russian"], ["tr", "turkish"], ["id", "indonesian"], ["ur", "urdu"]];
const CAP_NAMES = { auto: null, ar: "\u0627\u0644\u0639\u0631\u0628\u064A\u0629", en: "English", fr: "Fran\u00E7ais", de: "Deutsch", es: "Espa\u00F1ol", pt: "Portugu\u00EAs", hi: "\u0939\u093F\u0928\u094D\u0926\u0940", ru: "\u0420\u0443\u0441\u0441\u043A\u0438\u0439", tr: "T\u00FCrk\u00E7e", id: "Indonesia", ur: "\u0627\u0631\u062F\u0648" };
let capLib = null, capPipes = {}, capBusy = false, capPrefs = { q: lang === "ar" || lang === "ur" ? "best" : "better", l: CAP_LANGS.some(x => x[0] === lang) ? lang : "auto" };
async function capAudio(c) {
  const a = S.assets[c.asset], AC = window.AudioContext || window.webkitAudioContext, ac = new AC(); let buf;
  try { buf = await ac.decodeAudioData(await a.file.arrayBuffer()); } finally { try { ac.close(); } catch (e) {} }
  const sp = c.speed || 1, from = c.in || 0, len = Math.min(c.dur * sp, buf.duration - from), sr = 16000, n = Math.max(1, Math.floor(len * sr));
  const oc = new OfflineAudioContext(1, n, sr), src = oc.createBufferSource(); src.buffer = buf; src.connect(oc.destination); src.start(0, from, len);
  const out = await oc.startRendering(); return out.getChannelData(0);
}
async function runCaptions(c) {
  if (capBusy) return; const a = S.assets[c.asset]; if (!a || a.kind === "image") return;
  if (a.file.size > 200e6) { toast(t("exTooBig"), true); return; }
  capBusy = true; const st = $("#q_capSt"), btn = $("#q_capGo"); if (btn) btn.disabled = true;
  const say2 = m => { const e = $("#q_capSt"); if (e) e.textContent = m; };
  try {
    stop(); say2(t("capLoad")); toast(t("capLoad"));
    if (!capLib) capLib = await import(CAP_LIB);
    const key = capPrefs.q;
    if (!capPipes[key]) {
      const files = {};
      capPipes[key] = await capLib.pipeline("automatic-speech-recognition", CAP_MODELS[key], { dtype: "q8", device: "wasm", progress_callback: p => { if (p.status === "progress" && p.file) { files[p.file] = p.progress; const v = Object.values(files); say2(t("capLoad") + " " + Math.round(v.reduce((x, y) => x + y, 0) / v.length) + "%"); } } });
    }
    say2(t("capRun")); toast(t("capRun")); await new Promise(r => setTimeout(r, 30));
    const audio = await capAudio(c), lang = (CAP_LANGS.find(x => x[0] === capPrefs.l) || [])[1] || null;
    const res = await capPipes[key](audio, { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5, ...(lang ? { language: lang, task: "transcribe" } : {}) });
    const ch = (res.chunks || []).filter(x => x.text && x.text.trim()); const sp = c.speed || 1; let n = 0;
    ch.forEach((x, i) => {
      const s0 = x.timestamp[0] || 0, nextS = ch[i + 1] ? ch[i + 1].timestamp[0] : null; let e0 = x.timestamp[1]; if (e0 == null || e0 <= s0) e0 = s0 + 2; if (nextS != null && nextS > s0) e0 = Math.min(e0, nextS);
      const start = c.start + s0 / sp, dur = Math.max(0.5, (e0 - s0) / sp); addText(x.text.trim(), start, dur, "bottom"); n++;
    });
    if (!n) { say2(t("capNone")); toast(t("capNone"), true); }
    else { S.sel = c.id; commit(); renderTimeline(); render(S.t); say2(t("capDone") + n); toast("\u2713 " + t("capDone") + n); }
    window.__capResult = { n, text: ch.map(x => x.text.trim()), chunks: ch };
  } catch (e) { console.error(e); window.__capResult = { error: String(e) }; say2(t("capFail")); toast(t("capFail"), true); }
  capBusy = false; const b2 = $("#q_capGo"); if (b2) b2.disabled = false;
}
function needClip() { const c = clipById(S.sel); return c && c.track !== "t" ? c : null; }
let motionClip = null, motionSel = 0;
// Freeze frame: split at the playhead and drop a still of that exact frame in, rippling the rest of the track
async function freezeFrame(c, secs) {
  if (freezeBusy) return; const a = S.assets[c.asset]; if (!a || a.kind !== "video") return;
  const t0 = S.t;
  if (t0 < c.start - 0.001 || t0 > c.start + c.dur + 0.001) { toast(t("kfOutside"), true); return; }
  freezeBusy = true; toast(t("freezeWork"));
  try {
    stop();
    const e = elFor(c), el = e.el, tt = targetTime(c, Math.min(t0, c.start + c.dur - 0.01));
    for (let k = 0; el.readyState < 2 && !el.error && k < 500; k++) { if (k === 0) el.load(); await new Promise(r => setTimeout(r, 10)); }
    if (Math.abs(el.currentTime - tt) > 0.0005) await new Promise(r => { el.addEventListener("seeked", () => r(), { once: true }); setTimeout(r, 3000); el.currentTime = tt; });
    const w0 = el.videoWidth, h0 = el.videoHeight; if (!w0) throw new Error("noframe");
    const k = Math.min(1, 1920 / Math.max(w0, h0)), cvs = document.createElement("canvas"); cvs.width = Math.round(w0 * k); cvs.height = Math.round(h0 * k);
    cvs.getContext("2d").drawImage(el, 0, 0, cvs.width, cvs.height);
    const blob = await new Promise(r => cvs.toBlob(r, "image/jpeg", 0.92)); if (!blob) throw new Error("blob");
    const file = new File([blob], "freeze-" + fmt(t0).replace(/[^0-9a-z]/gi, "") + ".jpg", { type: "image/jpeg" });
    const na = { id: id(), name: file.name, kind: "image", file, url: URL.createObjectURL(file), dur: 5, thumb: null };
    na.img = new Image(); na.img.src = na.url; await na.img.decode(); na.w = na.img.naturalWidth; na.h = na.img.naturalHeight; na.thumb = na.url;
    S.assets[na.id] = na;
    let tc = t0;
    if (t0 > c.start + 0.1 && t0 < c.start + c.dur - 0.1) { S.t = t0; S.sel = c.id; split(); }
    else tc = t0 <= c.start + 0.1 ? c.start : c.start + c.dur;
    const m = kfAt(c, t0);
    S.clips.filter(x => x.track === c.track && x.start >= tc - 0.001).forEach(x => x.start += secs);
    const fc = { ...c, id: id(), asset: na.id, start: tc, in: 0, dur: secs, speed: 1, vol: 0, scale: m.s, px: m.x, py: m.y, fin: 0, fout: 0 };
    delete fc.kf; delete fc.rev; delete fc.tr; delete fc.aNR;
    S.clips.push(fc); S.sel = fc.id; S.t = tc; changed(); renderAssets();
    toast("\u2713 " + t("freezeAdded") + " (" + secs + "s)"); seek(tc); renderToolBody();
  } catch (err) { console.warn("freeze failed", err); toast(t("freezeFail"), true); }
  finally { freezeBusy = false; }
}
let freezeBusy = false;
function renderToolBody() {
  const box = $("#tpBody"); if (!toolOpen) return;
  if (toolOpen === "media") return renderPicker();
  if (toolOpen === "props") { renderProps(); return; }
  if (toolOpen === "text") {
    box.innerHTML = `<div class="btnrow"><button id="q_text">${t("addText")}</button><button id="q_srt">${t("srt")}</button></div>`;
    $("#q_text").onclick = () => { addText(); if (isMob()) showTool("props"); else { showTool(null); flashProps(); } };
    $("#q_srt").onclick = () => $("#srtFile").click();
    return;
  }
  if (toolOpen === "aspect") {
    const cur = cv.width + "x" + cv.height;
    const opts = [["1280x720", "16:9"], ["720x1280", "9:16"], ["1080x1080", "1:1"]];
    box.innerHTML = `<div class="arow">` + opts.map(([v, label]) => `<button class="abtn${v === cur ? " on" : ""}" data-v="${v}"><b>${label}</b><small>${v.replace("x", "\u00D7")}</small></button>`).join("") + `</div>`;
    box.querySelectorAll(".abtn").forEach(b => b.onclick = () => {
      const [w, h] = b.dataset.v.split("x"); cv.width = +w; cv.height = +h;
      const sel = $("#aspect"); if (sel) sel.value = b.dataset.v;
      render(S.t); changed(); renderToolBody();
    });
    return;
  }
  if (toolOpen === "view") {
    box.innerHTML = row(t("zoomIn"), `<input id="q_zoom" type="range" min="20" max="300" value="${S.pps}">`) +
      `<div class="btnrow"><button id="q_full">\u26F6</button><button id="q_pq" class="${S.pvFast ? "pqon" : ""}" title="${t("pqTip")}">\u26A1</button></div>`;
    $("#q_zoom").oninput = e => setZoom(+e.target.value);
    $("#q_full").onclick = () => $("#btnFull").click();
    $("#q_pq").onclick = () => { $("#btnPQ").click(); $("#q_pq").classList.toggle("pqon", S.pvFast); };
    return;
  }
  if (toolOpen === "poster") {
    const own = !!(S.poster && S.poster.img);
    box.innerHTML = `<div class="pwrap"><div class="pvw"><canvas id="q_pcv"></canvas></div><div class="pinfo">` +
      `<div class="btnrow"><button id="q_pUp" class="primary">${t("posterUp")}</button><button id="q_pSet">${t("posterSet")}</button></div>` +
      `<div class="btnrow"><button id="q_pDl">${t("posterDl")}</button>` +
      (S.poster ? `<button id="q_pClr">${t("posterClr")}</button>` : "") + `</div>` +
      `<div class="pnote${own ? " own" : ""}">${own ? "\u2713 " + t("coverApplied") + " \u00B7 " + t("posterPhoto") : S.poster ? t("poster") + " \u00B7 " + fmt(S.poster.t) : t("posterHint")}</div>` +
      (S.poster ? `<div class="chint">${t("coverHint")}</div>` : "") + `</div></div>`;
    posterPreview();
    $("#q_pUp").onclick = () => $("#coverFile").click();
    $("#q_pSet").onclick = () => { S.poster = { t: Math.round(S.t * 1000) / 1000 }; coverImgSrc = null; scheduleSave(); renderToolBody(); };
    $("#q_pDl").onclick = () => savePoster();
    const pcf = $("#q_pCF"); if (pcf) pcf.onclick = () => { S.coverFirst = !S.coverFirst; scheduleSave(); renderToolBody(); };
    if (coverFlash) { coverFlash = false; const pv = $("#q_pcv"); if (pv) { pv.classList.add("flash"); setTimeout(() => pv.classList.remove("flash"), 2200); } }
    const pcl = $("#q_pClr"); if (pcl) pcl.onclick = () => { S.poster = null; coverImgSrc = null; scheduleSave(); renderToolBody(); };
    return;
  }
  if (toolOpen === "start" || toolOpen === "dur") {
    const cc = clipById(S.sel);
    if (!cc) { box.innerHTML = `<div class="empty">${t("selectClip")}</div>`; return; }
    const isS = toolOpen === "start", key = isS ? "start" : "dur";
    const apply = v => {
      if (isS) cc.start = Math.max(0, Math.round(v * 100) / 100);
      else cc.dur = Math.max(0.1, Math.round(Math.min(v, maxDur(cc)) * 100) / 100);
      changed(); toast("\u2713 " + t(isS ? "tStart" : "tDur") + ": " + cc[key].toFixed(2) + "s"); renderToolBody();
    };
    box.innerHTML = `<div class="nudge">${[-1, -0.1].map(d => `<button class="nb" data-d="${d}">${d}</button>`).join("")}<input id="q_num" type="number" step="0.1" min="0" value="${cc[key].toFixed(2)}" inputmode="decimal">${[0.1, 1].map(d => `<button class="nb" data-d="+${d}">+${d}</button>`).join("")}</div>` +
      `<div class="btnrow"><button id="q_head">${t(isS ? "atHead" : "toHead")}</button></div>`;
    box.querySelectorAll(".nb").forEach(b => b.onclick = () => apply(cc[key] + parseFloat(b.dataset.d)));
    $("#q_num").onchange = e => { const v = parseFloat(e.target.value); if (isFinite(v)) apply(v); };
    $("#q_head").onclick = () => { if (isS) apply(S.t); else if (S.t - cc.start > 0.1) apply(S.t - cc.start); else toast(t("kfOutside"), true); };
    return;
  }
  const c = needClip();
  if (!c) {
    box.innerHTML = `<div class="empty">${t("selectClip")}</div>` + (toolOpen === "audio" ? `<div class="btnrow"><button id="q_imp2">${t("import")}</button></div>` + voHtml() : "");
    const q = $("#q_imp2"); if (q) q.onclick = () => $("#file").click(); bindVo();
    return;
  }
  const a = S.assets[c.asset] || { kind: "video" };
  if (toolOpen === "speed") {
    if (c.track === "t" || a.kind === "image") { box.innerHTML = `<div class="empty">${t("needVideo")}</div>`; return; }
    const sp = [.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4];
    box.innerHTML = `<div class="ptitle">${t("speed")}: ${c.speed}x</div><div class="spdrow">${sp.map(s => `<button class="spb${c.speed === s ? " on" : ""}" data-s="${s}">${s}x</button>`).join("")}</div><div class="chint">${t("spdHint")}</div>`;
    box.querySelectorAll(".spb").forEach(b => b.onclick = () => {
      const ns = +b.dataset.s, srcLen = c.dur * c.speed; c.speed = ns; c.dur = Math.max(0.1, Math.min(srcLen / ns, maxDur(c)));
      changed(); toast("\u2713 " + t("spdNow") + " " + ns + "x (" + c.dur.toFixed(1) + "s)"); renderToolBody();
    });
    return;
  }
  if (toolOpen === "split") {
    box.innerHTML = `<div class="btnrow"><button id="q_split">${t("split")}</button><button id="q_del">${t("del")}</button></div>` +
      row(t("start"), `<input id="q_start" type="text" value="${c.start.toFixed(2)}">`) + row(t("duration"), `<input id="q_dur" type="text" value="${c.dur.toFixed(2)}">`);
    $("#q_split").onclick = () => { split(); renderToolBody(); };
    $("#q_del").onclick = () => { del(); showTool(null); };
    on2("q_start", v => c.start = Math.max(0, parseFloat(v) || 0), "change");
    on2("q_dur", v => c.dur = Math.max(0.1, Math.min(parseFloat(v) || c.dur, maxDur(c))), "change");
    return;
  }
  if (toolOpen === "audio") {
    if (a.kind === "image") { box.innerHTML = `<div class="empty">${t("selectClip")}</div>`; return; }
    box.innerHTML = row(t("volume") + " " + Math.round(c.vol * 100) + "%", `<input id="q_vol" type="range" min="0" max="3" step=".05" value="${c.vol}">`) +
      `<label class="chk"><input type="checkbox" id="q_aNR" ${c.aNR ? "checked" : ""}> <span>${t("aNR")}</span></label>` +
      row(t("fadeIn"), `<input id="q_fin" type="range" min="0" max="3" step=".1" value="${c.fin || 0}">`) + row(t("fadeOut"), `<input id="q_fout" type="range" min="0" max="3" step=".1" value="${c.fout || 0}">`) +
      `<button id="q_norm">${t("normBtn")}</button>` + (a.kind === "video" ? `<div class="btnrow"><button id="q_ex">${t("exBtn")}</button></div>` : "") + voHtml();
    on2("q_fin", v => c.fin = +v); on2("q_fout", v => c.fout = +v); bindVo(); const ex = $("#q_ex"); if (ex) ex.onclick = () => extractAudio(c);
    on2("q_vol", v => { c.vol = +v; if (els[c.id]) els[c.id].gain.gain.value = c.vol; const e = $("#q_vol"); e.previousElementSibling.textContent = t("volume") + " " + Math.round(c.vol * 100) + "%"; });
    const anr = $("#q_aNR"); anr.addEventListener("change", () => { c.aNR = anr.checked; if (els[c.id]) wireA(c, els[c.id]); render(S.t); });
    $("#q_norm").onclick = () => normClip(c);
    return;
  }
  if (toolOpen === "motion" || toolOpen === "time") {
    if (a.kind === "audio" || (toolOpen === "time" && a.kind !== "video")) { box.innerHTML = `<div class="empty">${t(toolOpen === "time" ? "needVideo" : "selectClip")}</div>`; return; }
    if (toolOpen === "time") {
      box.innerHTML = `<div class="btnrow"><button id="q_rev" class="chip${c.rev ? " on" : ""}">${t("revBtn")}: ${c.rev ? "ON" : "OFF"}</button></div><div class="chint">${t("revHint")}</div>` +
        `<div class="ptitle">${t("freezeBtn")}</div><div class="btnrow frz">${[1, 2, 3, 5].map(n => `<button class="frb" data-n="${n}">${n}s</button>`).join("")}</div><div class="chint">${t("freezeHint")}</div>`;
      $("#q_rev").onclick = () => { c.rev = !c.rev; changed(); toast("\u2713 " + t(c.rev ? "revOn" : "revOff")); renderToolBody(); };
      box.querySelectorAll(".frb").forEach(b => b.onclick = () => freezeFrame(c, +b.dataset.n));
      return;
    }
    const kf = c.kf || [];
    if (motionClip !== c.id) { motionClip = c.id; motionSel = Math.max(0, kf.length - 1); }
    if (motionSel >= kf.length) motionSel = Math.max(0, kf.length - 1);
    const cur = kf[motionSel];
    box.innerHTML = `<div class="btnrow mpre">${[["zin", "kfZoomIn"], ["zout", "kfZoomOut"], ["pr", "kfPanR"], ["pl", "kfPanL"]].map(([k, l]) => `<button class="mpb" data-k="${k}">${t(l)}</button>`).join("")}</div>` +
      `<div class="btnrow"><button id="q_kfAdd" class="primary">+ ${t("kfAdd")}</button>${kf.length ? `<button id="q_kfClr">${t("kfClear")}</button>` : ""}</div>` +
      (kf.length ? `<div class="kfchips">${kf.map((p, i) => `<button class="kfc${i === motionSel ? " on" : ""}" data-i="${i}">\u25C6 ${p.t.toFixed(1)}s</button>`).join("")}</div>` : `<div class="chint">${t("kfNone")}</div>`) +
      (cur ? row(t("scale") + " " + Math.round(cur.s * 100) + "%", `<input id="q_ks" type="range" min=".2" max="3" step=".05" value="${cur.s}">`) + row(t("posx"), `<input id="q_kx" type="range" min="-60" max="60" step="1" value="${cur.x}">`) + row(t("posy"), `<input id="q_ky" type="range" min="-60" max="60" step="1" value="${cur.y}">`) + `<div class="btnrow"><button id="q_kfDel">${t("kfDel")}</button></div>` : "");
    const bs = { s: c.scale || 1, x: c.px || 0, y: c.py || 0 }, D = Math.max(0.2, c.dur);
    box.querySelectorAll(".mpb").forEach(b => b.onclick = () => {
      const k = b.dataset.k, P = { zin: [[0, bs.s, bs.x, bs.y], [D, bs.s * 1.35, bs.x, bs.y]], zout: [[0, bs.s * 1.35, bs.x, bs.y], [D, bs.s, bs.x, bs.y]], pr: [[0, bs.s * 1.3, bs.x - 10, bs.y], [D, bs.s * 1.3, bs.x + 10, bs.y]], pl: [[0, bs.s * 1.3, bs.x + 10, bs.y], [D, bs.s * 1.3, bs.x - 10, bs.y]] }[k];
      c.kf = P.map(([tt, ss, xx, yy]) => ({ t: tt, s: ss, x: xx, y: yy })); motionSel = 0; changed(); toast("\u2713 " + t("kfPreset") + b.textContent); seek(c.start + D / 2); renderToolBody();
    });
    $("#q_kfAdd").onclick = () => {
      if (S.t < c.start - 0.01 || S.t > c.start + c.dur + 0.01) { toast(t("kfOutside"), true); return; }
      const m = kfAt(c, S.t), tt = Math.round(Math.max(0, Math.min(c.dur, S.t - c.start)) * 100) / 100; c.kf = c.kf || [];
      const ex = c.kf.findIndex(p => Math.abs(p.t - tt) < 0.05);
      if (ex >= 0) { c.kf[ex] = { t: c.kf[ex].t, s: m.s, x: m.x, y: m.y }; motionSel = ex; }
      else { c.kf.push({ t: tt, s: m.s, x: m.x, y: m.y }); c.kf.sort((p, q) => p.t - q.t); motionSel = c.kf.findIndex(p => p.t === tt); }
      changed(); toast("\u2713 " + t("kfAdded") + " " + tt.toFixed(1) + "s"); renderToolBody();
    };
    const cl = $("#q_kfClr"); if (cl) cl.onclick = () => { delete c.kf; motionSel = 0; changed(); toast("\u2713 " + t("kfClear")); renderToolBody(); };
    box.querySelectorAll(".kfc").forEach(b => b.onclick = () => { motionSel = +b.dataset.i; const p = c.kf[motionSel]; seek(c.start + p.t); renderToolBody(); });
    const kd = $("#q_kfDel"); if (kd) kd.onclick = () => { c.kf.splice(motionSel, 1); if (!c.kf.length) delete c.kf; changed(); toast("\u2713 " + t("kfDel")); renderToolBody(); };
    const kv = (i, f) => { const e = $("#" + i); if (e) { e.addEventListener("input", () => { f(+e.value); if (i === "q_ks") e.previousElementSibling.textContent = t("scale") + " " + Math.round(+e.value * 100) + "%"; seek(c.start + cur.t); render(S.t); }); e.addEventListener("change", () => changed()); } };
    if (cur) { kv("q_ks", v => cur.s = v); kv("q_kx", v => cur.x = v); kv("q_ky", v => cur.y = v); }
    return;
  }
  if (a.kind === "audio") { renderProps(); return; } // audio clips: visual tools fall back to full props
  if (toolOpen === "pos") {
    box.innerHTML = row(t("scale"), `<input id="q_scale" type="range" min=".1" max="2" step=".05" value="${c.scale ?? 1}">`) +
      row(t("posx"), `<input id="q_px" type="range" min="-60" max="60" step="1" value="${c.px || 0}">`) +
      row(t("posy"), `<input id="q_py" type="range" min="-60" max="60" step="1" value="${c.py || 0}">`);
    on2("q_scale", v => c.scale = +v); on2("q_px", v => c.px = +v); on2("q_py", v => c.py = +v);
    ["q_scale", "q_px", "q_py"].forEach(i => $("#" + i).addEventListener("change", () => commit()));
    return;
  }
  if (toolOpen === "opacity") {
    box.innerHTML = row(t("opacity") + " " + Math.round((c.opacity ?? 1) * 100) + "%", `<input id="q_op" type="range" min="0" max="1" step=".05" value="${c.opacity ?? 1}">`);
    on2("q_op", v => { c.opacity = +v; $("#q_op").previousElementSibling.textContent = t("opacity") + " " + Math.round(c.opacity * 100) + "%"; });
    $("#q_op").addEventListener("change", () => commit());
    return;
  }
  if (toolOpen === "overlay") {
    box.innerHTML = row(t("trackSel"), `<select id="q_track"><option value="v" ${c.track === "v" ? "selected" : ""}>${t("main")}</option><option value="v2" ${c.track === "v2" ? "selected" : ""}>${t("overlay")}</option></select>`) +
      row(t("scale"), `<input id="q_scale" type="range" min=".1" max="2" step=".05" value="${c.scale ?? 1}">`) +
      row(t("posx"), `<input id="q_px" type="range" min="-60" max="60" step="1" value="${c.px || 0}">`) +
      row(t("posy"), `<input id="q_py" type="range" min="-60" max="60" step="1" value="${c.py || 0}">`) +
      row(t("opacity"), `<input id="q_op" type="range" min="0" max="1" step=".05" value="${c.opacity ?? 1}">`);
    on2("q_track", v => { c.track = v; }, "change"); on2("q_scale", v => c.scale = +v); on2("q_px", v => c.px = +v); on2("q_py", v => c.py = +v); on2("q_op", v => c.opacity = +v);
    return;
  }
  if (toolOpen === "trans") {
    const nx = nextOnTrack(c);
    if (!(nx && nx.start < c.start + c.dur + 0.25)) { box.innerHTML = `<div class="empty">${t("trans")}</div>`; return; }
    const tr = c.tr || { t: "none", d: 1 };
    box.innerHTML = row(t("trans"), `<select id="q_tr">${["none", "dissolve", "black", "slide", "wipe"].map(x => `<option value="${x}" ${tr.t === x ? "selected" : ""}>${t(x)}</option>`).join("")}</select>`) +
      (tr.t !== "none" ? row(t("transDur"), `<input id="q_trd" type="range" min=".3" max="3" step=".1" value="${tr.d}">`) : "");
    on2("q_tr", v => { applyTrans(c, v, (c.tr && c.tr.d) || 1); commit(); renderToolBody(); }, "change");
    on2("q_trd", v => applyTrans(c, c.tr.t, +v, true));
    return;
  }
  if (toolOpen === "fx") {
    box.innerHTML = row(t("filter"), `<select id="q_filter">${Object.keys(FILTERS).map(f => `<option value="${f}" ${c.filter === f ? "selected" : ""}>${t(f)}</option>`).join("")}</select>`) +
      row(t("brightness"), `<input id="q_bright" type="range" min=".4" max="1.8" step=".05" value="${c.bright}">`);
    on2("q_filter", v => c.filter = v, "change"); on2("q_bright", v => c.bright = +v);
    return;
  }
  if (toolOpen === "cap") {
    if (a.kind === "image") { box.innerHTML = `<div class="empty">${t("selectClip")}</div>`; return; }
    box.innerHTML = `<div class="chint">${t("capNote")}</div>` +
      row(t("capLang"), `<select id="q_capL">` + CAP_LANGS.map(([k]) => `<option value="${k}" ${capPrefs.l === k ? "selected" : ""}>${k === "auto" ? t("capAuto") : CAP_NAMES[k]}</option>`).join("") + `</select>`) +
      row(t("capQ"), `<select id="q_capQ"><option value="fast" ${capPrefs.q === "fast" ? "selected" : ""}>${t("capFast")}</option><option value="better" ${capPrefs.q === "better" ? "selected" : ""}>${t("capBetter")}</option><option value="best" ${capPrefs.q === "best" ? "selected" : ""}>${t("capBest")}</option></select>`) +
      `<div class="btnrow"><button id="q_capGo" class="primary">${t("capGen")}</button></div><div id="q_capSt" class="chint">${capBusy ? t("capRun") : ""}</div>`;
    $("#q_capL").onchange = e => capPrefs.l = e.target.value; $("#q_capQ").onchange = e => capPrefs.q = e.target.value; $("#q_capGo").onclick = () => runCaptions(c);
    return;
  }
  if (toolOpen === "anim") {
    const INS = [["none", "none"], ["fade", "aFade"], ["slideL", "aSlideL"], ["slideR", "aSlideR"], ["slideU", "aSlideU"], ["zoom", "aZoom"], ["pop", "aPop"]],
      OUTS = [["none", "none"], ["fade", "aFade"], ["slideL", "aSlideL"], ["slideR", "aSlideR"], ["slideD", "aSlideD"], ["zoom", "aZoom"]],
      LOOPS = [["none", "none"], ["pulse", "aPulse"], ["shake", "aShake"], ["float", "aFloat"]];
    const grp = (key, title, L) => `<div class="ptitle">${t(title)}</div><div class="spdrow">` + L.map(([v, l]) => `<button class="spb${(c[key] || "none") === v ? " on" : ""}" data-k="${key}" data-v="${v}">${t(l)}</button>`).join("") + `</div>`;
    box.innerHTML = grp("aIn", "aInT", INS) + grp("aOut", "aOutT", OUTS) + grp("aLoop", "aLoopT", LOOPS) +
      row(t("tDur"), `<input id="q_aD" type="range" min="2" max="20" step="1" value="${Math.round((c.aDur || 0.6) * 10)}"><span class="val" id="q_aDv">${(c.aDur || 0.6).toFixed(1)}s</span>`);
    box.querySelectorAll(".spb").forEach(b => b.onclick = () => { c[b.dataset.k] = b.dataset.v; commit(); renderToolBody(); toast("\u2713 " + b.textContent); S.t = Math.max(c.start, Math.min(S.t, c.start + c.dur)); if (b.dataset.k === "aIn") S.t = c.start + 0.15; else if (b.dataset.k === "aOut") S.t = c.start + c.dur - 0.15; tlGo && tlGo(S.t); render(S.t); if (typeof updateHead === "function") updateHead(); });
    $("#q_aD").addEventListener("input", e => { c.aDur = +e.target.value / 10; $("#q_aDv").textContent = c.aDur.toFixed(1) + "s"; render(S.t); });
    $("#q_aD").addEventListener("change", () => commit());
    return;
  }
  if (toolOpen === "mask") {
    const m = c.mask || { t: "none", x: 0, y: 0, s: 30, r: 0, f: 0, inv: false }, shapes = [["none", "none"], ["circle", "mCircle"], ["rect", "mRect"], ["heart", "mHeart"], ["line", "mLine"]];
    const sl = (id, lab, mn, mx, v) => row(lab, `<input id="${id}" type="range" min="${mn}" max="${mx}" step="1" value="${v}"><span class="val" id="${id}v">${v}</span>`);
    box.innerHTML = `<div class="spdrow">` + shapes.map(([v, l]) => `<button class="spb${m.t === v ? " on" : ""}" data-m="${v}">${t(l)}</button>`).join("") + `</div>` +
      sl("q_mX", "X", -50, 50, m.x) + sl("q_mY", "Y", -50, 50, m.y) + sl("q_mS", t("mSize"), 5, 100, m.s) + sl("q_mR", t("mAngle"), 0, 360, m.r) + sl("q_mF", t("mFeather"), 0, 100, m.f) +
      `<label class="chk"><input type="checkbox" id="q_mI" ${m.inv ? "checked" : ""}> <span>${t("mInvert")}</span></label>`;
    const set = () => { c.mask = m; render(S.t); };
    box.querySelectorAll(".spb").forEach(b => b.onclick = () => { m.t = b.dataset.m; set(); commit(); renderTimeline(); renderToolBody(); toast("\u2713 " + t(shapes.find(s => s[0] === m.t)[1])); });
    for (const [i, k] of [["q_mX", "x"], ["q_mY", "y"], ["q_mS", "s"], ["q_mR", "r"], ["q_mF", "f"]]) { const e = $("#" + i); e.addEventListener("input", () => { m[k] = +e.value; $("#" + i + "v").textContent = e.value; if (m.t === "none") m.t = "circle"; set(); }); e.addEventListener("change", () => { commit(); renderToolBody(); }); }
    $("#q_mI").addEventListener("change", e => { m.inv = e.target.checked; set(); commit(); });
    return;
  }
  if (toolOpen === "adj") {
    const sl = (id, lab, mn, mx, v) => row(lab, `<input id="${id}" type="range" min="${mn}" max="${mx}" step="1" value="${v}"><span class="val" id="${id}v">${v}</span>`);
    box.innerHTML = sl("q_aC", t("contrast"), 50, 200, c.adjC ?? 100) + sl("q_aS", t("saturation"), 0, 250, c.adjS ?? 100) + sl("q_aT", t("temperature"), -100, 100, c.adjT || 0) + sl("q_aH", t("hue"), -180, 180, c.adjH || 0) +
      `<button id="q_aR" class="spb">${t("resetAdj")}</button>`;
    for (const [i, k] of [["q_aC", "adjC"], ["q_aS", "adjS"], ["q_aT", "adjT"], ["q_aH", "adjH"]]) { const e = $("#" + i); e.addEventListener("input", () => { c[k] = +e.value; $("#" + i + "v").textContent = e.value; render(S.t); }); e.addEventListener("change", () => { commit(); renderTimeline(); }); }
    $("#q_aR").onclick = () => { c.adjC = 100; c.adjS = 100; c.adjT = 0; c.adjH = 0; c.bright = 1; commit(); render(S.t); renderToolBody(); toast("\u2713 " + t("resetAdj")); };
    return;
  }
  if (toolOpen === "enh") {
    box.innerHTML = `<label class="chk"><input type="checkbox" id="q_sharp" ${c.vSharp ? "checked" : ""}> <span>${t("vSharp")}</span></label>` +
      `<label class="chk"><input type="checkbox" id="q_autoV" ${c.vAuto ? "checked" : ""}> <span>${t("vAuto")}</span></label>` +
      `<label class="chk"><input type="checkbox" id="q_denoise" ${c.vDenoise ? "checked" : ""}> <span>${t("vDenoise")}</span></label>`;
    for (const [i, k] of [["q_sharp", "vSharp"], ["q_autoV", "vAuto"], ["q_denoise", "vDenoise"]]) { const e = $("#" + i); e.addEventListener("change", () => { c[k] = e.checked; render(S.t); renderTimeline(); }); }
    return;
  }
  if (toolOpen === "crop") {
    box.innerHTML = row(t("cropL"), `<input id="q_cropL" type="range" min="0" max="40" step="1" value="${Math.round((c.cropL || 0) * 100)}">`) +
      row(t("cropR"), `<input id="q_cropR" type="range" min="0" max="40" step="1" value="${Math.round((c.cropR || 0) * 100)}">`) +
      row(t("cropT2"), `<input id="q_cropT2" type="range" min="0" max="40" step="1" value="${Math.round((c.cropT || 0) * 100)}">`) +
      row(t("cropB"), `<input id="q_cropB" type="range" min="0" max="40" step="1" value="${Math.round((c.cropB || 0) * 100)}">`);
    on2("q_cropL", v => c.cropL = +v / 100); on2("q_cropR", v => c.cropR = +v / 100); on2("q_cropT2", v => c.cropT = +v / 100); on2("q_cropB", v => c.cropB = +v / 100);
    return;
  }
  if (toolOpen === "cover") {
    box.innerHTML = `<div class="btnrow"><button id="q_coverPick">${t(c.cover ? "coverRe" : "coverPick")}</button>${c.cover ? `<button id="q_coverDel">${t("coverDel")}</button>` : ""}</div>` +
      (c.cover ? row(t("coverMode"), `<select id="q_coverMode"><option value="blur" ${c.cover.mode !== "pix" ? "selected" : ""}>${t("blur")}</option><option value="pix" ${c.cover.mode === "pix" ? "selected" : ""}>${t("pix")}</option></select>`) : "");
    $("#q_coverPick").onclick = () => startCoverPick(c);
    const cd = $("#q_coverDel"); if (cd) cd.onclick = () => { delete c.cover; changed(); renderToolBody(); };
    on2("q_coverMode", v => { if (c.cover) c.cover.mode = v; }, "change");
    return;
  }
}
// cover image (poster): preview of the frame under the playhead, save as JPG, kept with the project
let coverImgSrc = null;
function posterPreview() {
  const pc = $("#q_pcv"); if (!pc || exporting) return;
  const ar = cv.height / Math.max(1, cv.width), W = 320;
  const H = Math.max(60, Math.round(W * ar));
  if (pc.width !== W || pc.height !== H) { pc.width = W; pc.height = H; }
  const x = pc.getContext("2d");
  x.clearRect(0, 0, W, H);
  if (S.poster && S.poster.img) {
    const im = coverImg();
    if (im && im.complete && im.naturalWidth) drawCoverFit(x, im, W, H);
    else if (coverImgSrc !== S.poster.img) { coverImgSrc = S.poster.img; const l = new Image(); l.onload = () => posterPreview(); l.src = S.poster.img; }
    return;
  }
  try { x.drawImage(cv, 0, 0, W, H); } catch (e) {}
}
function coverImg() { // cached <img> for the uploaded cover
  if (!S.poster || !S.poster.img) return null;
  if (coverImgSrc !== S.poster.img) { coverImgSrc = S.poster.img; coverImg.el = new Image(); coverImg.el.onload = () => { try { posterPreview(); } catch (e) {} }; coverImg.el.src = S.poster.img; }
  return coverImg.el;
}
function drawCoverFit(x, im, W, H) { // fill the frame, centre crop - no stretching
  const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
  if (!iw || !ih) return;
  const s = Math.max(W / iw, H / ih);
  x.drawImage(im, (W - iw * s) / 2, (H - ih * s) / 2, iw * s, ih * s);
}
let coverBusy = false, coverPending = false, coverFlash = false;
function coverToast(msg) { let el = $("#coverToast"); if (!el) { el = document.createElement("div"); el.id = "coverToast"; document.body.appendChild(el); } el.textContent = msg; el.classList.add("show"); clearTimeout(coverToast.t); coverToast.t = setTimeout(() => el.classList.remove("show"), 3200); }
async function readCoverFile(f) { // user's own picture becomes the cover, applied the moment it is picked
  if (!f || coverBusy) return;
  coverBusy = true; coverPending = true;
  if (toolOpen !== "poster") showTool("poster");
  const note = () => document.querySelector("#toolBody .pnote, #toolPanel .pnote");
  const n0 = note(); if (n0) { n0.textContent = t("coverLoading"); n0.classList.remove("own"); n0.classList.add("busy"); }
  try {
    const blob = new Blob([await f.arrayBuffer()], { type: f.type || "image/jpeg" }); // copy now: some Android pickers drop the file once the input is cleared
    let bmp = null, w = 0, h = 0;
    try { bmp = await createImageBitmap(blob, { imageOrientation: "from-image" }); w = bmp.width; h = bmp.height; } catch (e) { bmp = null; }
    if (!bmp) { // fall back to <img> decode
      const u = URL.createObjectURL(blob);
      bmp = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error("decode")); im.src = u; });
      w = bmp.naturalWidth || bmp.width; h = bmp.naturalHeight || bmp.height;
      setTimeout(() => URL.revokeObjectURL(u), 5000);
    }
    const k = Math.min(1, 1400 / Math.max(w, h)), c = document.createElement("canvas");
    c.width = Math.max(2, Math.round(w * k)); c.height = Math.max(2, Math.round(h * k));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    S.poster = { img: c.toDataURL("image/jpeg", 0.9), w: c.width, h: c.height };
    coverImgSrc = null; scheduleSave(); coverFlash = true; if (toolOpen === "poster") renderToolBody(); else showTool("poster");
    coverToast("\u2713 " + t("coverApplied") + ". " + t("coverHint"));
  } catch (e) {
    console.warn("cover upload failed", e);
    const n = note(); if (n) { n.classList.remove("busy"); n.textContent = t("badFile") + " (" + (f.type || (f.name || "").split(".").pop() || "?") + ")"; }
    say(t("badFile"));
  } finally { coverBusy = false; coverPending = false; }
}
// some Android pickers return without a usable change event: look at the input again when the page regains focus
function coverCheck() { const i = $("#coverFile"); if (coverPending || !i || !i.files || !i.files.length) return; const f = i.files[0]; i.value = ""; readCoverFile(f); }
window.addEventListener("focus", () => setTimeout(coverCheck, 600));
document.addEventListener("visibilitychange", () => { if (!document.hidden) setTimeout(coverCheck, 600); });
async function savePoster() {
  if (S.poster && S.poster.img) { // user's own image: render it at project size, centre-cropped
    const im = coverImg();
    const go = () => {
      const c = document.createElement("canvas"); c.width = cv.width; c.height = cv.height;
      drawCoverFit(c.getContext("2d"), im, c.width, c.height);
      c.toBlob(b => {
        if (!b) { say(t("badFile")); return; }
        const u = URL.createObjectURL(b), a = document.createElement("a");
        a.href = u; a.download = "cutline-cover.jpg"; a.click();
        setTimeout(() => URL.revokeObjectURL(u), 5000);
        say(t("saved") + " (JPG, " + c.width + "\u00D7" + c.height + ")");
      }, "image/jpeg", 0.92);
    };
    if (im && im.complete && im.naturalWidth) go(); else if (im) im.onload = go;
    return;
  }
  const tm = S.poster ? S.poster.t : S.t, keep = S.t;
  try { await seekAll(tm); render(tm); } catch (e) {}
  cv.toBlob(b => {
    if (!b) { say(t("badFile")); return; }
    const u = URL.createObjectURL(b), a = document.createElement("a");
    a.href = u; a.download = "cutline-cover.jpg"; a.click();
    setTimeout(() => URL.revokeObjectURL(u), 5000);
    say(t("saved") + " (JPG, " + cv.width + "\u00D7" + cv.height + ")");
  }, "image/jpeg", 0.92);
  render(keep);
}

// media picker grid (mobile)
const pick = new Set();
function renderPicker() {
  const box = $("#tpBody"), list = Object.values(S.assets);
  let h = `<div class="btnrow"><button id="q_imp">${t("import")}</button></div>`;
  if (!list.length) h += `<div class="empty">${t("drop")}</div>`;
  else {
    h += `<div class="pgrid">` + list.map(a => `
      <div class="pcell${pick.has(a.id) ? " on" : ""}" data-id="${a.id}">
        ${a.thumb ? `<img src="${a.thumb}" draggable="false">` : `<div class="pph">${a.kind === "audio" ? "\u266B" : "\u25B6"}</div>`}
        ${a.kind !== "image" ? `<span class="pdur">${fmt(a.dur)}</span>` : ""}
        <span class="ptick">${pick.has(a.id) ? "\u2714" : ""}</span>
        <button class="pdel" data-del="${a.id}" title="${t("delAsset")}">\u{1F5D1}</button>
      </div>`).join("") + `</div>`;
    h += `<button id="q_add" class="primary pbig" ${pick.size ? "" : "disabled"}>${t("addN").replace("{n}", pick.size)}</button>`;
  }
  box.innerHTML = h;
  $("#q_imp").onclick = () => $("#file").click();
  box.querySelectorAll(".pcell").forEach(cell => cell.addEventListener("click", ev => {
    if (ev.target.closest(".pdel")) return;
    const id = cell.dataset.id; if (pick.has(id)) pick.delete(id); else pick.add(id);
    renderPicker();
  }));
  box.querySelectorAll(".pdel").forEach(b => b.addEventListener("click", ev => {
    ev.stopPropagation(); const id = b.dataset.del; pick.delete(id); delAsset(id);
  }));
  const qa = $("#q_add"); if (qa) qa.onclick = () => { const ids = [...pick]; pick.clear(); ids.forEach(id => addToTimeline(id)); showTool(null); };
}
$("#tpClose").onclick = () => showTool(null);
{
  const mb = $("#cgMute");
  if (mb) mb.onclick = ev => {
    ev.stopPropagation();
    const c = clipById(S.sel); if (!c) return;
    if ((c.vol || 0) > 0) { c.prevVol = c.vol; c.vol = 0; } else { c.vol = c.prevVol || 1; }
    if (els[c.id]) els[c.id].gain.gain.value = c.vol;
    commit(); renderTimeline(); render(S.t); if (toolOpen) renderToolBody();
  };
  document.querySelectorAll("#addRows .addrow").forEach(b => b.onclick = () => {
    showTool(toolOpen === b.dataset.act ? null : b.dataset.act);
    if (isMob()) $("#toolPanel").scrollIntoView({ block: "nearest" });
  });
}
buildToolBar();
window.__tbReady = true;
if (toolOpen) { $("#tpTitle").textContent = t(TOOLS.find(x => x[0] === toolOpen)[2]); renderToolBody(); }

var sbDrag = false;
var sb = $("#seekBar");
sb.addEventListener("pointerdown", () => sbDrag = true);
window.addEventListener("pointerup", () => sbDrag = false);
sb.addEventListener("input", () => { const T = total(); if (T > 0) seek(sb.value / 1000 * T); });
$("#xProps").onclick = () => document.body.classList.remove("showProps");
$("#xMedia").onclick = () => document.body.classList.remove("showMedia");
$("#btnMedia").onclick = () => { if (isMob()) { showTool(toolOpen === "media" ? null : "media"); return; } document.body.classList.toggle("showMedia"); document.body.classList.remove("showProps"); };
$("#btnProps").onclick = () => { if (isMob()) { showTool(toolOpen === "props" ? null : "props"); return; } document.body.classList.toggle("showProps"); document.body.classList.remove("showMedia"); };

// ---------- autosave (IndexedDB, this browser only) ----------
const idb = () => new Promise((res, rej) => { const r = indexedDB.open("cutline", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const kv = async (mode, fn) => { const d = await idb(); return new Promise((res, rej) => { const tx = d.transaction("kv", mode), st = tx.objectStore("kv"), rq = fn(st); tx.oncomplete = () => { d.close(); res(rq && rq.result); }; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }); };
let saveTimer = null, warned = false, curId = null;
const newPid = () => "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveAuto, 1500); }
function makeProjThumb() {
  try { const c = document.createElement("canvas"); c.width = 160; c.height = Math.max(40, Math.round(160 * cv.height / cv.width)); c.getContext("2d").drawImage(cv, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.6); } catch (e) { return null; }
}
async function saveAuto() {
  clearTimeout(saveTimer);
  try {
    if (!S.clips.length && !Object.keys(S.assets).length) { if (curId) { await kv("readwrite", st => st.delete("proj:" + curId)); const ix = (await kv("readonly", st => st.get("index"))) || []; await kv("readwrite", st => st.put(ix.filter(x => x.id !== curId), "index")); } return; }
    if (!curId) curId = newPid();
    const ix = (await kv("readonly", st => st.get("index"))) || [], old = ix.find(x => x.id === curId);
    const P = { v: 1, clips: JSON.parse(JSON.stringify(S.clips)), size: [cv.width, cv.height], poster: S.poster || null, assets: Object.values(S.assets).map(a => ({ id: a.id, name: a.name, kind: a.kind, file: a.file })), saved: Date.now() };
    const meta = { id: curId, name: old ? old.name : "", saved: P.saved, dur: total(), thumb: makeProjThumb() || (old && old.thumb) || null };
    await kv("readwrite", st => st.put(P, "proj:" + curId));
    await kv("readwrite", st => st.put(old ? ix.map(x => x.id === curId ? meta : x) : [meta, ...ix], "index"));
    window.__autosaved = Date.now();
  } catch (e) { if (!warned) { warned = true; const m = $("#exportMsg"); m.hidden = false; m.textContent = t("autoFail"); } }
}
async function getIndex() {
  try {
    let ix = await kv("readonly", st => st.get("index"));
    if (!ix) { // migrate the old single autosave slot
      ix = [];
      const P = await kv("readonly", st => st.get("auto"));
      if (P && (P.assets || []).length) { const id = newPid(); await kv("readwrite", st => st.put(P, "proj:" + id)); ix = [{ id, name: "", saved: P.saved || Date.now(), dur: (P.clips || []).reduce((m, c) => Math.max(m, c.start + c.dur), 0), thumb: null }]; }
      await kv("readwrite", st => st.put(ix, "index")); await kv("readwrite", st => st.delete("auto"));
    }
    return ix;
  } catch (e) { return []; }
}
const fmtDur = s => { s = Math.round(s || 0); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
async function renderHome() {
  const ix = await getIndex(), g = $("#homeGrid"); g.innerHTML = "";
  $("#homeEmpty").hidden = ix.length > 0;
  ix.sort((x, y) => y.saved - x.saved).forEach(p => {
    const c = document.createElement("div"); c.className = "pcard"; c.dataset.id = p.id;
    const th = document.createElement("div"); th.className = "pth";
    if (p.thumb) { const im = document.createElement("img"); im.src = p.thumb; im.alt = ""; th.appendChild(im); } else th.textContent = "\u25B6";
    const d = document.createElement("span"); d.className = "pdur"; d.textContent = fmtDur(p.dur); th.appendChild(d);
    const nm = document.createElement("div"); nm.className = "pname"; nm.textContent = p.name || t("untitled");
    const dt = document.createElement("div"); dt.className = "pdate"; dt.dir = document.documentElement.dir; try { dt.textContent = new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : lang, { dateStyle: "long", timeStyle: "short" }).format(new Date(p.saved)); } catch (e) { dt.textContent = new Date(p.saved).toLocaleString(); }
    const row = document.createElement("div"); row.className = "prow";
    const rn = document.createElement("button"); rn.className = "prn"; rn.textContent = t("renameP");
    const dl = document.createElement("button"); dl.className = "pdl"; dl.textContent = t("del");
    row.append(rn, dl); c.append(th, nm, dt, row); g.appendChild(c);
    th.onclick = nm.onclick = () => openFromHome(p.id);
    rn.onclick = e => { e.stopPropagation(); const inp = document.createElement("input"); inp.className = "pin"; inp.value = p.name || ""; inp.placeholder = t("untitled"); nm.replaceWith(inp); inp.focus(); rn.textContent = t("saveName");
      rn.onclick = async ev => { ev.stopPropagation(); const ix2 = await getIndex(); await kv("readwrite", st => st.put(ix2.map(x => x.id === p.id ? { ...x, name: inp.value.trim().slice(0, 60) } : x), "index")); toast("\u2713 " + t("renamedP")); renderHome(); }; };
    let armed = 0;
    dl.onclick = async e => { e.stopPropagation(); if (!armed) { armed = 1; dl.textContent = t("delSure"); dl.classList.add("armed"); setTimeout(() => { if (armed === 1) { armed = 0; dl.textContent = t("del"); dl.classList.remove("armed"); } }, 3500); return; }
      await kv("readwrite", st => st.delete("proj:" + p.id)); const ix2 = await getIndex(); await kv("readwrite", st => st.put(ix2.filter(x => x.id !== p.id), "index")); if (curId === p.id) curId = null; toast("\u2713 " + t("deletedP")); renderHome(); };
  });
}
function nb(fn, ...x) { try { if (window.CutlineAndroid && CutlineAndroid[fn]) CutlineAndroid[fn](...x); } catch (e) {} }
function track(n, v) { nb("track", n, v == null ? "" : String(v)); }
let slotRaf = 0;
function slotSync() {
  if (slotRaf) return; slotRaf = requestAnimationFrame(() => {
    slotRaf = 0; const s = $("#homeAdSlot"), bs = $("#homeBannerSlot"), hm = $("#home");
    if (!s || !window.CutlineAndroid) return;
    if (hm.hidden) { nb("adSlot", 0, 0, 0, 0, false); nb("adBanner", 0, 0, 0, 0, false); return; }
    s.hidden = false; bs.hidden = false;
    // Put the square ad in the middle of the screen when the list is short; right under the list when it is long.
    const g = $("#homeGrid").getBoundingClientRect(), H = hm.clientHeight;
    const want = (H - 262) / 2, below = g.bottom + hm.scrollTop + 14;
    const mt = Math.round(Math.max(14, want - (below - 14)));
    if (s.dataset.mt !== String(mt)) { s.dataset.mt = mt; s.style.marginTop = mt + "px"; }
    const r = s.getBoundingClientRect(); nb("adSlot", r.left, r.top, r.width, r.height, true);
    const q = bs.getBoundingClientRect(); nb("adBanner", q.left, q.top, q.width, q.height, true);
  });
}
window.addEventListener("resize", slotSync); document.addEventListener("scroll", slotSync, true);
function showHome(on) { const hx = $("#homeX"); if (hx) hx.hidden = !S.clips.length; nb("adHome", !!on); $("#home").hidden = !on; slotSync(); setTimeout(slotSync, 400); setTimeout(slotSync, 1200); document.body.classList.toggle("homeOn", on); }
async function openHome() { await saveAuto(); await renderHome(); showHome(true); slotSync(); }
async function openFromHome(id) {
  const b = $("#homeBusy"); b.hidden = false;
  try { const P = await kv("readonly", st => st.get("proj:" + id)); if (!P) throw new Error("x"); await loadProject(P, P.assets.map(a => a.file)); curId = id; showHome(false); toast("\u2713 " + t("restored")); } catch (e) { toast(t("badFile"), true); }
  b.hidden = true;
}
async function newProject() {
  track("project_new");
  await saveAuto(); curId = null;
  await loadProject({ clips: [], assets: [], size: [cv.width, cv.height] }, []);
  showHome(false); toast("\u2713 " + t("newProjT"));
}

// ---------- full-screen export flow ----------
const ES = { on: false, saved: null, mo: null };
window.__cutlineSaved = (ok, where) => { ES.saved = { ok, where }; esSaveLine(); };
function esSaveLine() {
  const e = $("#esSaved"); if (!e) return;
  if (!window.CutlineAndroid) { e.textContent = "\u2713 " + t("expSavedWeb"); e.className = "ok"; return; }
  if (!ES.saved) { e.textContent = "\u23F3 " + t("expSaveWait"); e.className = ""; }
  else if (ES.saved.ok) { e.textContent = "\u2713 " + t("expSavedApp") + (ES.saved.where ? " (" + ES.saved.where + ")" : ""); e.className = "ok"; }
  else { e.textContent = "\u26A0 " + t("expSaveFail"); e.className = "bad"; }
}
function esShow(state) {
  $("#expScreen").hidden = false; document.body.classList.add("esOn");
  $("#esProg").hidden = state !== "prog"; $("#esDone").hidden = state !== "done"; $("#esFail").hidden = state !== "fail";
}
function esHide() { const v = $("#esVid"); try { v.pause(); } catch (e) {} v.removeAttribute("src"); v.load(); $("#expScreen").hidden = true; document.body.classList.remove("esOn"); }
function nat(on, pct, ok) { try { if (window.CutlineAndroid && CutlineAndroid.exportState) CutlineAndroid.exportState(on, pct | 0, !!ok); } catch (e) {} }
function esProgress() {
  const txt = ($("#exportMsg").textContent || ""), m = txt.match(/(\d+)\s*%/);
  if (m) { const p = Math.min(100, +m[1]); $("#esPct").textContent = p + "%"; $("#esFill").style.width = p + "%"; nat(true, p, false); }
  $("#esMsg").textContent = txt.replace(/\s*\d+\s*%.*$/, "").replace(/\.\.\.$/, "").trim() || t("exporting");
}
async function exportAuto() {
  if (exporting || !S.clips.length || ES.on) return;
  ES.on = true; expCancel = false; $("#esCancel").disabled = false; ES.saved = null; const t0 = Date.now(); window.__lastExport = null;
  $("#esPct").textContent = "0%"; $("#esFill").style.width = "0%"; $("#esMsg").textContent = t("exporting"); esShow("prog");
  ES.mo = new MutationObserver(esProgress); ES.mo.observe($("#exportMsg"), { childList: true, characterData: true, subtree: true });
  nat(true, 0, false); track("export_start", S.clips.length);
  let err = null; try { await _exportAuto(); } catch (e) { err = e; console.error(e); }
  ES.mo.disconnect(); ES.on = false;
  if (expCancel) {
    expCancel = false; window.__lastExport = null; exporting = false; try { stop(); } catch (e) {}
    nb("exportCancel"); esHide(); track("export_cancel"); toast("\u2715 " + t("expCancelled")); return;
  }
  const r = window.__lastExport; nat(false, 100, !!(r && r.url && !err));
  if (r && r.url && !err) {
    const v = $("#esVid"); v.src = r.url; v.currentTime = 0;
    $("#esInfo").textContent = (r.ext || "").toUpperCase() + " \u00B7 " + (r.size / 1e6).toFixed(1) + " MB \u00B7 " + r.w + "\u00D7" + r.h + (r.lead ? " \u00B7 " + t("expCover") : "");
    esSaveLine(); esShow("done"); track("export_done", r.ext); nb("adInterstitial");
  } else { track("export_fail"); $("#esErr").textContent = String((err && err.message) || $("#exportMsg").textContent || ""); esShow("fail"); }
}
$("#esCancel").onclick = () => {
  if (!ES.on || expCancel) return; expCancel = true; $("#esCancel").disabled = true; $("#esMsg").textContent = t("expCancelling");
  try { if (exportRec && exportRec.state !== "inactive") exportRec.stop(); } catch (e) {}
};
$("#esBack").onclick = $("#esBack2").onclick = esHide;
$("#esPlay").onclick = () => { const v = $("#esVid"); v.muted = false; v.play().catch(() => {}); };
$("#esHome").onclick = () => { esHide(); openHome(); };

$("#btnHome").onclick = openHome; $("#homeNew").onclick = newProject; $("#homeX").onclick = () => showHome(false);
window.__home = { openHome, renderHome, getIndex, newProject, curIdGet: () => curId };
(async () => { await getIndex(); await renderHome(); showHome(true); })();
// returning to the app after a while lands on the home screen (project is auto-saved first); never interrupts an export
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (hiddenAt && Date.now() - hiddenAt > 45000 && !exporting && $("#expScreen").hidden && $("#home").hidden) openHome();
  hiddenAt = 0;
});

// ---------- pinch zoom + zoom buttons ----------
function setZoom(v, anchorX) {
  const sc = $("#tlScroll"), old = S.pps, nv = Math.max(20, Math.min(300, v)); if (nv === old) return;
  const ax = anchorX ?? sc.clientWidth / 2, tt = (sc.scrollLeft + ax - TLX) / old;
  S.pps = nv; $("#zoom").value = nv; renderTimeline(); scrollProg++; sc.scrollLeft = Math.max(0, tt * nv + TLX - ax); requestAnimationFrame(() => { scrollProg = Math.max(0, scrollProg - 1); }); tlGo(S.t);
}
$("#zoom").oninput = e => setZoom(+e.target.value);
$("#btnZin").onclick = () => setZoom(S.pps * 1.4); $("#btnZout").onclick = () => setZoom(S.pps / 1.4);
{
  const sc = $("#tlScroll"), dist = () => { const [a, b] = [...touchPts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const track = e => { touchPts.clear(); for (const t of e.touches) touchPts.set(t.identifier, { x: t.clientX, y: t.clientY }); };
  sc.addEventListener("touchstart", e => {
    track(e);
    if (touchPts.size < 2) pinch.on = false;
    if (touchPts.size === 2) { drag = null; pinch.d0 = Math.max(1, dist()); pinch.z0 = S.pps; pinch.on = true; }
  }, { capture: true, passive: true });
  sc.addEventListener("touchmove", e => {
    track(e);
    if (!pinch.on || touchPts.size !== 2) return;
    const [a, b] = [...touchPts.values()];
    setZoom(pinch.z0 * dist() / pinch.d0, (a.x + b.x) / 2 - sc.getBoundingClientRect().left);
  }, { capture: true, passive: true });
  const end = e => { track(e); if (touchPts.size < 2) pinch.on = false; };
  sc.addEventListener("touchend", end, { capture: true, passive: true });
  window.addEventListener("pointerup", e => { if (e.pointerType === "touch") { touchPts.delete(e.pointerId); if (touchPts.size < 2) pinch.on = false; } }, true);
  sc.addEventListener("touchcancel", e => { touchPts.clear(); pinch.on = false; }, { capture: true, passive: true });
}

// v1.35: tell CSS when the tool panel is open so the preview keeps its space
(() => { const p = $("#toolPanel"); if (!p) return; const f = () => document.body.classList.toggle("toolOpen", !p.hidden); f(); new MutationObserver(f).observe(p, { attributes: true, attributeFilter: ["hidden"] }); })();
