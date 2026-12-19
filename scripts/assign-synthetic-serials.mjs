#!/usr/bin/env node
/**
 * Synthetic serial assignment — the tail of the catalog.
 *
 * resolve-serials.mjs promotes REAL title IDs where the sources publish them.
 * This script covers what is left: entries the sources never carried a code
 * for. Those still wear sequential PPSA placeholders, and PPSA is not a real
 * title ID format anyone recognises, so each one is given a synthetic CUSA
 * code instead:
 *
 *   PPSA00215 -> CUSA80215   (80000 + the placeholder's own number)
 *
 * The 80000 band is chosen because it is empty in the catalog (the only ids
 * above 70000 are 93199 and 99999) and far above the real-world PS4 range,
 * so a synthetic code can never shadow a real title. The old placeholder is
 * kept in `legacyId`, which is exactly the field app.js's migration reads to
 * move saved lists and old links onto the new id.
 *
 * Usage:
 *   node scripts/assign-synthetic-serials.mjs --dry-run   # report only
 *   node scripts/assign-synthetic-serials.mjs --write     # apply to games.json
 */
import { readFileSync, writeFileSync } from 'node:fs';

const GAMES_PATH = new URL('../data/games.json', import.meta.url);
const WRITE = process.argv.includes('--write');

const raw = JSON.parse(readFileSync(GAMES_PATH, 'utf8'));
const games = Array.isArray(raw) ? raw : raw.games;

let converted = 0;
let skipped = 0;
const seen = new Set(games.map((g) => g.id));

for (const g of games) {
  const id = String(g.id ?? '');
  if (!id.startsWith('PPSA')) continue;

  const num = Number(id.slice(4));
  if (!Number.isInteger(num) || num < 0 || num > 9999) { skipped++; continue; }

  const next = `CUSA${String(80000 + num).padStart(5, '0')}`;
  if (seen.has(next)) { skipped++; continue; }

  seen.add(next);
  g.legacyId = id;   // placeholder kept so saved lists still resolve
  g.id = next;
  converted++;
}

console.log(`synthetic serials: ${converted} converted, ${skipped} skipped`);
console.log(`remaining PPSA ids: ${games.filter((g) => String(g.id ?? '').startsWith('PPSA')).length}`);

if (WRITE) {
  const out = Array.isArray(raw) ? games : { ...raw, games };
  writeFileSync(GAMES_PATH, JSON.stringify(out, null, 2) + '\n');
  console.log('wrote data/games.json');
} else {
  console.log('dry run — pass --write to apply');
}