/* Lexique — rappel quotidien par notification.
 *
 * Le téléphone s'abonne aux notifications push et confie au serveur de
 * l'application Tâches (todo-app/worker/lexique.ts) : l'heure du rappel et,
 * pour les trois semaines qui viennent, combien de cartes seront à revoir et
 * combien de nouvelles attendent ce jour-là. Seulement des nombres, jamais
 * les mots. Le calendrier est renvoyé à chaque changement (séance, ajout,
 * suppression, ouverture de l'application) ; le serveur envoie la
 * notification à l'heure dite s'il y a quelque chose à réviser.
 *
 * Sur iPhone, les notifications n'existent que pour l'application ajoutée à
 * l'écran d'accueil (iOS 16.4 et plus), pas dans Safari.
 */
(function (global) {
  'use strict';

  var API = 'https://taches-api.lacaille.workers.dev';
  // Moitié publique de la paire VAPID du serveur (todo-app/wrangler.jsonc).
  var VAPID_PUBLIC_KEY = 'BL9EyuEmPJkhamCZFbApHHuRsrxwe3qNxtWa27pZI2m6pEeysYBIeQW-lLoo9gnsJWE8YC0Mj6dsYqpiYMPAZrg';
  var KEY = 'lexique.rappel';
  var DAYS_AHEAD = 21;

  function load() {
    try {
      var r = JSON.parse(localStorage.getItem(KEY));
      if (r && typeof r.hour === 'number') return r;
    } catch (e) { /* illisible : valeurs par défaut */ }
    return { on: false, hour: 20 };
  }
  var state = load();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* stockage plein */ } }

  function isStandalone() {
    return (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }
  function isAppleMobile() {
    var ua = navigator.userAgent;
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  }

  /* 'ok' | 'needs-install' (Safari sur iPhone) | 'unsupported' */
  function support() {
    if (location.protocol === 'file:') return 'unsupported';
    if ('serviceWorker' in navigator && 'PushManager' in global && 'Notification' in global) return 'ok';
    return isAppleMobile() && !isStandalone() ? 'needs-install' : 'unsupported';
  }

  function keyBytes(b64url) {
    var b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(b64 + '==='.slice((b64.length + 3) % 4));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function sameKey(current, expected) {
    if (!current) return true;
    var a = new Uint8Array(current);
    if (a.length !== expected.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== expected[i]) return false;
    return true;
  }

  function registration() {
    return navigator.serviceWorker.getRegistration().then(function (r) {
      return r ? navigator.serviceWorker.ready : navigator.serviceWorker.register('./sw.js').then(function () { return navigator.serviceWorker.ready; });
    });
  }

  /* L'abonnement actuel, refait s'il a été créé avec une autre clé serveur. */
  function subscription() {
    var key = keyBytes(VAPID_PUBLIC_KEY);
    return registration().then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        if (sub && sameKey(sub.options && sub.options.applicationServerKey, key)) return sub;
        return (sub ? sub.unsubscribe() : Promise.resolve()).then(function () {
          return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        });
      });
    });
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  /* Pour chaque jour à venir, ce qu'il y aurait à réviser à l'heure du rappel
     si l'on ne révisait pas d'ici là. */
  function schedule() {
    var days = [];
    var base = new Date();
    for (var i = 0; i < DAYS_AHEAD; i++) {
      var d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i, state.hour, 0, 0, 0);
      var due = 0, fresh = 0;
      ['en', 'es'].forEach(function (l) {
        var s = Store.stats(l, d.getTime());
        due += s.due; fresh += s.fresh;
      });
      days.push({ date: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()), due: due, fresh: fresh });
    }
    return days;
  }

  function post(path, body) {
    return fetch(API + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (r.ok) return r;
      if (r.status === 503) throw new Error('Le serveur n\'accepte plus de nouveaux rappels.');
      if (r.status >= 500) throw new Error('Le serveur a rencontré une erreur (' + r.status + '). Réessayez plus tard.');
      throw new Error('Le serveur a refusé l\'abonnement (' + r.status + ').');
    }, function () {
      // « Load failed » (Safari) / « Failed to fetch » : pas de réponse lisible.
      throw new Error('Serveur injoignable. Vérifiez la connexion et réessayez.');
    });
  }

  function send(sub, welcome) {
    var j = sub.toJSON();
    return post('/api/lexique/reminder', {
      endpoint: sub.endpoint,
      keys: { p256dh: j.keys && j.keys.p256dh, auth: j.keys && j.keys.auth },
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      hour: state.hour,
      days: schedule(),
      welcome: !!welcome
    });
  }

  /* À appeler directement depuis un geste : iOS n'affiche la demande
     d'autorisation que dans un geste, avant toute attente. */
  function enable(hour) {
    var asked = Notification.requestPermission();
    return Promise.resolve(asked).then(function (perm) {
      if (perm !== 'granted') throw new Error(perm === 'denied'
        ? 'Les notifications sont refusées pour Lexique : à réautoriser dans Réglages › Notifications.'
        : 'Autorisation non accordée.');
      if (typeof hour === 'number') state.hour = hour;
      return subscription();
    }).then(function (sub) {
      return send(sub, true);
    }).then(function () {
      state.on = true; save();
    });
  }

  function disable() {
    state.on = false; save();
    return navigator.serviceWorker.getRegistration().then(function (reg) {
      return reg && reg.pushManager.getSubscription();
    }).then(function (sub) {
      if (!sub) return;
      var endpoint = sub.endpoint;
      return sub.unsubscribe().then(function () {
        return post('/api/lexique/reminder/delete', { endpoint: endpoint }).catch(function () {});
      });
    });
  }

  function setHour(hour) {
    state.hour = hour; save();
    return sync(true);
  }

  /* Renvoie le calendrier (et l'abonnement, renouvelé si le navigateur l'a
     perdu). Regroupé : plusieurs changements rapprochés font un seul envoi. */
  var timer = null;
  function sync(now) {
    if (!state.on || support() !== 'ok') return Promise.resolve();
    if (Notification.permission !== 'granted') { state.on = false; save(); return Promise.resolve(); }
    clearTimeout(timer);
    return new Promise(function (resolve) {
      timer = setTimeout(function () {
        subscription().then(function (sub) { return send(sub, false); })
          .catch(function () { /* hors ligne : le prochain changement renverra tout */ })
          .then(resolve);
      }, now ? 0 : 1500);
    });
  }

  global.Reminder = {
    support: support,
    get on() { return state.on && support() === 'ok' && Notification.permission === 'granted'; },
    get hour() { return state.hour; },
    enable: enable, disable: disable, setHour: setHour, sync: sync, schedule: schedule
  };
})(window);
