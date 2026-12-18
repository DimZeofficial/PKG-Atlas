// Database health report for PKG-Atlas.
//
//   node scripts/build-health.mjs
//
// Reads the real catalog files, runs the same checks as scripts/validate-games.mjs
// (via a child process so there is one validator, not two), and writes
// data/health.json with the statistics the health page displays.
//
// Nothing is hardcoded: every number is computed from the files on disk. If a
// file is missing the field is null and the page shows "Unknown".

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DbHealth } = require('../assets/js/db-health.js');
const { CatalogURLs } = require('../assets/js/security.js');

const readJson = (file, fallback) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
};

const gamesDoc = readJson('data/games.json', { games: [] });
const extrasDoc = readJson('data/extras.json', {});
const packageLinksDoc = readJson('data/package-links.json', { games: {} });
const statusDoc = readJson('data/links-status.json', { games: {} });
const addedDatesDoc = readJson('data/added-dates.json', { dates: {} });

let validation = null;
try {
  const out = execFileSync(process.execPath, ['scripts/validate-games.mjs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const checks = {};
  for (const line of out.split('\n')) {
    const match = line.match(/^✓ (\d+) (.+?) validated$/);
    if (match) checks[match[2]] = Number(match[1]);
  }
  validation = { valid: true, generatedAt: new Date().toISOString(), checks, output: out.trim().split('\n') };
} catch (error) {
  const stderr = String(error.stderr || error.message || '').trim();
  validation = { valid: false, generatedAt: new Date().toISOString(), checks: {}, errors: stderr ? stderr.split('\n').slice(0, 50) : ['validation failed'] };
}

const report = DbHealth.build({
  gamesDoc, extrasDoc, packageLinksDoc, statusDoc, addedDatesDoc,
  validationReport: validation,
  CatalogURLs
});

const doc = {
  generatedAt: new Date().toISOString(),
  valid: validation.valid,
  checks: validation.checks,
  errors: validation.errors || [],
  ...report
};
writeFileSync('data/health.json', JSON.stringify(doc, null, 2) + '\n');
console.log(`✓ database health written (${report.totals.games} games, ${report.totals.dlc} DLC, ${report.totals.updates} updates)`);
console.log(`  duplicates: ${report.duplicates.ids} IDs (${report.duplicates.extraEntries} extra entries), missing metadata: ${report.missingMetadata.total}, missing artwork: ${report.missingArtwork.count}, invalid URLs: ${report.invalidUrls.count}, broken: ${report.links.broken}, unchecked: ${report.links.unchecked}, completeness: ${report.completeness}%`);
if (!validation.valid) process.exitCode = 1;
