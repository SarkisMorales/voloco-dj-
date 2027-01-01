/* Primero la red, y si no hay, la copia guardada: siempre actualizado, y anda sin internet. */
const CACHE = 'falsete-7';
const FILES = [
  './', 'css/app.css', 'js/app.js', 'js/engine.js', 'js/stage.js', 'js/presets.js', 'js/theory.js', 'js/takes.js', 'js/cast.js', 'js/air.js',
  'js/demo-voice.js', 'js/analysis.js', 'js/beats.js', 'js/worker.js', 'js/mp3-worker.js', 'vendor/lamejs.iife.js', 'vendor/mpg123-decoder.min.js',
  'audio/voice-engine.js', 'audio/recorder.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('falsete-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
));
self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const font = /fonts\.(googleapis|gstatic)\.com$/.test(new URL(request.url).hostname);
  if (new URL(request.url).origin !== location.origin && !font) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request, { ignoreSearch: true });
    if (font && hit) return hit;
    try {
      const res = await fetch(request);
      if (res.ok || res.type === 'opaque') cache.put(request, res.clone());
      return res;
    } catch (err) {
      if (hit) return hit;
      throw err;
    }
  })());
});
