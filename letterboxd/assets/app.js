/* Ciné-club — l'interface.
 *
 * Quatre écrans, choisis par l'adresse (#…) :
 *   #/              les groupes de cet appareil
 *   #/nouveau       créer un groupe
 *   #/g/<id>        la feuille de statistiques d'un groupe
 *   #/g/<id>/membres  membres, import de l'export, partage, suppression
 *
 * Ouvrir le lien d'un groupe l'ajoute à cet appareil : c'est ainsi qu'on le partage.
 */
import { API, api, ApiError, local } from './api.js';
import { analyse, HALF_STARS } from './stats.js';
import { readExport } from './export.js';

const app = document.getElementById('app');
const tip = document.getElementById('tip');

// ------------------------------------------------------------------ formats

const fmt1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt2 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });
const fmtDate = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });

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
  const hash = location.hash.replace(/^#\/?/, '');
  const parts = hash.split('/').filter(Boolean);
  window.scrollTo(0, 0);
  if (parts[0] === 'nouveau') return renderCreate();
  if (parts[0] === 'g' && /^[a-z0-9]{12}$/.test(parts[1] || '')) {
    return parts[2] === 'membres' ? renderMembers(parts[1]) : renderGroup(parts[1]);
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
      <h1>Ciné-club</h1>
      <p class="lede">Vos notes Letterboxd comparées entre amis : qui est sévère, qui a les mêmes goûts, quoi voir ensemble.</p>
    </header>
    ${groups.length ? `
      <ul class="rows groups">
        ${groups.map((g) => `
          <li><a class="row" href="#/g/${g.id}">
            <span class="row-main"><b>${esc(g.name)}</b><small>${esc(joinNames(g.members.map((n) => n.split(' ')[0])))}</small></span>
            ${icon('chevron')}
          </a></li>`).join('')}
      </ul>` : `
      <p class="empty">Aucun groupe sur ce téléphone. Créez-en un avec les pseudos Letterboxd de vos amis, ou ouvrez le lien qu’un ami vous a envoyé.</p>`}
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
    <div class="actions"><button class="btn" id="forget">Le retirer de ce téléphone</button></div>`;
  document.getElementById('forget').addEventListener('click', () => { local.forget(id); go('/'); });
}

function loadingView(title) {
  app.innerHTML = `
    <header class="bar"><a class="icon-btn" href="#/" aria-label="Retour">${icon('back')}</a><h1 class="bar-title">${esc(title)}</h1></header>
    <p class="hint center">Chargement…</p>`;
}

// ------------------------------------------------------------------ la feuille de statistiques

async function renderGroup(id) {
  const known = local.groups().find((g) => g.id === id);
  const cached = local.cached(id);
  if (cached) drawGroup(cached, { stale: true, refreshing: true });
  else loadingView(known ? known.name : 'Groupe');

  const { group, missing, stale, error } = await loadGroup(id);
  if (!currentlyOn(`g/${id}`)) return;
  if (missing) return missingView(id);
  if (!group) {
    app.innerHTML = `<header class="bar"><a class="icon-btn" href="#/" aria-label="Retour">${icon('back')}</a><h1 class="bar-title">Groupe</h1></header>
      <p class="empty">${error && error.kind === 'offline' ? 'Pas de réseau, et ce groupe n’a encore jamais été ouvert sur ce téléphone.' : 'Le serveur ne répond pas. Réessayez dans un moment.'}</p>`;
    return;
  }
  const y = window.scrollY;
  drawGroup(group, { stale });
  window.scrollTo(0, y);

  // Tant que des profils sont en cours de lecture, on revient voir de temps en temps.
  if (!stale && group.members.some((m) => m.syncing)) {
    const t = setTimeout(() => { if (currentlyOn(`g/${id}`) && document.visibilityState === 'visible') renderGroup(id); }, 30000);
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

const SECTIONS = [
  ['profils', 'Profils'],
  ['paires', 'Paires'],
  ['public', 'Face au public'],
  ['favoris', 'Favoris'],
  ['severite', 'Sévérité'],
  ['epoques', 'Époques'],
  ['envies', 'Envies'],
];

function drawGroup(group, { stale = false, refreshing = false } = {}) {
  const a = analyse(group);
  const partial = group.members.filter((m) => m.status === 'ok' && m.profile !== 'ok' && !m.importedAt);
  const syncing = group.members.some((m) => m.syncing);
  const s = a.summary;

  app.innerHTML = `
    <header class="bar">
      <a class="icon-btn" href="#/" aria-label="Tous les groupes">${icon('back')}</a>
      <h1 class="bar-title">${esc(group.name)}</h1>
      <a class="icon-btn" href="#/g/${group.id}/membres" aria-label="Membres et partage">${icon('people')}</a>
    </header>

    <p class="intro">
      ${plural(s.people.length, 'personne', 'personnes')} (${esc(joinNames(s.people))}),
      ${plural(s.ratings, 'note', 'notes')} et ${plural(s.films, 'film distinct', 'films distincts')}.
    </p>
    <p class="meta">${stale ? (refreshing ? 'Mise à jour…' : 'Hors ligne : dernière version reçue.') : esc(freshness(group))}${syncing && !stale ? ' · lecture des profils en cours' : ''}</p>
    ${partial.length ? `
      <p class="notice">Pour ${esc(joinNames(partial.map((m) => a.data.people.find((p) => p.username === m.username)?.name || m.username)))},
      seuls les 50 derniers visionnages sont lus : Letterboxd ne laisse pas lire tout le profil.
      <a href="#/g/${group.id}/membres">Importer ${partial.length > 1 ? 'leur' : 'son'} export</a> donne l’historique complet.</p>` : ''}

    <nav class="toc" aria-label="Sections">${SECTIONS.map(([id, label]) => `<a href="#${id}" data-section="${id}">${label}</a>`).join('')}</nav>

    ${s.ratings === 0 ? `<p class="empty">Aucune note pour l’instant. ${syncing ? 'Les profils sont en cours de lecture : revenez dans quelques minutes.' : ''}</p>` : `
      ${sectionProfiles(a)}
      ${sectionPairs(a)}
      ${sectionPublic(a)}
      ${sectionFavorites(a)}
      ${sectionSeverity(a)}
      ${sectionDecades(a)}
      ${sectionWatchlists(a)}
      ${sectionCaveats()}`}
  `;
  // Le sommaire fait défiler sans changer l'adresse (qui porte l'écran).
  app.querySelector('.toc').addEventListener('click', (e) => {
    const link = e.target.closest('[data-section]');
    if (!link) return;
    e.preventDefault();
    const target = document.getElementById(`s-${link.dataset.section}`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function section(id, title, body) {
  return `<section class="sec" id="s-${id}"><h2>${title}</h2>${body}</section>`;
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
      <th scope="row">${esc(p.a)} et ${esc(p.b)}<small>${p.higher ? `${esc(p.higher)} note plus haut (+${n2(p.by)})` : 'notent pareil'}</small></th>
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
  const similar = w.similar.map((s) => `<tr><th scope="row">${esc(s.a)} et ${esc(s.b)}</th><td>${s.n}</td><td>${pct(s.jaccard)}</td></tr>`);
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
      <li>Sans l’historique complet (page du profil ou export), seuls les 50 derniers visionnages d’une personne comptent.</li>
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
  return { text: 'Seulement les 50 derniers visionnages : importez son export pour tout son historique.', warn: true };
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
          <div class="row-main"><b>${esc(m.displayName || m.username)}</b>
            <small><a href="https://letterboxd.com/${esc(m.username)}/" target="_blank" rel="noopener">@${esc(m.username)}</a></small>
            <small class="${st.warn ? 'warn' : ''}">${esc(st.text)}</small></div>
          <div class="member-actions">
            ${m.status === 'missing' ? '' : `<label class="btn small" title="Importer l’export Letterboxd de ${esc(m.username)}">${icon('upload')}Importer
              <input type="file" accept=".zip,.csv,application/zip,text/csv" multiple hidden data-import="${esc(m.username)}"></label>`}
            <button class="icon-btn" type="button" data-remove="${esc(m.username)}" aria-label="Retirer ${esc(m.displayName || m.username)} du groupe">${icon('close')}</button>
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
      <p class="hint">Si le navigateur bloque l’envoi, le favori télécharge un fichier cineclub-….json : importez-le ici.</p>
      <label class="btn small">${icon('upload')}Importer une collecte
        <input type="file" accept=".json,application/json" hidden id="collect-file"></label>
      <p class="hint" id="collect-msg" aria-live="polite"></p>
    </section>

    <details class="help">
      <summary>Importer l’historique complet</summary>
      <p>Letterboxd ne laisse pas toujours lire tout un profil. Dans ce cas, seuls les 50 derniers visionnages de la personne comptent. Pour tout son historique, elle exporte ses données : sur letterboxd.com, <b>Settings → Data → Export your data</b>. Elle reçoit une archive .zip, à importer ici avec le bouton « Importer » sur sa ligne (l’archive entière, ou ratings.csv et watchlist.csv). Les nouvelles notes s’y ajoutent ensuite chaque semaine.</p>
    </details>

    <section class="share">
      <h2>Partager</h2>
      <p class="lede-s">Quiconque a ce lien voit le groupe et peut le modifier.</p>
      <div class="field-row"><input readonly value="${esc(link)}" id="share-link" aria-label="Lien du groupe"><button class="btn" id="share-btn" type="button">${icon('share')}Partager</button></div>
    </section>

    <div class="actions stack-s">
      <button class="btn" id="refresh" type="button">${icon('refresh')}Actualiser maintenant</button>
      <button class="btn" id="forget" type="button">Retirer de ce téléphone</button>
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
      catch (e) { throw new Error('Ce fichier n’est pas une collecte Ciné-club.'); }
      if (!data || data.cineclub !== 'collecte' || !Array.isArray(data.members)) throw new Error('Ce fichier n’est pas une collecte Ciné-club.');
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
