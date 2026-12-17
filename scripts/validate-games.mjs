import { readFileSync } from 'node:fs';
import security from '../assets/js/security.js';

const { CatalogURLs } = security;

const { games } = JSON.parse(readFileSync('data/games.json', 'utf8'));
const gameKeys = new Set();
const errors = [];

for (const [i, game] of games.entries()) {
  const where = `games[${i}]`;

  if (!/^(?:CUSA|PPSA)\d{5}$/.test(game.id ?? ''))
    errors.push(`${where}: invalid id ${game.id}`);

const titleKey = (game.title ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const gameKey = `${game.id}:${titleKey}`;
if (gameKeys.has(gameKey)) errors.push(`${where}: duplicate package and title ${game.id}`);
gameKeys.add(gameKey);

  if (!game.title?.trim()) errors.push(`${where}: missing title`);

  for (const alias of game.aliases ?? []) {
    if (typeof alias !== 'string' || !alias.trim())
      errors.push(`${where}: invalid alias`);
  }

  if (!CatalogURLs.valid(game.coverImage, 'coverImage'))
    errors.push(`${where}: invalid cover URL`);
  for (const [field, url] of Object.entries(game.links ?? {})) {
    if (!CatalogURLs.valid(url, field))
      errors.push(`${where}: invalid ${field} source URL`);
  }

  if (!game.size || typeof game.size !== 'object')
    errors.push(`${where}: missing size object`);
  else for (const field of ['game', 'update', 'dlc']) {
    const value = game.size[field];
    if (typeof value !== 'string' || (value !== '' && value !== 'Unknown' &&
        !/^\d+(?:\.\d+)? (?:GB|MB)$/.test(value)))
      errors.push(`${where}: invalid size.${field} ${JSON.stringify(value)}`);
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`✓ ${games.length} entries validated`);

// ---------- Mirror-link catalog and status report ----------

const linkHealthModule = await import('../assets/js/link-health.js');
const health = linkHealthModule.LinkHealth || linkHealthModule.default;

const linkErrors = [];
const datePattern = /^\d{4}-\d{2}-\d{2}(?:T[0-9:.]+Z)?$/;
const gameIds = new Set(games.map(g => g.id));

let linkFile = null;
try {
  linkFile = JSON.parse(readFileSync('data/package-links.json', 'utf8'));
} catch (error) {
  linkErrors.push(`data/package-links.json: ${error.message}`);
}
if (linkFile) {
  if (!linkFile.games || typeof linkFile.games !== 'object') {
    linkErrors.push('data/package-links.json: missing games map');
  } else {
    for (const [id, record] of Object.entries(linkFile.games)) {
      if (!gameIds.has(id)) linkErrors.push(`package-links: unknown game ${id}`);
      if (!Array.isArray(record.links)) {
        linkErrors.push(`package-links ${id}: links must be an array`);
        continue;
      }
      if (!Array.isArray(record.sourcePages)) {
        linkErrors.push(`package-links ${id}: sourcePages must be an array`);
      }
      for (const source of record.sourcePages ?? []) {
        if (!['pkgps4', 'dlpsgame', 'superpsx'].some(field => CatalogURLs.valid(source, field)))
          linkErrors.push(`package-links ${id}: invalid source page ${source}`);
      }
      for (const link of record.links) {
        if (!CatalogURLs.validMirrorUrl(link.url)) {
          linkErrors.push(`package-links ${id}: invalid mirror URL ${link.url}`);
          continue;
        }
        const provider = CatalogURLs.mirrorProviderFor(link.url);
        if (link.provider !== provider) {
          linkErrors.push(`package-links ${id}: provider mismatch ${link.provider} vs ${provider} for ${link.url}`);
        }
        if (link.part !== null && !(Number.isInteger(link.part) && link.part > 0)) {
          linkErrors.push(`package-links ${id}: invalid part ${link.part}`);
        }
        if (!['Game', 'Update', 'DLC'].includes(link.kind)) {
          linkErrors.push(`package-links ${id}: invalid kind ${link.kind}`);
        }
        if (!health.STATUSES.includes(link.status)) {
          linkErrors.push(`package-links ${id}: invalid status ${link.status}`);
        }
        if (link.lastChecked !== null && !datePattern.test(link.lastChecked)) {
          linkErrors.push(`package-links ${id}: invalid lastChecked ${link.lastChecked}`);
        }
      }
    }
  }
}

let statusFile = null;
try {
  statusFile = JSON.parse(readFileSync('data/links-status.json', 'utf8'));
} catch (error) {
  linkErrors.push(`data/links-status.json: ${error.message}`);
}
if (statusFile) {
  if (!statusFile.games || typeof statusFile.games !== 'object') {
    linkErrors.push('links-status: missing games map');
  } else {
    for (const [id, record] of Object.entries(statusFile.games)) {
      if (!gameIds.has(id)) linkErrors.push(`links-status: unknown game ${id}`);
      if (!record.links || typeof record.links !== 'object') {
        linkErrors.push(`links-status ${id}: missing links map`);
        continue;
      }
      for (const [url, info] of Object.entries(record.links)) {
        if (!CatalogURLs.validMirrorUrl(url)) {
          linkErrors.push(`links-status ${id}: invalid URL ${url}`);
        }
        if (!health.STATUSES.includes(info.status)) {
          linkErrors.push(`links-status ${id}: invalid status ${info.status} for ${url}`);
        }
        if (!info.lastChecked || !datePattern.test(info.lastChecked)) {
          linkErrors.push(`links-status ${id}: missing or invalid lastChecked for ${url}`);
        }
        if (info.redirectedTo && !(CatalogURLs.validRedirectTarget(info.redirectedTo) ||
            CatalogURLs.validMirrorUrl(info.redirectedTo))) {
          linkErrors.push(`links-status ${id}: invalid redirectedTo ${info.redirectedTo}`);
        }
      }
    }
  }
}

if (linkErrors.length) {
  console.error(linkErrors.join('\n'));
  process.exit(1);
}
console.log(`✓ ${Object.keys(linkFile?.games || {}).length} mirror link records validated`);
console.log(`✓ ${Object.keys(statusFile?.games || {}).length} link status records validated`);

// ---------- DLC and update database (data/extras.json) ----------

const extraErrors = [];
let extrasFile = null;
try {
  extrasFile = JSON.parse(readFileSync('data/extras.json', 'utf8'));
} catch (error) {
  extraErrors.push(`data/extras.json: ${error.message}`);
}

const REGIONS = new Set(['USA', 'EUR', 'JPN', 'ASIA']);
const SOURCE_FIELD = { pkgps4: 'pkgps4', dlpsgame: 'dlpsgame', superpsx: 'superpsx' };
const sizePattern = /^\d+(?:\.\d+)? (?:GB|MB)$/;
const updateFirmwarePattern = /^(?:Fix [\d./xX ]+|[\d.]+(?:\+)?)$/;

function checkExtraCommon(kind, id, record, seenIds, mapName) {
  const where = `${mapName} ${id}`;
  if (seenIds.has(id)) extraErrors.push(`${where}: duplicate id`);
  seenIds.add(id);
  if (typeof record.id !== 'string' || record.id !== id) extraErrors.push(`${where}: id mismatch`);
  if (!gameIds.has(record.gameId)) extraErrors.push(`${where}: unknown base game ${record.gameId}`);
  if (!/^[A-Z]{4}\d{5}-(?:update|dlc)-/.test(id)) extraErrors.push(`${where}: unstable id`);
  if (record.region !== null && !REGIONS.has(record.region)) extraErrors.push(`${where}: invalid region ${record.region}`);
  if (record.size !== null && !sizePattern.test(record.size)) extraErrors.push(`${where}: invalid size ${record.size}`);
  if (record.source !== undefined && !SOURCE_FIELD[record.source]) extraErrors.push(`${where}: invalid source ${record.source}`);
  if (record.sourcePage !== null && record.source !== undefined && record.sourcePage !== undefined) {
    const field = SOURCE_FIELD[record.source];
    if (field && !CatalogURLs.valid(record.sourcePage, field)) extraErrors.push(`${where}: invalid sourcePage ${record.sourcePage}`);
  }
  if (!Array.isArray(record.links)) {
    extraErrors.push(`${where}: links must be an array`);
    return;
  }
  for (const link of record.links) {
    if (!CatalogURLs.validMirrorUrl(link.url)) {
      extraErrors.push(`${where}: invalid mirror URL ${link.url}`);
      continue;
    }
    if (link.provider !== CatalogURLs.mirrorProviderFor(link.url)) {
      extraErrors.push(`${where}: provider mismatch ${link.provider}`);
    }
    if (link.part !== null && !(Number.isInteger(link.part) && link.part > 0)) {
      extraErrors.push(`${where}: invalid part ${link.part}`);
    }
    if (!health.STATUSES.includes(link.status)) extraErrors.push(`${where}: invalid status ${link.status}`);
    if (link.lastChecked !== null && !datePattern.test(link.lastChecked)) {
      extraErrors.push(`${where}: invalid lastChecked ${link.lastChecked}`);
    }
  }
  if (kind === 'update') {
    if (!/^\d+(?:\.\d+)+$/.test(record.version ?? '')) extraErrors.push(`${where}: invalid version ${record.version}`);
    if (record.firmware !== null && !updateFirmwarePattern.test(record.firmware)) {
      extraErrors.push(`${where}: invalid firmware ${record.firmware}`);
    }
    if (!id.includes(`-update-`) || !id.includes(`-${record.version}-`)) extraErrors.push(`${where}: id does not carry the version`);
  } else if (kind === 'dlc') {
    if (typeof record.name !== 'string' || !record.name.trim()) extraErrors.push(`${where}: missing DLC name`);
    if (record.count !== null && !(Number.isInteger(record.count) && record.count > 0)) {
      extraErrors.push(`${where}: invalid count ${record.count}`);
    }
  }
}

if (extrasFile) {
  const { games: extraGames, updates: extraUpdates, dlc: extraDlc } = extrasFile;
  if (!extraGames || typeof extraGames !== 'object') extraErrors.push('extras: missing games map');
  if (!extraUpdates || typeof extraUpdates !== 'object') extraErrors.push('extras: missing updates map');
  if (!extraDlc || typeof extraDlc !== 'object') extraErrors.push('extras: missing dlc map');

  if (extraUpdates && typeof extraUpdates === 'object') {
    const seen = new Set();
    for (const [id, record] of Object.entries(extraUpdates)) {
      checkExtraCommon('update', id, record, seen, 'extras.updates');
    }
  }
  if (extraDlc && typeof extraDlc === 'object') {
    const seen = new Set();
    for (const [id, record] of Object.entries(extraDlc)) {
      checkExtraCommon('dlc', id, record, seen, 'extras.dlc');
    }
  }
  if (extraGames && typeof extraGames === 'object') {
    for (const [id, record] of Object.entries(extraGames)) {
      if (!gameIds.has(id)) extraErrors.push(`extras.games: unknown game ${id}`);
      if (!Array.isArray(record.updates)) extraErrors.push(`extras.games ${id}: updates must be an array`);
      if (!Array.isArray(record.dlc)) extraErrors.push(`extras.games ${id}: dlc must be an array`);
      for (const updateId of record.updates ?? []) {
        const target = extraUpdates?.[updateId];
        if (!target) extraErrors.push(`extras.games ${id}: dangling update ${updateId}`);
        else if (target.gameId !== id) extraErrors.push(`extras.games ${id}: update ${updateId} belongs to ${target.gameId}`);
      }
      for (const dlcId of record.dlc ?? []) {
        const target = extraDlc?.[dlcId];
        if (!target) extraErrors.push(`extras.games ${id}: dangling dlc ${dlcId}`);
        else if (target.gameId !== id) extraErrors.push(`extras.games ${id}: dlc ${dlcId} belongs to ${target.gameId}`);
      }
    }
    // Every update/DLC record must be reachable from its base game's list.
    if (extraUpdates) for (const [id, record] of Object.entries(extraUpdates)) {
      if (!(extraGames[record.gameId]?.updates || []).includes(id)) extraErrors.push(`extras.updates ${id}: not listed under ${record.gameId}`);
    }
    if (extraDlc) for (const [id, record] of Object.entries(extraDlc)) {
      if (!(extraGames[record.gameId]?.dlc || []).includes(id)) extraErrors.push(`extras.dlc ${id}: not listed under ${record.gameId}`);
    }
  }
}

if (extraErrors.length) {
  console.error(extraErrors.join('\n'));
  process.exit(1);
}
console.log(`✓ ${Object.keys(extrasFile?.updates || {}).length} update records validated`);
console.log(`✓ ${Object.keys(extrasFile?.dlc || {}).length} DLC records validated`);
