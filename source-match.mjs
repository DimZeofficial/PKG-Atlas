// Shared title/slug matching helpers for linking catalog entries to source
// pages (pkgps4.click, dlpsgame.com, superpsx.com).
//
// Sources publish the same game under different edition titles:
//   "Yakuza Kiwami 3 & Dark Ties"                  (catalog)
//   "Yakuza Kiwami 3 and Dark Ties Deluxe Edition" (SuperPSX / DLPSGAME post)
//   "Ghost of Tsushima" / "Ghost of Tsushima Directors Cut"
// Matching is title-based after decoding entities, folding accents, mapping
// roman numerals and ampersands, dropping leading articles and stripping
// trailing edition phrases ("Deluxe Edition", "Directors Cut", "Bundle", ...).
// A compact (space-free) key catches "Video Game" vs "Videogame" spellings.

const ROMAN = {
  ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9',
  xi: '11', xii: '12', xiii: '13'
};

export const decodeHtml = s => String(s ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/&mdash;|&ndash;/g, '-').replace(/&hellip;/g, '...')
  .replace(/&rsquo;|&lsquo;/g, "'").replace(/&rdquo;|&ldquo;/g, '"');

export const decodeStable = s => {
  let prev = String(s ?? '');
  for (let i = 0; i < 3; i++) {
    const next = decodeHtml(prev);
    if (next === prev) break;
    prev = next;
  }
  return prev;
};

