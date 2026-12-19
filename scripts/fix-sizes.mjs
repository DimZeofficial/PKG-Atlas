#!/usr/bin/env node
/**
 * Size correction — stops the catalog asserting "0 MB" for updates and DLC it
 * has never measured.
 *
 * Two problems this fixes:
 *
 *   1. `size.update` / `size.dlc` held the literal string "0 MB" on thousands
 *      of entries. That is not a measurement, it is an absent value that the
 *      detail page rendered as a real number. Those become "Unknown".
 *
 *   2. A game could carry a `size.update` while having no update records at
 *      all in extras.json, so the field described content the catalog does not
 *      hold. Those are set to the empty string, which the detail page treats
 *      as "no such content" and hides the row for. The validator requires all
 *      three size fields to exist as strings, so the key is never deleted.
 *
 * Where extras.json does publish a size, the game-level value is derived from
 * the records: the largest update package (a system installs one update at a
 * time) and the total of the DLC packs (those are additive).
 *
 * Real values already scraped by fetch-sizes.mjs are kept — this only replaces
 * placeholders and drops fields that describe nothing.
 *
 * Usage:
 *   node scripts/fix-sizes.mjs --dry-run   # report only (default)
 *   node scripts/fix-sizes.mjs --write     # apply to games.json
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GAMES_FILE = join(ROOT, 'data', 'games.json');
const EXTRAS_FILE = join(ROOT, 'data', 'extras.json');

const UNKNOWN = 'Unknown';

/** "1.79 GB" -> 1833.0 MB, "114.49 MB" -> 114.49, anything else -> null. */
function toMb(value) {
  const m = /^([\d.]+)\s*(GB|MB)$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return m[2].toUpperCase() === 'GB' ? n * 1024 : n;
}

/** MB -> the catalog's two-unit size string. */
function fromMb(mb) {
  if (mb >= 1024) return `${+(mb / 1024).toFixed(2)} GB`;
  return `${+(mb).toFixed(2)} MB`;
}

/** A value that means "we never measured this". */
function isPlaceholder(value) {
  const s = String(value ?? '').trim();
  return !s || s === UNKNOWN || s === '0 MB' || s === '15 GB' || toMb(s) === null;
}

function main() {
  const write = process.argv.includes('--write');
  const games = JSON.parse(readFileSync(GAMES_FILE, 'utf8')).games;
  const extras = JSON.parse(readFileSync(EXTRAS_FILE, 'utf8'));

  const updatesByGame = new Map();
  const dlcByGame = new Map();
  for (const rec of Object.values(extras.updates || {})) {
    if (!rec.gameId) continue;
    if (!updatesByGame.has(rec.gameId)) updatesByGame.set(rec.gameId, []);
    updatesByGame.get(rec.gameId).push(rec);
  }
  for (const rec of Object.values(extras.dlc || {})) {
    if (!rec.gameId) continue;
    if (!dlcByGame.has(rec.gameId)) dlcByGame.set(rec.gameId, []);
    dlcByGame.get(rec.gameId).push(rec);
  }

  const stats = {
    zeroToUnknown: { update: 0, dlc: 0 },
    derived: { update: 0, dlc: 0 },
    removed: { update: 0, dlc: 0 },
    kept: { update: 0, dlc: 0 }
  };

  for (const game of games) {
    game.size ??= {};
    const updates = updatesByGame.get(game.id) || [];
    const dlcs = dlcByGame.get(game.id) || [];

    for (const [key, records, aggregate] of [
      // Spread, not a bare Math.max reference: called as aggregate(list) a
      // reference would coerce the array to a number and yield NaN whenever
      // the game has more than one record.
      ['update', updates, (list) => Math.max(...list)],
      ['dlc', dlcs, (list) => list.reduce((a, b) => a + b, 0)]
    ]) {
      const current = game.size[key];
      const measured = records.map(r => toMb(r.size)).filter(v => v !== null);

      if (measured.length) {
        const next = fromMb(aggregate(measured));
        if (current !== next) {
          game.size[key] = next;
          stats.derived[key]++;
        }
        continue;
      }

      // Nothing measured in extras. Keep a real scraped value, replace a
      // placeholder, or drop the field when the catalog holds no such content.
      if (!isPlaceholder(current)) {
        stats.kept[key]++;
      } else if (records.length) {
        game.size[key] = UNKNOWN;
        if (current !== UNKNOWN) stats.zeroToUnknown[key]++;
      } else {
        if (current !== '') stats.removed[key]++;
        // Empty string, not a deleted key: validate-games.mjs requires all
        // three size fields to be present strings.
        game.size[key] = '';
      }
    }
  }

  console.log('Size correction');
  console.log(`  "0 MB" -> "${UNKNOWN}"      : update ${stats.zeroToUnknown.update}, dlc ${stats.zeroToUnknown.dlc}`);
  console.log(`  derived from extras records : update ${stats.derived.update}, dlc ${stats.derived.dlc}`);
  console.log(`  cleared (no records)        : update ${stats.removed.update}, dlc ${stats.removed.dlc}`);
  console.log(`  kept (already measured)     : update ${stats.kept.update}, dlc ${stats.kept.dlc}`);

  const realU = games.filter(g => !isPlaceholder(g.size?.update)).length;
  const realD = games.filter(g => !isPlaceholder(g.size?.dlc)).length;
  console.log(`\nentries carrying a real size after the run: update ${realU}, dlc ${realD}`);

  if (!write) {
    console.log('\ndry-run — nothing written. Re-run with --write to apply.');
    return;
  }

  const doc = JSON.parse(readFileSync(GAMES_FILE, 'utf8'));
  doc.games = games;
  doc.generatedAt = new Date().toISOString();
  writeFileSync(GAMES_FILE, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log(`\nwrote ${GAMES_FILE}`);
}

main();