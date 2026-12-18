// Build data/added-dates.json: for each catalog entry, the date its DLPSGAME
// page was first published (the post date in the cached harvest). This is the
// "database addition date" used by Phase 3 sorting and the Recently Added
// section. Entries without a DLPSGAME page keep no date and sort last.
//
// Usage: node scripts/build-added-dates.mjs [--dry-run]
import fs from 'node:fs';

const DRY = process.argv.includes('--dry-run');
const GAMES_FILE = 'data/games.json';
const HARVEST_FILE = '.cache-harvest/dlpsgame.json';
const OUT_FILE = 'data/added-dates.json';

export function buildAddedDates() {
  const games = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8')).games || [];
  const cache = JSON.parse(fs.readFileSync(HARVEST_FILE, 'utf8'));
  const byLink = new Map();
  for (const post of Array.isArray(cache) ? cache : []) {
    if (!post?.link || !post?.date) continue;
    const key = post.link.replace(/\/+$/, '');
    const value = post.date.slice(0, 10);
    const prev = byLink.get(key);
    // Several posts can share a page; the earliest publication is the date
    // the entry was added to the catalog.
    if (!prev || value < prev) byLink.set(key, value);
  }
  const dates = {};
  for (const game of games) {
    const link = game.links?.dlpsgame;
    if (!link) continue;
    const value = byLink.get(link.replace(/\/+$/, ''));
    if (value) dates[game.id] = value;
  }
  return {
    generatedAt: new Date().toISOString(),
    source: 'DLPSGAME post date for each entry\'s DLPSGAME page',
    dates
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const doc = buildAddedDates();
  const count = Object.keys(doc.dates).length;
  if (!DRY) fs.writeFileSync(OUT_FILE, JSON.stringify(doc, null, 2) + '\n');
  console.log(`${count} catalog entries with an addition date${DRY ? ' (dry run)' : ''}`);
}
