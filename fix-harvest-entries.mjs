// Clean up post-harvest catalog artifacts:
//   - titles that still carry HTML entities (&#8217; / &amp;&amp;) are decoded
//   - same-title duplicates from different sources are merged into one entry
//   - empty link maps get filled from the source indexes by title/slug
// Runs against data/games.json in place; use --dry-run to preview.

import { readFileSync, writeFileSync } from 'node:fs';

const apply = process.argv.includes('--apply');
const DB = 'data/games.json';
const db = JSON.parse(readFileSync(DB, 'utf8'));
const games = db.games;

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const decode = s => String(s ?? '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/&mdash;/g, '-').replace(/&ndash;/g, '-').replace(/&hellip;/g, '...')
  .replace(/&rsquo;/g, "'").replace(/&lsquo;/g, "'").replace(/&rdquo;/g, '"').replace(/&ldquo;/g, '"')
  .replace(/&eacute;/g, 'é').replace(/&egrave;/g, 'è').replace(/&Eacute;/g, 'É')
  .replace(/&copy;/g, '©').replace(/&reg;/g, '®');
const decodeStable = s => { let prev = String(s ?? ''); for (let i = 0; i < 3; i++) { const next = decode(prev); if (next === prev) break; prev = next; } return prev; };

let decoded = 0;
for (const g of games) {
  const t = decodeStable(g.title);
  if (t !== g.title) { g.title = t; decoded++; }
}

// Fill empty link maps from cached indexes (same normalised title or slug).
const load = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return []; } };
const indexes = [
  { field: 'pkgps4', rows: load('.cache-harvest/pkgps4-slugs.json').map(s => ({ slug: s, url: `https://www.pkgps4.click/${s}/`, title: '' })) },
  { field: 'dlpsgame', rows: load('.cache-harvest/dlpsgame.json').map(r => ({ slug: r.slug, url: r.link, title: decodeStable(r.title?.rendered || '').replace(/\s+PS4\s*$/i, '') })) },
  { field: 'superpsx', rows: load('.cache-harvest/superpsx.json').map(r => ({ slug: r.slug, url: r.link, title: decodeStable(r.title?.rendered || '').replace(/\s+PS4\s*$/i, '') })) }
];
const byTitle = new Map(), bySlug = new Map();
for (const idx of indexes) for (const r of idx.rows) {
  if (r.title) { const k = norm(r.title); if (!byTitle.has(k)) byTitle.set(k, r); }
  if (r.slug) bySlug.set(r.slug.toLowerCase(), r);
}

let filled = 0;
for (const g of games) {
  if (g.links && Object.keys(g.links).length) continue;
  const hit = byTitle.get(norm(g.title)) || bySlug.get(g.slug);
  if (hit) { g.links = { ...(g.links || {}), [hit.field]: hit.url }; filled++; }
}
console.log(`decoded titles: ${decoded}, filled empty links: ${filled}`);

// Merge same-title duplicates across the catalog.
const groups = new Map();
for (const g of games) {
  const k = norm(g.title);
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(g);
}
const drop = new Set();
let merged = 0;
for (const [k, group] of groups) {
  if (group.length < 2) continue;
  group.sort((a, b) => (b.title === b.title.trim() && b.title.length) - 0 ||
    Object.keys(b.links || {}).length - Object.keys(a.links || {}).length ||
    (/^CUSA/.test(b.id) ? 1 : 0) - (/^CUSA/.test(a.id) ? 1 : 0));
  const keep = group[0];
  for (const other of group.slice(1)) {
    if (!keep.links) keep.links = {};
    for (const [src, url] of Object.entries(other.links || {})) if (!keep.links[src]) keep.links[src] = url;
    if ((keep.description || '').length < (other.description || '').length) keep.description = other.description;
    if ((keep.genre || []).length < (other.genre || []).length) keep.genre = other.genre;
    if (!keep.size?.game || keep.size.game === '15 GB') { if (other.size?.game && other.size.game !== '15 GB') keep.size = other.size; }
    drop.add(other);
    merged++;
  }
}
const cleaned = games.filter(g => !drop.has(g));
console.log(`merged duplicate entries: ${merged}; total ${games.length} -> ${cleaned.length}`);
if (!apply) { console.log('dry run: not writing'); process.exit(0); }
writeFileSync(DB, JSON.stringify({ games: cleaned }, null, 2), 'utf8');
console.log('Wrote', DB);
