// Fill real game sizes in data/games.json from PKGPS4 and SuperPSX.
//
//   node fetch-sizes.mjs                    scrape entries that still have no real size
//   node fetch-sizes.mjs --limit=50         smoke test
//   node fetch-sizes.mjs --force            re-scrape every entry
//   node fetch-sizes.mjs --workers=8        concurrency (default 6, be polite)
//   node fetch-sizes.mjs --source=superpsx  one source only
//   node fetch-sizes.mjs --dry-run          scrape and report, do not write games.json
//
// Sources, in priority order:
//   1. PKGPS4 region blocks: "Yakuza Kiwami 3 & Dark Ties v1 (PKG - 40.17 GB): ..."
//      or "... Update 1.13 ... (PKG - 17.47 GB): ...". One page can hold several
//      region and edition variants; the entry's own CUSA id wins, then USA > EUR >
//      JPN, then the first numbered variant for that id.
//   2. SuperPSX size stat: "<dt>Size</dt><dd>36GB</dd>". Usually rounded to the
//      GB, so it only fills gaps PKGPS4 leaves.
// Entries neither source measures keep the literal "Unknown", which the UI shows
// as "Size unknown".
import fs from 'node:fs';

const DB_FILE = 'data/games.json';
const CACHE_DIR = '.cache-sizes';
const CACHE_FILE = `${CACHE_DIR}/size-cache.json`;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
const UNKNOWN = 'Unknown';

const args = Object.fromEntries(process.argv.slice(2).map(arg => {
  const [key, value] = arg.replace(/^--/, '').split('=');
  return [key, value ?? true];
}));
const WORKERS = Number(args.workers || 6);
const DELAY_MS = Number(args.delay ?? 120);
const SOURCES = args.source ? [String(args.source)] : ['pkgps4', 'superpsx'];

fs.mkdirSync(CACHE_DIR, { recursive: true });
const cache = fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) : {};

/* ---------- size strings ---------- */

function fmtSize(num, unit) {
  let value = parseFloat(String(num).replace(',', '.'));
  let suffix = String(unit).toUpperCase();
  if (suffix === 'KB') { value /= 1024; suffix = 'MB'; }
  if (suffix === 'MB' && value >= 1024) { value /= 1024; suffix = 'GB'; }
  return `${Number(value.toFixed(2))} ${suffix}`;
}

function isReal(value) {
  return Boolean(value) && value !== UNKNOWN && value !== '15 GB' && !/^0 MB$/.test(value);
}

/* ---------- PKGPS4 ---------- */

// Groups: 1 = optional tilde, 2 = number, 3 = unit. The label between "(" and
// "PKG" varies ("(初情スプリンクル - PKG - 903.09 MB)"), so it is skipped rather
// than required to be empty. A tilde means the source hedged: keep it only when
// the number still carries decimal precision ("~741.02 MB"), drop round hedges
// ("~1 GB", "~300MB") because those are approximations, not measurements.
const PKG_SIZE = /\(\s*[^()]{0,40}?PKG\s*[-\u2013\u2014]\s*(~?)\s*(\d+(?:[.,]\d+)?)\s*(TB|GB|MB|KB)\s*\)/i;
const BLOCK_HEAD = /\b(CUSA\d{5})\s*[-\u2013\u2014]\s*([A-Z]{3})/g;

function htmlToText(rawHtml) {
  return String(rawHtml)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(?:p|div|li|h\d|tr)\s*>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*/g, '\n')
    .replace(/\n+/g, '\n')
    .trim();
}

function classifySize(label) {
  const text = String(label || '').toLowerCase();
  if (/\bdlc\b|\badd-?on\b/.test(text)) return 'dlc';
  if (/\bupdate\b|\bpatch\b/.test(text)) return 'update';
  return 'game';
}

// Every "<label> (PKG - size): hosts" in one block. Only the trailing window
// before a marker is inspected: a "DLC Contents" line in the description sits
// hundreds of characters above the real game entry, and searching the whole
// preceding text classifies the game as DLC (CUSA33369 lost 10.11 GB that way).
const LABEL_WINDOW = 100;

function blockSizes(block) {
  const sizes = {};
  for (const match of block.matchAll(new RegExp(PKG_SIZE.source, 'gi'))) {
    const [, tilde, num, unit] = match;
    if (tilde && !num.includes('.')) continue;
    const before = block.slice(Math.max(0, match.index - LABEL_WINDOW), match.index);
    const cut = Math.max(before.lastIndexOf('): '), before.lastIndexOf(' Update'), before.lastIndexOf(' DLC'));
    const label = (cut > 0 ? before.slice(cut + 1) : before)
      .replace(/^.*CUSA\d{5}[^A-Za-z]*[A-Z]{3}:?\s*/, '')
      .trim();
    const kind = classifySize(label);
    if (!sizes[kind]) sizes[kind] = { size: fmtSize(num, unit), label: label.slice(0, 120) };
  }
  return Object.keys(sizes).length ? sizes : null;
}

function parsePkgps4(rawHtml) {
  const text = htmlToText(rawHtml);
  const heads = [...text.matchAll(BLOCK_HEAD)].map(match => ({ id: match[1], region: match[2], index: match.index }));
  if (!heads.length) {
    const sizes = blockSizes(text);
    return sizes ? [{ id: null, region: null, variant: 1, sizes }] : [];
  }
  const seen = new Map();
  return heads.flatMap((head, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : text.length;
    const key = `${head.id}:${head.region}`;
    const variant = (seen.get(key) || 0) + 1;
    seen.set(key, variant);
    const sizes = blockSizes(text.slice(head.index, end));
    return sizes ? [{ id: head.id, region: head.region, variant, sizes }] : [];
  });
}

