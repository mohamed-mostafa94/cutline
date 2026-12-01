"use strict";
// Cutline: a video editor that runs entirely in the browser. No server, no uploads.
const $ = (s, r = document) => r.querySelector(s);
const cv = $("#cv"), ctx = cv.getContext("2d");

// ---------- i18n ----------
const L = {
  en: { import: "Import", addText: "+ Text", srt: "Subtitles (.srt)", export: "Export", media: "Media", drop: "Drop files here or press Import",
    split: "Split", del: "Delete", props: "Properties", selectClip: "Select a clip on the timeline", tV: "Video", tT: "Text", tA: "Audio",
    start: "Start (s)", duration: "Duration (s)", speed: "Speed", volume: "Volume", filter: "Filter", brightness: "Brightness",
    text: "Text", size: "Size", color: "Color", pos: "Position", top: "Top", mid: "Middle", bottom: "Bottom", gaps: "Close gaps",
    none: "None", gray: "Black & white", sepia: "Sepia", vivid: "Vivid", cool: "Cool", warm: "Warm", blur: "Blur", fade: "Faded",
    fadeIn: "Fade in (s)", fadeOut: "Fade out (s)", exporting: "Exporting... keep this tab open", done: "Export finished", newText: "New text", add: "Add to timeline", moveTip: "Click to add to the timeline" },
  ar: { import: "استيراد", addText: "+ نص", srt: "ترجمة (.srt)", export: "تصدير", media: "الملفات", drop: "اسحب الملفات هنا أو اضغط استيراد",
    split: "تقطيع", del: "حذف", props: "الخصائص", selectClip: "اختار مقطع من الخط الزمني", tV: "فيديو", tT: "نص", tA: "صوت",
    start: "البداية (ث)", duration: "المدة (ث)", speed: "السرعة", volume: "مستوى الصوت", filter: "فلتر", brightness: "السطوع",
    text: "النص", size: "الحجم", color: "اللون", pos: "المكان", top: "فوق", mid: "في النص", bottom: "تحت", gaps: "سد الفراغات",
    none: "بدون", gray: "أبيض وأسود", sepia: "سيبيا", vivid: "زاهي", cool: "بارد", warm: "دافئ", blur: "تغبيش", fade: "باهت",
    fadeIn: "ظهور تدريجي (ث)", fadeOut: "اختفاء تدريجي (ث)", exporting: "جاري التصدير... سيب التاب مفتوح", done: "التصدير خلص", newText: "نص جديد", add: "إضافة للخط الزمني", moveTip: "اضغط للإضافة للخط الزمني" }
};
let lang = "en";
const t = k => L[lang][k] || k;
function applyLang() {
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-i]").forEach(e => e.textContent = t(e.dataset.i));
  $("#btnLang").textContent = lang === "ar" ? "EN" : "AR";
  renderAssets(); renderProps();
}

// ---------- state ----------
const S = { assets: {}, clips: [], sel: null, t: 0, playing: false, pps: 60 };
let uid = 1; const id = () => "i" + uid++;
const FILTERS = {
  none: "", gray: "grayscale(1)", sepia: "sepia(.85)", vivid: "saturate(1.7) contrast(1.1)",
  cool: "hue-rotate(-18deg) saturate(1.2)", warm: "sepia(.35) saturate(1.3) hue-rotate(-8deg)", blur: "blur(4px)", fade: "contrast(.8) brightness(1.1) saturate(.8)"
};
const total = () => S.clips.reduce((m, c) => Math.max(m, c.start + c.dur), 0);
const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return m + ":" + (s % 60).toFixed(1).padStart(4, "0"); };
const clipById = i => S.clips.find(c => c.id === i);
const trackEnd = tr => S.clips.filter(c => c.track === tr).reduce((m, c) => Math.max(m, c.start + c.dur), 0);

// ---------- audio graph ----------
let AC = null, exportDest = null;
function audio() {
  if (!AC) { AC = new (window.AudioContext || window.webkitAudioContext)(); exportDest = AC.createMediaStreamDestination(); }
  if (AC.state === "suspended") AC.resume();
  return AC;
}
const els = {}; // clipId -> {el, gain}
function elFor(c) {
  if (els[c.id]) return els[c.id];
  const a = S.assets[c.asset];
  if (!a || a.kind === "image") return null;
  const el = document.createElement(a.kind === "video" ? "video" : "audio");
  el.src = a.url; el.preload = "auto"; el.playsInline = true;
  el.addEventListener("seeked", () => { if (!S.playing) render(S.t); });
  const ac = audio(), src = ac.createMediaElementSource(el), gain = ac.createGain();
  src.connect(gain); gain.connect(ac.destination); gain.connect(exportDest);
  return els[c.id] = { el, gain };
}

