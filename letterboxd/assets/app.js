/* unboxd — l'interface.
 *
 * Cinq écrans, choisis par l'adresse (#…) :
 *   #/              les groupes de cet appareil
 *   #/nouveau       créer un groupe
 *   #/g/<id>        « Séances » : le journal récent du groupe
 *   #/g/<id>/stats[/<page>]  les statistiques, une page par analyse, qu'on fait glisser
 *   #/g/<id>/membres  membres, import de l'export, partage, suppression
 *
 * Ouvrir le lien d'un groupe l'ajoute à cet appareil : c'est ainsi qu'on le partage.
 */
import { API, api, ApiError, local } from './api.js';
import { analyse, prepare, memberName, HALF_STARS } from './stats.js';
import { readExport } from './export.js';
import { buildFeed, daysBetween } from './feed.js';

const app = document.getElementById('app');
const tip = document.getElementById('tip');

// ------------------------------------------------------------------ formats

const fmt1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt2 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });
const fmtDate = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });
const fmtDay = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const fmtWeekday = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', timeZone: 'UTC' });

const DASH = '—';
const ok = (x) => typeof x === 'number' && Number.isFinite(x);
const n1 = (x) => (ok(x) ? fmt1.format(x) : DASH);
const n2 = (x) => (ok(x) ? fmt2.format(x) : DASH);
const signed = (x, f = fmt2) => {
  if (!ok(x)) return DASH;
  const text = f.format(Math.abs(x));
  // Arrondi à zéro : pas de signe (« 0,00 », jamais « −0,00 »).
  return /^[0,]+$/.test(text) ? text : (x > 0 ? '+' : '−') + text;
};
const pct = (x) => (ok(x) ? fmtPct.format(x) : DASH);
const fmt3 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const pValue = (p) => (!ok(p) ? DASH : p < 0.001 ? '< 0,001' : fmt3.format(p));
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Deux noms l'un sous l'autre : la première colonne des tableaux reste étroite. */
function pairNames(a, b) {
  return `<span class="pn">${esc(a)}</span><span class="pn"><span class="dim">et</span> ${esc(b)}</span>`;
}

function filmLabel(film) {
  return `<span class="film-l"><span class="film">${esc(film.title)}</span>${film.year ? ` <span class="year">${film.year}</span>` : ''}</span>`;
}

function notes(list) {
  return list.map((n) => `${esc(n.name)} ${n1(n.rating)}`).join(' · ');
}

function icon(name) {
  return `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}`;
}

// ------------------------------------------------------------------ routeur

let cleanup = [];
function onLeave(fn) { cleanup.push(fn); }

function route() {
  cleanup.forEach((fn) => fn());
  cleanup = [];
  hideTip();
  document.body.classList.remove('fill');
  const hash = location.hash.replace(/^#\/?/, '');
  const parts = hash.split('/').filter(Boolean);
  window.scrollTo(0, 0);
  if (parts[0] === 'nouveau') return renderCreate();
  if (parts[0] === 'g' && /^[a-z0-9]{12}$/.test(parts[1] || '')) {
    if (parts[2] === 'membres') return renderMembers(parts[1]);
    return renderGroup(parts[1], parts[2] === 'stats' ? 'stats' : 'seances');
  }
  return renderHome();
}

window.addEventListener('hashchange', route);

function go(path) { location.hash = path; }

// ------------------------------------------------------------------ infobulles (survol, ou toucher sur téléphone)

function showTip(target) {
  tip.textContent = target.getAttribute('data-tip');
  tip.hidden = false;
  const r = target.getBoundingClientRect();
  const w = tip.offsetWidth;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
  tip.style.left = `${left}px`;
  tip.style.top = `${Math.max(8, r.top - tip.offsetHeight - 8)}px`;
}
function hideTip() { tip.hidden = true; }

document.addEventListener('pointerover', (e) => {
  const t = e.target.closest && e.target.closest('[data-tip]');
  if (t && e.pointerType === 'mouse') showTip(t);
});
document.addEventListener('pointerout', (e) => {
  if (e.pointerType === 'mouse' && e.target.closest && e.target.closest('[data-tip]')) hideTip();
});
document.addEventListener('click', (e) => {
  const t = e.target.closest && e.target.closest('[data-tip]');
  if (t) showTip(t); else hideTip();
});
window.addEventListener('scroll', hideTip, { passive: true });

// ------------------------------------------------------------------ accueil

function renderHome() {
  const groups = local.groups();
  app.innerHTML = `
    <header class="top">
      <h1>Unboxd</h1>
      <p class="lede">Vos notes Letterboxd comparées entre amis : qui est sévère, qui a les mêmes goûts, quoi voir ensemble.</p>
    </header>
    ${groups.length ? `
      <ul class="rows groups">
        ${groups.map((g) => `
          <li><a class="row" href="#/g/${g.id}">
            <span class="row-main"><b>${esc(g.name)}</b><small>${esc(joinNames(g.members))}</small></span>
            ${icon('chevron')}
          </a></li>`).join('')}
      </ul>` : `
      <p class="empty">Aucun groupe sur cet appareil. Créez-en un avec les pseudos Letterboxd de vos amis, ou ouvrez le lien qu’un ami vous a envoyé.</p>`}
    <div class="actions">
      <a class="btn primary" href="#/nouveau">${icon('plus')}Nouveau groupe</a>
    </div>
    <form class="join" id="join">
      <label for="join-link">Rejoindre un groupe</label>
      <div class="field-row">
        <input id="join-link" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Lien reçu d’un ami">
        <button class="btn" type="submit">Ouvrir</button>
      </div>
      <p class="field-error" id="join-error" hidden>Ce lien ne contient pas de groupe. Il ressemble à …/letterboxd/#/g/abcd2345efgh.</p>
    </form>`;
  document.getElementById('join').addEventListener('submit', (e) => {
    e.preventDefault();
    const value = document.getElementById('join-link').value;
    const m = value.match(/g\/([a-z0-9]{12})/) || value.trim().match(/^([a-z0-9]{12})$/);
    if (m) go(`/g/${m[1]}`);
    else document.getElementById('join-error').hidden = false;
  });
}

// ------------------------------------------------------------------ choix des membres

/**
 * Un champ de recherche de comptes Letterboxd. `onPick({ username, displayName })`.
 * `exclude()` : pseudos déjà choisis, masqués des résultats.
 */
function memberPicker(container, { onPick, exclude }) {
  container.innerHTML = `
    <div class="picker">
      <div class="field-search">
        ${icon('search')}
        <input type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
          enterkeyhint="search" placeholder="Pseudo ou nom Letterboxd" aria-label="Chercher un compte Letterboxd">
      </div>
      <ul class="results" role="listbox"></ul>
      <p class="hint picker-status" aria-live="polite"></p>
    </div>`;
  const input = container.querySelector('input');
  const list = container.querySelector('.results');
  const status = container.querySelector('.picker-status');
  let timer = null;
  let controller = null;
  let results = [];

  function show() {
    const ex = new Set(exclude());
    const visible = results.filter((r) => !ex.has(r.username));
    list.innerHTML = visible.map((r) => `
      <li><button type="button" class="result" data-u="${esc(r.username)}" data-n="${esc(r.displayName)}">
        <span class="row-main"><b>${esc(r.displayName)}</b><small>@${esc(r.username)}</small></span>${icon('plus')}
      </button></li>`).join('');
    return visible.length;
  }

  async function search(q) {
    if (controller) controller.abort();
    controller = new AbortController();
    status.textContent = 'Recherche…';
    try {
      const data = await api.search(q, controller.signal);
      results = data.results || [];
      const count = show();
      if (count > 0) status.textContent = data.searched ? '' : 'Comptes trouvés par pseudo exact. Touchez pour ajouter.';
      else if (results.length > 0) status.textContent = 'Déjà dans le groupe.';
      else status.textContent = `Aucun compte « ${q} ». Le pseudo est la fin de l’adresse du profil : letterboxd.com/pseudo/.`;
    } catch (e) {
      if (e.name !== 'AbortError') status.textContent = 'Recherche impossible : pas de réseau ?';
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { results = []; show(); status.textContent = ''; return; }
    timer = setTimeout(() => search(q), 350);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); if (input.value.trim().length >= 2) search(input.value.trim()); }
  });
  list.addEventListener('click', (e) => {
    const b = e.target.closest('.result');
    if (!b) return;
    onPick({ username: b.dataset.u, displayName: b.dataset.n });
    input.value = '';
    results = [];
    show();
    status.textContent = '';
    input.focus();
  });
  onLeave(() => { clearTimeout(timer); if (controller) controller.abort(); });
}

