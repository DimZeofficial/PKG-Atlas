/**
 * Data integrity gate — cross-file referential integrity for the catalog.
 *
 * validate-games.mjs checks each game record on its own. This script checks
 * the relationships between the files: every extras record must point at a
 * real game, every index entry must point at a real record, and no sidecar
 * file may name a game that has been removed. A record that survives its game
 * is invisible in the UI and would otherwise rot silently.
 *
 * Exits non-zero on the first class of failure so CI blocks the merge.
 */

import { readFileSync } from 'node:fs';

const readJson = (path, fallback) => {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { return fallback; }
};

const { games } = readJson('data/games.json', { games: [] });
const ids = new Set(games.map(game => String(game.id ?? '')));
const extras = readJson('data/extras.json', { games: {}, updates: {}, dlc: {} });
const errors = [];

const updates = extras.updates ?? {};
const dlc = extras.dlc ?? {};
const index = extras.games ?? {};

// ---------- Extras: record -> game ----------

for (const [recordId, record] of Object.entries(updates)) {
  if (!ids.has(String(record?.gameId ?? ''))) {
    errors.push(`extras.updates.${recordId}: points at unknown game ${record?.gameId}`);
  }
}
for (const [recordId, record] of Object.entries(dlc)) {
  if (!ids.has(String(record?.gameId ?? ''))) {
    errors.push(`extras.dlc.${recordId}: points at unknown game ${record?.gameId}`);
  }
}

// ---------- Extras: game index -> record, both directions ----------

const referenced = new Set();

for (const [gameId, entry] of Object.entries(index)) {
  if (!ids.has(gameId)) {
    errors.push(`extras.games.${gameId}: index entry for an unknown game`);
    continue;
  }
  for (const recordId of entry?.updates ?? []) {
    referenced.add(recordId);
    const record = updates[recordId];
    if (!record) {
      errors.push(`extras.games.${gameId}: dangling update reference ${recordId}`);
    } else if (String(record.gameId ?? '') !== gameId) {
      errors.push(`extras.games.${gameId}: update ${recordId} belongs to ${record.gameId}`);
    }
  }
  for (const recordId of entry?.dlc ?? []) {
    referenced.add(recordId);
    const record = dlc[recordId];
    if (!record) {
      errors.push(`extras.games.${gameId}: dangling DLC reference ${recordId}`);
    } else if (String(record.gameId ?? '') !== gameId) {
      errors.push(`extras.games.${gameId}: DLC ${recordId} belongs to ${record.gameId}`);
    }
  }
}

// A record nobody indexes is unreachable from the UI, so it is dead weight.
for (const recordId of Object.keys(updates)) {
  if (!referenced.has(recordId)) errors.push(`extras.updates.${recordId}: not indexed by any game`);
}
for (const recordId of Object.keys(dlc)) {
  if (!referenced.has(recordId)) errors.push(`extras.dlc.${recordId}: not indexed by any game`);
}

// ---------- Sidecars: every keyed id must be a real game ----------

const sidecars = [
  ['data/package-links.json', doc => doc?.games ?? {}],
  ['data/links-status.json', doc => doc?.games ?? {}],
  ['data/added-dates.json', doc => doc?.dates ?? doc ?? {}]
];

for (const [path, pick] of sidecars) {
  const doc = readJson(path, null);
  if (!doc) continue;
  const entries = pick(doc);
  for (const gameId of Object.keys(entries)) {
    if (!ids.has(gameId)) errors.push(`${path}: entry for unknown game ${gameId}`);
  }
}

if (errors.length) {
  console.error(`${errors.length} integrity problem(s):`);
  console.error(errors.join('\n'));
  process.exit(1);
}

console.log(`✓ integrity ok — ${games.length} games, ${Object.keys(updates).length} updates, ${Object.keys(dlc).length} DLC, ${Object.keys(index).length} indexed`);