// ---------- import ----------
async function addFiles(files) {
  for (const f of files) {
    const kind = f.type.startsWith("video") ? "video" : f.type.startsWith("audio") ? "audio" : f.type.startsWith("image") ? "image" : null;
    if (!kind) continue;
    const a = { id: id(), name: f.name, kind, url: URL.createObjectURL(f), dur: 5, thumb: null };
    if (kind === "image") { a.img = new Image(); a.img.src = a.url; await a.img.decode().catch(() => {}); a.w = a.img.naturalWidth; a.h = a.img.naturalHeight; a.thumb = a.url; }
    else {
      const m = document.createElement(kind === "video" ? "video" : "audio"); m.preload = "metadata"; m.src = a.url;
      await new Promise(r => { m.onloadedmetadata = r; m.onerror = r; });
      a.dur = isFinite(m.duration) ? m.duration : 5;
      if (kind === "video") {
        a.w = m.videoWidth; a.h = m.videoHeight;
        try { m.currentTime = Math.min(0.2, a.dur / 2); await new Promise(r => m.onseeked = r);
          const c = document.createElement("canvas"); c.width = 112; c.height = 72; c.getContext("2d").drawImage(m, 0, 0, 112, 72); a.thumb = c.toDataURL("image/jpeg", .6); } catch (e) {}
      }
    }
    S.assets[a.id] = a;
    if (kind !== "image") peaks(a);
  }
  renderAssets();
}
function addToTimeline(aid) {
  const a = S.assets[aid], tr = a.kind === "audio" ? "a" : "v";
  const c = { id: id(), track: tr, asset: aid, start: trackEnd(tr), in: 0, dur: a.kind === "image" ? 5 : a.dur, speed: 1, vol: 1, filter: "none", bright: 1 };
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
    c = [...S.clips].reverse().find(x => x.track === "v" && t0 > x.start + 0.1 && t0 < x.start + x.dur - 0.1)
      || S.clips.find(x => t0 > x.start + 0.1 && t0 < x.start + x.dur - 0.1);
  }
  if (!c) return;
  const d = t0 - c.start, n = { ...c, id: id(), start: t0, dur: c.dur - d };
  if (c.track !== "t") n.in = c.in + d * c.speed;
  c.dur = d; S.clips.push(n); S.sel = n.id; changed();
}
function del() {
  if (!S.sel) return;
  const c = clipById(S.sel); S.clips = S.clips.filter(x => x.id !== S.sel);
  if (c && els[c.id]) { els[c.id].el.pause(); delete els[c.id]; }
  S.sel = null; changed();
}
function closeGaps() {
  ["v", "a"].forEach(tr => { let p = 0; S.clips.filter(c => c.track === tr).sort((a, b) => a.start - b.start).forEach(c => { c.start = p; p += c.dur; }); });
  changed();
}
function maxDur(c) { const a = S.assets[c.asset]; return (!a || a.kind === "image") ? Infinity : (a.dur - c.in) / c.speed; }

