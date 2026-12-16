// Find matching SuperPSX pages for catalog entries and write links.superpsx.
//
// Usage:
//   node add-superpsx-links.mjs                  # write data/games.json
//   node add-superpsx-links.mjs --dry-run        # report only
//   node add-superpsx-links.mjs --limit 50
//   node add-superpsx-links.mjs --force          # re-check existing links
//   node add-superpsx-links.mjs --refresh        # rebuild the slug index from the WP API

import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { baseTitle, compactKey, postTitle, slugBaseTitle, titleTokens } from './source-match.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const refresh = args.includes('--refresh');
const force = args.includes('--force');
const limitArg = args.findIndex(a => a === '--limit');
const limit = limitArg >= 0 ? Number(args[limitArg + 1]) : Infinity;
const workers = Number((args.find(a => a.startsWith('--workers=')) || '--workers=6').split('=')[1]);

const DB_FILE = 'data/games.json';
const SLUG_FILE = 'data/superpsx-slugs.json';
const API = 'https://www.superpsx.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getText(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
        signal: AbortSignal.timeout(30000)
      });
      if (res.status === 429) { await sleep(4000 * (attempt + 1)); continue; }
      if (!res.ok) return null;
      return await res.text();
    } catch {
      await sleep(1500 * (attempt + 1));
    }
  }
  return null;
}

async function getJSON(url) {
  const text = await getText(url);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// All PS4 games live in category 46 (ps4-games-free); pull the full slug/title list.
async function fetchSlugIndex() {
  const first = await fetch(`${API}/wp-json/wp/v2/posts?per_page=100&categories=46&page=1&_fields=link,title,slug`, {
    headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000)
  });
  if (!first || !first.ok) throw new Error('SuperPSX API request failed');
  const pages = Number(first.headers.get('x-wp-totalpages') || 1);
  const total = Number(first.headers.get('x-wp-total') || 0);
  const rows = await first.json();
  for (let page = 2; page <= pages; page++) {
    const batch = await getJSON(`${API}/wp-json/wp/v2/posts?per_page=100&categories=46&page=${page}&_fields=link,title,slug`);
    if (!batch) throw new Error(`SuperPSX API page ${page} failed`);
    rows.push(...batch);
  }
  const map = {};
  for (const row of rows) map[row.slug] = row.title.rendered;
  console.log(`Indexed ${rows.length} PS4 posts (${total} total, ${pages} pages, ${Object.keys(map).length} slugs)`);
  return map;
}

function slugCandidates(g) {
  const out = new Set();
  if (g.slug) out.add(g.slug);
  for (const u of Object.values(g.links || {})) {
    try {
      const v = new URL(u).pathname.replace(/^\/+|\/+$/g, '');
      if (v) out.add(v);
    } catch { /* ignore */ }
  }
  return [...out];
}

function addTo(map, key, entry) {
  if (!key) return;
  if (!map.has(key)) map.set(key, entry);
}

async function findForGame(g, byExactTitle, byBaseTitle, bySlug) {
  // 1. Exact folded title match against the SuperPSX index.
  const exact = byExactTitle.get(titleTokens(g.title).join(' '));
  if (exact) return exact;

  // 2. Edition-insensitive base title match (Deluxe/Gold/Directors Cut/...).
  const base = byBaseTitle.get(baseTitle(g.title));
  if (base) return base;

  // 3. Slug match: the catalog slug, or the slug used by the other sources.
  for (const s of slugCandidates(g)) {
    const sb = slugBaseTitle(s);
    const hit = bySlug.get(sb) || bySlug.get(compactKey(sb));
    if (hit) return hit;
  }

  // 4. WordPress search fallback, restricted to category 46 (PS4 games) and
  //    confirmed by exact or base title so loose aliases cannot match.
  const found = await getJSON(`${API}/wp-json/wp/v2/posts?search=${encodeURIComponent(g.title)}&categories=46&per_page=10&_fields=link,title,slug`);
  if (Array.isArray(found)) {
    const gExact = titleTokens(g.title).join(' ');
    const gBase = baseTitle(g.title);
    for (const row of found) {
      const t = postTitle(row.title.rendered);
      if (titleTokens(t).join(' ') === gExact || baseTitle(t) === gBase) {
        return { link: row.link, title: row.title.rendered, slug: row.slug };
      }
    }
  }
  return null;
}

async function main() {
  const { games } = JSON.parse(readFileSync(DB_FILE, 'utf8'));
  let slugIndex;
  let stale = true;
  try { stale = Date.now() - statSync(SLUG_FILE).mtimeMs > 24 * 60 * 60 * 1000; } catch { stale = true; }
  if (refresh || stale) {
    slugIndex = await fetchSlugIndex();
    writeFileSync(SLUG_FILE, JSON.stringify(slugIndex, null, 2), 'utf8');
  } else {
    slugIndex = JSON.parse(readFileSync(SLUG_FILE, 'utf8'));
  }

  const byExactTitle = new Map();
  const byBaseTitle = new Map();
  const bySlug = new Map();
  for (const [slug, rawTitle] of Object.entries(slugIndex)) {
    const entry = { link: `${API}/${slug}/`, title: rawTitle, slug };
    const t = postTitle(rawTitle);
    addTo(byExactTitle, titleTokens(t).join(' '), entry);
    addTo(byBaseTitle, baseTitle(t), entry);
    const sb = slugBaseTitle(slug);
    addTo(bySlug, sb, entry);
    addTo(bySlug, compactKey(sb), entry);
  }

  const todo = games.filter(g => force || !g.links?.superpsx).slice(0, limit === Infinity ? undefined : limit);
  console.log(`Checking ${todo.length} of ${games.length} entries...`);

  let index = 0, matched = 0, skipped = 0, written = 0;

  async function worker() {
    while (true) {
      const i = index++;
      if (i >= todo.length) return;
      const g = todo[i];
      const post = await findForGame(g, byExactTitle, byBaseTitle, bySlug);
      if (!post) { skipped++; continue; }
      // Confirm the page still resolves before writing a link.
      const page = await getText(post.link);
      if (!page || !page.includes('superpsx')) { skipped++; continue; }
      if (!g.links) g.links = {};
      const old = g.links.superpsx;
      g.links.superpsx = post.link;
      if (old !== post.link) written++;
      matched++;
    }
  }

  await Promise.all(Array.from({ length: Math.min(workers, 12) }, worker));
  console.log(`Matched ${matched}, skipped ${skipped}, updated ${written}`);
  if (dryRun) return;
  writeFileSync(DB_FILE, JSON.stringify({ games }, null, 2), 'utf8');
  console.log(`Wrote ${DB_FILE}`);
}

main().catch(err => { console.error(err); process.exit(1); });
