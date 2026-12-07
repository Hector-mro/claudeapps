/* Lexique — données (localStorage) et répétition espacée.
 *
 * Une carte = un mot. Recto : le mot étranger. Verso : sa traduction, un
 * exemple, la définition dans sa langue. Une liste par langue.
 *
 * Planification façon SM-2 (celle d'Anki), avec un niveau par carte :
 *  - une carte nouvelle passe par deux étapes d'apprentissage (1 min, 10 min) ;
 *  - puis des intervalles en jours, multipliés à chaque réussite par la
 *    « facilité » de la carte (2,5 au départ, entre 1,3 et 3) et par un bonus
 *    de niveau : chaque révision réussie d'affilée fait monter le niveau, et
 *    une carte bien installée voit donc son intervalle grandir plus vite ;
 *  - un oubli renvoie la carte en réapprentissage (10 min), divise son
 *    intervalle par deux et remet son niveau à zéro.
 *
 * Une carte passe au plus deux fois par jour, toutes séances confondues. À son
 * second passage, rien ne la ramène avant le lendemain : ratée, elle est
 * reprise demain.
 */
(function (global) {
  'use strict';

  var KEY = 'lexique.v1';
  var MIN = 60 * 1000, DAY = 24 * 60 * MIN;
  var LEARN_STEPS = [1 * MIN, 10 * MIN];
  var RELEARN_STEP = 10 * MIN;
  var NEW_PER_DAY = 20;

  var data = load();

  function load() {
    try {
      var d = JSON.parse(localStorage.getItem(KEY));
      if (d && Array.isArray(d.cards)) {
        d.recent = d.recent || [];
        d.daily = d.daily || {};
        d.lang = d.lang || 'en';
        return d;
      }
    } catch (e) { /* données illisibles : on repart de zéro */ }
    return { cards: [], recent: [], daily: {}, lang: 'en' };
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* stockage plein */ }
  }

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function norm(w) { return (w || '').trim().toLowerCase(); }

  function dayKey(t) {
    var d = new Date(t);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  /* ---------------------------------------------------------------- cartes */

  function find(lang, word) {
    var w = norm(word);
    for (var i = 0; i < data.cards.length; i++) {
      var c = data.cards[i];
      if (c.lang === lang && norm(c.word) === w) return c;
    }
    return null;
  }

  function get(id) {
    for (var i = 0; i < data.cards.length; i++) if (data.cards[i].id === id) return data.cards[i];
    return null;
  }

  function add(card) {
    var c = {
      id: uid(),
      lang: card.lang,
      word: card.word.trim(),
      back: (card.back || '').trim(),
      example: (card.example || '').trim(),
      note: (card.note || '').trim(),
      added: Date.now(),
      state: 'new',  // new | learning | review | relearning
      step: 0,
      due: 0,
      ivl: 0,        // jours
      ease: 2.5,
      reps: 0,
      lapses: 0,
      level: 0
    };
    data.cards.push(c);
    save();
    return c;
  }

  function update(id, fields) {
    var c = get(id);
    if (!c) return null;
    ['word', 'back', 'example', 'note'].forEach(function (k) {
      if (typeof fields[k] === 'string') c[k] = fields[k].trim();
    });
    save();
    return c;
  }

  function remove(id) {
    data.cards = data.cards.filter(function (c) { return c.id !== id; });
    save();
  }

  function cardsOf(lang) {
    return data.cards.filter(function (c) { return c.lang === lang; });
  }

  /* ---------------------------------------------------------------- planification */

  /* Les journées de révision changent à 4 h du matin : une séance tardive
     compte encore pour la veille. */
  var DAY_START_HOUR = 4;

  function nextDayStart(now) {
    var d = new Date(now);
    if (d.getHours() >= DAY_START_HOUR) d.setDate(d.getDate() + 1);
    d.setHours(DAY_START_HOUR, 0, 0, 0);
    return d.getTime();
  }

  function dayKeyOf(now) { return dayKey(nextDayStart(now)); }

  function newLeftToday(lang, now) {
    var d = data.daily[lang];
    var done = d && d.day === dayKeyOf(now) ? d.newSeen : 0;
    return Math.max(0, NEW_PER_DAY - done);
  }

  function countNewSeen(lang, now) {
    var k = dayKeyOf(now);
    var d = data.daily[lang];
    if (!d || d.day !== k) d = data.daily[lang] = { day: k, newSeen: 0 };
    d.newSeen++;
  }

  /* Une carte est à réviser :
     - en révision (intervalle en jours) : si son jour est arrivé ;
     - en (ré)apprentissage (minutes) : si son heure est passée. */
  function isDue(c, now) {
    if (c.state === 'new') return false;
    if (c.state === 'review') return c.due < nextDayStart(now);
    return c.due <= now;
  }

  /* Compteurs d'une liste : à revoir maintenant, nouvelles disponibles, total,
     et cartes en apprentissage qui reviennent plus tard aujourd'hui (soon, à
     partir de soonAt). */
  function stats(lang, now) {
    now = now || Date.now();
    var cards = cardsOf(lang);
    var due = 0, fresh = 0, soon = 0, soonAt = 0;
    var tomorrow = nextDayStart(now);
    cards.forEach(function (c) {
      if (c.state === 'new') fresh++;
      else if (isDue(c, now)) due++;
      else if (c.state !== 'review' && c.due < tomorrow) {
        // En (ré)apprentissage, de retour dans quelques minutes.
        soon++;
        if (!soonAt || c.due < soonAt) soonAt = c.due;
      }
    });
    return { due: due, fresh: Math.min(fresh, newLeftToday(lang, now)), freshTotal: fresh, total: cards.length, soon: soon, soonAt: soonAt };
  }

  /* File d'une séance : cartes échues d'abord (les plus en retard en tête),
     puis les nouvelles, dans l'ordre où elles ont été ajoutées. */
  function queue(lang, now) {
    now = now || Date.now();
    var cards = cardsOf(lang);
    var due = cards.filter(function (c) { return isDue(c, now); })
      .sort(function (a, b) { return a.due - b.due; });
    var fresh = cards.filter(function (c) { return c.state === 'new'; })
      .sort(function (a, b) { return a.added - b.added; })
      .slice(0, newLeftToday(lang, now));
    return due.concat(fresh).map(function (c) { return c.id; });
  }

  function fuzz(days) {
    if (days < 10) return days;
    var spread = Math.round(days * 0.05);
    return days + Math.round((Math.random() * 2 - 1) * spread);
  }

  /* Niveau d'une carte = nombre de révisions réussies d'affilée (« Bien » ou
     « Facile »), remis à zéro par un oubli. Plus il est haut, plus une bonne
     réponse allonge l'intervalle : ×1 au niveau 0, jusqu'à ×1,4 au niveau 5. */
  function levelBonus(level) { return 1 + 0.08 * Math.min(level || 0, 5); }
  var MAX_IVL = 730; // deux ans au plus

  function levelOf(c) {
    if (typeof c.level === 'number') return c.level;
    // Cartes créées avant l'existence du niveau : on l'estime par l'intervalle.
    if (c.state !== 'review') return 0;
    return c.ivl >= 60 ? 4 : c.ivl >= 20 ? 3 : c.ivl >= 7 ? 2 : c.ivl >= 3 ? 1 : 0;
  }

  /* Ce que donnerait chaque réponse, sans rien modifier.
     last : c'est le dernier passage de la carte dans la séance. */
  function preview(c, now, last) {
    now = now || Date.now();
    var out = {};
    ['again', 'hard', 'good', 'easy'].forEach(function (g) { out[g] = next(c, g, now, true, last); });
    return out;
  }

  function graduate(ivl, ease, level, now, exact) {
    ivl = Math.min(ivl, MAX_IVL);
    var d = exact ? ivl : fuzz(ivl);
    return { state: 'review', step: 0, ivl: ivl, ease: ease, level: level, due: now + d * DAY };
  }

  /* Au dernier passage d'une séance, rien ne revient avant demain : une
     carte ratée est reprise le lendemain, une carte réussie passe en révision. */
  function next(c, g, now, exact, last) {
    var n = step(c, g, now, exact);
    if (last && n.state !== 'review') {
      if (g === 'good' || g === 'easy') return graduate(1, n.ease, n.level, now, exact);
      n.due = Math.max(n.due, nextDayStart(now));
      n.step = 0;
    }
    return n;
  }

  function step(c, g, now, exact) {
    var ease = c.ease;
    var level = levelOf(c);
    if (c.state === 'new' || c.state === 'learning') {
      var st = c.state === 'new' ? 0 : c.step;
      if (g === 'again') return { state: 'learning', step: 0, ivl: 0, ease: ease, level: 0, due: now + LEARN_STEPS[0] };
      if (g === 'hard') return { state: 'learning', step: st, ivl: 0, ease: ease, level: 0, due: now + (st === 0 ? (LEARN_STEPS[0] + LEARN_STEPS[1]) / 2 : LEARN_STEPS[st]) };
      if (g === 'good') {
        if (st + 1 < LEARN_STEPS.length) return { state: 'learning', step: st + 1, ivl: 0, ease: ease, level: 0, due: now + LEARN_STEPS[st + 1] };
        return graduate(1, ease, 0, now, exact);
      }
      return graduate(4, ease, 1, now, exact);
    }
    if (c.state === 'relearning') {
      if (g === 'again' || g === 'hard') return { state: 'relearning', step: 0, ivl: c.ivl, ease: ease, level: 0, due: now + RELEARN_STEP };
      return graduate(g === 'easy' ? c.ivl + 1 : c.ivl, ease, 0, now, exact);
    }
    // révision
    var ivl = c.ivl || 1;
    if (g === 'again') {
      return { state: 'relearning', step: 0, ivl: Math.max(1, Math.round(ivl * 0.5)), ease: Math.max(1.3, ease - 0.2), level: 0, due: now + RELEARN_STEP };
    }
    if (g === 'hard') return graduate(Math.max(ivl + 1, Math.round(ivl * 1.2)), Math.max(1.3, ease - 0.15), level, now, exact);
    var good = Math.max(ivl + 1, Math.round(ivl * ease * levelBonus(level)));
    if (g === 'good') return graduate(good, ease, level + 1, now, exact);
    return graduate(Math.max(good + 1, Math.round(ivl * ease * levelBonus(level) * 1.3)), Math.min(3, ease + 0.15), level + 1, now, exact);
  }

  /* Passages d'une carte aujourd'hui (journée de 4 h à 4 h), toutes séances
     confondues : au deuxième, rien ne la ramène avant le lendemain. */
  var MAX_PASSES_PER_DAY = 2;

  function passesToday(c, now) {
    return c.passDay === dayKeyOf(now || Date.now()) ? c.passes || 0 : 0;
  }

  function isLastPass(c, now) { return passesToday(c, now) + 1 >= MAX_PASSES_PER_DAY; }

  /* last : imposé par l'appelant ; sinon déduit des passages du jour. */
  function answer(id, g, now, last) {
    now = now || Date.now();
    var c = get(id);
    if (!c) return null;
    if (typeof last !== 'boolean') last = isLastPass(c, now);
    if (c.state === 'new') countNewSeen(c.lang, now);
    var wasReview = c.state === 'review';
    c.passes = passesToday(c, now) + 1;
    c.passDay = dayKeyOf(now);
    var n = next(c, g, now, false, last);
    c.state = n.state; c.step = n.step; c.ivl = n.ivl; c.ease = n.ease; c.due = n.due; c.level = n.level;
    c.reps++;
    if (g === 'again' && wasReview) c.lapses++;
    c.last = now;
    save();
    return c;
  }

  /* « 1 min », « 10 min », « 3 j », « 2 mois », « 1,2 an » */
  function span(ms) {
    if (ms < 60 * MIN) return Math.max(1, Math.round(ms / MIN)) + ' min';
    if (ms < DAY) return Math.round(ms / (60 * MIN)) + ' h';
    var d = Math.round(ms / DAY);
    if (d < 31) return d + ' j';
    if (d < 365) return Math.round(d / 30.4) + ' mois';
    return (Math.round(d / 36.5) / 10).toString().replace('.', ',') + ' an';
  }

  /* ---------------------------------------------------------------- historique */

  function remember(entry) {
    data.recent = data.recent.filter(function (r) { return !(r.lang === entry.lang && norm(r.word) === norm(entry.word)); });
    data.recent.unshift({ word: entry.word, lang: entry.lang, gloss: entry.gloss || '', t: Date.now() });
    data.recent = data.recent.slice(0, 30);
    save();
  }

  function forget(word, lang) {
    data.recent = data.recent.filter(function (r) { return !(r.lang === lang && norm(r.word) === norm(word)); });
    save();
  }

  /* ---------------------------------------------------------------- sauvegarde */

  function exportJson() {
    return JSON.stringify({ app: 'lexique', version: 1, exported: new Date().toISOString(), cards: data.cards }, null, 1);
  }

  /* Fusionne : une carte déjà présente (même langue, même mot) garde la plus
     récemment révisée des deux. Renvoie le nombre de cartes ajoutées. */
  function importJson(text) {
    var d = JSON.parse(text);
    var cards = d && Array.isArray(d.cards) ? d.cards : null;
    if (!cards) throw new Error('Ce fichier ne contient pas de cartes Lexique.');
    var added = 0;
    cards.forEach(function (c) {
      if (!c || !c.word || !c.lang) return;
      var mine = find(c.lang, c.word);
      if (!mine) { data.cards.push(Object.assign({ id: uid() }, c)); added++; return; }
      if ((c.last || 0) > (mine.last || 0)) Object.assign(mine, c, { id: mine.id });
    });
    save();
    return added;
  }

  function setLang(l) { data.lang = l; save(); }

  global.Store = {
    get lang() { return data.lang; },
    setLang: setLang,
    find: find, get: get, add: add, update: update, remove: remove, cardsOf: cardsOf,
    stats: stats, queue: queue, isReady: function (c, now) { return c.state === 'new' || isDue(c, now || Date.now()); }, preview: preview, answer: answer, span: span, levelOf: levelOf, nextDayStart: nextDayStart, passesToday: passesToday, isLastPass: isLastPass,
    recent: function () { return data.recent; }, remember: remember, forget: forget,
    exportJson: exportJson, importJson: importJson,
    NEW_PER_DAY: NEW_PER_DAY
  };
})(window);
