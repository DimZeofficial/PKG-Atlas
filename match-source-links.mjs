// Fill missing source links and repair mismatched ones in data/games.json using
// the cached DLPSGAME and SuperPSX post indexes.
//
// Sources publish the same game under different edition titles and URL slugs:
//   "Yakuza Kiwami 3 & Dark Ties"                  (catalog)
//   "Yakuza Kiwami 3 and Dark Ties Deluxe Edition" (SuperPSX / DLPSGAME post)
//   "Ghost of Tsushima"                            (catalog)
//   "Ghost of Tsushima Directors Cut"              (SuperPSX post, slug 2020got)
//   "Cities Skylines - PlayStation 4 Edition" vs "Cities Skylines"
//
// Matching lives in source-match.mjs. Posts are processed in cache order
// (newest first) in two passes: exact titles first, then edition-insensitive
// base titles. A post links onto every catalog entry sharing its base title
// that is still missing that source link; a new entry is only created when no
// catalog title matches at all.
//
// Usage:
//   node match-source-links.mjs                 # dry run, report only
//   node match-source-links.mjs --apply         # write links + repairs
//   node match-source-links.mjs --apply --add   # also add truly unmatched posts
//   node match-source-links.mjs --source=superpsx

import { readFileSync, writeFileSync } from 'node:fs';
import {
  baseTitle, compactKey, postTitle, stripTags, cusaIds, decodeStable,
  titleTokens, buildMatchIndex, matchExact, matchBase
} from './source-match.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const addNew = args.includes('--add');
const sourceArg = args.find(a => a.startsWith('--source='));
const sources = sourceArg ? sourceArg.split('=')[1].split(',').map(s => s.trim()) : ['dlpsgame', 'superpsx', 'pkgps4'];

const DB_FILE = 'data/games.json';
const CACHE_DIR = '.cache-harvest';
const SOURCE = {
  pkgps4: { label: 'PKGPS4', file: 'pkgps4-slugs.json' },
  dlpsgame: { label: 'DLPSGAME', file: 'dlpsgame.json' },
  superpsx: { label: 'SuperPSX', file: 'superpsx.json' }
};
const PLACEHOLDER_COVER = 'https://images.placeholders.dev/?width=300&height=400&text=PS4+PKG&bgColor=%231a2332&textColor=%2394a3b8';

// ---------------------------------------------------------------- post parsers

function parseSuperpsx(row) {
  const content = row.content?.rendered || '';
  const flat = stripTags(content);
  const size = flat.match(/Size[\s:]*([\d.]+)\s?([GMK]B)/i);
  const paras = content.split(/<\/p>/i).map(p => stripTags(p)).filter(Boolean);
  const prose = paras.find(p => p.length > 80 && !/CUSA\d{5}/.test(p) && !/(?:Download|Password)/i.test(p));
  return {
    ids: cusaIds(row),
    size: size ? `${size[1]} ${size[2].toUpperCase()}` : '',
    description: prose ? prose.slice(0, 3000) : ''
  };
}

function parseDlpsgame(row) {
  const content = row.content?.rendered || '';
  const flat = stripTags(content);
  const decoded = decodeStable(content);
  const regions = {};
  for (const m of decoded.matchAll(/(CUSA\d{5})\s*(?:-|\u2013|\u2014)?\s*(USA|EUR|JPN|ASIA|KOR|CHN|HK|TWN|AUS|RUS)\b/gi)) regions[m[1]] = m[2].toUpperCase();
  const pick = re => (flat.match(re) || [])[1]?.trim() || '';
  const language = pick(/LANGUAGE\s+(.+?)\s+RELEASE/i);
  const release = pick(/RELEASE\s+(\d{4})/i);
  const genreRaw = pick(/GENRE\s+(.+?)\s+(?:Download|$)/i);
  const genres = genreRaw.split(/\s{2,}|,/).map(g => g.trim()).filter(g => g.length > 2 && g.length < 40).slice(0, 6);
  const prose = content.split(/<[^>]+>/).map(x => decodeStable(x).trim()).filter(Boolean);
  const marker = prose.findIndex(x => /Đang giải mã|Download Link|Link Download/i.test(x));
  const body = prose.slice(marker >= 0 ? marker + 1 : 0).filter(x => !/^(?:CUSA\d{5}|LINK|DOWNLOAD)/i.test(x) && x.length > 10 && !/(?:Đang giải mã)/i.test(x));
  return {
    ids: cusaIds(row),
    regions,
    language: language && /multi/i.test(language) ? 'Multi' : language,
    releaseYear: /^\d{4}$/.test(release) ? `${release}-01-01` : '',
    genres,
    description: body.join(' ').replace(/\s+/g, ' ').slice(0, 3000)
  };
}

function makeEntry(source, row, title, id) {
  const meta = source === 'dlpsgame' ? parseDlpsgame(row) : parseSuperpsx(row);
  const region = source === 'dlpsgame' ? (Object.values(meta.regions || {})[0] || 'USA') : 'Unknown';
  return {
    id,
    title,
    slug: row.slug,
    description: meta.description || '',
    developer: 'Unknown',
    publisher: 'Unknown',
    releaseDate: source === 'dlpsgame' ? meta.releaseYear || '' : '',
    genre: source === 'dlpsgame' ? meta.genres || [] : [],
    region,
    firmware: '',
    coverImage: PLACEHOLDER_COVER,
    size: { game: source === 'superpsx' ? meta.size || '' : '', update: '', dlc: '' },
    downloads: [{ type: 'Game', source: SOURCE[source].label, url: row.link }],
    password: '',
    languages: source === 'dlpsgame' ? (meta.language && meta.language !== 'Multi' ? [meta.language] : ['English']) : ['English'],
    links: { [source]: row.link }
  };
}

