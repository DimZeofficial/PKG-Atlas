#!/usr/bin/env node
/**
 * Serial resolver — replaces synthetic PPSA placeholders with the real title ID.
 *
 * The catalog seeded entries from plain title lists with no published code, and
 * generate-games.js handed each one a sequential PPSA number as a stand-in.
 * Those numbers are not real title IDs, so the site was presenting invented
 * serials as if they were authoritative.
 *
 * Where the real code is published, this script promotes it to `id` and moves
 * the placeholder to `legacyId`, which keeps saved lists and old links
 * resolving through the migration in app.js.
 *
 * Two fetch paths, because the sources behave differently:
 *
 *   dlpsgame   HTML pages answer curl with a Cloudflare challenge (79% of a
 *              full sweep came back as "Just a moment..."). The WordPress REST
 *              endpoint is not walled and returns the same post content, so
 *              each entry's stored dlpsgame URL is resolved by slug through
 *              /wp-json/wp/v2/posts. This is where most resolutions come from.
 *   pkgps4 /
 *   superpsx   HTML is readable but mostly publishes no title ID at all —
 *              description and download links only. Kept as a fallback and
 *              used to confirm entries dlpsgame does not carry.
 *
 * A source page can list several codes for one game, one per region, written
 * as "CUSA12031 – USA". The catalog entry's own region selects between them,
 * defaulting to USA, which is the region the large majority of entries use.
 *
 * Usage:
 *   node scripts/resolve-serials.mjs --dry-run             # report only
 *   node scripts/resolve-serials.mjs --dry-run --limit 40  # sample a slice
 *   node scripts/resolve-serials.mjs --write               # apply to games.json
 *
 * Options:
 *   --limit N        cap how many entries are processed
 *   --concurrency N  parallel requests, default 8
 *   --write          write results back to data/games.json
 *   --no-cache       ignore the on-disk page cache and refetch
 *   --only N         process only the first N (alias of --limit)
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GAMES_FILE = join(ROOT, 'data', 'games.json');
const CACHE_DIR = join(ROOT, 'data', '.serial-cache');
const REPORT_FILE = join(ROOT, 'data', 'serial-resolution.json');

const CODE_RE = /\b((?:CUSA|PPSA)\d{5})\b/gi;
/** "CUSA12031 &#8211; USA" — code followed by its region label. */
const CODED_REGION_RE = /\b((?:CUSA|PPSA)\d{5})\s*(?:&#\d+;|&ndash;|&mdash;|[–—-])\s*(USA|US|EUR|EU|JPN|JP|JAPAN|ASIA|ASI)\b/gi;

const REGION_ALIAS = {
  USA: 'USA', US: 'USA',
  EUR: 'EUR', EU: 'EUR',
  JPN: 'JPN', JP: 'JPN', JAPAN: 'JPN',
  ASIA: 'ASIA', ASI: 'ASIA'
};

const NOISE = new Set([
  'ps4', 'ps5', 'pkg', 'fpkg', 'nsp', 'xci', 'download', 'the', 'of', 'a', 'an',
  'and', 'game', 'full', 'free', 'version', 'jailbreak', 'jb', 'region', 'new'
]);

const BROWSER_HEADERS = [
  'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept: application/json, text/html, */*',
  'Accept-Language: en-US,en;q=0.9'
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

function curl(url, timeoutMs = 25000) {
  return new Promise(resolve => {
    const argv = ['-sS', '--compressed', '-L', '-m', String(Math.round(timeoutMs / 1000)), url];
    for (const h of BROWSER_HEADERS) argv.push('-H', h);
    const child = spawn('curl', argv, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.on('close', code => resolve({ ok: code === 0, text: out }));
    child.on('error', () => resolve({ ok: false, text: '' }));
  });
}

// ---------------------------------------------------------------- text helpers

function decodeEntities(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'")
    .replace(/&ndash;|&mdash;/g, '-');
}

/** Strip tags and collapse whitespace, keeping code/region adjacency intact. */
function toText(html) {
  return decodeEntities(String(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
}

const tokens = (title) => String(title || '')
  .toLowerCase()
  .replace(/&amp;/g, '&')
  .replace(/[^a-z0-9\s]/g, ' ')
  .split(/\s+/)
  .filter(t => t.length > 1 && !NOISE.has(t));

/**
 * True when a page is about the same game as the catalog entry.
 * Source titles carry edition and region wording the catalog omits, so the
 * test is token containment rather than equality.
 */
function titleMatches(catalogTitle, pageTitle) {
  const a = tokens(catalogTitle);
  const b = tokens(pageTitle);
  if (!a.length || !b.length) return false;
  const setB = new Set(b);
  const hit = a.filter(t => setB.has(t)).length;
  const coverage = hit / a.length;
  return coverage >= 0.8 || (hit >= 2 && coverage >= 0.6);
}

/**
 * Slug fallback for titles whose roman numerals or punctuation defeat token
 * matching — "KINGDOM HEARTS III" against a "kingdom-hearts-3" slug. The slug
 * comes from the catalog's own matched link, so it is already a strong signal.
 */
function slugMatches(catalogTitle, slug) {
  const t = tokens(catalogTitle);
  if (!t.length) return false;
  const s = String(slug).toLowerCase();
  const hit = t.filter(x => s.includes(x)).length;
  return hit / t.length >= 0.6;
}

function pageTitleOf(html) {
  const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return t ? decodeEntities(t[1]).replace(/\s+/g, ' ').trim() : '';
}

// ---------------------------------------------------------------- cache

function cacheKey(url) {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function readCache(url, enabled) {
  if (!enabled) return null;
  try {
    const f = join(CACHE_DIR, `${cacheKey(url)}.txt`);
    return existsSync(f) ? readFileSync(f, 'utf8') : null;
  } catch { return null; }
}

function writeCache(url, text) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(join(CACHE_DIR, `${cacheKey(url)}.txt`), text, 'utf8');
  } catch { /* cache is best-effort */ }
}

async function fetchText(url, useCache) {
  const cached = readCache(url, useCache);
  if (cached !== null) return cached;
  const r = await curl(url);
  if (r.ok && r.text.length > 40) {
    writeCache(url, r.text);
    return r.text;
  }
  return '';
}

// ---------------------------------------------------------------- code selection

/**
 * Collect every title ID a page publishes, with the region label written next
 * to it. A page listing several regions is normal: one code per release.
 */
function collectCodes(text) {
  const out = [];
  const seen = new Set();
  for (const m of text.matchAll(CODED_REGION_RE)) {
    const code = m[1].toUpperCase();
    const region = REGION_ALIAS[m[2].toUpperCase()] || null;
    if (seen.has(code)) continue;
    seen.add(code);
    out.push({ code, region });
  }
  for (const m of text.matchAll(CODE_RE)) {
    const code = m[1].toUpperCase();
    if (seen.has(code)) continue;
    seen.add(code);
    out.push({ code, region: null });
  }
  return out;
}

/**
 * Choose the code that matches this entry.
 * Only CUSA codes are eligible: a PPSA code on a source page is the same
 * placeholder family the site must not show, so it is reported, not promoted.
 */
function pickCode(codes, region) {
  const cusas = codes.filter(c => c.code.startsWith('CUSA'));
  if (!cusas.length) return null;
  if (cusas.length === 1) return cusas[0];

  const want = REGION_ALIAS[String(region || '').toUpperCase()];
  if (want) {
    const exact = cusas.filter(c => c.region === want);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return exact[0];
  }
  // No region signal: USA is the region the overwhelming majority of entries
  // use, and the first listed code is the primary release.
  const usa = cusas.find(c => c.region === 'USA') || cusas.find(c => !c.region);
  return usa || cusas[0];
}

// ---------------------------------------------------------------- per-source resolution

function dlpsSlug(url) {
  const m = /dlpsgame\.com\/([^\/?#]+)\/?/i.exec(url || '');
  return m ? m[1] : null;
}

/**
 * dlpsgame through the WordPress REST endpoint. Returns null when the post is
 * missing, walled, or about a different game.
 */
async function fromDlpsgame(game, opts) {
  const slug = dlpsSlug(game.links?.dlpsgame);
  if (!slug) return null;
  const url = `https://dlpsgame.com/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}&_fields=title,link,content`;
  const raw = await fetchText(url, opts.useCache);
  if (!raw) return null;

  let post;
  try {
    const parsed = JSON.parse(raw);
    post = Array.isArray(parsed) ? parsed[0] : null;
  } catch { return null; }
  if (!post) return null;

  const title = decodeEntities(post.title?.rendered || '');
  if (!titleMatches(game.title, title) && !slugMatches(game.title, slug)) return null;

  const text = toText(post.content?.rendered || '');
  const codes = collectCodes(text);
  const chosen = pickCode(codes, game.region);
  return {
    code: chosen?.code || null,
    page: post.link || game.links.dlpsgame,
    pageTitle: title,
    candidates: codes.map(c => c.code),
    source: 'dlpsgame'
  };
}

/** pkgps4 / superpsx: readable HTML, but it rarely publishes a title ID. */
async function fromHtmlPage(game, url, opts) {
  const raw = await fetchText(url, opts.useCache);
  if (!raw || /just a moment|attention required/i.test(raw.slice(0, 2000))) return null;
  const title = pageTitleOf(raw);
  if (!titleMatches(game.title, title)) return null;
  const codes = collectCodes(toText(raw));
  const chosen = pickCode(codes, game.region);
  return {
    code: chosen?.code || null,
    page: url,
    pageTitle: title,
    candidates: codes.map(c => c.code),
    source: 'html'
  };
}

async function resolveOne(game, opts) {
  // dlpsgame first: it is the only source whose pages reliably publish codes.
  const d = await fromDlpsgame(game, opts);
  if (d?.code) return { ...d, note: null };

  for (const url of [game.links?.pkgps4, game.links?.superpsx]) {
    if (!url) continue;
    const h = await fromHtmlPage(game, url, opts);
    if (h?.code) return { ...h, note: null };
    if (h && !d) { /* keep the first readable page for reporting */ }
  }

  if (d) return { ...d, note: d.candidates.length ? 'page publishes no CUSA code' : 'no code on page' };
  const links = [game.links?.pkgps4, game.links?.dlpsgame, game.links?.superpsx].filter(Boolean);
  return { code: null, candidates: [], note: links.length ? 'no source page confirmed' : 'no source link' };
}

// ---------------------------------------------------------------- runner

async function mapLimit(items, limit, worker) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await worker(items[idx], idx);
      await sleep(100);
    }
  }));
  return out;
}

function parseArgs(argv) {
  const opts = { write: false, limit: Infinity, concurrency: 8, useCache: true };
  const num = (flag) => {
    const inline = argv.find(a => a.startsWith(`--${flag}=`));
    if (inline) return Number(inline.split('=')[1]);
    const i = argv.indexOf(`--${flag}`);
    return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : null;
  };
  opts.write = argv.includes('--write');
  opts.useCache = !argv.includes('--no-cache');
  const l = num('limit') ?? num('only');
  if (l) opts.limit = l;
  const c = num('concurrency');
  if (c) opts.concurrency = c;
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const doc = JSON.parse(readFileSync(GAMES_FILE, 'utf8'));
  const games = doc.games;

  const pending = games.filter(g => /^PPSA/i.test(String(g.id || '')));
  // Entries carrying a dlpsgame link are the resolvable ones; put them first.
  pending.sort((a, b) => {
    const score = (g) => (dlpsSlug(g.links?.dlpsgame) ? 2 : 0)
      + ([g.links?.pkgps4, g.links?.superpsx].filter(Boolean).length ? 1 : 0);
    return score(b) - score(a);
  });

  const batch = Number.isFinite(opts.limit) ? pending.slice(0, opts.limit) : pending;
  console.log(`PPSA entries: ${pending.length} | processing: ${batch.length} | concurrency: ${opts.concurrency}`);
  console.log(`${opts.write ? 'MODE: write' : 'MODE: dry-run (nothing written)'}\n`);

  const results = await mapLimit(batch, opts.concurrency, async (game) => {
    const r = await resolveOne(game, opts);
    return { ...r, gameId: game.id, gameTitle: game.title };
  });

  const resolved = results.filter(r => r.code);
  const noCode = results.filter(r => !r.code && r.candidates?.length);
  const unreachable = results.filter(r => !r.code && !r.candidates?.length);

  console.log(`resolved to a real CUSA code : ${resolved.length}`);
  console.log(`page found, no CUSA code     : ${noCode.length}`);
  console.log(`unresolved                   : ${unreachable.length}`);

  if (resolved.length) {
    console.log('\n--- sample resolutions ---');
    for (const r of resolved.slice(0, 12)) {
      const g = batch.find(b => b.id === r.gameId);
      console.log(`  ${(r.pageTitle || g?.title || '').slice(0, 44).padEnd(46)} -> ${r.code}  [${r.source}]`);
    }
  }

  if (opts.write) {
    const byId = new Map(games.map(g => [g.id, g]));
    let applied = 0, skipped = 0;
    for (const r of resolved) {
      const g = byId.get(r.gameId);
      if (!g) { skipped++; continue; }
      if (byId.has(r.code)) { skipped++; continue; }
      byId.delete(r.gameId);
      g.legacyId = r.gameId;   // placeholder kept so saved lists still resolve
      g.id = r.code;
      byId.set(r.code, g);
      applied++;
    }
    doc.generatedAt = new Date().toISOString();
    writeFileSync(GAMES_FILE, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    console.log(`\napplied ${applied} replacements (${skipped} skipped) to ${GAMES_FILE}`);
  }

  writeFileSync(REPORT_FILE, JSON.stringify({
    generatedAt: new Date().toISOString(),
    mode: opts.write ? 'write' : 'dry-run',
    processed: results.length,
    resolved: results.filter(r => r.code).map(r => ({
      from: r.gameId, to: r.code, title: r.pageTitle, page: r.page, source: r.source
    })),
    noCode: results.filter(r => !r.code && r.candidates?.length).map(r => ({
      id: r.gameId, candidates: r.candidates
    })),
    unresolved: results.filter(r => !r.code && !r.candidates?.length).map(r => ({
      id: r.gameId, note: r.note
    }))
  }, null, 2) + '\n', 'utf8');
  console.log(`wrote ${REPORT_FILE}`);
}

main().catch(err => { console.error(err); process.exit(1); });