// Cache de l'appli : coquille hors connexion, données toujours rechargées en priorité.
const VERSION = 'pv-v1';
const COQUILLE = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icone-192.png', 'icone-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(COQUILLE))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== VERSION).map(x => caches.delete(x)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  // réseau d'abord (données et code à jour), cache si hors ligne
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copie = r.clone(); caches.open(VERSION).then(c => c.put(url.pathname.endsWith('donnees.enc') ? 'data/donnees.enc' : e.request, copie)); }
    return r;
  }).catch(() => caches.match(url.pathname.endsWith('donnees.enc') ? 'data/donnees.enc' : e.request)));
});