// ------------------------------------------------------------------ créer un groupe

function renderCreate() {
  const chosen = [];
  app.innerHTML = `
    <header class="bar">
      <a class="icon-btn" href="#/" aria-label="Retour">${icon('back')}</a>
      <h1 class="bar-title">Nouveau groupe</h1>
    </header>
    <form id="create" class="stack">
      <div class="field">
        <label for="g-name">Nom du groupe</label>
        <input id="g-name" maxlength="60" required placeholder="Les cinéphiles du jeudi" autocomplete="off">
      </div>
      <div class="field">
        <span class="label">Membres</span>
        <ul class="chips" id="chosen"></ul>
        <div id="picker"></div>
      </div>
      <p class="field-error" id="create-error" hidden></p>
      <button class="btn primary wide" type="submit" id="create-btn" disabled>Créer le groupe</button>
    </form>`;
  const chosenEl = document.getElementById('chosen');
  const btn = document.getElementById('create-btn');
  const nameEl = document.getElementById('g-name');
  const err = document.getElementById('create-error');

  function draw() {
    chosenEl.innerHTML = chosen.map((m) => `
      <li class="chip"><span>${esc(m.displayName)}</span>
        <button type="button" class="chip-x" data-u="${esc(m.username)}" aria-label="Retirer ${esc(m.displayName)}">${icon('close')}</button></li>`).join('');
    btn.disabled = chosen.length === 0 || !nameEl.value.trim();
  }
  nameEl.addEventListener('input', draw);
  chosenEl.addEventListener('click', (e) => {
    const b = e.target.closest('.chip-x');
    if (!b) return;
    chosen.splice(chosen.findIndex((m) => m.username === b.dataset.u), 1);
    draw();
  });
  memberPicker(document.getElementById('picker'), {
    exclude: () => chosen.map((m) => m.username),
    onPick: (m) => { if (chosen.length < 30) chosen.push(m); draw(); },
  });
  document.getElementById('create').addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    btn.textContent = 'Création…';
    err.hidden = true;
    try {
      const { id } = await api.createGroup(nameEl.value.trim(), chosen.map((m) => m.username));
      go(`/g/${id}`);
    } catch (error) {
      err.textContent = error instanceof ApiError && error.kind === 'offline'
        ? 'Pas de réseau : le groupe n’a pas été créé.'
        : 'Le serveur a refusé le groupe. Réessayez dans un moment.';
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Créer le groupe';
    }
  });
  draw();
  nameEl.focus();
}

// ------------------------------------------------------------------ chargement d'un groupe

async function loadGroup(id) {
  try {
    const group = await api.getGroup(id);
    local.remember(group);
    return { group, stale: false };
  } catch (error) {
    if (error instanceof ApiError && error.kind === 'not_found') return { group: null, missing: true };
    const cached = local.cached(id);
    return { group: cached, stale: true, error };
  }
}

function missingView(id) {
  app.innerHTML = `
    <header class="bar"><a class="icon-btn" href="#/" aria-label="Retour">${icon('back')}</a><h1 class="bar-title">Groupe introuvable</h1></header>
    <p class="empty">Ce groupe n’existe plus, ou le lien est incomplet.</p>
    <div class="actions"><button class="btn" id="forget">Le retirer de cet appareil</button></div>`;
  document.getElementById('forget').addEventListener('click', () => { local.forget(id); go('/'); });
}

function loadingView(title) {
  app.innerHTML = `
    <header class="bar"><a class="icon-btn" href="#/" aria-label="Retour">${icon('back')}</a><h1 class="bar-title">${esc(title)}</h1></header>
    <p class="hint center">Chargement…</p>`;
}

// ------------------------------------------------------------------ un groupe : « Séances » et statistiques

/** L'écran d'un groupe affiché maintenant : 'seances', 'stats', 'membres' ou null. */
function groupView(id) {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] !== 'g' || parts[1] !== id) return null;
  return parts[2] === 'membres' ? 'membres' : parts[2] === 'stats' ? 'stats' : 'seances';
}

async function renderGroup(id, view) {
  const known = local.groups().find((g) => g.id === id);
  const cached = local.cached(id);
  if (cached) drawGroup(cached, view, { stale: true, refreshing: true });
  else loadingView(known ? known.name : 'Groupe');

  const { group, missing, stale, error } = await loadGroup(id);
  if (groupView(id) !== view) return;
  if (missing) return missingView(id);
  if (!group) {
    app.innerHTML = `<header class="bar"><a class="icon-btn" href="#/" aria-label="Retour">${icon('back')}</a><h1 class="bar-title">Groupe</h1></header>
      <p class="empty">${error && error.kind === 'offline' ? 'Pas de réseau, et ce groupe n’a encore jamais été ouvert sur cet appareil.' : 'Le serveur ne répond pas. Réessayez dans un moment.'}</p>`;
    return;
  }
  const y = window.scrollY;
  drawGroup(group, view, { stale });
  window.scrollTo(0, y);

  // Tant que des profils sont en cours de lecture, on revient voir de temps en temps.
  if (!stale && group.members.some((m) => m.syncing)) {
    const t = setTimeout(() => { if (groupView(id) === view && document.visibilityState === 'visible') renderGroup(id, view); }, 30000);
    onLeave(() => clearTimeout(t));
  }
}

function currentlyOn(path) {
  return location.hash.replace(/^#\/?/, '') === path;
}

function freshness(group) {
  const times = group.members.map((m) => Math.max(m.rssAt || 0, m.profileAt || 0)).filter(Boolean);
  if (!times.length) return 'Lecture des profils en cours…';
  const last = Math.max(...times);
  return `Données du ${fmtDate.format(new Date(last))}, actualisées chaque semaine`;
}

function groupHead(group, view) {
  return `
    <header class="bar">
      <a class="icon-btn" href="#/" aria-label="Tous les groupes">${icon('back')}</a>
      <h1 class="bar-title">${esc(group.name)}</h1>
      <a class="icon-btn" href="#/g/${group.id}/membres" aria-label="Membres et partage">${icon('people')}</a>
    </header>
    <nav class="seg" aria-label="Affichage">
      <a href="#/g/${group.id}" ${view === 'seances' ? 'aria-current="page"' : ''}>Séances</a>
      <a href="#/g/${group.id}/stats" ${view === 'stats' ? 'aria-current="page"' : ''}>Statistiques</a>
    </nav>`;
}

function drawGroup(group, view, opts) {
  if (view === 'stats') drawStats(group, opts);
  else drawSeances(group, opts);
}

// ------------------------------------------------------------------ « Séances »

const STARS = (r) => '★'.repeat(Math.floor(r)) + (r % 1 ? '½' : '');

function dayLabel(d) {
  if (d.ago === 0) return 'Aujourd’hui';
  if (d.ago === 1) return 'Hier';
  const [y, m, day] = d.day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, day));
  return (d.ago < 7 ? fmtWeekday : fmtDay).format(date).replace(/^./, (c) => c.toUpperCase());
}

function filmLink(film) {
  const inner = filmLabel(film);
  return film.key.startsWith('boxd:') ? inner : `<a class="film-a" href="https://letterboxd.com/film/${esc(film.key)}/" target="_blank" rel="noopener">${inner}</a>`;
}

function ratingText(r) {
  return r === null ? 'sans note' : `${n1(r)} ★`;
}

