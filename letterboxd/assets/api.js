/* unboxd — le serveur (todo-app/worker/letterboxd.ts) et la mémoire de l'appareil. */

// Même Worker que Tâches et Lexique. `localStorage['cineclub.api']` le remplace en développement.
export const API = (() => {
  try { return localStorage.getItem('cineclub.api') || 'https://taches-api.lacaille.workers.dev'; }
  catch (e) { return 'https://taches-api.lacaille.workers.dev'; }
})();

export class ApiError extends Error {
  constructor(kind, status) {
    super(kind);
    this.kind = kind; // 'offline' | 'not_found' | 'bad_request' | 'full' | 'too_many_members' | 'server'
    this.status = status;
  }
}

async function call(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError('offline', 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const kind = data && typeof data.error === 'string' ? data.error : 'server';
    throw new ApiError(kind === 'server_error' ? 'server' : kind, res.status);
  }
  return data;
}

export const api = {
  search: (q, signal) => fetch(`${API}/api/lb/search?q=${encodeURIComponent(q)}`, { signal })
    .then((r) => (r.ok ? r.json() : { results: [], searched: false })),
  createGroup: (name, members) => call('/api/lb/groups', { method: 'POST', body: { name, members } }),
  getGroup: (id) => call(`/api/lb/groups/${id}`),
  updateGroup: (id, change) => call(`/api/lb/groups/${id}/update`, { method: 'POST', body: change }),
  deleteGroup: (id) => call(`/api/lb/groups/${id}/delete`, { method: 'POST', body: {} }),
  refresh: (id) => call(`/api/lb/groups/${id}/refresh`, { method: 'POST', body: {} }),
  importExport: (id, payload) => call(`/api/lb/groups/${id}/import`, { method: 'POST', body: payload }),
  collect: (id, payload) => call(`/api/lb/groups/${id}/collect`, { method: 'POST', body: payload }),
};

// ------------------------------------------------------------------ mémoire locale

const GROUPS_KEY = 'cineclub.groups';

function read(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; }
  catch (e) { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* stockage plein ou désactivé */ }
}

/** Les groupes ouverts sur cet appareil : [{ id, name, members: [noms], openedAt }]. */
export const local = {
  groups: () => read(GROUPS_KEY, []).filter((g) => g && /^[a-z0-9]{12}$/.test(g.id)),
  remember(group) {
    const list = local.groups().filter((g) => g.id !== group.id);
    list.unshift({
      id: group.id,
      name: group.name,
      members: group.members.map((m) => (m.alias || m.displayName || m.username).trim()),
      openedAt: Date.now(),
    });
    write(GROUPS_KEY, list.slice(0, 50));
    write(`cineclub.group.${group.id}`, group);
  },
  forget(id) {
    write(GROUPS_KEY, local.groups().filter((g) => g.id !== id));
    try { localStorage.removeItem(`cineclub.group.${id}`); } catch (e) { /* rien */ }
  },
  /** La dernière version reçue d'un groupe : affichée hors ligne. */
  cached: (id) => read(`cineclub.group.${id}`, null),
};
