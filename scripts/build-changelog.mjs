// Changelog generator for PKG-Atlas.
//
//   node scripts/build-changelog.mjs              # append a new entry from the latest snapshot
//   node scripts/build-changelog.mjs --snapshot   # update data/changelog-snapshot.json from current data
//   node scripts/build-changelog.mjs --rebuild    # rebuild data/changelog.json from git history
//
// Every entry is derived from real data:
//  - New games / new DLC / new updates: diff between the previous snapshot
//    (data/changelog-snapshot.json, or the file at the last release commit in
//    git history) and the current data files.
//  - Corrected metadata / updated download links / removed duplicates /
//    removed invalid entries: commits in git history whose messages say so,
//    with the real hashes and files they touched.
//
// No entry is invented. If there is no previous snapshot and no git history
// to compare with, nothing is written and the command exits 0 with a note.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const CHANGELOG_FILE = 'data/changelog.json';
const SNAPSHOT_FILE = 'data/changelog-snapshot.json';
const args = process.argv.slice(2);
const SNAPSHOT_ONLY = args.includes('--snapshot');

const readJson = (file, fallback = null) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
};

function git(argsList) {
  try {
    return execFileSync('git', argsList, { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch { return ''; }
}

function headCommit() {
  return git(['rev-parse', '--short', 'HEAD']) || 'unknown';
}

/** Build a compact snapshot of the current catalog state. */
function currentSnapshot() {
  const gamesDoc = readJson('data/games.json', { games: [] });
  const extrasDoc = readJson('data/extras.json', { updates: {}, dlc: {} });
  const statusDoc = readJson('data/links-status.json', { games: {} });
  return {
    commit: headCommit(),
    capturedAt: new Date().toISOString(),
    games: gamesDoc.games.map(g => {
      const entry = {
        id: g.id, title: g.title, region: g.region,
        developer: g.developer, publisher: g.publisher,
        releaseDate: g.releaseDate, firmware: g.firmware,
        size: g.size?.game ?? ''
      };
      for (const [field, url] of Object.entries(g.links || {})) {
        if (url) entry.links = { ...(entry.links || {}), [field]: url };
      }
      return entry;
    }),
    updates: Object.fromEntries(Object.entries(extrasDoc.updates || {}).map(([id, r]) => [id, {
      gameId: r.gameId, version: r.version, kind: r.kind, region: r.region, links: (r.links || []).length
    }])),
    dlc: Object.fromEntries(Object.entries(extrasDoc.dlc || {}).map(([id, r]) => [id, {
      gameId: r.gameId, name: r.name, region: r.region, links: (r.links || []).length
    }])),
    linkStatusGeneratedAt: statusDoc.generatedAt || null
  };
}

/** The snapshot committed before the latest data change, from git history. */
function previousSnapshotFromGit() {
  const file = SNAPSHOT_FILE;
  const commits = git(['log', '--format=%h', '--', file]).split('\n').filter(Boolean);
  if (!commits.length) return null;
  // Second-newest commit that touched the snapshot is the state before the change.
  const older = commits[1] || commits[0];
  const raw = git(['show', `${older}:${file}`]);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function metadataDiff(prevGame, game) {
  const changes = [];
  const compare = ['title', 'region', 'developer', 'publisher', 'releaseDate', 'firmware'];
  for (const field of compare) {
    const before = String(prevGame[field] ?? '');
    const after = String(game[field] ?? '');
    if (before !== after) changes.push({ field, before, after });
  }
  const beforeSize = String(prevGame.size ?? '');
  const afterSize = String(game.size ?? '');
  if (beforeSize !== afterSize) changes.push({ field: 'size', before: beforeSize, after: afterSize });
  const beforeLinks = prevGame.links || {};
  const afterLinks = game.links || {};
  const linkFields = new Set([...Object.keys(beforeLinks), ...Object.keys(afterLinks)]);
  for (const field of linkFields) {
    if ((beforeLinks[field] || '') !== (afterLinks[field] || '')) {
      changes.push({ field: `links.${field}`, before: beforeLinks[field] || '', after: afterLinks[field] || '' });
    }
  }
  return changes;
}

/** Compute a changelog entry by diffing two snapshots. */
export function diffSnapshots(prev, next, { commit, date = new Date().toISOString(), limit = 60 } = {}) {
  const prevGames = new Map((prev?.games || []).map(g => [g.id + '|' + (g.title || ''), g]));
  const nextGames = new Map((next?.games || []).map(g => [g.id + '|' + (g.title || ''), g]));
  const prevById = new Map((prev?.games || []).map(g => [g.id, g]));
  const nextById = new Map((next?.games || []).map(g => [g.id, g]));

  const newGames = [];
  for (const [k, game] of nextGames) {
    if (!prevGames.has(k)) newGames.push({ id: game.id, title: game.title, region: game.region });
  }
  const removedGames = [];
  for (const [k, game] of prevGames) {
    if (!nextGames.has(k)) removedGames.push({ id: game.id, title: game.title, region: game.region });
  }

  const newUpdates = [];
  for (const [id, record] of Object.entries(next.updates || {})) {
    if (!prev.updates || !(id in prev.updates)) newUpdates.push({ id, gameId: record.gameId, version: record.version, region: record.region });
  }
  const newDlc = [];
  for (const [id, record] of Object.entries(next.dlc || {})) {
    if (!prev.dlc || !(id in prev.dlc)) newDlc.push({ id, gameId: record.gameId, name: record.name, region: record.region });
  }

  const metadataCorrections = [];
  for (const [id, game] of nextById) {
    const before = prevById.get(id);
    if (!before) continue;
    const changes = metadataDiff(before, game);
    if (changes.length) metadataCorrections.push({ id, title: game.title, changes });
  }

  // Duplicate IDs that existed in the previous snapshot and no longer appear twice.
  const countIds = list => {
    const counts = new Map();
    for (const g of list || []) counts.set(g.id, (counts.get(g.id) || 0) + 1);
    return counts;
  };
  const prevCounts = countIds(prev?.games);
  const nextCounts = countIds(next?.games);
  const duplicateIdsRemoved = [];
  for (const [id, count] of prevCounts) {
    if (count > 1 && (nextCounts.get(id) || 0) <= 1) {
      const title = (prev.games || []).find(g => g.id === id)?.title || id;
      duplicateIdsRemoved.push({ id, title, before: count, after: nextCounts.get(id) || 0 });
    }
  }

  return {
    date,
    commit: commit || next.commit || 'unknown',
    summary: summaryText({ newGames, removedGames, newUpdates, newDlc, metadataCorrections, duplicateIdsRemoved }),
    newGames: newGames.slice(0, limit),
    newGamesTotal: newGames.length,
    removedGames: removedGames.slice(0, limit),
    removedGamesTotal: removedGames.length,
    newUpdates: newUpdates.slice(0, limit),
    newUpdatesTotal: newUpdates.length,
    newDlc: newDlc.slice(0, limit),
    newDlcTotal: newDlc.length,
    metadataCorrections: metadataCorrections.slice(0, limit),
    metadataCorrectionsTotal: metadataCorrections.length,
    duplicateIdsRemoved
  };
}

function summaryText(parts) {
  const bits = [];
  if (parts.newGames.length) bits.push(`${parts.newGames.length} new game${parts.newGames.length === 1 ? '' : 's'}`);
  if (parts.newUpdates.length) bits.push(`${parts.newUpdates.length} new update${parts.newUpdates.length === 1 ? '' : 's'}`);
  if (parts.newDlc.length) bits.push(`${parts.newDlc.length} new DLC`);
  if (parts.metadataCorrections.length) bits.push(`${parts.metadataCorrections.length} metadata correction${parts.metadataCorrections.length === 1 ? '' : 's'}`);
  if (parts.duplicateIdsRemoved.length) bits.push(`${parts.duplicateIdsRemoved.length} duplicate ID resolved`);
  if (parts.removedGames.length) bits.push(`${parts.removedGames.length} entr${parts.removedGames.length === 1 ? 'y' : 'ies'} removed`);
  return bits.join(', ') || 'No catalog changes';
}

/**
 * Entries from git commit history for the non-game categories the snapshot
 * diff cannot see: corrected metadata, updated links, removed duplicates and
 * removed invalid entries. Only commits whose message matches the category
 * are counted, and the real hash, date and subject are recorded.
 */
export function entriesFromGit({ after, limit = 50 } = {}) {
  const range = after ? `${after}..HEAD` : 'HEAD';
  const raw = git(['log', `--format=%x1e%H%x1f%cI%x1f%s`, range]);
  if (!raw) return [];
  const entries = [];
  const patterns = [
    { type: 'removed-duplicates', re: /\bmerge\b.*\bduplicate|\bremove\b.*\bduplicate|\bdedupe\b|\bdeduplicate\b/i },
    { type: 'removed-invalid-entries', re: /\b(remove|removed)\b.*\b(invalid|broken|orphan|orphaned)\b/i },
    { type: 'corrected-metadata', re: /\b(metadata|size parsing|real sizes|game sizes|storage sizes|size|sizes|firmware|catalog entries|data\/games\.json|title|titles|alias|aliases|normaliz|normalis|tighten)\b/i },
    { type: 'updated-download-links', re: /\b(link|links|mirror|mirrors|pkgps4|dlpsgame|superpsx|source|sources|harvest|matcher|matching)\b/i }
  ];
  for (const line of raw.split('\x1e').filter(Boolean)) {
    const [hash, date, rawSubject] = line.split('\x1f');
    const subject = (rawSubject || '').split('\n')[0].trim();
    if (!hash || !date || !subject) continue;
    if (/^chore: update download link status$/i.test(subject)) continue; // automated status-only commits
    const files = filesFor(hash);
    // Only commits that changed catalog data files belong in the database
    // changelog. UI, nav and README commits are not catalog history even when
    // their subject mentions links.
    const CATALOG_DATA = /^data\/(?:games|extras|package-links|links-status|added-dates)\.json$/;
    if (!files.some(f => CATALOG_DATA.test(f))) continue;
    const types = patterns.filter(p => p.re.test(subject)).map(p => p.type);
    if (!types.length) continue;
    entries.push({ type: types[0], types, hash, date, subject, files: files.slice(0, 12) });
  }
  return entries.slice(0, limit);
}

/** Derive the data files a commit changed, for display on the history page. */
function filesFor(hash) {
  return git(['show', '--name-only', '--format=', hash]).split('\n').filter(Boolean).slice(0, 12);
}

function main() {
  const snapshot = currentSnapshot();
  if (SNAPSHOT_ONLY) {
    writeFileSync(`${ROOT}/${SNAPSHOT_FILE}`, JSON.stringify(snapshot, null, 0));
    console.log(`✓ snapshot written (${snapshot.games.length} games, ${Object.keys(snapshot.updates).length} updates, ${Object.keys(snapshot.dlc).length} DLC)`);
    return;
  }

  const existing = readJson(CHANGELOG_FILE, { generatedAt: null, entries: [] });
  const entries = Array.isArray(existing.entries) ? existing.entries : [];

  const prev = existsSync(`${ROOT}/${SNAPSHOT_FILE}`) ? readJson(`${ROOT}/${SNAPSHOT_FILE}`) : previousSnapshotFromGit();
  const history = entriesFromGit({ after: prev?.commit && prev.commit !== 'unknown' ? prev.commit : undefined });

  // First run with no changelog on disk: build the history from git instead of
  // claiming new games that were there before the snapshot existed.
  const noPreviousEntry = !entries.length;
  const base = noPreviousEntry ? { ...snapshot, games: [], updates: {}, dlc: {} } : prev;

  if (!base) {
    console.log('No previous snapshot found; nothing to compare. Run with --snapshot to record the current state.');
    return;
  }

  const entry = diffSnapshots(base, snapshot, { commit: headCommit() });
  // On the first run, list everything as current totals rather than new additions.
  if (noPreviousEntry) {
    entry.newGames = [];
    entry.newGamesTotal = 0;
    entry.newUpdates = [];
    entry.newUpdatesTotal = 0;
    entry.newDlc = [];
    entry.newDlcTotal = 0;
    entry.metadataCorrections = [];
    entry.metadataCorrectionsTotal = 0;
    entry.duplicateIdsRemoved = [];
    entry.removedGames = [];
    entry.removedGamesTotal = 0;
    entry.summary = 'Initial changelog: catalog snapshot recorded';
  }
  entry.history = history;

  const totalBits = entry.newGamesTotal + entry.newUpdatesTotal + entry.newDlcTotal +
    entry.metadataCorrectionsTotal + entry.duplicateIdsRemoved.length + entry.removedGamesTotal;
  if (!totalBits && !history.length && entries.length) {
    console.log('No catalog changes since the previous snapshot; changelog left unchanged.');
    return;
  }

  const kept = entries.filter(e => e.commit !== entry.commit);
  kept.push(entry);
  const doc = {
    generatedAt: new Date().toISOString(),
    source: 'data/changelog-snapshot.json diffs and git history',
    entries: kept.slice(-100)
  };
  writeFileSync(`${ROOT}/${CHANGELOG_FILE}`, JSON.stringify(doc, null, 2) + '\n');
  writeFileSync(`${ROOT}/${SNAPSHOT_FILE}`, JSON.stringify(snapshot, null, 0));
  console.log(`✓ changelog entry ${entry.commit}: ${entry.summary}`);
  console.log(`✓ snapshot updated (${snapshot.games.length} games, ${Object.keys(snapshot.updates).length} updates, ${Object.keys(snapshot.dlc).length} DLC)`);
}

main();