function factHtml(f, today) {
  switch (f.kind) {
    case 'summary':
      return `<li class="fact"><span class="fact-k">${f.films}</span><span>${f.films > 1 ? 'films vus' : 'film vu'} par ${plural(f.people, 'membre', 'membres')}${f.mean !== null ? `, ${n1(f.mean)} ★ en moyenne` : ''}.${f.top ? ` ${esc(f.top.name)} mène avec ${f.top.n} films.` : ''}</span></li>`;
    case 'shared':
      return `<li class="fact"><span class="fact-k" aria-hidden="true">⇄</span><span><b>${esc(joinNames(f.who.map((w) => w.name)))}</b> ont ${f.who.length === 2 ? 'tous deux' : 'tous'} vu ${filmLabel(f.film)}${f.daysApart <= 7 ? (f.daysApart === 0 ? ', le même jour' : ` à ${plural(f.daysApart, 'jour', 'jours')} d’écart`) : ''} : ${f.who.map((w) => `${esc(w.name)} ${ratingText(w.rating)}`).join(', ')}.</span></li>`;
    case 'best':
      return `<li class="fact"><span class="fact-k" aria-hidden="true">♥</span><span>Coup de cœur : <b>${esc(f.entry.person.name)}</b> met ${n1(f.entry.rating)} ★ à ${filmLabel(f.entry.film)}.</span></li>`;
    case 'clash':
      return `<li class="fact"><span class="fact-k" aria-hidden="true">≠</span><span>Désaccord : ${filmLabel(f.entry.film)}, ${n1(f.entry.rating)} ★ pour <b>${esc(f.entry.person.name)}</b>, ${n1(f.other.rating)} ★ pour <b>${esc(f.other.name)}</b>.</span></li>`;
    case 'marathon': {
      const ago = daysBetween(f.day, today);
      return `<li class="fact"><span class="fact-k">${f.n}</span><span>Marathon : <b>${esc(f.name)}</b> a enchaîné ${f.n} films ${ago === 0 ? 'aujourd’hui' : ago === 1 ? 'hier' : dayLabel({ day: f.day, ago }).toLowerCase()}.</span></li>`;
    }
    case 'streak':
      return `<li class="fact"><span class="fact-k">${f.n}</span><span><b>${esc(f.name)}</b> a vu au moins un film ${f.n} jours d’affilée.</span></li>`;
    default:
      return '';
  }
}

function entryHtml(e) {
  const n = e.notes;
  const tags = [];
  if (n.first) tags.push('<li class="tag">Premier du groupe à le voir</li>');
  if (n.ownWish) tags.push('<li class="tag">Enfin : il était dans ses envies</li>');
  if (n.wanted.length) tags.push(`<li class="tag">Dans les envies de ${esc(joinNames(n.wanted))}</li>`);
  if (n.vsPublic !== null) tags.push(`<li class="tag ${n.vsPublic > 0 ? 'warm-t' : 'cool-t'}">${signed(n.vsPublic, fmt1)} ★ face à Letterboxd</li>`);
  const others = n.others.length
    ? `<p class="entry-others">${n.others.map((o) => `<span class="${n.clash && n.clash.name === o.name ? 'clash' : ''}">${esc(o.name)} ${n1(o.rating)} ★</span>`).join(' · ')}</p>` : '';
  const review = e.review
    ? (e.spoiler
      ? `<details class="entry-review"><summary>Critique (contient des spoilers)</summary><p>${esc(e.review)}</p></details>`
      : `<p class="entry-review" aria-expanded="false">${esc(e.review)}</p>`)
    : '';
  return `<li class="entry${n.favorite ? ' fav-entry' : ''}">
    ${e.poster ? `<img class="poster" src="${esc(e.poster)}" alt="" width="46" height="69" loading="lazy" decoding="async" onerror="this.removeAttribute('src');this.className='poster none'">` : '<span class="poster none" aria-hidden="true"></span>'}
    <div class="entry-main">
      <p class="entry-who"><b>${esc(e.person.name)}</b> <span class="dim">${e.rewatch ? 'a revu' : 'a vu'}</span></p>
      <p class="entry-film">${filmLink(e.film)}</p>
      <p class="entry-rating">${e.rating !== null ? `<span class="stars" aria-label="${n1(e.rating)} étoiles">${STARS(e.rating)}</span>` : '<span class="dim">sans note</span>'}${e.liked ? '<span class="heart" aria-label="aimé">♥</span>' : ''}${e.rewatch ? '<span class="dim small-i" aria-hidden="true">↻</span>' : ''}</p>
      ${review}
      ${others}
      ${tags.length ? `<ul class="tags">${tags.join('')}</ul>` : ''}
    </div>
  </li>`;
}

function drawSeances(group, { stale = false, refreshing = false } = {}) {
  document.body.classList.remove('fill');
  const data = prepare(group);
  const feed = buildFeed(group, data);
  const feeds = group.members.map((m) => m.rssAt || 0).filter(Boolean);
  const lastRead = feeds.length ? Math.max(...feeds) : 0;
  let body;
  if (feed === null) {
    body = '<p class="empty">Le fil des séances arrive avec la prochaine mise à jour du serveur. Les statistiques restent disponibles.</p>';
  } else if (feed.total === 0) {
    body = `<p class="empty">Aucune séance dans le journal récent du groupe. ${group.members.some((m) => m.syncing) ? 'Les profils sont en cours de lecture : revenez dans quelques minutes.' : 'Les films vus et ajoutés au journal Letterboxd apparaîtront ici.'}</p>`;
  } else {
    const facts = feed.facts.map((f) => factHtml(f, feed.today)).join('');
    body = `
      ${facts ? `<section class="week"><h2>Cette semaine</h2><ul class="facts">${facts}</ul></section>` : ''}
      ${feed.older ? '<p class="hint">Peu de séances ce mois-ci : voici les dernières du journal.</p>' : ''}
      ${feed.days.map((d) => `
        <section class="day">
          <h3 class="day-h">${dayLabel(d)}</h3>
          <ul class="entries">${d.entries.map(entryHtml).join('')}</ul>
        </section>`).join('')}
      ${feed.quiet.length ? `<p class="hint quiet">Pas de séance depuis trois semaines : ${esc(joinNames(feed.quiet.map((q) => q.name)))}.</p>` : ''}`;
  }
  app.innerHTML = `
    ${groupHead(group, 'seances')}
    <p class="meta">${stale ? (refreshing ? 'Mise à jour…' : 'Hors ligne : dernière version reçue.') : lastRead ? `Journaux relus ${relative(lastRead)}, puis toutes les 6 heures environ.` : 'Lecture des journaux en cours…'}</p>
    ${body}`;
  markLongReviews();
}

/**
 * Une critique longue est coupée à quatre lignes, terminées par « … » : la
 * toucher l'affiche en entier (et la toucher encore la replie).
 */
function markLongReviews() {
  requestAnimationFrame(() => {
    for (const p of app.querySelectorAll('p.entry-review')) {
      if (p.scrollHeight <= p.clientHeight + 1) continue;
      p.classList.add('clamped');
      p.tabIndex = 0;
      p.setAttribute('role', 'button');
      p.setAttribute('aria-label', 'Critique : toucher pour la lire en entier');
    }
  });
}

function toggleReview(p) {
  const open = p.classList.toggle('open');
  p.setAttribute('aria-expanded', String(open));
  p.setAttribute('aria-label', open ? 'Critique : toucher pour la replier' : 'Critique : toucher pour la lire en entier');
}

app.addEventListener('click', (e) => {
  const p = e.target.closest && e.target.closest('p.entry-review.clamped');
  if (p && !getSelection().toString()) toggleReview(p);
});
app.addEventListener('keydown', (e) => {
  const p = e.target.closest && e.target.closest('p.entry-review.clamped');
  if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleReview(p); }
});

const fmtRel = new Intl.RelativeTimeFormat('fr-FR', { numeric: 'auto' });
function relative(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'à l’instant';
  if (min < 60) return fmtRel.format(-min, 'minute');
  const h = Math.round(min / 60);
  if (h < 24) return fmtRel.format(-h, 'hour');
  return `le ${fmtDate.format(new Date(ms))}`;
}

// ------------------------------------------------------------------ statistiques : une page par analyse

