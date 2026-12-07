/* Ciné-club — lecture de l'export Letterboxd.
 *
 * Letterboxd → Settings → Data → « Export your data » donne une archive ZIP :
 * ratings.csv (Date, Name, Year, Letterboxd URI, Rating), watchlist.csv
 * (Date, Name, Year, Letterboxd URI), profile.csv (… Username …, Favorite
 * Films). On accepte l'archive entière, ou l'un de ces fichiers CSV.
 *
 * Tout se lit dans le navigateur, sans bibliothèque : le ZIP par son
 * répertoire central, la décompression par DecompressionStream.
 */

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f !== ''));
}

/** Les lignes d'un CSV en objets, par nom de colonne. */
export function records(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  if (rows.length === 0) return { header: [], items: [] };
  const header = rows[0].map((h) => h.trim());
  return { header, items: rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? '']))) };
}

function toRow(item) {
  const year = Number(item.Year);
  const date = Date.parse(item.Date);
  const rating = item.Rating === undefined || item.Rating === '' ? null : Number(item.Rating);
  return {
    name: item.Name,
    year: Number.isInteger(year) && year > 0 ? year : null,
    uri: item['Letterboxd URI'] || null,
    rating: rating !== null && Number.isFinite(rating) ? rating : null,
    date: Number.isFinite(date) ? date : 0,
  };
}

/**
 * Quel fichier de l'export : d'après ses colonnes et son nom. watched.csv a
 * les mêmes colonnes que watchlist.csv, et diary.csv / reviews.csv ont aussi
 * une note (par visionnage) : ils sont écartés.
 */
export function readCsvFile(text, filename = '') {
  if (/(watched|diary|reviews|comments|likes)/i.test(filename)) return { kind: 'unknown' };
  const { header, items } = records(text);
  const has = (h) => header.includes(h);
  if (has('Watched Date') || has('Review')) return { kind: 'unknown' };
  if (has('Rating') && has('Name')) return { kind: 'ratings', rows: items.map(toRow).filter((r) => r.name && r.rating !== null) };
  if (has('Favorite Films') || has('Username')) {
    const p = items[0] || {};
    const favs = (p['Favorite Films'] || '').split(/[,\s]+/).filter((u) => /boxd\.it\//.test(u));
    return { kind: 'profile', username: (p.Username || '').toLowerCase() || null, favorites: favs };
  }
  if (has('Name') && has('Letterboxd URI') && !has('Watched Date')) return { kind: 'watchlist', rows: items.map(toRow).filter((r) => r.name) };
  return { kind: 'unknown' };
}

// ------------------------------------------------------------------ ZIP

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Les fichiers d'une archive ZIP dont le nom satisfait `want` : nom → texte. */
export async function unzip(buffer, want) {
  const view = new DataView(buffer);
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('archive ZIP illisible');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = {};
  const decoder = new TextDecoder('utf-8');
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(buffer, p + 46, nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!want(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = new Uint8Array(buffer, start, size);
    if (method === 0) out[name] = decoder.decode(data);
    else if (method === 8) out[name] = decoder.decode(await inflate(data));
  }
  return out;
}

/**
 * Un ou plusieurs fichiers choisis → ce qu'il faut envoyer au serveur.
 * { ratings, watchlist, favorites, username } ; chaque partie absente vaut null.
 */
export async function readExport(files) {
  const result = { ratings: null, watchlist: null, favorites: null, username: null };
  const take = (text, name) => {
    const f = readCsvFile(text, name);
    if (f.kind === 'ratings') result.ratings = f.rows;
    else if (f.kind === 'watchlist') result.watchlist = f.rows;
    else if (f.kind === 'profile') { result.favorites = f.favorites; result.username = f.username; }
  };
  for (const file of files) {
    if (/\.zip$/i.test(file.name) || file.type === 'application/zip') {
      // Seulement les fichiers de premier niveau : les dossiers likes/, lists/… ont d'autres ratings.
      const texts = await unzip(await file.arrayBuffer(), (name) => /^(ratings|watchlist|profile)\.csv$/.test(name));
      for (const [name, text] of Object.entries(texts)) take(text, name);
    } else {
      take(await file.text(), file.name);
    }
  }
  return result;
}
