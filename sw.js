/* Mon Jardin — fonctionnement hors ligne et mises à jour automatiques. Changer VERSION à chaque publication. */
const VERSION = 'jardin-0.2.2';
const FILES = ['./', 'index.html', 'plantes.js', 'config.js', 'sync.js', 'manifest.webmanifest', 'icon.svg'];
const EXTERNE = 'jardin-externe'; /* polices et bibliothèque Firebase, gardées pour le hors-ligne */

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  /* Uniquement nos anciens caches : les autres applis (Budget, Sport, Saint Lait) vivent à la même adresse. */
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('jardin-') && k !== VERSION && k !== EXTERNE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com' || (u.hostname === 'www.gstatic.com' && u.pathname.startsWith('/firebasejs/'))) {
    e.respondWith(caches.open(EXTERNE).then(c => c.match(e.request).then(r => r || fetch(e.request).then(n => { if (n.ok) c.put(e.request, n.clone()); return n; }).catch(() => new Response('', { status: 504 })))));
    return;
  }
  if (u.origin !== self.location.origin || !u.pathname.startsWith(new URL('./', self.location).pathname)) return; /* météo, Gemini, Firebase : toujours le réseau */
  /* Nos fichiers : réponse immédiate depuis le cache, puis rafraîchissement en arrière-plan (« no-cache » : on demande toujours au serveur s'il y a du neuf). */
  e.respondWith(caches.open(VERSION).then(c => c.match(e.request, { ignoreSearch: true }).then(r => {
    const net = fetch(e.request, { cache: 'no-cache' }).then(n => { if (n.ok) c.put(e.request, n.clone()); return n; }).catch(() => r || caches.match('index.html'));
    return r || net;
  })));
});
