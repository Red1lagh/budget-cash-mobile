// Service worker : l'appli complète est mise en cache, elle s'ouvre donc sans connexion.
const CACHE = "especes-v4";
const FICHIERS = ["./", "./index.html", "./style.css", "./app.js", "./zip.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];
// cache: "reload" : on télécharge toujours la version publiée, jamais une copie du cache HTTP du navigateur.
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FICHIERS.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).catch(() => caches.match("./index.html"))));
});