// ---------- render ----------
function targetTime(c, t) { return c.in + (t - c.start) * c.speed; }
const fadeF = (c, t) => { let f = 1; if (c.fin > 0) f = Math.min(f, (t - c.start) / c.fin); if (c.fout > 0) f = Math.min(f, (c.start + c.dur - t) / c.fout); return Math.max(0, Math.min(1, f)); };
const active = (c, t) => t >= c.start && t < c.start + c.dur;
function render(t) {
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, cv.width, cv.height);
  const vs = S.clips.filter(c => c.track === "v" && active(c, t)).sort((a, b) => a.start - b.start);
  for (const c of vs) {
    const a = S.assets[c.asset]; let src = null;
    if (a.kind === "image") src = a.img; else { const e = elFor(c); if (e) { src = e.el; if (!S.playing && Math.abs(src.currentTime - targetTime(c, t)) > 0.04) src.currentTime = targetTime(c, t); } }
    const w = a.kind === "image" ? a.w : src && src.videoWidth, h = a.kind === "image" ? a.h : src && src.videoHeight;
    if (!src || !w) continue;
    const k = Math.min(cv.width / w, cv.height / h), dw = w * k, dh = h * k;
    ctx.globalAlpha = fadeF(c, t);
    ctx.filter = ((FILTERS[c.filter] || "") + (c.bright !== 1 ? ` brightness(${c.bright})` : "")).trim() || "none";
    ctx.drawImage(src, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
    ctx.filter = "none"; ctx.globalAlpha = 1;
  }
  for (const c of S.clips.filter(c => c.track === "t" && active(c, t))) {
    const px = Math.round(cv.height * c.size / 100); ctx.font = `700 ${px}px system-ui,"Segoe UI",Tahoma,sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round"; ctx.lineWidth = px / 6;
    ctx.globalAlpha = fadeF(c, t); ctx.strokeStyle = "#000"; ctx.fillStyle = c.color; ctx.direction = /[\u0600-\u06FF]/.test(c.text) ? "rtl" : "ltr";
    const lines = c.text.split("\n"), lh = px * 1.25;
    const y0 = c.pos === "top" ? cv.height * .1 : c.pos === "mid" ? cv.height / 2 - lh * (lines.length - 1) / 2 : cv.height * .9 - lh * (lines.length - 1);
    lines.forEach((l, i) => { ctx.strokeText(l, cv.width / 2, y0 + i * lh); ctx.fillText(l, cv.width / 2, y0 + i * lh); });
    ctx.globalAlpha = 1;
  }
}
function syncMedia(t) {
  for (const c of S.clips) {
    if (c.track === "t") continue;
    const a = S.assets[c.asset]; if (!a || a.kind === "image") continue;
    if (active(c, t)) {
      const e = elFor(c), tt = targetTime(c, t);
      e.gain.gain.value = c.vol * fadeF(c, t); e.el.playbackRate = c.speed;
      if (e.el.paused) { e.el.currentTime = tt; e.el.play().catch(() => {}); }
      else if (Math.abs(e.el.currentTime - tt) > 0.3) e.el.currentTime = tt;
    } else if (els[c.id] && !els[c.id].el.paused) els[c.id].el.pause();
  }
}
let wall0 = 0, t0 = 0, onEnd = null;
function tick() {
  if (!S.playing) return;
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
    d.innerHTML = (a.thumb ? `<img src="${a.thumb}">` : `<div class="ph">${a.kind === "audio" ? "&#9835;" : "&#9654;"}</div>`) + `<div><div class="nm"></div><small>${a.kind} ${a.kind === "image" ? "" : fmt(a.dur)}</small></div>`;
    d.querySelector(".nm").textContent = a.name; d.onclick = () => addToTimeline(a.id); box.appendChild(d);
  });
}

// ---------- UI: timeline ----------
function renderTimeline() {
  const pps = S.pps, W = Math.max(total() + 10, 30) * pps;
  $("#tlInner").style.width = (W + 60) + "px";
  const ru = $("#ruler"); ru.style.width = W + "px"; ru.innerHTML = "";
  const step = pps >= 100 ? 1 : pps >= 50 ? 2 : 5;
  for (let s = 0; s * pps < W; s += step) { const e = document.createElement("span"); e.style.left = s * pps + "px"; e.textContent = fmt(s).replace(".0", ""); ru.appendChild(e); }
  document.querySelectorAll(".track").forEach(tr => {
    tr.style.width = W + "px"; tr.querySelectorAll(".clip").forEach(x => x.remove());
    S.clips.filter(c => c.track === tr.dataset.track).forEach(c => {
      const e = document.createElement("div"); e.className = "clip " + c.track + (c.id === S.sel ? " sel" : "");
      e.style.left = c.start * pps + "px"; e.style.width = Math.max(8, c.dur * pps) + "px";
      const a = S.assets[c.asset]; e.textContent = c.track === "t" ? c.text.replace(/\n/g, " ") : a.name;
      e.insertAdjacentHTML("beforeend", '<i class="h l"></i><i class="h r"></i>');
      if (a && a.peaks) { const w = document.createElement("canvas"); w.className = "wf"; e.appendChild(w); drawWave(c, w); }
      e.dataset.id = c.id; tr.appendChild(e);
    });
  });
  updateHead();
}
function updateHead() {
  $("#playhead").style.left = (60 + S.t * S.pps) + "px";
  $("#time").textContent = fmt(S.t) + " / " + fmt(total());
  const sc = $("#tlScroll"), x = 60 + S.t * S.pps;
  if (S.playing && (x > sc.scrollLeft + sc.clientWidth - 20 || x < sc.scrollLeft)) sc.scrollLeft = x - 80;
}
// drag / trim
let drag = null;
$("#tlInner").addEventListener("pointerdown", ev => {
  const ce = ev.target.closest(".clip");
  if (!ce) return;
  const c = clipById(ce.dataset.id); S.sel = c.id;
  const mode = ev.target.classList.contains("l") ? "l" : ev.target.classList.contains("r") ? "r" : "m";
  drag = { c, mode, x: ev.clientX, o: { ...c } }; renderTimeline(); renderProps();
});
function snap(v, c) {
  const pts = [0, S.t]; S.clips.forEach(o => { if (o !== c) { pts.push(o.start, o.start + o.dur); } });
  const th = 8 / S.pps; let best = v, bd = th; for (const p of pts) if (Math.abs(p - v) < bd) { bd = Math.abs(p - v); best = p; } return best;
}
window.addEventListener("pointermove", ev => {
  if (!drag) return; const { c, mode, o } = drag, d = (ev.clientX - drag.x) / S.pps;
  const isT = c.track === "t";
  if (mode === "m") c.start = Math.max(0, snap(snapEnd(o.start + d, c, o), c));
  else if (mode === "l") {
    let ns = Math.max(0, snap(o.start + d, c)); let dd = ns - o.start;
    if (!isT) dd = Math.max(dd, -o.in / o.speed);
    dd = Math.min(dd, o.dur - 0.1); c.start = o.start + dd; c.dur = o.dur - dd; if (!isT) c.in = o.in + dd * o.speed;
  } else { c.dur = Math.max(0.1, Math.min(snap(o.start + o.dur + d, c) - o.start, maxDur({ ...o }))); }
  renderTimeline(); renderProps(true); if (!S.playing) render(S.t);
});
function snapEnd(v, c, o) { const e = snap(v + o.dur, c); return e !== v + o.dur ? e - o.dur : v; }
window.addEventListener("pointerup", () => { if (drag) { drag = null; commit(); renderProps(); } });
$("#ruler").addEventListener("pointerdown", ev => { const mv = e => seek((e.clientX - $("#ruler").getBoundingClientRect().left) / S.pps); mv(ev); const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); }; window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up); });
document.querySelectorAll(".track").forEach(tr => tr.addEventListener("pointerdown", ev => { if (ev.target === tr) { S.sel = null; seek((ev.clientX - tr.getBoundingClientRect().left) / S.pps); renderTimeline(); renderProps(); } }));

// ---------- UI: properties ----------
function row(label, html) { return `<div class="row"><label>${label}</label>${html}</div>`; }
function renderProps(light) {
  const c = clipById(S.sel), box = $("#propBody");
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
      h += row(t("volume") + " " + Math.round(c.vol * 100) + "%", `<input id="p_vol" type="range" min="0" max="2" step=".05" value="${c.vol}">`);
    }
    if (a.kind !== "audio") {
      h += row(t("filter"), `<select id="p_filter">${Object.keys(FILTERS).map(f => `<option value="${f}" ${c.filter === f ? "selected" : ""}>${t(f)}</option>`).join("")}</select>`);
      h += row(t("brightness"), `<input id="p_bright" type="range" min=".4" max="1.8" step=".05" value="${c.bright}">`);
    }
  }
  h += row(t("fadeIn"), `<input id="p_fin" type="range" min="0" max="3" step=".1" value="${c.fin || 0}">`) + row(t("fadeOut"), `<input id="p_fout" type="range" min="0" max="3" step=".1" value="${c.fout || 0}">`);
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
  on("p_fin", v => c.fin = +v); on("p_fout", v => c.fout = +v);
  $("#p_gaps").onclick = closeGaps;
}
var e; // legacy scratch used in volume label

const H = { stack: [JSON.stringify([])], i: 0 };
function commit() { const j = JSON.stringify(S.clips); if (j === H.stack[H.i]) return; H.stack = H.stack.slice(0, H.i + 1); H.stack.push(j); if (H.stack.length > 100) H.stack.shift(); H.i = H.stack.length - 1; }
function undoTo(i) { if (i < 0 || i >= H.stack.length) return; stop(); H.i = i; S.clips = JSON.parse(H.stack[i]); if (!clipById(S.sel)) S.sel = null; renderTimeline(); renderProps(); render(S.t); }
function changed() { commit(); renderTimeline(); renderProps(); render(S.t); }

// ---------- export ----------
async function doExport() {
  if (!S.clips.length) return;
  stop(); audio();
  const types = ["video/mp4;codecs=avc1,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
  const mime = types.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)); if (!mime) { alert("MediaRecorder not supported in this browser"); return; }
  const stream = cv.captureStream(30); exportDest.stream.getAudioTracks().forEach(tk => stream.addTrack(tk));
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 }), chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const msg = $("#exportMsg"); msg.hidden = false; msg.textContent = t("exporting");
  const fin = new Promise(r => rec.onstop = r);
  S.t = 0; rec.start(250);
  onEnd = () => { onEnd = null; setTimeout(() => rec.stop(), 400); };
  const prog = setInterval(() => msg.textContent = t("exporting") + " " + Math.round(100 * S.t / total()) + "%", 500);
  play(); await fin; clearInterval(prog);
  const ext = mime.startsWith("video/mp4") ? "mp4" : "webm"; let blob = new Blob(chunks, { type: mime.split(";")[0] });
  if (ext === "webm" && window.ysFixWebmDuration) blob = await new Promise(r => ysFixWebmDuration(blob, total() * 1000, r, { logger: false }));
  const u = URL.createObjectURL(blob), a = document.createElement("a"); a.href = u; a.download = "cutline-export." + ext; a.click();
  msg.textContent = t("done") + " (" + ext + ", " + (blob.size / 1e6).toFixed(1) + " MB)";
  window.__lastExport = { ext, size: blob.size, url: u };
}

// ---------- wiring ----------
$("#btnImport").onclick = () => $("#file").click();
$("#file").onchange = e => { addFiles([...e.target.files]); e.target.value = ""; };
$("#btnText").onclick = () => addText();
$("#btnSrt").onclick = () => $("#srtFile").click();
$("#srtFile").onchange = async e => { const f = e.target.files[0]; if (f) parseSrt(await f.text()); e.target.value = ""; };
$("#propBody").addEventListener("change", commit);
$("#btnUndo").onclick = () => undoTo(H.i - 1); $("#btnRedo").onclick = () => undoTo(H.i + 1);
$("#btnPlay").onclick = () => S.playing ? stop() : play();
$("#btnSplit").onclick = split; $("#btnDel").onclick = del; $("#btnExport").onclick = doExport;
$("#btnLang").onclick = () => { lang = lang === "en" ? "ar" : "en"; applyLang(); };
$("#zoom").oninput = e => { S.pps = +e.target.value; renderTimeline(); };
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
window.__S = S; // for tests
applyLang(); renderTimeline(); render(0);

// ---------- waveform ----------
async function peaks(a) {
  try {
    const buf = await (await fetch(a.url)).arrayBuffer(); if (buf.byteLength > 300e6) return;
    const d = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf), ch = d.getChannelData(0), n = Math.min(4000, Math.ceil(d.duration * 40)), out = new Float32Array(n), step = ch.length / n;
    for (let i = 0; i < n; i++) { let m = 0; const e = Math.min(ch.length, (i + 1) * step | 0); for (let j = i * step | 0; j < e; j += 8) m = Math.max(m, Math.abs(ch[j])); out[i] = m; }
    a.peaks = out; a.pd = d.duration; renderTimeline();
  } catch (e) { /* no audio track */ }
}
function drawWave(c, cvs) {
  const a = S.assets[c.asset]; if (!a || !a.peaks) return;
  const w = cvs.width = Math.max(8, c.dur * S.pps | 0), h = cvs.height = 48, g = cvs.getContext("2d"), n = a.peaks.length;
  g.fillStyle = "#ffffffa0";
  for (let x = 0; x < w; x++) { const ts = c.in + (x / S.pps) * c.speed, k = Math.min(n - 1, ts / a.pd * n | 0), v = Math.min(1, a.peaks[k] * 1.4 * (c.vol || 1)); g.fillRect(x, h / 2 - v * h / 2, 1, Math.max(1, v * h)); }
}
