/* Lexique — interface. */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* h('p.cls', {attr}, enfants…) — construit le DOM sans jamais interpréter
     de HTML : tout ce qui vient des dictionnaires passe par textContent. */
  function h(tag, attrs) {
    var m = tag.split('.');
    var el = document.createElement(m[0] || 'div');
    if (m.length > 1) el.className = m.slice(1).join(' ');
    var kids = Array.prototype.slice.call(arguments, 2);
    if (attrs && (typeof attrs !== 'object' || attrs.nodeType || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    (function addAll(list) {
      list.forEach(function (k) {
        if (k == null || k === false) return;
        if (Array.isArray(k)) addAll(k);
        else el.appendChild(k.nodeType ? k : document.createTextNode(String(k)));
      });
    })(kids);
    return el;
  }

  function icon(name) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'ic');
    svg.setAttribute('aria-hidden', 'true');
    var use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }

  var LANG_NAME = { en: 'Anglais', es: 'Espagnol' };
  var LANG_IN = { en: 'En anglais', es: 'En espagnol' };

  /* ================================================================ navigation */

  var current = 'search';

  function show(view) {
    $$('.view').forEach(function (v) { v.hidden = v.id !== 'v-' + view; });
    var tab = $('#v-' + view).getAttribute('data-tab');
    document.body.classList.toggle('in-review', view === 'review');
    $$('#tabs button').forEach(function (b) {
      if (b.getAttribute('data-go') === tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    current = view;
    window.scrollTo(0, 0);
  }

  $$('#tabs button').forEach(function (b) {
    b.addEventListener('click', function () {
      var go = b.getAttribute('data-go');
      if (go === 'search') {
        var again = current === 'search';
        show('search');
        if (again) { resetSearch(); }
        $('#q').focus();
      } else { renderDecks(); show('decks'); }
    });
  });

  /* Appelée après tout changement des cartes : pastille de l'onglet, chiffre
     sur l'icône de l'application installée, et calendrier du rappel. */
  /* Les cartes en apprentissage redeviennent prêtes au fil des minutes :
     l'écran des listes se met à jour seul (sans renvoyer le calendrier). */
  setInterval(function () {
    if (current === 'decks' && document.visibilityState === 'visible') renderDecks(true);
  }, 30 * 1000);

  function updateBadge() {
    var n = Store.stats('en').due + Store.stats('es').due;
    var b = $('#tab-badge');
    b.hidden = !n;
    b.textContent = n > 99 ? '99+' : n;
    if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(function () {});
    Reminder.sync();
  }

  /* ================================================================ chercher */

  var lang = Store.lang;
  var pending = null;      // AbortController de la recherche en cours
  var cache = {};          // résultats de la séance, par « lang:mot »
  var lastResult = null;

  function setLang(l) {
    lang = l;
    Store.setLang(l);
    $$('.seg button').forEach(function (b) {
      b.setAttribute('aria-checked', b.getAttribute('data-lang') === l ? 'true' : 'false');
    });
  }

  $$('.seg button').forEach(function (b) {
    b.addEventListener('click', function () {
      var l = b.getAttribute('data-lang');
      if (l === lang) return;
      setLang(l);
      if ($('#q').value.trim()) search($('#q').value);
      else $('#q').focus();
    });
  });

  var q = $('#q');
  q.addEventListener('input', function () {
    $('#q-clear').hidden = !q.value;
    if (!q.value.trim()) resetSearch(true);
  });
  $('#q-clear').addEventListener('click', function () { resetSearch(); q.focus(); });
  $('#search-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (q.value.trim()) { search(q.value); q.blur(); }
  });

  function resetSearch(keepInput) {
    if (pending) pending.abort();
    if (!keepInput) q.value = '';
    $('#q-clear').hidden = !q.value;
    $('#result').replaceChildren();
    lastResult = null;
    renderRecent();
  }

  function renderRecent() {
    var list = Store.recent();
    var showIt = !lastResult && !$('#result').childElementCount;
    $('#recent').hidden = !showIt || !list.length;
    $('#search-empty').hidden = !showIt || !!list.length;
    if (!showIt) return;
    $('#recent-list').replaceChildren.apply($('#recent-list'), list.slice(0, 12).map(function (r) {
      var inDeck = Store.find(r.lang, r.word);
      return h('li', null, h('button.row', {
        type: 'button',
        onclick: function () { setLang(r.lang); q.value = r.word; $('#q-clear').hidden = false; search(r.word); }
      },
      h('span.row-main', h('span.row-word', r.word), h('span.row-sub', r.gloss || '—')),
      h('span.row-meta', inDeck ? h('span.tag', { title: 'Déjà dans vos cartes' }, icon('check')) : null, h('span.lang-code', r.lang.toUpperCase()))));
    }));
  }

  function search(text) {
    text = text.trim();
    if (!text) return;
    if (pending) pending.abort();
    var key = lang + ':' + text.toLowerCase();
    var box = $('#result');
    $('#recent').hidden = true; $('#search-empty').hidden = true;

    if (cache[key]) { renderResult(cache[key]); return; }

    box.replaceChildren(skeleton(text));
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    pending = ctrl;
    var forLang = lang;
    Lookup.lookup(text, forLang, ctrl && ctrl.signal).then(function (res) {
      if (pending !== ctrl) return;
      pending = null;
      if (!res.offline) cache[key] = res;
      renderResult(res);
    }, function (err) {
      if (err && err.name === 'AbortError') return;
      pending = null;
      renderResult({ query: text, lang: forLang, word: text, fr: [], src: [], offline: navigator.onLine === false ? 'network' : 'sources' });
    });
  }

  function skeleton(text) {
    return h('div.result.loading', { 'aria-busy': 'true' },
      h('p.word', text),
      h('div.sk', h('i'), h('i'), h('i.short')));
  }

  /* Regroupe « Nom commun 1 », « Nom commun 2 »… sous un seul intitulé. */
  function mergeSections(sections) {
    var out = [], by = {};
    sections.forEach(function (s) {
      var k = s.pos.toLowerCase();
      if (!by[k]) { by[k] = { pos: s.pos, defs: [] }; out.push(by[k]); }
      by[k].defs = by[k].defs.concat(s.defs);
    });
    return out;
  }

  /* Verso proposé : les premières traductions, nature du mot en tête. */
  function composeCard(res) {
    var back = '', example = '', note = '';
    var secs = mergeSections(res.fr).filter(function (s) { return s.defs.some(function (d) { return !d.lemma; }); });
    var budget = 4;
    var lines = [];
    secs.slice(0, 3).forEach(function (s) {
      if (budget <= 0) return;
      var defs = s.defs.filter(function (d) { return !d.lemma; }).slice(0, Math.min(3, budget));
      budget -= defs.length;
      lines.push(s.pos.toLowerCase() + ' · ' + defs.map(function (d) {
        return (d.label ? '(' + d.label.toLowerCase() + ') ' : '') + d.text;
      }).join(' ; '));
    });
    back = lines.join('\n');
    if (!back && res.mt) back = res.mt;

    secs.some(function (s) {
      return s.defs.some(function (d) {
        if (d.ex && d.ex.length < 160) { example = d.ex + (d.exFr ? ' — ' + d.exFr : ''); return true; }
        return false;
      });
    });
    var src = mergeSections(res.src);
    if (src.length && src[0].defs.length) {
      var d0 = src[0].defs.filter(function (d) { return !d.lemma; })[0] || src[0].defs[0];
      note = d0.text;
      if (note.length > 180) note = note.slice(0, 177).replace(/\s+\S*$/, '') + '…';
      if (!example && d0.ex) example = d0.ex;
    }
    if (res.form && res.form.switched) {
      note = (note ? note + '\n' : '') + 'Rencontré sous la forme « ' + res.query + ' ».';
    }
    return { lang: res.lang, word: res.word, back: back, example: example, note: note };
  }

  function renderResult(res) {
    lastResult = res;
    var box = $('#result');
    var hasFr = Lookup.hasOwn(res.fr);
    var found = hasFr || res.src.length || res.mt;
    var proposal = composeCard(res);

    var head = h('header.result-head',
      h('h1.word', { lang: res.lang }, res.word),
      res.form && res.form.switched ? h('p.form', h('span', { lang: res.lang }, res.query), ' — ', lowerFirst(res.form.text)) : null
    );

    var parts = [head];

    if (res.offline) {
      parts.push(h('p.notice', (res.offline === 'sources' ? 'Les dictionnaires ne répondent pas pour l\'instant. ' : 'Pas de réseau. ') +
        'Vous pouvez ajouter le mot maintenant et compléter le verso plus tard, ou ',
        h('button.link', { type: 'button', onclick: function () { search(res.query); } }, 'réessayer'), '.'));
    } else if (!found) {
      parts.push(h('p.notice', 'Aucune entrée pour « ' + res.query + ' » en ' + LANG_NAME[res.lang].toLowerCase() + '.'));
    }
    if (res.otherLang) {
      parts.push(h('p.notice', 'Ce mot existe en ' + LANG_NAME[res.otherLang].toLowerCase() + '. ',
        h('button.link', { type: 'button', onclick: function () { setLang(res.otherLang); search(res.query); } }, 'Chercher en ' + LANG_NAME[res.otherLang].toLowerCase())));
    }

    if (res.form && !res.form.switched) {
      parts.push(h('p.notice', 'Aussi : ' + lowerFirst(res.form.text).replace(/\.$/, '') + '. ',
        h('button.link', { type: 'button', onclick: function () { q.value = res.form.of; search(res.form.of); } }, 'Chercher « ' + res.form.of + ' »')));
    }

    parts.push(addBlock(res, proposal));

    if (hasFr) {
      parts.push(h('section.defs', mergeSections(res.fr).map(function (s) {
        var defs = s.defs.filter(function (d) { return !d.lemma; });
        if (!defs.length) return null;
        return h('div.pos-group',
          h('h2.pos', s.pos),
          h('ol.def-list', defs.slice(0, 6).map(function (d) {
            return h('li',
              h('p.def', d.label ? h('span.label', d.label) : null, d.label ? ' ' : null, d.text),
              d.ex && d.ex.length < 140 ? h('p.ex', h('span', { lang: res.lang }, d.ex), d.exFr ? h('span.ex-fr', d.exFr) : null) : null);
          })));
      })));
    } else if (res.mt) {
      parts.push(h('section.defs', h('h2.pos', 'Traduction automatique'), h('p.def', res.mt)));
    }

    if (res.src.length) {
      var src = mergeSections(res.src).slice(0, 3);
      var srcBox = h('section.src', { lang: res.lang },
        h('h2.h-small', LANG_IN[res.lang]),
        src.map(function (s) {
          var defs = s.defs.filter(function (d) { return !d.lemma; }).slice(0, 3);
          if (!defs.length) return null;
          return h('div.src-group', h('p.src-pos', s.pos), h('ol.src-list', defs.map(function (d) {
            return h('li', d.label ? h('span.label', d.label + ' ') : null, d.text);
          })));
        }));
      parts.push(srcBox);
    }

    parts.push(h('p.source',
      h('a', { href: wordReferenceUrl(res.word, res.lang), target: '_blank', rel: 'noopener' }, 'WordReference', icon('external')),
      found ? h('a', { href: Lookup.pageUrl(res.word, res.lang), target: '_blank', rel: 'noopener' }, 'Wiktionnaire', icon('external')) : null));

    box.replaceChildren(h('article.result', parts));

    if (hasFr || res.src.length) Store.remember({ word: res.word, lang: res.lang, gloss: (proposal.back.split('\n')[0] || '').replace(/^[^·]*·\s*/, '') });
  }

  function lowerFirst(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; }

  /* Bouton « Apprendre » → ajouté, avec la possibilité de retoucher la carte. */
  function addBlock(res, proposal) {
    var wrap = h('div.add');
    function render() {
      var card = Store.find(res.lang, proposal.word);
      if (!card) {
        wrap.replaceChildren(
          h('button.btn.primary.add-btn', { type: 'button', onclick: function () {
            var c = Store.add(proposal);
            updateBadge();
            render();
            if (!c.back) openEditor(wrap, c, render);
          } }, icon('plus'), 'Apprendre'),
          h('span.add-dest', 'liste ' + LANG_NAME[res.lang].toLowerCase()));
      } else {
        wrap.replaceChildren(
          h('span.added', icon('check'), card.state === 'new' ? 'Dans vos cartes' : 'Dans vos cartes · révision ' + dueText(card)),
          h('button.link', { type: 'button', onclick: function () { openEditor(wrap, card, render); } }, 'Modifier la carte'));
      }
    }
    render();
    return wrap;
  }

  /* WordReference n'a pas d'API ouverte aux pages web : on y renvoie par un
     lien, qui ouvre l'article du mot dans le navigateur. */
  function wordReferenceUrl(word, l) {
    return 'https://www.wordreference.com/' + l + 'fr/' + encodeURIComponent(word);
  }

  function dueText(c) {
    var ms = c.due - Date.now();
    if (ms <= 0) return 'maintenant';
    var t = Store.nextDayStart(Date.now());
    if (c.due >= t && c.due < t + 24 * 3600 * 1000) return 'demain';
    return 'dans ' + Store.span(ms);
  }

  /* ================================================================ édition d'une carte */

  function openEditor(container, card, done) {
    var f = h('form.editor', { autocomplete: 'off' },
      field('Recto', h('input', { name: 'word', value: card.word, autocapitalize: 'off', spellcheck: 'false', lang: card.lang })),
      field('Verso', h('textarea', { name: 'back', rows: 3, text: card.back })),
      field('Exemple', h('textarea', { name: 'example', rows: 2, text: card.example, lang: card.lang })),
      field('Note', h('textarea', { name: 'note', rows: 2, text: card.note })),
      h('div.actions',
        h('button.btn.primary', { type: 'submit' }, 'Enregistrer'),
        h('button.btn', { type: 'button', onclick: function () { done(); } }, 'Annuler'),
        h('button.btn.danger', { type: 'button', onclick: function () {
          if (!confirm('Supprimer la carte « ' + card.word + ' » ?')) return;
          Store.remove(card.id); updateBadge(); done('removed');
        } }, 'Supprimer')));
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var word = f.word.value.trim();
      if (!word) { f.word.focus(); return; }
      Store.update(card.id, { word: word, back: f.back.value, example: f.example.value, note: f.note.value });
      done('saved');
    });
    container.replaceChildren(f);
    f.back.focus();
  }

  function field(label, input) {
    return h('label.field', h('span.field-label', label), input);
  }

  /* ================================================================ listes */

  function renderDecks(quiet) {
    if (!quiet) renderReminder($('#reminder-msg').textContent);
    $('#deck-list').replaceChildren.apply($('#deck-list'), ['en', 'es'].map(function (l) {
      var s = Store.stats(l);
      var todo = s.due + s.fresh;
      var soon = s.soon ? s.soon + ' dans ' + Store.span(Math.max(60000, s.soonAt - Date.now())) : null;
      var counts = s.total
        ? [s.due ? s.due + ' à revoir' : null, s.fresh ? s.fresh + (s.fresh > 1 ? ' nouvelles' : ' nouvelle') : null, soon].filter(Boolean).join(' · ') || 'Rien à réviser aujourd\'hui'
        : 'Aucun mot pour l\'instant';
      return h('li.deck',
        h('div.deck-main',
          h('h2.deck-name', LANG_NAME[l]),
          h('p.deck-counts', counts),
          s.total ? h('button.link', { type: 'button', onclick: function () { openWords(l); } }, s.total + (s.total > 1 ? ' mots' : ' mot')) : null),
        h('button.btn' + (todo ? '.primary' : ''), { type: 'button', disabled: !todo, onclick: function () { startReview(l); } }, 'Réviser'));
    }));
    if (quiet) {
      var n = Store.stats('en').due + Store.stats('es').due;
      $('#tab-badge').hidden = !n;
      $('#tab-badge').textContent = n > 99 ? '99+' : n;
    } else updateBadge();
  }

  /* ================================================================ rappel */

  function renderReminder(msg) {
    var box = $('#reminder');
    $('#reminder-msg').textContent = msg || '';
    var sup = Reminder.support();
    if (sup === 'needs-install') {
      box.replaceChildren(h('p.hint', 'Pour recevoir un rappel, ajoutez Lexique à l\'écran d\'accueil (Partager › Sur l\'écran d\'accueil), puis ouvrez-le depuis son icône.'));
      return;
    }
    if (sup !== 'ok') {
      box.replaceChildren(h('p.hint', 'Les notifications ne sont pas disponibles dans ce navigateur.'));
      return;
    }
    var select = h('select.hour', { 'aria-label': 'Heure du rappel' }, Array.apply(null, Array(24)).map(function (_, i) {
      return h('option', { value: i, selected: i === Reminder.hour }, i + ' h');
    }));
    var on = Reminder.on;
    select.addEventListener('change', function () {
      var hour = Number(select.value);
      if (on) Reminder.setHour(hour).then(function () { renderReminder('Rappel déplacé à ' + hour + ' h.'); });
      else Reminder.setHour(hour);
    });
    var busy = false;
    var btn = h('button.btn' + (on ? '' : '.primary'), { type: 'button', onclick: function () {
      if (busy) return;
      busy = true; btn.disabled = true;
      // Pas d'attente avant enable() : iOS ne montre la demande d'autorisation que dans le geste.
      var p = on ? Reminder.disable() : Reminder.enable(Number(select.value));
      p.then(function () {
        renderReminder(on ? 'Rappel désactivé.' : 'Rappel activé. Une notification de confirmation arrive.');
      }, function (err) {
        renderReminder(err && err.message ? err.message : 'Activation impossible.');
      });
    } }, on ? 'Désactiver' : 'Activer');
    box.replaceChildren(
      h('p.hint', on ? 'Une notification chaque jour, s\'il y a des cartes à réviser.' : 'Une notification chaque jour à l\'heure choisie, seulement s\'il y a des cartes à réviser.'),
      h('div.actions.reminder-row', h('label.reminder-hour', on ? 'Chaque jour à ' : 'À ', select), btn));
  }

  $('#export').addEventListener('click', function () {
    var blob = new Blob([Store.exportJson()], { type: 'application/json' });
    var a = h('a', { href: URL.createObjectURL(blob), download: 'lexique-' + new Date().toISOString().slice(0, 10) + '.json' });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  });

  $('#import-file').addEventListener('change', function (e) {
    var file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    file.text().then(function (t) {
      var n = Store.importJson(t);
      $('#backup-msg').textContent = n ? n + (n > 1 ? ' cartes importées.' : ' carte importée.') : 'Aucune nouvelle carte : tout était déjà là.';
      renderDecks();
    }).catch(function (err) {
      $('#backup-msg').textContent = 'Import impossible : ' + (err && err.message ? err.message : 'fichier illisible') + '.';
    });
  });

  /* ================================================================ mots d'une liste */

  var wordsLang = 'en';

  function openWords(l) {
    wordsLang = l;
    $('#words-title').textContent = LANG_NAME[l];
    $('#words-filter').value = '';
    renderWords();
    show('words');
  }

  $('#words-back').addEventListener('click', function () { renderDecks(); show('decks'); });
  $('#words-filter').addEventListener('input', renderWords);

  function renderWords() {
    var f = $('#words-filter').value.trim().toLowerCase();
    var cards = Store.cardsOf(wordsLang).sort(function (a, b) { return b.added - a.added; });
    $('#words-count').textContent = cards.length;
    if (f) cards = cards.filter(function (c) { return (c.word + ' ' + c.back).toLowerCase().indexOf(f) !== -1; });
    var list = $('#words-list');
    if (!cards.length) {
      list.replaceChildren(h('li.hint', f ? 'Aucun mot ne correspond.' : 'Aucun mot dans cette liste.'));
      return;
    }
    list.replaceChildren.apply(list, cards.map(function (c) {
      var li = h('li');
      function row() {
        li.replaceChildren(h('button.row', { type: 'button', onclick: function () {
          openEditor(li, c, function (what) {
            if (what === 'removed') { renderWords(); return; }
            row();
          });
        } },
        h('span.row-main', h('span.row-word', { lang: c.lang }, c.word), h('span.row-sub', (c.back.split('\n')[0] || '—').replace(/^[^·]*·\s*/, ''))),
        h('span.row-meta', c.state === 'new' ? 'nouveau' : (Store.levelOf(c) ? 'niveau ' + Store.levelOf(c) + ' · ' : '') + dueText(c))));
      }
      row();
      return li;
    }));
  }

  /* ================================================================ séance */

  var session = null;

  /* Une séance : chaque carte passe au plus deux fois par jour (compté sur la
     carte, toutes séances confondues, voir store.js). Une carte ratée
     revient en fin de file, après toutes les cartes pas encore vues, et jamais
     avant le délai annoncé sous le bouton (« 10 min ») ; à ce second passage,
     quelle que soit la réponse, elle sort de la séance (ratée, elle est
     reprise le lendemain). La séance s'arrête quand plus aucune carte de la
     file n'est prête : celles qui attendent leur délai restent à réviser plus
     tard, dans une autre séance. */
  function startReview(l) {
    session = { lang: l, queue: Store.queue(l), seen: {}, tomorrow: 0, revealed: false };
    $('#review-title').textContent = LANG_NAME[l];
    show('review');
    nextCard();
  }

  function closeReview() {
    session = null;
    renderDecks();
    show('decks');
  }

  $('#review-close').addEventListener('click', closeReview);

  /* La première carte de la file qui est prête (première vue, ou délai écoulé). */
  function readyIndex(s) {
    var now = Date.now();
    s.queue = s.queue.filter(function (id) { return Store.get(id); });
    for (var i = 0; i < s.queue.length; i++) {
      if (Store.isReady(Store.get(s.queue[i]), now)) return i;
    }
    return -1;
  }

  function dropFromQueue(s, id) {
    var i = s.queue.indexOf(id);
    if (i !== -1) s.queue.splice(i, 1);
  }

  function nextCard() {
    var s = session;
    var i = readyIndex(s);
    $('#review-left').textContent = s.queue.length || '';
    if (i === -1) return finish();
    var c = Store.get(s.queue[i]);
    s.card = c;
    s.revealed = false;
    $('#review-card').replaceChildren(h('div.flash', { lang: c.lang, onclick: reveal },
      h('p.flash-word', c.word),
      c.state === 'new' ? h('p.flash-state', 'nouveau') : Store.passesToday(c) ? h('p.flash-state', 'deuxième passage') : null));
    $('#review-actions').replaceChildren(h('button.btn.primary.wide', { type: 'button', onclick: reveal }, 'Afficher la réponse'));
  }

  function reveal() {
    var s = session;
    if (!s || s.revealed) return;
    s.revealed = true;
    var c = s.card;
    var face = h('div.flash.revealed', { lang: c.lang },
      h('p.flash-word', c.word),
      h('div.flash-back', { lang: 'fr' },
        c.back ? h('p.back', c.back) : h('p.back.muted', 'Verso vide — touchez « Modifier » pour le compléter.'),
        c.example ? h('p.ex', { lang: c.lang }, c.example) : null,
        c.note ? h('p.note', c.note) : null),
      h('p.card-links',
        h('button.link', { type: 'button', onclick: function () {
          openEditor($('#review-card'), c, function (what) {
            if (what === 'removed') { dropFromQueue(s, c.id); nextCard(); return; }
            s.revealed = false; reveal();
          });
        } }, 'Modifier'),
        h('a.link', { href: wordReferenceUrl(c.word, c.lang), target: '_blank', rel: 'noopener' }, 'WordReference')));
    $('#review-card').replaceChildren(face);

    var now = Date.now();
    var p = Store.preview(c, now, Store.isLastPass(c, now));
    var tomorrow = Store.nextDayStart(now);
    var labels = [['again', 'À revoir'], ['hard', 'Difficile'], ['good', 'Bien'], ['easy', 'Facile']];
    $('#review-actions').replaceChildren(h('div.grades', labels.map(function (g, i) {
      var due = p[g[0]].due;
      return h('button.grade.g-' + g[0], { type: 'button', onclick: function () { grade(g[0]); }, 'aria-keyshortcuts': String(i + 1) },
        h('span.grade-label', g[1]),
        h('span.grade-ivl.num', due === tomorrow ? 'demain' : Store.span(due - now)));
    })));
  }

  function grade(g) {
    var s = session;
    if (!s || !s.revealed) return;
    var id = s.card.id;
    var last = Store.isLastPass(s.card);
    s.seen[id] = true;
    var c = Store.answer(id, g, Date.now(), last);
    dropFromQueue(s, id);
    if (c.state !== 'review') {
      if (last) s.tomorrow++;
      // Pas encore sue : second essai en fin de file, une fois toutes les
      // autres cartes vues une première fois.
      else s.queue.push(id);
    }
    updateBadge();
    nextCard();
  }

  function finish() {
    var s = session;
    var later = Store.stats(s.lang, Store.nextDayStart(Date.now()) + 3600 * 1000);
    var seen = Object.keys(s.seen).length;
    var lines = [seen + (seen > 1 ? ' cartes revues.' : ' carte revue.')];
    if (s.tomorrow) lines.push(s.tomorrow + (s.tomorrow > 1 ? ' ratées deux fois, reprises demain.' : ' ratée deux fois, reprise demain.'));
    if (s.queue.length) {
      var at = Math.min.apply(null, s.queue.map(function (id) { return Store.get(id).due; }));
      lines.push((s.queue.length > 1 ? s.queue.length + ' cartes reviennent' : '1 carte revient') + ' dans ' + Store.span(Math.max(0, at - Date.now())) + ' : relancez une séance à ce moment-là.');
    }
    if (later.due) lines.push('Demain : ' + later.due + ' à revoir' + (later.fresh ? ', et ' + later.fresh + (later.fresh > 1 ? ' nouvelles.' : ' nouvelle.') : '.'));
    $('#review-left').textContent = '';
    $('#review-card').replaceChildren(h('div.finished',
      h('p.finished-title', 'Séance terminée'),
      lines.map(function (t) { return h('p.hint', t); })));
    $('#review-actions').replaceChildren(h('button.btn.wide', { type: 'button', onclick: closeReview }, 'Retour aux listes'));
  }

  document.addEventListener('keydown', function (e) {
    if (current !== 'review' || !session || e.target.closest('input, textarea')) return;
    if (!session.revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); reveal(); return; }
    var map = { '1': 'again', '2': 'hard', '3': 'good', '4': 'easy' };
    if (session.revealed && map[e.key]) { e.preventDefault(); grade(map[e.key]); }
    if (e.key === 'Escape') closeReview();
  });

  /* ================================================================ démarrage */

  setLang(lang === 'es' ? 'es' : 'en');
  renderRecent();
  updateBadge();

  // Lien direct : …/lexique/?q=hechizo&l=es (raccourci iOS, marque-page)
  var params = new URLSearchParams(location.search);
  if (params.get('l') === 'en' || params.get('l') === 'es') setLang(params.get('l'));
  if (params.get('q')) {
    q.value = params.get('q');
    $('#q-clear').hidden = false;
    search(q.value);
  } else if (params.get('v') === 'reviser') {
    renderDecks(); show('decks');
  } else {
    q.focus();
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      updateBadge();
      if (current === 'decks') renderDecks();
    }
  });
})();
