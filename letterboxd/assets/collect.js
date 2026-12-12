/* unboxd — le bouton « Collecter », à lancer sur letterboxd.com.
 *
 * Ce fichier n'est pas chargé par l'application : l'écran Membres en fait un
 * favori (« javascript:… ») avec la configuration du groupe (CFG). Cliqué sur
 * letterboxd.com, il lit, comme le ferait la personne en naviguant, les pages
 * que le serveur ne peut pas lire : films notés, liste d'envies, favoris de
 * chaque membre, puis la moyenne Letterboxd des films qui n'en ont pas encore.
 * Il va doucement (300 ms entre deux pages, 4 pages de films à la fois au
 * plus) et s'arrête au premier refus, en gardant ce qui a été lu.
 *
 * L'envoi : directement au serveur ; si le navigateur le refuse, un fichier
 * .json est téléchargé, à importer dans l'écran Membres.
 *
 * Écrit sans commentaire en fin de ligne ni « // » : le favori est ce texte
 * replié, et l'application ne retire que les commentaires en bloc.
 */
(function (CFG) {
  'use strict';
  if (window.__cineclubCollect) return;
  if (!CFG.dev && !/(^|\.)letterboxd\.com$/.test(location.hostname)) {
    alert('Ouvrez d’abord letterboxd.com dans cet onglet, puis cliquez à nouveau sur « ' + CFG.label + ' ».');
    return;
  }
  window.__cineclubCollect = true;

  var PAUSE = 300;
  var PARALLEL = 4;
  var MAX_PAGES = 80;
  var stopped = false;

  var box = document.createElement('div');
  box.setAttribute('style', 'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:320px;max-width:calc(100vw - 32px);' +
    'background:#1b2127;color:#dfe6ec;border:1px solid #2c3540;border-radius:8px;padding:14px 16px;' +
    'font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;text-align:left');
  var title = document.createElement('div');
  title.setAttribute('style', 'font-weight:600;margin-bottom:6px');
  title.textContent = 'Unboxd · ' + CFG.name;
  var line = document.createElement('div');
  line.setAttribute('style', 'color:#a3b0bc');
  var action = document.createElement('button');
  action.setAttribute('style', 'margin-top:10px;padding:6px 12px;border:1px solid #2c3540;border-radius:6px;background:#232b33;color:#dfe6ec;font:inherit;cursor:pointer');
  action.textContent = 'Arrêter';
  action.onclick = function () {
    if (stopped === 'done') { box.remove(); window.__cineclubCollect = false; return; }
    stopped = true;
    say('Arrêt demandé : envoi de ce qui a été lu…');
  };
  box.appendChild(title);
  box.appendChild(line);
  box.appendChild(action);
  document.body.appendChild(box);

  function say(text) { line.textContent = text; }
  function finish(text, link) {
    stopped = 'done';
    line.textContent = text;
    if (link) {
      var a = document.createElement('a');
      a.href = link;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Ouvrir le groupe';
      a.setAttribute('style', 'display:block;margin-top:8px;color:#4bbf73');
      line.appendChild(a);
    }
    action.textContent = 'Fermer';
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function Refused(status) { this.status = status; }
  var parser = new DOMParser();

  async function page(path) {
    if (stopped) throw new Refused('stop');
    await sleep(PAUSE);
    var res = await fetch(path, { credentials: 'include' });
    if (res.status === 404) return null;
    if (res.status === 403 || res.status === 429 || res.status === 503) throw new Refused(res.status);
    if (!res.ok) throw new Refused(res.status);
    var html = await res.text();
    if (/<title>\s*Just a moment/i.test(html.slice(0, 3000))) throw new Refused('challenge');
    return parser.parseFromString(html, 'text/html');
  }

  function splitName(name) {
    var m = /^(.*?)\s*\((\d{4})\)\s*$/.exec(name || '');
    return m ? { title: m[1], year: Number(m[2]) } : { title: name || null, year: null };
  }

  function lidOf(el) {
    var holder = el.hasAttribute('data-postered-identifier') ? el : el.closest('li') && el.closest('li').querySelector('[data-postered-identifier]');
    var raw = holder ? holder.getAttribute('data-postered-identifier') : null;
    if (!raw) return null;
    if (/^[A-Za-z0-9]{2,12}$/.test(raw)) return raw;
    var m = /"lid"\s*:\s*"([A-Za-z0-9]{2,12})"/.exec(raw);
    return m ? m[1] : null;
  }

  function gridItems(doc) {
    var out = [];
    var seen = {};
    doc.querySelectorAll('[data-item-slug],[data-film-slug]').forEach(function (el) {
      var slug = el.getAttribute('data-item-slug') || el.getAttribute('data-film-slug');
      if (!slug || !/^[a-z0-9-]+$/.test(slug) || seen[slug]) return;
      seen[slug] = true;
      var li = el.closest('li') || el.parentElement;
      var img = li && li.querySelector('img[alt]');
      var named = splitName(el.getAttribute('data-item-full-display-name') || el.getAttribute('data-item-name') || (img && img.getAttribute('alt')));
      var ratedEl = li && li.querySelector('[class*="rated-"]');
      var rated = ratedEl ? /\brated-(\d{1,2})\b/.exec(ratedEl.className) : null;
      out.push({ slug: slug, lid: lidOf(el), title: named.title, year: named.year, rating: rated ? Number(rated[1]) / 2 : null });
    });
    return out;
  }

  function lastPage(doc) {
    var last = 1;
    doc.querySelectorAll('.paginate-page a, .paginate-pages a, a[href*="/page/"]').forEach(function (a) {
      var m = /\/page\/(\d+)\/?$/.exec(a.getAttribute('href') || '');
      var n = m ? Number(m[1]) : Number((a.textContent || '').trim());
      if (n > last && n < 1000) last = n;
    });
    return Math.min(last, MAX_PAGES);
  }

  function hasNext(doc) {
    return !!doc.querySelector('a.next, .paginate-next a, a.paginate-next');
  }

  async function grid(base, label) {
    var doc = await page(base);
    if (!doc) return [];
    var items = gridItems(doc);
    var last = lastPage(doc);
    for (var p = 2; p <= MAX_PAGES && (p <= last || hasNext(doc)); p++) {
      say(label + ' : page ' + p + (last >= p ? ' sur ' + last : '') + '…');
      doc = await page(base + 'page/' + p + '/');
      if (!doc) break;
      var more = gridItems(doc);
      if (!more.length) break;
      items = items.concat(more);
      last = Math.max(last, lastPage(doc));
    }
    return items;
  }

  async function groupFromServer() {
    try {
      var res = await fetch(CFG.api + '/api/lb/groups/' + CFG.group, { credentials: 'omit' });
      return res.ok ? await res.json() : null;
    } catch (e) {
      return null;
    }
  }

  /** Pays et langue principale, dans l'onglet « Details » de la page du film. */
  function filmDetails(doc) {
    function section(names, kind) {
      var out = [];
      doc.querySelectorAll('h3').forEach(function (h) {
        if (names.indexOf(h.textContent.trim()) === -1 || out.length) return;
        var list = h.nextElementSibling;
        if (!list) return;
        list.querySelectorAll('a[href^="/films/' + kind + '/"]').forEach(function (a) {
          var name = a.textContent.trim();
          if (name && out.indexOf(name) === -1) out.push(name);
        });
      });
      return out;
    }
    var language = section(['Primary Language', 'Language'], 'language')[0];
    if (!language) {
      var any = doc.querySelector('a[href^="/films/language/"]');
      language = any ? any.textContent.trim() : null;
    }
    return { countries: section(['Countries', 'Country'], 'country').slice(0, 6), language: language || null };
  }

  async function averages(slugs, onProgress) {
    var out = [];
    var next = 0;
    async function worker() {
      while (next < slugs.length && !stopped) {
        var slug = slugs[next++];
        var doc = await page('/film/' + slug + '/');
        if (doc) {
          var meta = doc.querySelector('meta[name="twitter:data2"]');
          var avg = meta ? parseFloat(meta.getAttribute('content')) : NaN;
          var og = doc.querySelector('meta[property="og:title"]');
          var named = splitName(og ? og.getAttribute('content') : null);
          var details = filmDetails(doc);
          out.push({ slug: slug, avg: avg > 0 && avg <= 5 ? avg : null, title: named.title, year: named.year, countries: details.countries, language: details.language });
        }
        onProgress(out.length);
      }
    }
    var workers = [];
    for (var i = 0; i < PARALLEL; i++) workers.push(worker());
    await Promise.all(workers);
    return out;
  }

  async function send(payload) {
    try {
      var res = await fetch(CFG.api + '/api/lb/groups/' + CFG.group + '/collect', {
        method: 'POST',
        credentials: 'omit',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) return 'sent';
      return res.status === 404 ? 'gone' : 'file';
    } catch (e) {
      return 'file';
    }
  }

  function download(payload) {
    var data = Object.assign({ cineclub: 'collecte', group: CFG.group, at: Date.now() }, payload);
    var url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = 'unboxd-' + CFG.group + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  async function run() {
    say('Lecture du groupe…');
    var server = await groupFromServer();
    var members = server ? server.members.filter(function (m) { return m.status !== 'missing'; }).map(function (m) { return m.username; }) : CFG.members;
    var known = {};
    // Un film est connu quand le serveur a sa moyenne et son pays (5ᵉ case, null tant qu'il n'est pas lu).
    if (server) Object.keys(server.films).forEach(function (k) { var f = server.films[k]; if (f[2] !== null && f[3] != null) known[k] = true; });

    var collected = [];
    var refused = null;
    for (var i = 0; i < members.length && !refused; i++) {
      var u = members[i];
      var entry = { username: u, complete: false, films: [], watchlist: null, favorites: null };
      var who = '@' + u + ' (' + (i + 1) + '/' + members.length + ')';
      try {
        say(who + ' : profil…');
        var profile = await page('/' + u + '/');
        if (!profile) continue;
        var fav = profile.querySelector('#favourites, #favorites');
        if (fav) entry.favorites = gridItems(fav).map(function (f) { return f.slug; }).slice(0, 4);
        say(who + ' : films notés…');
        entry.films = await grid('/' + u + '/films/', who + ' : films notés');
        entry.complete = true;
        say(who + ' : liste d’envies…');
        entry.watchlist = await grid('/' + u + '/watchlist/', who + ' : liste d’envies');
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        refused = e.status;
      }
      if (entry.films.length || entry.favorites) collected.push(entry);
    }

    var avgs = [];
    if (!refused) {
      // Les films vus (ou mis en favori) par quelqu'un, et ceux que deux personnes
      // au moins veulent voir. Ceux d'une seule liste d'envies ne sont pas lus.
      var wanted = {};
      var lists = {};
      collected.forEach(function (m) { if (m.watchlist) lists[m.username] = m.watchlist.map(function (f) { return f.slug; }); });
      if (server) Object.keys(server.watchlist || {}).forEach(function (u) { if (!lists[u]) lists[u] = server.watchlist[u]; });
      Object.keys(lists).forEach(function (u) {
        lists[u].forEach(function (s) { wanted[s] = (wanted[s] || 0) + 1; });
      });
      var todo = {};
      function want(s) { if (!known[s]) todo[s] = true; }
      collected.forEach(function (m) {
        m.films.forEach(function (f) { want(f.slug); });
        (m.favorites || []).forEach(want);
      });
      Object.keys(wanted).forEach(function (s) { if (wanted[s] >= 2) want(s); });
      var slugs = Object.keys(todo);
      if (slugs.length) {
        try {
          avgs = await averages(slugs, function (n) { say('Pages des films (moyenne, pays) : ' + n + ' sur ' + slugs.length + '…'); });
        } catch (e) {
          if (!(e instanceof Refused)) throw e;
          refused = e.status;
        }
      }
    }

    var ratings = collected.reduce(function (s, m) { return s + m.films.filter(function (f) { return f.rating !== null; }).length; }, 0);
    var summary = collected.length + ' profil' + (collected.length > 1 ? 's' : '') + ', ' + ratings + ' notes, ' + avgs.length + ' films';
    var note = refused === 'stop' ? 'Arrêté. ' : refused ? 'Letterboxd a refusé une page (' + refused + ') : collecte interrompue. ' : '';
    if (!collected.length && !avgs.length) {
      finish(note + 'Rien à envoyer.');
      return;
    }
    say('Envoi : ' + summary + '…');
    var payload = { members: collected, averages: avgs };
    var outcome = await send(payload);
    var link = CFG.app + '#/g/' + CFG.group;
    if (outcome === 'sent') finish(note + 'Envoyé : ' + summary + '.', link);
    else if (outcome === 'gone') finish('Ce groupe n’existe plus sur le serveur.');
    else {
      download(payload);
      finish(note + 'Le navigateur n’a pas laissé envoyer les données : un fichier vient d’être téléchargé (' + summary + '). Importez-le dans Unboxd, écran Membres, « Importer une collecte ».', link);
    }
  }

  run().catch(function (e) {
    finish('Erreur : ' + (e && e.message ? e.message : e));
  });
})
