/**
 * Duplicate detection gate — same CUSA/PPSA id on more than one entry.
 *
 * The catalog carries a small number of known duplicate ids (two entries for
 * one package, usually an edition split across sources). Those are recorded in
 * data/duplicates-baseline.json so they do not block every run, while a *new*
 * duplicate fails the build. Resolving a known duplicate is reported as a note
 * rather than a failure, and the baseline is refreshed by hand once the fix
 * lands.
 *
 *   node scripts/check-duplicates.mjs           # gate
 *   node scripts/check-duplicates.mjs --update  # rewrite the baseline
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const updateBaseline = process.argv.includes('--update');
const baselinePath = 'data/duplicates-baseline.json';

let games;
try {
  games = JSON.parse(readFileSync('data/games.json', 'utf8')).games ?? [];
} catch (err) {
  console.error(`cannot read data/games.json: ${err.message}`);
  process.exit(1);
}

const byId = new Map();
for (const [i, game] of games.entries()) {
  const id = String(game?.id ?? '');
  if (!byId.has(id)) byId.set(id, []);
  byId.get(id).push({ index: i, title: String(game?.title ?? '') });
}

const duplicates = [...byId.entries()]
  .filter(([, entries]) => entries.length > 1)
  .map(([id, entries]) => ({
    id,
    count: entries.length,
    titles: entries.map(entry => entry.title),
    indexes: entries.map(entry => entry.index)
  }))
  .sort((a, b) => a.id.localeCompare(b.id));

const fingerprint = duplicate => `${duplicate.id}|${duplicate.count}|${[...duplicate.titles].sort().join('~')}`;

const report = {
  generatedAt: new Date().toISOString(),
  gameCount: games.length,
  duplicateCount: duplicates.length,
  duplicates
};

if (updateBaseline || !existsSync(baselinePath)) {
  writeFileSync(baselinePath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`✓ baseline written — ${duplicates.length} duplicate id(s) across ${games.length} games`);
  process.exit(0);
}

let baseline;
try {
  baseline = JSON.parse(readFileSync(baselinePath, 'utf8')).duplicates ?? [];
} catch (err) {
  console.error(`cannot read ${baselinePath}: ${err.message}`);
  process.exit(1);
}

const known = new Set(baseline.map(fingerprint));
const current = new Set(duplicates.map(fingerprint));
const added = duplicates.filter(duplicate => !known.has(fingerprint(duplicate)));
const resolved = baseline.filter(duplicate => !current.has(fingerprint(duplicate)));

if (added.length) {
  console.error(`${added.length} new duplicate id(s):`);
  for (const duplicate of added) {
    console.error(`  ${duplicate.id} — ${duplicate.count} entries: ${duplicate.titles.join(' / ')}`);
  }
  console.error('merge them, or re-record the baseline with --update if the split is intentional');
  process.exit(1);
}

if (resolved.length) {
  console.log(`note: ${resolved.length} previously known duplicate(s) resolved — run with --update to refresh the baseline`);
}

console.log(`✓ no new duplicates — ${duplicates.length} known id(s) across ${games.length} games`);