// ---------------------------------------------------------------- main

const db = JSON.parse(readFileSync(DB_FILE, 'utf8'));
const games = db.games;
const index = buildMatchIndex(games);
const allIds = new Set();
for (const g of games) {
  if (g.id) allIds.add(g.id);
  if (g.legacyId) allIds.add(g.legacyId);
}
let nextPpsa = Math.max(0, ...[...allIds].filter(id => /^PPSA\d{5}$/.test(id)).map(id => Number(id.slice(4)))) + 1;
const newPpsa = () => `PPSA${String(nextPpsa++).padStart(5, '0')}`;

let totalFilled = 0, totalRepaired = 0, totalNew = 0;
const added = [];

for (const source of sources) {
  let rows;
  if (source === 'pkgps4') {
    // pkgps4 only exposes a slug list; slug words carry the same title tokens.
    rows = JSON.parse(readFileSync(`${CACHE_DIR}/${SOURCE[source].file}`, 'utf8')).map(slug => ({
      link: `https://www.pkgps4.click/${slug}/`,
      slug,
      title: { rendered: slug.replace(/-/g, ' ') }
    }));
  } else {
    rows = JSON.parse(readFileSync(`${CACHE_DIR}/${SOURCE[source].file}`, 'utf8'));
  }
  const rowByUrl = new Map(rows.map(r => [r.link, r]));
  const rowsByBase = new Map();
  for (const r of rows) {
    const b = baseTitle(postTitle(r.title?.rendered || ''));
    if (!b) continue;
    if (!rowsByBase.has(b)) rowsByBase.set(b, []);
    rowsByBase.get(b).push(r);
  }

  // 1. Repair links whose post title clearly belongs to another game while a
  //    post matching the entry's base title exists.
  let repaired = 0;
  if (source !== 'pkgps4' && !args.includes('--no-repair')) {
    for (const g of games) {
      const url = g.links?.[source];
      if (!url) continue;
      const current = rowByUrl.get(url);
      if (!current) continue;
      const currentTitle = postTitle(current.title?.rendered || '');
      const same = baseTitle(g.title) === baseTitle(currentTitle) ||
        compactKey(baseTitle(g.title)) === compactKey(baseTitle(currentTitle));
      if (same) continue;
      const candidates = rowsByBase.get(baseTitle(g.title)) || [];
      if (!candidates.length) continue;
      const exact = candidates.find(r => titleTokens(postTitle(r.title?.rendered || '')).join(' ') === titleTokens(g.title).join(' '));
      g.links[source] = (exact || candidates[0]).link;
      repaired++;
    }
  }
  totalRepaired += repaired;
  console.log(`${source}: repaired ${repaired} mismatched links`);

  // 2. Fill missing links. Exact titles first, then edition-insensitive base
  //    titles. Cache order is newest first so the current post wins.
  const titleOf = row => postTitle(row.title?.rendered || '');
  let filled = 0;
  const linkTargets = (row, entries) => {
    for (const g of entries) {
      if (!g.links) g.links = {};
      if (g.links[source]) continue;
      g.links[source] = row.link;
      filled++;
    }
  };

  for (const row of rows) linkTargets(row, matchExact(index, titleOf(row)));
  for (const row of rows) linkTargets(row, matchBase(index, { title: titleOf(row), ids: cusaIds(row) }));

  // 3. Report unmatched rows: alternate posts for a title that already has a
  //    link, or games with no catalog entry at all.
  const unmatchedRows = [];
  for (const row of rows) {
    const title = titleOf(row);
    const current = games.find(g => g.links?.[source] === row.link);
    if (current) continue;
    const base = baseTitle(title);
    const exists = (index.byBase.get(base) || []).length ||
      (index.byCompact.get(compactKey(base)) || []).length ||
      (matchBase(index, { title, ids: cusaIds(row) }).length > 0);
    if (!exists) unmatchedRows.push({ row, title });
  }

  console.log(`${source}: filled ${filled} missing links, ${unmatchedRows.length} posts with no catalog title`);

  if (addNew && source !== 'pkgps4') {
    for (const { row, title } of unmatchedRows) {
      const meta = source === 'dlpsgame' ? parseDlpsgame(row) : parseSuperpsx(row);
      let id = meta.ids.find(cid => !allIds.has(cid));
      if (!id) {
        if (meta.ids.length) {
          const owner = games.find(g => g.id === meta.ids[0] || g.legacyId === meta.ids[0]);
          if (owner && !owner.links?.[source]) {
            if (!owner.links) owner.links = {};
            owner.links[source] = row.link;
            filled++;
            continue;
          }
        }
        id = newPpsa();
      }
      if (allIds.has(id)) continue;
      allIds.add(id);
      added.push(makeEntry(source, row, title, id));
      totalNew++;
      console.log(`  + [${source}] ${id} ${title}`);
    }
  }
  totalFilled += filled;
}

console.log(`Total: ${totalFilled} links filled, ${totalRepaired} repaired, ${totalNew} new entries`);
if (!apply) { console.log('dry run: not writing'); process.exit(0); }
writeFileSync(DB_FILE, JSON.stringify({ games: [...games, ...added] }, null, 2) + '\n', 'utf8');
console.log(`Wrote ${DB_FILE}: ${games.length + added.length} entries`);