function choosePkgSection(sections, entryId) {
  const regionRank = { USA: 0, EUR: 1, JPN: 2 };
  const ordered = [...sections].sort((a, b) =>
    (a.id === entryId ? 0 : 1) - (b.id === entryId ? 0 : 1) ||
    (regionRank[a.region] ?? 3) - (regionRank[b.region] ?? 3) ||
    a.variant - b.variant);
  const base = ordered.find(section => section.sizes.game) || ordered[0];
  if (!base) return null;
  const sizes = { ...base.sizes };
  for (const section of ordered) {
    for (const kind of ['update', 'dlc']) if (!sizes[kind] && section.sizes[kind]) sizes[kind] = section.sizes[kind];
  }
  return { id: base.id, region: base.region, variant: base.variant, sizes };
}

/* ---------- SuperPSX ---------- */

function decodeEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&ndash;|&#8211;/g, '-').replace(/&nbsp;/g, ' ');
}

function parseSuperpsx(rawHtml) {
  const html = String(rawHtml);
  const fields = {};
  for (const match of html.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]*)<\/dd>/g)) {
    const key = match[1].trim().toLowerCase();
    if (!(key in fields)) fields[key] = decodeEntities(match[2]).trim();
  }
  const stat = /spsx-stat-k">Size<\/div><div class="spsx-stat-v">([^<]*)</i.exec(html);
  const raw = (fields.size || (stat ? stat[1] : '')).trim();
  // Only a bare measurement counts: "36GB" or "1.5 GB". Notes like
  // "900 GB - 3 Games" or "30GB All Games with Update" describe a bundle
  // total, not the size of one package, so they stay out.
  const size = /^(\d+(?:[.,]\d+)?)\s*(TB|GB|MB|KB)?$/i.exec(raw);
  return {
    size: size ? fmtSize(size[1], size[2] || 'GB') : null,
    update: fields.update || null,
    name: fields['game name'] || null
  };
}

/* ---------- fetching ---------- */

async function fetchPage(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal: AbortSignal.timeout(25000)
  });
  if (!res.ok) throw new Error(`http-${res.status}`);
  return res.text();
}

async function cachedHtml(record, source, url) {
  if (record[source]?.html) return record[source].html;
  try {
    const html = await fetchPage(url);
    record[source] = { fetchedAt: new Date().toISOString(), html };
    return html;
  } catch (error) {
    record[source] = { fetchedAt: new Date().toISOString(), error: String(error.message || error) };
    return null;
  }
}

async function resolveSizes(entry, record) {
  const out = {};
  if (SOURCES.includes('pkgps4') && entry.links?.pkgps4) {
    const html = await cachedHtml(record, 'pkgps4', entry.links.pkgps4);
    if (html) out.pkgps4 = choosePkgSection(parsePkgps4(html), entry.id);
  }
  if (SOURCES.includes('superpsx') && entry.links?.superpsx) {
    const html = await cachedHtml(record, 'superpsx', entry.links.superpsx);
    if (html) out.superpsx = parseSuperpsx(html);
  }
  return out;
}

// PKGPS4 carries exact PKG sizes; SuperPSX reports a rounded one. Prefer the
// exact measurement and keep an existing real size when neither source has one.
function mergeSize(current, resolved) {
  const pkg = resolved.pkgps4?.sizes || {};
  const exact = pkg.game?.size && !/^0 MB$/.test(pkg.game.size) ? pkg.game.size : null;
  const rounded = resolved.superpsx?.size || null;
  const game = exact || (!isReal(current?.game) && rounded) || (isReal(current?.game) ? current.game : UNKNOWN);
  const update = pkg.update?.size || (isReal(current?.update) ? current.update : '');
  const dlc = pkg.dlc?.size || (isReal(current?.dlc) ? current.dlc : '');
  return { game, update, dlc, exact: Boolean(exact) };
}

/* ---------- main ---------- */

async function pool(items, limit, run) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: limit }, worker));
}

async function main() {
  const doc = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  const targets = doc.games.filter(game => args.force || !isReal(game.size?.game));
  const list = args.limit ? targets.slice(0, Number(args.limit)) : targets;
  console.log(`${doc.games.length} entries, ${list.length} to scrape, sources=${SOURCES.join('+')}, workers=${WORKERS}`);

  let done = 0;
  const tally = { exact: 0, rounded: 0, unknown: 0 };
  await pool(list, WORKERS, async game => {
    const record = cache[game.id] || (cache[game.id] = { title: game.title });
    const resolved = await resolveSizes(game, record);
    const merged = mergeSize(game.size, resolved);
    tally[merged.exact ? 'exact' : merged.game === UNKNOWN ? 'unknown' : 'rounded']++;
    game.size = { game: merged.game, update: merged.update, dlc: merged.dlc };
    if (++done % 25 === 0) {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
      console.log(`  ${done}/${list.length}`);
    }
    await new Promise(resolve => setTimeout(resolve, DELAY_MS));
  });
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
  if (!args['dry-run']) fs.writeFileSync(DB_FILE, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`exact=${tally.exact} rounded=${tally.rounded} unknown=${tally.unknown}`);
  const known = doc.games.filter(game => isReal(game.size?.game)).length;
  console.log(`${known}/${doc.games.length} entries with a real size`);
}

await main();