const SECTIONS = [
  ['profils', 'Profils'],
  ['paires', 'Paires'],
  ['accords', 'Mêmes notes'],
  ['public', 'Public'],
  ['favoris', 'Favoris'],
  ['severite', 'Sévérité'],
  ['epoques', 'Époques'],
  ['pays', 'Pays'],
  ['envies', 'Envies'],
  ['precautions', 'Précautions'],
];

function drawStats(group, { stale = false, refreshing = false } = {}) {
  const a = analyse(group);
  const partial = group.members.filter((m) => m.status === 'ok' && m.profile !== 'ok' && !m.importedAt);
  const syncing = group.members.some((m) => m.syncing);
  const s = a.summary;

  // La page ouverte (dans l'adresse) et sa position, pour la retrouver après une mise à jour.
  const want = location.hash.split('/')[4] || '';
  const previous = app.querySelector('.pager');
  let index = Math.max(0, SECTIONS.findIndex(([id]) => id === want));
  const keepTop = previous ? previous.children[index]?.scrollTop || 0 : 0;

  const intro = `
    <p class="intro">
      ${plural(s.people.length, 'personne', 'personnes')} (${esc(joinNames(s.people))}),
      ${plural(s.ratings, 'note', 'notes')} et ${plural(s.films, 'film distinct', 'films distincts')}.
    </p>
    <p class="meta">${stale ? (refreshing ? 'Mise à jour…' : 'Hors ligne : dernière version reçue.') : esc(freshness(group))}${syncing && !stale ? ' · lecture des profils en cours' : ''}</p>
    ${partial.length ? `
      <p class="notice">Pour ${esc(joinNames(partial.map((m) => a.data.people.find((p) => p.username === m.username)?.name || m.username)))},
      seuls les 50 derniers visionnages sont lus pour l’instant.
      Pour tout l’historique, lancez <a href="#/g/${group.id}/membres">« Collecter »</a> depuis letterboxd.com sur un ordinateur.</p>` : ''}`;

  document.body.classList.add('fill');
  if (s.ratings === 0) {
    app.innerHTML = `${groupHead(group, 'stats')}<div class="solo">${intro}<p class="empty">Aucune note pour l’instant. ${syncing ? 'Les profils sont en cours de lecture : revenez dans quelques minutes.' : ''}</p></div>`;
    return;
  }

  const panels = [
    intro + sectionProfiles(a),
    sectionPairs(a),
    sectionSame(a),
    sectionPublic(a),
    sectionFavorites(a),
    sectionSeverity(a),
    sectionDecades(a),
    sectionOrigins(a),
    sectionWatchlists(a),
    sectionCaveats(),
  ];
  app.innerHTML = `
    ${groupHead(group, 'stats')}
    <div class="tabs" role="tablist" aria-label="Analyses">
      ${SECTIONS.map(([id, label], i) => `<button type="button" role="tab" id="t-${id}" aria-controls="p-${id}" aria-selected="${i === index}" tabindex="${i === index ? 0 : -1}">${label}</button>`).join('')}
    </div>
    <div class="pager">
      ${SECTIONS.map(([id], i) => `<section class="panel" role="tabpanel" id="p-${id}" aria-labelledby="t-${id}">${panels[i]}</section>`).join('')}
    </div>`;

  const pager = app.querySelector('.pager');
  const strip = app.querySelector('.tabs');
  const tabs = [...strip.children];

  function select(i, { focus = false, smoothTab = true } = {}) {
    index = i;
    tabs.forEach((t, k) => {
      const on = k === i;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
    });
    const tab = tabs[i];
    const left = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2;
    strip.scrollTo({ left, behavior: smoothTab ? 'smooth' : 'auto' });
    if (focus) tab.focus({ preventScroll: true });
    // L'adresse garde la page ouverte, sans créer d'entrée d'historique ni relancer le routeur.
    history.replaceState(null, '', `#/g/${group.id}/stats/${SECTIONS[i][0]}`);
  }

  function go(i, smooth = true) {
    pager.scrollTo({ left: i * pager.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
  }

  // Position de départ, sans animation.
  pager.scrollLeft = index * pager.clientWidth;
  pager.children[index].scrollTop = keepTop;
  select(index, { smoothTab: false });

  // Le défilement natif (scroll-snap) fait le glissement ; on ne fait que suivre la page visible.
  let frame = 0;
  const onScroll = () => {
    hideTip();
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const i = Math.round(pager.scrollLeft / pager.clientWidth);
      if (i !== index && i >= 0 && i < SECTIONS.length) select(i);
    });
  };
  pager.addEventListener('scroll', onScroll, { passive: true });
  strip.addEventListener('click', (e) => {
    const t = e.target.closest('[role="tab"]');
    if (!t) return;
    const i = tabs.indexOf(t);
    const far = Math.abs(i - index) > 1;
    select(i);
    go(i, !far && !matchMedia('(prefers-reduced-motion: reduce)').matches);
  });
  strip.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = Math.min(SECTIONS.length - 1, Math.max(0, index + step));
    select(i, { focus: true });
    go(i);
  });
  // Rotation de l'écran : rester sur la même page.
  const onResize = () => go(index, false);
  window.addEventListener('resize', onResize);
  onLeave(() => {
    window.removeEventListener('resize', onResize);
    if (frame) cancelAnimationFrame(frame);
  });
}

function section(id, title, body) {
  return `<h2>${title}</h2>${body}`;
}

function table(head, rows, { cls = '' } = {}) {
  return `<div class="table-wrap"><table class="${cls}"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>`;
}

// 1 ------------------------------------------------------------------

function histogram(p) {
  const max = Math.max(1, ...p.dist);
  const total = p.n || 1;
  const w = 10;
  const gap = 2;
  const h = 34;
  const bars = p.dist.map((c, i) => {
    const bh = c === 0 ? 0 : Math.max(2, (c / max) * h);
    const label = `${p.name} · ${n1(HALF_STARS[i])} ★ : ${plural(c, 'film', 'films')} (${pct(c / total)})`;
    return `<rect x="${i * (w + gap)}" y="${h - bh}" width="${w}" height="${bh}" rx="2" class="bar"/>
      <rect x="${i * (w + gap) - 1}" y="0" width="${w + gap}" height="${h}" class="hit" data-tip="${esc(label)}"/>`;
  }).join('');
  return `<svg class="hist" viewBox="-1 0 ${10 * (w + gap)} ${h + 1}" role="img" aria-label="Répartition des notes de ${esc(p.name)}">
    <line x1="-1" x2="${10 * (w + gap)}" y1="${h + 0.5}" y2="${h + 0.5}" class="axis"/>${bars}</svg>`;
}

function sectionProfiles(a) {
  const rows = a.profiles.map((p) => `
    <tr class="${p.n < 30 ? 'thin' : ''}">
      <th scope="row">${esc(p.name)}</th><td>${p.n}</td><td>${n2(p.mean)}</td><td>${n1(p.median)}</td><td>${n2(p.sd)}</td><td>${pct(p.high)}</td>
    </tr>`);
  const hists = a.profiles.filter((p) => p.n > 0).map((p) => `
    <figure class="hist-fig"><figcaption>${esc(p.name)}</figcaption>${histogram(p)}</figure>`).join('');
  return section('profils', 'Profils de notation', `
    ${table(['', 'Notes', 'Moy.', 'Méd.', 'Écart-type', '4★ et +'], rows)}
    <div class="hists" aria-label="Répartition des notes, de ½ à 5 étoiles">${hists}</div>
    <p class="note">Ces moyennes ne disent pas qui est sévère : chacun a vu des films différents. « Face au public » et « Sévérité » corrigent ce biais. En gris : moins de 30 notes, résultats indicatifs.</p>`);
}

// 2 ------------------------------------------------------------------