export const stripTags = html => decodeStable(String(html ?? '')
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

export const postTitle = raw => decodeStable(String(raw || '').replace(/<[^>]+>/g, '')).replace(/\s+PS4\s*$/i, '').trim();

const fold = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export function titleTokens(raw) {
  return fold(decodeStable(raw || ''))
    .replace(/\s+PS4\s*$/i, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' plus ')
    .replace(/['\u2019`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim().split(/\s+/).filter(Boolean)
    .filter(w => w !== 'the')
    .map(w => ROMAN[w] || w);
}

// Descriptor words that can sit before a trailing "edition"/"cut". Multiword
// forms ("deluxe edition", "digital deluxe edition", "game of the year
// edition", "playstation 4 edition", "directors cut") collapse onto the base
// game name; ordinary words like "video game" stay intact.
const EDITION_DESC = new Set([
  'deluxe', 'gold', 'golden', 'ultimate', 'complete', 'special', 'definitive',
  'collector', 'collectors', 'premium', 'enhanced', 'standard', 'anniversary',
  'legendary', 'royal', 'limited', 'launch', 'day', 'one', 'goty', 'game',
  'year', 'of', 'director', 'directors', 'digital', 'premier', 'awesome',
  'max', 'the', 'extended', 'bonus', 'hd', '4k', 'playstation', 'ps4',
  'ancestral'
]);

// Source titles sometimes carry a trailing region code that the catalog keeps
// in the title ("One Punch Man ... AS"). Strip it for matching only.
const REGION_SUFFIX = /\s+(?:AS|EU|US|JP|KR|HK|AU|RUS|CHN|JPN|EUR|USA)\s*$/;

// Known source-title variants that differ beyond edition wording. Keys and
// values are baseTitle() output. Kept deliberately small and explicit so a
// generic substring rule never links two different games.
const BASE_ALIASES = new Map([
  ['r type final 3 evolved', 'r type final 3'],
  ['13 remake', '13'],
  ['persistence vr', 'persistence'],
  ['assassins creed 4 black flag freedom cry', 'assassins creed freedom cry'],
  ['end of eternity 4k hd edtion', 'resonance of fate'],
  ['end of eternity', 'resonance of fate'],
  ['attack on titan 2 final battle', 'attack on titan 2'],
  ['god of war 2018', 'god of war'],
  ['world war z aftermath', 'world war z']
]);

export function baseTitle(raw) {
  let t = titleTokens(String(raw ?? '').replace(REGION_SUFFIX, ''));
  let guard = 0;
  while (guard++ < 6 && t.length > 1) {
    const last = t[t.length - 1];
    if (last === 'edition' || last === 'cut') {
      t = t.slice(0, -1);
      let removed = 0;
      while (t.length > 1 && removed < 4 && EDITION_DESC.has(t[t.length - 1])) {
        t = t.slice(0, -1);
        removed++;
      }
      continue;
    }
    if (last === '4' && t[t.length - 2] === 'playstation') {
      t = t.slice(0, -2);
      continue;
    }
    if (last === 'bundle' || last === 'deluxe' || last === 'gold' || last === 'golden' ||
        last === 'ultimate' || last === 'definitive' || last === 'complete' ||
        last === 'goty' || last === 'premier' || last === 'legendary' ||
        last === 'collector' || last === 'collectors' || last === 'enhanced') {
      t = t.slice(0, -1);
      let removed = 0;
      while (t.length > 1 && removed < 3 && EDITION_DESC.has(t[t.length - 1])) {
        t = t.slice(0, -1);
        removed++;
      }
      continue;
    }
    break;
  }
  const base = t.join(' ');
  return BASE_ALIASES.get(base) || base;
}

export function splitYearBase(base) {
  const tokens = String(base || '').split(' ').filter(Boolean);
  if (tokens.length > 1 && /^(?:19|20)\d{2}$/.test(tokens[tokens.length - 1])) {
    return { core: tokens.slice(0, -1).join(' '), year: tokens[tokens.length - 1] };
  }
  return { core: base, year: null };
}

export const compactKey = s => String(s || '').replace(/\s+/g, '');

// Source slugs carry packaging suffixes and free/edition markers.
export function slugBaseTitle(slug) {
  let s = String(slug || '').toLowerCase();
  for (let i = 0; i < 6; i++) {
    // Strip packaging suffixes such as -ps4-pkg, -ps4-fpkg, -free, -2.
    const next = s.replace(/-(?:ps4-)?(?:fpkg|pkg|iso|download-free|free|full|unlocked|ps4)(?:-\d+)?$/i, '');
    if (next === s) break;
    s = next;
  }
  return baseTitle(s.replace(/[-_]+/g, ' '));
}

export const cusaIds = row => [...new Set((String(row?.content?.rendered || '').match(/CUSA\d{5}/g) || []))];

export function addGameToIndex(index, g) {
  const add = (map, key) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    const list = map.get(key);
    if (!list.includes(g)) list.push(g);
  };
  add(index.byExact, titleTokens(g.title).join(' '), g);
  const base = baseTitle(g.title);
  add(index.byBase, base, g);
  add(index.byCompact, compactKey(base), g);
  const { core } = splitYearBase(base);
  add(index.byCore, core, g);
  add(index.byCoreCompact, compactKey(core), g);
  const slugKey = slugBaseTitle(g.slug);
  add(index.bySlug, slugKey, g);
  add(index.bySlug, compactKey(slugKey), g);
  if (g.id) add(index.byId, g.id, g);
  if (g.legacyId) add(index.byId, g.legacyId, g);
}

export function buildMatchIndex(games) {
  const index = {
    byExact: new Map(), byBase: new Map(), byCompact: new Map(),
    byCore: new Map(), byCoreCompact: new Map(), bySlug: new Map(), byId: new Map()
  };
  for (const g of games) addGameToIndex(index, g);
  return index;
}

function tokenOverlap(a, b) {
  const A = new Set(titleTokens(a));
  const B = new Set(titleTokens(b));
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / Math.min(A.size, B.size);
}

// Entries whose titles match exactly after entity/accent/roman/ampersand
// folding (edition words still significant).
export function matchExact(index, title) {
  const key = titleTokens(title).join(' ');
  return key ? [...(index.byExact.get(key) || [])] : [];
}

// Entries whose base titles match after edition tails are removed, plus
// compatible CUSA id matches. Parenthetical release years stay significant:
// a source title with "(2016)" prefers a catalog entry with no year or the same
// year over an older/newer entry distinguished by a different year. Returns
// all matching entries; callers decide whether an entry still needs the link.
export function matchBase(index, { title, ids = [] }) {
  const found = [];
  const push = g => { if (g && !found.includes(g)) found.push(g); };
  const base = baseTitle(title);
  const { core, year } = splitYearBase(base);

  const takeTitleMatches = () => {
    // Same full base (includes matching year, or both yearless).
    for (const g of index.byBase.get(base) || []) push(g);
    if (!found.length) for (const g of index.byCompact.get(compactKey(base)) || []) push(g);
    if (found.length) return;
    // Year fallback: source carries "(YYYY)" and catalog stores the game
    // without a year (promotional source titles often include the year).
    if (!year) return;
    for (const g of index.byCore.get(core) || []) {
      const { year: gy } = splitYearBase(baseTitle(g.title));
      if (gy === null || gy === year) push(g);
    }
    if (!found.length) for (const g of index.byCoreCompact.get(compactKey(core)) || []) {
      const { year: gy } = splitYearBase(baseTitle(g.title));
      if (gy === null || gy === year) push(g);
    }
  };
  if (base) takeTitleMatches();

  if (ids.length) for (const id of ids) for (const g of index.byId.get(id) || []) {
    if (!title || tokenOverlap(g.title, title) > 0.5) push(g);
  }
  return found;
}

// Convenience wrapper: best targets for a source row among entries missing
// that source link. Exact matches win; otherwise base matches are returned.
export function findMatch(index, { title, ids = [], source }) {
  const missing = g => !g.links?.[source];
  const exact = matchExact(index, title).filter(missing);
  if (exact.length) return { targets: exact, candidates: exact, via: 'exact' };
  const base = matchBase(index, { title, ids }).filter(missing);
  if (base.length) return { targets: base, candidates: base, via: 'base' };
  return { targets: [], candidates: [], via: null };
}
