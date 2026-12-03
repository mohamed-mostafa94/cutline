const V="cutline-v53";
const FILES=["./","index.html","style.css?v=53","langs.js?v=53","fix-webm-duration.js?v=53","mp4-muxer.js?v=53","webm-muxer.js?v=53","app.js?v=53","mp4box.all.mjs","rolldown-runtime-CNh9ExCG.mjs","styp-BbiO7KT1.mjs","manifest.webmanifest","icon-192.png","icon-512.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(V).then(c=>Promise.all(FILES.map(f=>c.add(f).catch(()=>0)))).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener("fetch",e=>{const r=e.request;if(r.method!=="GET"||new URL(r.url).origin!==location.origin)return;
if(r.mode==="navigate"){e.respondWith(fetch(r.url,{cache:"reload"}).then(res=>{if(res.ok){const cp=res.clone();caches.open(V).then(c=>c.put("index.html",cp))}return res}).catch(()=>caches.match("index.html")));return}
e.respondWith(caches.match(r,{ignoreSearch:false}).then(m=>m||fetch(r).then(res=>{if(res.ok){const cp=res.clone();caches.open(V).then(c=>c.put(r,cp))}return res}).catch(()=>r.mode==="navigate"?caches.match("index.html"):Response.error())))});