function sectionPairs(a) {
  if (a.pairs.length === 0) return section('paires', 'Comparaisons deux à deux', '<p class="empty">Aucun film vu par deux personnes du groupe.</p>');
  const rows = a.pairs.map((p) => `
    <tr class="${p.n < 10 ? 'thin' : ''}">
      <th scope="row">${pairNames(p.a, p.b)}<small>${p.higher ? `${esc(p.higher)} note plus haut (+${n2(p.by)})` : 'notent pareil'}</small></th>
      <td>${p.n}</td><td>${n2(p.rho)}</td><td>${n2(p.gap)}</td>
    </tr>`);
  const dis = a.disagreements.map((d) => `
    <li><div class="li-head">${filmLabel(d.film)}<span class="num">${n1(d.range)} ★</span></div>
      <div class="li-sub">${notes(d.notes)}</div></li>`).join('');
  return section('paires', 'Comparaisons deux à deux', `
    ${table(['', 'Films', 'Corrél.', 'Désaccord'], rows)}
    <p class="note">Une corrélation (de Spearman) proche de 1 : des goûts proches ; proche de 0, sans rapport. Le désaccord moyen est l’écart, en étoiles, sur un même film. En gris : moins de 10 films communs.
    Films vus par tout le monde : ${a.summary.seenByAll}.</p>
    ${dis ? `<h3>Les plus gros désaccords</h3><ul class="list">${dis}</ul>` : ''}`);
}

// 3 ------------------------------------------------------------------

function divergingBar(gap) {
  if (!ok(gap)) return '';
  const x = Math.max(-1, Math.min(1, gap));
  const w = Math.abs(x) * 50;
  const cls = x < 0 ? 'cool' : 'warm';
  return `<svg class="div-bar" viewBox="0 0 100 10" aria-hidden="true">
    <rect x="${x < 0 ? 50 - w : 50}" y="2" width="${Math.max(w, 0.8)}" height="6" rx="1.5" class="${cls}"/>
    <line x1="50" x2="50" y1="0" y2="10" class="axis"/></svg>`;
}

function sectionPublic(a) {
  const v = a.versus;
  if (!ok(v.coverage) || v.coverage === 0) {
    return section('public', 'Face au public', `<p class="empty">Les moyennes Letterboxd des films ne sont pas encore lues. Le serveur les récupère peu à peu ; si Letterboxd refuse, cette section reste vide.</p>`);
  }
  const rows = v.people.map((p) => `
    <tr class="${p.n < 30 ? 'thin' : ''}">
      <th scope="row">${esc(p.name)}<small>${p.verdict}</small></th>
      <td class="with-bar"><span>${signed(p.gap)}</span>${divergingBar(p.gap)}</td>
    </tr>`);
  const details = v.people.map((p) => `
    <tr class="${p.n < 30 ? 'thin' : ''}">
      <th scope="row">${esc(p.name)}</th><td>${p.n}</td><td>${pValue(p.p)}</td><td>${n2(p.slope)}</td><td>${n2(p.r)}</td>
    </tr>`);
  const contra = v.people.filter((p) => p.contrarian.length).map((p) => `
    <li><div class="li-head"><b>${esc(p.name)}</b></div>
      ${p.contrarian.map((c) => `<div class="li-row">${filmLabel(c.film)}<span class="num">${n1(c.rating)} <span class="dim">vs</span> ${n2(c.avg)} <span class="${c.diff < 0 ? 'cool-t' : 'warm-t'}">${signed(c.diff)}</span></span></div>`).join('')}
    </li>`).join('');
  return section('public', 'Qui sous-note, qui sur-note ?', `
    <p class="lede-s">Chaque note comparée à la moyenne Letterboxd du même film.</p>
    ${table(['', 'Écart moyen (★)'], rows, { cls: 'public' })}
    <p class="legend"><span class="sw cool"></span>sous la moyenne <span class="sw warm"></span>au-dessus</p>
    ${table(['', 'Films', 'p', 'Pente', 'Avec le public'], details)}
    <p class="note">Moyennes trouvées pour ${pct(v.coverage)} des films notés. <b>Écart</b> positif : la personne note plus haut que le public sur les mêmes films ; le verdict n’est posé que si le test de Wilcoxon le soutient (<b>p</b> &lt; 0,05). <b>Pente</b> au-dessus de 1 : des avis plus tranchés que le public ; proche de 0, des notes qui ne suivent pas le consensus. <b>Avec le public</b> : corrélation, à quel point les goûts sont « grand public ».</p>
    ${contra ? `<h3>Les avis les plus à contre-courant</h3><ul class="list">${contra}</ul>` : ''}`);
}

// 4 ------------------------------------------------------------------

function sectionFavorites(a) {
  const blocks = a.favorites.filter((f) => f.films.length).map((f) => {
    const gap = f.othersGap;
    const sentence = f.othersCount === 0
      ? 'Personne d’autre n’a noté ces films.'
      : `Les autres ont noté ${plural(f.othersCount, 'fois', 'fois')} ses favoris${ok(gap) ? `, et leur mettent en moyenne ${n1(Math.abs(gap))} étoile${Math.abs(gap) >= 2 ? 's' : ''} ${gap < 0 ? 'de moins' : gap > 0 ? 'de plus' : 'de différence'} que ${esc(f.name)}` : ''}.`;
    return `
      <div class="fav">
        <h3>${esc(f.name)}</h3>
        <p class="dim small">${f.fromProfile ? 'Les favoris de son profil.' : 'Ses 4 films les mieux notés (favoris inconnus).'}</p>
        <ul class="list">${f.films.map((x) => `
          <li><div class="li-head">${filmLabel(x.film)}<span class="num">${x.own !== null ? `${n1(x.own)} ★` : '<span class="dim">pas noté</span>'}</span></div>
            <div class="li-sub">${x.film.avg !== null ? `Moyenne Letterboxd ${n2(x.film.avg)}${x.diff !== null ? ` (${signed(x.diff)})` : ''}` : ''}${x.others.length ? `${x.film.avg !== null ? ' · ' : ''}${notes(x.others)}` : ''}</div></li>`).join('')}
        </ul>
        <p class="note">${sentence}</p>
      </div>`;
  }).join('');
  return section('favoris', 'Les films favoris de chacun', blocks || '<p class="empty">Pas encore de favoris.</p>');
}

// 5 ------------------------------------------------------------------

function sectionSeverity(a) {
  const m = a.mixed;
  if (!m.people.length) return section('severite', 'Qui est le plus sévère du groupe ?', '<p class="empty">Il faut des films vus par au moins deux personnes.</p>');
  const scale = Math.max(0.5, ...m.people.map((p) => Math.abs(p.effect) + p.margin));
  const rows = m.people.map((p) => {
    const x = (v) => 50 + (v / scale) * 48;
    const lo = x(p.effect - p.margin);
    const hi = x(p.effect + p.margin);
    const cls = p.reading.includes('haut') ? 'warm' : p.reading.includes('bas') ? 'cool' : 'neutral';
    return `<tr>
      <th scope="row">${esc(p.name)}<small>${p.reading}</small></th><td>${signed(p.effect)}<small class="sub">± ${n2(p.margin)}</small></td>
      <td class="ci-cell"><svg class="ci" viewBox="0 0 100 12" aria-hidden="true">
        <line x1="50" x2="50" y1="0" y2="12" class="axis"/>
        <line x1="${lo}" x2="${hi}" y1="6" y2="6" class="ci-line ${cls}"/>
        <circle cx="${x(p.effect)}" cy="6" r="3" class="ci-dot ${cls}"/></svg></td></tr>`;
  });
  return section('severite', 'Qui est le plus sévère du groupe ?', `
    <p class="lede-s">« Face au public » compare chacun à Letterboxd ; ici, vous êtes comparés entre vous, à film égal.</p>
    ${table(['', 'Effet (★)', ''], rows, { cls: 'severity' })}
    <p class="note">Modèle mixte (note ~ personne + (1 | film)) sur les ${m.films} films vus par au moins deux personnes, qui tient compte du fait que certains films sont meilleurs que d’autres. Un effet de +0,3 : « 0,3 étoile au-dessus du groupe, à film égal ». Le trait montre la marge d’erreur ; s’il croise le zéro, pas d’écart net. Plus fiable à chaque ami ajouté.</p>`);
}

// 2 bis ---------------------------------------------------------------

