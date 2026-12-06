/* Lexique — service worker.
 *
 * Réseau d'abord pour le code de l'application (page, styles, scripts,
 * manifeste) : dès qu'il y a du réseau, la dernière version publiée
 * s'affiche, sans dépendre d'un numéro de cache à incrémenter à la main. Le
 * cache sert de repli hors ligne. Les icônes, elles, ne changent pratiquement
 * jamais : cache d'abord, mise à jour en arrière-plan.
 */
var CACHE = 'lexique-v3';
var ASSETS = [
  './',
  './index.html',
  './assets/styles.css',
  './assets/lookup.js',
  './assets/store.js',
  './assets/reminder.js',
  './assets/app.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(ASSETS); })
      .catch(function () { /* un fichier manquant ne doit pas bloquer l'installation */ })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.map(function (k) { return k === CACHE ? null : caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function putInCache(request, response) {
  if (!response || !response.ok) return;
  var copy = response.clone();
  caches.open(CACHE).then(function (c) { c.put(request, copy); }).catch(function () {});
}

/* Réseau d'abord : on revalide auprès du serveur (no-cache → 304 si rien n'a
   changé), et on ne retombe sur le cache qu'en cas d'échec réseau. */
function networkFirst(request) {
  return fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' })
    .then(function (res) { putInCache(request, res); return res; })
    .catch(function () {
      return caches.match(request).then(function (hit) {
        if (hit) return hit;
        if (request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    });
}

/* Cache d'abord, avec rafraîchissement silencieux derrière. */
function cacheFirst(request) {
  return caches.match(request).then(function (hit) {
    var network = fetch(request)
      .then(function (res) { putInCache(request, res); return res; })
      .catch(function () { return hit; });
    return hit || network;
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;

  if (req.destination === 'image' || url.pathname.indexOf('/icons/') !== -1) {
    e.respondWith(cacheFirst(req));
  } else {
    e.respondWith(networkFirst(req));
  }
});

/* Rappel quotidien (assets/reminder.js, envoyé par todo-app/worker/lexique.ts).
   Contenu : { title, body, tag, badge }. iOS exige qu'un push affiche
   toujours une notification, sans quoi il finit par couper l'abonnement. */
self.addEventListener('push', function (e) {
  var data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) { /* pas du JSON : notification générique */ }
  var nav = self.navigator;
  var badge = typeof data.badge === 'number' && nav.setAppBadge
    ? (data.badge > 0 ? nav.setAppBadge(data.badge) : nav.clearAppBadge()).catch(function () {})
    : Promise.resolve();
  e.waitUntil(Promise.all([
    self.registration.showNotification(data.title || 'Lexique', {
      body: data.body || 'Des cartes vous attendent.',
      tag: data.tag || 'lexique',
      icon: './icons/icon-192.png'
    }),
    badge
  ]));
});

/* Toucher la notification ouvre les listes, dans la fenêtre déjà ouverte s'il y en a une. */
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var target = new URL('./?v=reviser', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    var win = list.filter(function (c) { return c.url.indexOf(self.registration.scope) === 0 && 'focus' in c; })[0];
    if (win) {
      return win.navigate(target).then(function (c) { return (c || win).focus(); }).catch(function () { return win.focus(); });
    }
    return self.clients.openWindow(target);
  }));
});
