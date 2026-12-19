#!/usr/bin/env node
/**
 * Serial key migration — follows a renamed game id through every file keyed by it.
 *
 * Resolving a placeholder to a real title ID changes `games[].id`. Five other
 * files index games by that same id, and renaming in games.json alone orphans
 * them: the mirror links, link health history, added dates, and the update/DLC
 * records would all stop resolving to their game.
 *
 *   data/package-links.json  games[gameId]
 *   data/links-status.json   games[gameId]
 *   data/added-dates.json    dates[gameId]
 *   data/extras.json         games[gameId], updates[].gameId, dlc[].gameId
 *
 * avatars.json is keyed by title, not id, so it is untouched.
 *
 * The mapping comes from data/serial-resolution.json, which the resolver writes
 * on every run. Re-running the resolver followed by this script keeps the whole
 * catalog consistent.
 *
 * Usage:
 *   node scripts/migrate-serial-keys.mjs --dry-run
 *   node scripts/migrate-serial-keys.mjs --write
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA = join(ROOT, 'data');

const readJson = (name) => JSON.parse(readFileSync(join(DATA, name), 'utf8'));
const writeJson = (name, doc) => {
  doc.generatedAt = new Date().toISOString();
  writeFileSync(join(DATA, name), JSON.stringify(doc, null, 2) + '\n', 'utf8');
};

function main() {
  const write = process.argv.includes('--write');
  const resolution = readJson('serial-resolution.json');
  const games = readJson('games.json').games;

  // Only renames that actually landed in games.json are migrated.
  const live = new Map(games.map(g => [g.id, g]));
  const renames = new Map();
  for (const r of resolution.resolved || []) {
    if (live.has(r.to) && live.get(r.to).legacyId === r.from) {
      renames.set(r.from, r.to);
    }
  }
  console.log(`renames to apply: ${renames.size}`);
  if (!renames.size) {
    console.log('nothing to migrate.');
    return;
  }

  const moved = {};

  const renameKey = (map, label) => {
    if (!map) return 0;
    let n = 0;
    for (const [from, to] of renames) {
      if (!(from in map)) continue;
      if (to in map) { console.log(`  ${label}: ${to} already present, keeping existing`); continue; }
      map[to] = map[from];
      delete map[from];
      n++;
    }
    return n;
  };

  // package-links
  const pl = readJson('package-links.json');
  moved['package-links'] = renameKey(pl.games, 'package-links');
  if (write) writeJson('package-links.json', pl);

  // links-status
  const ls = readJson('links-status.json');
  moved['links-status'] = renameKey(ls.games, 'links-status');
  if (write) writeJson('links-status.json', ls);

  // added-dates
  const ad = readJson('added-dates.json');
  moved['added-dates'] = renameKey(ad.dates, 'added-dates');
  if (write) writeJson('added-dates.json', ad);

  // extras: the per-game index plus the record references
  const ex = readJson('extras.json');
  let exMoved = renameKey(ex.games, 'extras.games');
  for (const bucket of ['updates', 'dlc']) {
    for (const rec of Object.values(ex[bucket] || {})) {
      if (rec.gameId && renames.has(rec.gameId)) {
        rec.gameId = renames.get(rec.gameId);
        exMoved++;
      }
    }
  }
  moved.extras = exMoved;
  if (write) writeJson('extras.json', ex);

  for (const [file, n] of Object.entries(moved)) {
    console.log(`  ${file.padEnd(16)} ${n} key${n === 1 ? '' : 's'}`);
  }

  if (!write) {
    console.log('\ndry-run — nothing written. Re-run with --write to apply.');
    return;
  }
  console.log('\nmigrated.');
}

main();