function sameFilms(films) {
  return `<ul class="list compact">${films.map((f) => `
    <li><div class="li-head">${filmLabel(f.film)}<span class="num">${n1(f.rating)} ★${f.film.avg !== null ? ` <span class="dim">· ${n2(f.film.avg)}</span>` : ''}</span></div></li>`).join('')}</ul>`;
}

function sectionSame(a) {
  const s = a.same;
  if (!s.pairs.length) return section('accords', 'Les mêmes notes', '<p class="empty">Aucun film vu par deux personnes du groupe.</p>');
  const rows = s.pairs.map((p) => `
    <tr class="${p.n < 10 ? 'thin' : ''}"><th scope="row">${pairNames(p.a, p.b)}</th><td>${p.same}</td><td>${p.n}</td><td>${pct(p.share)}</td></tr>`);
  const all = s.all
    ? (s.all.same
      ? `<h3>Tout le groupe d’accord</h3><p class="lede-s">${plural(s.all.same, 'film noté', 'films notés')} pareil par les ${s.all.people}, sur ${plural(s.all.n, 'film vu', 'films vus')} par tout le monde${s.all.same > s.all.films.length ? ` ; les ${s.all.films.length} mieux notés sur Letterboxd` : ''} :</p>${sameFilms(s.all.films)}`
      : `<p class="note">Aucun des ${plural(s.all.n, 'film vu', 'films vus')} par tout le monde n’a reçu la même note de chacun.</p>`)
    : '';
  const details = s.pairs.filter((p) => p.films.length).map((p) => `
    <li><div class="li-head"><b>${esc(p.a)} et ${esc(p.b)}</b><span class="num">${p.same > p.films.length ? `${p.films.length} sur ${p.same}` : ''}</span></div>${sameFilms(p.films)}</li>`).join('');
  return section('accords', 'Les mêmes notes', `
    <p class="lede-s">Les films notés exactement pareil, à la demi-étoile près.</p>
    ${table(['', 'Mêmes notes', 'Films communs', 'Part'], rows)}
    <p class="note">En gris : moins de 10 films communs.</p>
    ${all}
    ${details ? `<h3>Lesquels ?</h3><p class="lede-s">Pour chaque paire, les films notés pareil les mieux notés sur Letterboxd (moyenne en gris).</p><ul class="list">${details}</ul>` : ''}`);
}

// 6 ------------------------------------------------------------------

function sectionDecades(a) {
  const d = a.decades;
  if (!d.decades.length) return section('epoques', 'Goûts par époque', '<p class="empty">Années de sortie inconnues pour l’instant.</p>');
  const people = d.people.filter((p) => p.total > 0);
  const rows = d.decades.map((dec, i) => `
    <tr><th scope="row">${dec}s</th>${people.map((p) => {
      const c = p.cells[i];
      const alpha = c.share === 0 ? 0 : 0.12 + Math.min(1, c.share / 0.4) * 0.68;
      return `<td class="heat${alpha > 0.5 ? ' strong' : ''}" style="--a:${alpha.toFixed(2)}" data-tip="${esc(`${p.name}, années ${dec} : ${plural(c.count, 'film', 'films')} (${pct(c.share)} de ses notes)`)}">${c.count || ''}</td>`;
    }).join('')}</tr>`);
  return section('epoques', 'Goûts par époque', `
    <p class="lede-s">Films notés par décennie de sortie. La teinte suit la part de chaque décennie dans les notes de la personne, pour comparer des profils de tailles différentes.</p>
    ${table(['', ...people.map((p) => esc(p.name))], rows, { cls: 'heatmap' })}
    <p class="note">Décennie médiane : ${people.map((p) => `${esc(p.name)} ${ok(p.median) ? `${Math.round(p.median)}s` : DASH}`).join(' · ')}.</p>`);
}

// 6 bis ---------------------------------------------------------------

const COUNTRIES = {
  USA: 'États-Unis', UK: 'Royaume-Uni', France: 'France', 'South Korea': 'Corée du Sud', Japan: 'Japon', Germany: 'Allemagne',
  Italy: 'Italie', Spain: 'Espagne', Canada: 'Canada', China: 'Chine', 'Hong Kong': 'Hong Kong', India: 'Inde', Australia: 'Australie',
  Mexico: 'Mexique', Sweden: 'Suède', Denmark: 'Danemark', Belgium: 'Belgique', Ireland: 'Irlande', Brazil: 'Brésil', Taiwan: 'Taïwan',
  Iran: 'Iran', 'Russian Federation': 'Russie', Norway: 'Norvège', Poland: 'Pologne', Netherlands: 'Pays-Bas', Argentina: 'Argentine',
  'New Zealand': 'Nouvelle-Zélande', Switzerland: 'Suisse', Austria: 'Autriche', Turkey: 'Turquie', Thailand: 'Thaïlande',
  Finland: 'Finlande', Greece: 'Grèce', Portugal: 'Portugal', Hungary: 'Hongrie', Czechia: 'Tchéquie', Israel: 'Israël', Romania: 'Roumanie',
};
const LANGUAGES = {
  English: 'Anglais', French: 'Français', Korean: 'Coréen', Japanese: 'Japonais', Spanish: 'Espagnol', German: 'Allemand',
  Italian: 'Italien', Mandarin: 'Mandarin', Chinese: 'Chinois', Cantonese: 'Cantonais', Hindi: 'Hindi', Russian: 'Russe',
  Swedish: 'Suédois', Danish: 'Danois', Portuguese: 'Portugais', Persian: 'Persan', Norwegian: 'Norvégien', Polish: 'Polonais',
  Dutch: 'Néerlandais', Turkish: 'Turc', Arabic: 'Arabe', Thai: 'Thaï', Finnish: 'Finnois', Greek: 'Grec', Hebrew: 'Hébreu',
  Hungarian: 'Hongrois', Romanian: 'Roumain', Czech: 'Tchèque', 'No spoken language': 'Sans dialogue',
};

function shareTable(t, labels, what) {
  const people = t.people.filter((p) => p.total > 0);
  const rows = t.rows.map((v, i) => `
    <tr><th scope="row">${v === null ? '<span class="dim">Autres</span>' : esc(labels[v] || v)}</th>${people.map((p) => {
      const c = p.cells[i];
      const alpha = c.share === 0 ? 0 : 0.12 + Math.min(1, c.share / 0.6) * 0.68;
      return `<td class="heat${alpha > 0.5 ? ' strong' : ''}" style="--a:${alpha.toFixed(2)}" data-tip="${esc(`${p.name}, ${v === null ? 'autres' : labels[v] || v} : ${plural(c.count, 'film', 'films')} (${pct(c.share)} de ses films ${what})`)}">${c.count ? pct(c.share) : ''}</td>`;
    }).join('')}</tr>`);
  return table(['', ...people.map((p) => esc(p.name))], rows, { cls: 'heatmap shares' });
}

function sectionOrigins(a) {
  const o = a.origins;
  if (!ok(o.coverage) || o.coverage === 0) {
    return section('pays', 'Pays et langues', `<p class="empty">Pays et langues des films pas encore lus. Ils viennent de la page de chaque film sur Letterboxd : le serveur les lit peu à peu, ou « Collecter » (écran Membres) les rapporte d’un coup.</p>`);
  }
  return section('pays', 'Pays et langues', `
    <p class="lede-s">D’où viennent les films notés par chacun, en part de ses films.</p>
    <h3>Pays</h3>
    ${shareTable(o.countries, COUNTRIES, 'notés')}
    <h3>Langue principale</h3>
    ${shareTable(o.languages, LANGUAGES, 'notés')}
    <p class="note">Pour une coproduction, seul le premier pays indiqué par Letterboxd compte, en général le principal : le classement reste approximatif. Pays connus pour ${pct(o.coverage)} des notes${o.coverage < 0.95 ? ', les autres arrivent peu à peu' : ''}.</p>`);
}

// 7 ------------------------------------------------------------------

