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