function sectionWatchlists(a) {
  const w = a.watchlists;
  if (!w.people.length || w.people.every((p) => p.count === 0)) {
    return section('envies', 'Les listes d’envies', '<p class="empty">Listes d’envies inconnues : Letterboxd ne les donne que par la page du profil ou l’export.</p>');
  }
  const rows = w.people.map((p) => `
    <tr><th scope="row">${esc(p.name)}</th><td>${p.count}</td><td>${p.shared}</td><td>${p.seen}</td><td>${n2(p.avg)}</td></tr>`);
  const common = w.common.map((c) => `
    <li><div class="li-head">${filmLabel(c.film)}<span class="num">${c.film.avg !== null ? n2(c.film.avg) : ''}</span></div>
      <div class="li-sub">Envie de ${esc(joinNames(c.names))}${c.seen.length ? ` · déjà vu par ${notes(c.seen)}` : ''}</div></li>`).join('');
  const similar = w.similar.map((s) => `<tr><th scope="row">${pairNames(s.a, s.b)}</th><td>${s.n}</td><td>${pct(s.jaccard)}</td></tr>`);
  const prio = w.priority.map((p) => `
    <li><div class="li-head"><b>${esc(p.name)}</b></div>
      ${p.films.map((f) => `<div class="li-row">${filmLabel(f.film)}<span class="num">${n1(f.score)} ★</span></div><div class="li-sub">${notes(f.notes)}</div>`).join('')}</li>`).join('');
  return section('envies', 'Les listes d’envies', `
    ${table(['', 'À voir', 'Aussi voulus par un ami', 'Déjà vus par un ami', 'Moy. Letterboxd'], rows)}
    ${common ? `<h3>Les envies communes</h3><p class="lede-s">Les films que plusieurs d’entre vous veulent voir : des idées de séance commune.</p><ul class="list">${common}</ul>` : ''}
    ${similar.length ? `<h3>Qui a les mêmes envies ?</h3>${table(['', 'Films en commun', 'Proximité'], similar)}
      <p class="note">La proximité est la part des films en commun parmi tous les films des deux listes (indice de Jaccard).</p>` : ''}
    ${prio ? `<h3>À voir en priorité</h3><p class="lede-s">Les films de sa liste que les autres ont le mieux notés.</p><ul class="list">${prio}</ul>` : ''}`);
}

function sectionCaveats() {
  return section('precautions', 'Précautions', `
    <ul class="plain">
      <li>Avec moins d’une trentaine de notes, ou moins de 10 films en commun, les résultats d’une personne ou d’une paire sont indicatifs.</li>
      <li>Les notes sont des demi-étoiles : médianes, corrélation de Spearman et test de Wilcoxon sont plus robustes que les moyennes et le test t.</li>
      <li>La moyenne Letterboxd inclut votre propre note ; l’effet est négligeable sauf pour les films très peu notés.</li>
      <li>Sans l’historique complet (« Collecter » ou export), seuls les 50 derniers visionnages d’une personne comptent.</li>
    </ul>`);
}

// ------------------------------------------------------------------ membres, import, partage

function memberStatus(m) {
  if (m.status === 'missing') return { text: 'Compte introuvable sur Letterboxd.', warn: true };
  if (m.status === 'pending') return { text: 'Lecture en cours…', warn: false };
  const parts = [];
  if (m.profile === 'ok' && m.profileAt) parts.push(`Profil complet lu le ${fmtDate.format(new Date(m.profileAt))}`);
  if (m.importedAt) parts.push(`export importé le ${fmtDate.format(new Date(m.importedAt))}`);
  if (parts.length) return { text: `${parts.join(', ')}.`.replace(/^./, (c) => c.toUpperCase()), warn: false };
  if (m.syncing) return { text: 'Lecture du profil en cours…', warn: false };
  return { text: 'Seulement les 50 derniers visionnages pour l’instant : lancez « Collecter » (plus bas) pour tout son historique.', warn: true };
}

let collectSource = null;

/** Le favori « Collecter » : assets/collect.js, configuré pour ce groupe. */
async function setupBookmarklet(group) {
  const a = document.getElementById('bookmarklet');
  a.addEventListener('click', (e) => {
    e.preventDefault();
    const out = document.getElementById('collect-msg');
    out.textContent = 'Ne cliquez pas ici : glissez le bouton dans la barre de favoris, puis cliquez-le sur letterboxd.com.';
  });
  try {
    if (!collectSource) {
      const res = await fetch('./assets/collect.js');
      if (!res.ok) throw new Error(String(res.status));
      collectSource = (await res.text()).replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '').replace(/\n\s+/g, '\n').trim();
    }
  } catch (e) {
    a.removeAttribute('href');
    a.classList.add('disabled');
    return;
  }
  const cfg = {
    api: API,
    app: `${location.origin}${location.pathname}`,
    group: group.id,
    name: group.name,
    label: `Collecter · ${group.name}`,
    members: group.members.filter((m) => m.status !== 'missing').map((m) => m.username),
    dev: /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(API),
  };
  a.href = `javascript:${encodeURIComponent(`${collectSource}(${JSON.stringify(cfg)});void 0`)}`;
}

async function renderMembers(id) {
  const cached = local.cached(id);
  if (!cached) loadingView('Membres');
  const { group, missing } = await loadGroup(id);
  if (!currentlyOn(`g/${id}/membres`)) return;
  if (missing) return missingView(id);
  const g = group || cached;
  if (!g) { app.innerHTML = '<p class="empty">Pas de réseau.</p>'; return; }
  drawMembers(g, !group);
}

function drawMembers(group, offline) {
  const link = `${location.origin}${location.pathname}#/g/${group.id}`;
  app.innerHTML = `
    <header class="bar">
      <a class="icon-btn" href="#/g/${group.id}" aria-label="Retour aux statistiques">${icon('back')}</a>
      <h1 class="bar-title">Membres</h1>
    </header>
    ${offline ? '<p class="notice">Hors ligne : les modifications attendront le réseau.</p>' : ''}

    <form class="field" id="rename">
      <label for="g-name">Nom du groupe</label>
      <div class="field-row"><input id="g-name" maxlength="60" value="${esc(group.name)}" autocomplete="off"><button class="btn" type="submit">Renommer</button></div>
    </form>

    <ul class="rows members">
      ${group.members.map((m) => {
        const st = memberStatus(m);
        return `<li class="member">
          <div class="row-main">
            <button type="button" class="name-btn" data-rename="${esc(m.username)}" aria-label="Renommer ${esc(memberName(m))}"><b>${esc(memberName(m))}</b>${icon('edit')}</button>
            <form class="rename" data-rename-form="${esc(m.username)}" hidden>
              <input maxlength="40" value="${esc(m.alias || '')}" placeholder="${esc(m.displayName || m.username)}" aria-label="Nom dans le groupe" autocomplete="off">
              <button class="btn small" type="submit">OK</button>
            </form>
            <small><a href="https://letterboxd.com/${esc(m.username)}/" target="_blank" rel="noopener">@${esc(m.username)}</a>${m.alias && m.displayName && m.displayName !== m.alias ? ` · ${esc(m.displayName)} sur Letterboxd` : ''}</small>
            <small class="${st.warn ? 'warn' : ''}">${esc(st.text)}</small></div>
          <div class="member-actions">
            ${m.status === 'missing' ? '' : `<label class="btn small" title="Importer l’export Letterboxd de ${esc(m.username)}">${icon('upload')}Importer
              <input type="file" accept=".zip,.csv,application/zip,text/csv" multiple hidden data-import="${esc(m.username)}"></label>`}
            <button class="icon-btn" type="button" data-remove="${esc(m.username)}" aria-label="Retirer ${esc(memberName(m))} du groupe">${icon('close')}</button>
          </div>
          <p class="import-status hint" data-status="${esc(m.username)}" hidden></p>
        </li>`;
      }).join('')}
    </ul>

    <div class="field">
      <span class="label">Ajouter un membre</span>
      <div id="picker"></div>
    </div>

    <section class="collect">
      <h2>Collecter depuis Letterboxd</h2>
      <p class="lede-s">Letterboxd empêche souvent le serveur de lire un profil en entier. Depuis un ordinateur, ce favori lit les profils du groupe dans votre navigateur, comme si vous les parcouriez, puis envoie le résultat ici.</p>
      <ol class="steps">
        <li>Glissez ce bouton dans la barre de favoris : <a class="btn small bookmarklet" id="bookmarklet" href="#" draggable="true">Collecter · ${esc(group.name)}</a></li>
        <li>Ouvrez letterboxd.com dans un onglet, puis cliquez sur le favori. Comptez une à deux minutes par membre, onglet ouvert.</li>
      </ol>
      <p class="hint">Si le navigateur bloque l’envoi, le favori télécharge un fichier unboxd-….json : importez-le ici.</p>
      <label class="btn small">${icon('upload')}Importer une collecte
        <input type="file" accept=".json,application/json" hidden id="collect-file"></label>
      <p class="hint" id="collect-msg" aria-live="polite"></p>
    </section>

    <details class="help">
      <summary>Autre solution : l’export Letterboxd</summary>
      <p>Sans ordinateur, chacun peut envoyer son propre historique : sur letterboxd.com, <b>Settings → Data → Export your data</b>. Elle reçoit une archive .zip, à importer ici avec le bouton « Importer » sur sa ligne (l’archive entière, ou ratings.csv et watchlist.csv). Les nouvelles notes s’y ajoutent ensuite chaque semaine.</p>
    </details>

    <section class="share">
      <h2>Partager</h2>
      <p class="lede-s">Quiconque a ce lien voit le groupe et peut le modifier.</p>
      <div class="field-row"><input readonly value="${esc(link)}" id="share-link" aria-label="Lien du groupe"><button class="btn" id="share-btn" type="button">${icon('share')}Partager</button></div>
    </section>

    <div class="actions stack-s">
      <button class="btn" id="refresh" type="button">${icon('refresh')}Actualiser maintenant</button>
      <button class="btn" id="forget" type="button">Retirer de cet appareil</button>
      <button class="btn danger" id="delete" type="button">Supprimer le groupe</button>
    </div>
    <p class="hint" id="members-msg" aria-live="polite"></p>`;

  const msg = document.getElementById('members-msg');
  const say = (text) => { msg.textContent = text; };
  const failure = (error) => (error instanceof ApiError && error.kind === 'offline' ? 'Pas de réseau.' : error && error.kind === 'too_many_members' ? '30 membres au plus.' : 'Le serveur a refusé. Réessayez dans un moment.');

  async function apply(change) {
    try {
      const updated = await api.updateGroup(group.id, change);
      local.remember(updated);
      drawMembers(updated, false);
      return true;
    } catch (error) {
      say(failure(error));
      return false;
    }
  }

  document.getElementById('rename').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('g-name').value.trim();
    if (name && name !== group.name) apply({ name });
  });

  // Renommer un membre : le nom choisi vaut pour tout le groupe ; vide, on revient au nom Letterboxd.
  app.querySelectorAll('[data-rename]').forEach((b) => b.addEventListener('click', () => {
    const form = app.querySelector(`[data-rename-form="${b.dataset.rename}"]`);
    b.hidden = true;
    form.hidden = false;
    const input = form.querySelector('input');
    input.focus();
    input.select();
  }));
  app.querySelectorAll('[data-rename-form]').forEach((form) => form.addEventListener('submit', (e) => {
    e.preventDefault();
    const u = form.dataset.renameForm;
    const value = form.querySelector('input').value.trim();
    const member = group.members.find((m) => m.username === u);
    if ((member.alias || '') === value) { drawMembers(group, offline); return; }
    apply({ aliases: { [u]: value || null } });
  }));

  app.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.armed) apply({ remove: [b.dataset.remove] });
    else { b.dataset.armed = '1'; b.classList.add('armed'); b.setAttribute('aria-label', 'Toucher encore pour retirer'); say('Touchez encore la croix pour confirmer.'); }
  }));

  memberPicker(document.getElementById('picker'), {
    exclude: () => group.members.map((m) => m.username),
    onPick: (m) => { say(`Ajout de ${m.displayName}…`); apply({ add: [m.username] }); },
  });

  app.querySelectorAll('[data-import]').forEach((input) => input.addEventListener('change', async () => {
    const username = input.dataset.import;
    const status = app.querySelector(`[data-status="${username}"]`);
    status.hidden = false;
    status.classList.remove('warn');
    status.textContent = 'Lecture de l’export…';
    try {
      const data = await readExport([...input.files]);
      if (!data.ratings && !data.watchlist) throw new Error('Ni ratings.csv ni watchlist.csv dans ces fichiers.');
      if (data.username && data.username !== username) {
        throw new Error(`Cet export est celui de @${data.username}, pas de @${username}.`);
      }
      status.textContent = 'Envoi…';
      const payload = { username, ratings: data.ratings || [], watchlist: data.watchlist || [], favorites: data.favorites };
      // Sans watchlist.csv, ne pas effacer la liste d'envies connue : seulement les notes.
      if (!data.watchlist) delete payload.watchlist;
      const res = await api.importExport(group.id, payload);
      status.textContent = `Importé : ${plural(res.ratings, 'note', 'notes')}, ${plural(res.watchlist, 'envie', 'envies')}.`;
      const fresh = await loadGroup(group.id);
      if (fresh.group) setTimeout(() => { if (currentlyOn(`g/${group.id}/membres`)) drawMembers(fresh.group, false); }, 1800);
    } catch (error) {
      status.classList.add('warn');
      status.textContent = error instanceof ApiError ? failure(error) : (error.message || 'Export illisible.');
    }
    input.value = '';
  }));

  setupBookmarklet(group);

  const collectFile = document.getElementById('collect-file');
  collectFile.addEventListener('change', async () => {
    const out = document.getElementById('collect-msg');
    out.classList.remove('warn');
    out.textContent = 'Lecture du fichier…';
    try {
      let data;
      try { data = JSON.parse(await collectFile.files[0].text()); }
      catch (e) { throw new Error('Ce fichier n’est pas une collecte Unboxd.'); }
      if (!data || data.cineclub !== 'collecte' || !Array.isArray(data.members)) throw new Error('Ce fichier n’est pas une collecte Unboxd.');
      if (data.group !== group.id) throw new Error('Cette collecte est celle d’un autre groupe.');
      out.textContent = 'Envoi…';
      const res = await api.collect(group.id, { members: data.members, averages: data.averages || [] });
      out.textContent = `Importé : ${plural(res.members, 'profil', 'profils')}, ${plural(res.ratings, 'note', 'notes')}, ${plural(res.averages, 'moyenne', 'moyennes')}.`;
      const fresh = await loadGroup(group.id);
      if (fresh.group) setTimeout(() => { if (currentlyOn(`g/${group.id}/membres`)) drawMembers(fresh.group, false); }, 1800);
    } catch (error) {
      out.classList.add('warn');
      out.textContent = error instanceof ApiError ? failure(error) : error.message;
    }
    collectFile.value = '';
  });

  document.getElementById('share-btn').addEventListener('click', async () => {
    if (navigator.share) {
      try { await navigator.share({ title: group.name, text: `Nos statistiques Letterboxd : ${group.name}`, url: link }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(link); say('Lien copié.'); }
    catch (e) { document.getElementById('share-link').select(); say('Copiez le lien sélectionné.'); }
  });

  document.getElementById('refresh').addEventListener('click', async () => {
    try {
      const res = await api.refresh(group.id);
      say(res.refreshing ? 'Les profils sont en cours de relecture ; les statistiques se mettront à jour d’ici quelques minutes.' : 'Tout a été relu il y a moins d’une heure.');
    } catch (error) { say(failure(error)); }
  });

  document.getElementById('forget').addEventListener('click', () => { local.forget(group.id); go('/'); });

  const del = document.getElementById('delete');
  del.addEventListener('click', async () => {
    if (!del.dataset.armed) {
      del.dataset.armed = '1';
      del.textContent = 'Supprimer pour tout le monde ?';
      say('Le groupe disparaîtra aussi pour ceux qui ont le lien. Touchez encore pour confirmer.');
      return;
    }
    try { await api.deleteGroup(group.id); local.forget(group.id); go('/'); }
    catch (error) { say(failure(error)); }
  });
}

route();
