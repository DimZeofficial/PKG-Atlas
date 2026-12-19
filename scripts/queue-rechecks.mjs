#!/usr/bin/env node
// Turn recheck reports into recheck requests the CI checker will honour.
//
// A browser cannot fetch third-party file hosts, so a "recheck" or "broken
// link" report filed from the site becomes a GitHub issue. This script reads
// those issues and flags the links they name with recheckRequested, which is
// the flag scripts/check-links.mjs already selects on. The checker then
// re-verifies them on its next run and writes the real status back.
//
// Only links that the issue actually names are flagged. A report with no
// readable URL or no matching catalog entry is reported and skipped rather
// than guessed at.
//
// Usage:
//   gh issue list --label recheck-pending --state open --limit 200 \
//     --json number,title,body,labels > /tmp/recheck-issues.json
//   node scripts/queue-rechecks.mjs --issues=/tmp/recheck-issues.json
//   node scripts/queue-rechecks.mjs --issues=... --write
//
// Exits 0 even when nothing matched; a non-zero exit means the run failed.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const statusPath = join(root, 'data/links-status.json');

const args = process.argv.slice(2);
const write = args.includes('--write');
const issuesArg = (args.find(a => a.startsWith('--issues=')) || '').split('=')[1] || '';

if (!issuesArg) {
  console.error('usage: node scripts/queue-rechecks.mjs --issues=<file.json> [--write]');
  process.exit(1);
}

if (!existsSync(issuesArg)) {
  console.error(`no issue file at ${issuesArg}`);
  process.exit(1);
}

if (!existsSync(statusPath)) {
  console.error(`Missing ${statusPath} — run node scripts/build-links.mjs first`);
  process.exit(1);
}

// Report bodies arrive either from the issue templates or from the site's own
// prefilled body, so both `### Link` / `- **URL:** https://…` and GitHub's
// `### Link URL` / bare URL renderings have to work. Extracting every URL and
// every title ID from the body covers both.
const URL_RE = /https?:\/\/[^\s)<>"']+/g;
const ID_RE = /\b((?:CUSA|PPSA)\d{5})\b/gi;

/** Pull the distinct URLs and title IDs out of one issue body. */
function readIssue(body) {
  const text = String(body || '');
  const urls = new Set();
  for (const match of text.matchAll(URL_RE)) {
    urls.add(match[0].replace(/[.,;]+$/, ''));
  }
  const ids = new Set();
  for (const match of text.matchAll(ID_RE)) ids.add(match[1].toUpperCase());
  return { urls: [...urls], ids: [...ids] };
}

const statusDoc = JSON.parse(readFileSync(statusPath, 'utf8'));
statusDoc.games ||= {};

let issues;
try {
  issues = JSON.parse(readFileSync(issuesArg, 'utf8'));
} catch (error) {
  console.error(`could not parse ${issuesArg}: ${error.message}`);
  process.exit(1);
}

if (!Array.isArray(issues)) {
  console.error('issue file must be a JSON array');
  process.exit(1);
}

const stats = { issues: issues.length, flagged: 0, noUrl: 0, unknownId: 0, urlNotInCatalog: 0 };
const flaggedIssues = [];

for (const issue of issues) {
  const { urls, ids } = readIssue(issue.body);

  if (urls.length === 0) {
    stats.noUrl += 1;
    continue;
  }

  // Resolve which catalog entry the report is about: the title ID named in the
  // body when there is one, otherwise the entry that owns any named URL.
  const candidates = new Set();
  for (const id of ids) {
    if (statusDoc.games[id]) candidates.add(id);
  }
  if (candidates.size === 0) {
    for (const url of urls) {
      for (const [gameId, record] of Object.entries(statusDoc.games)) {
        if (record?.links && Object.prototype.hasOwnProperty.call(record.links, url)) {
          candidates.add(gameId);
          break;
        }
      }
    }
  }

  if (candidates.size === 0) {
    stats.unknownId += 1;
    continue;
  }

  let flaggedForIssue = 0;
  for (const gameId of candidates) {
    const links = statusDoc.games[gameId]?.links;
    if (!links) continue;
    for (const url of urls) {
      if (!Object.prototype.hasOwnProperty.call(links, url)) continue;
      links[url] = {
        ...links[url],
        recheckRequested: true,
        recheckIssue: issue.number || null,
        recheckReason: `Reported from the site (issue #${issue.number || '?'})`
      };
      flaggedForIssue += 1;
    }
  }

  if (flaggedForIssue === 0) {
    stats.urlNotInCatalog += 1;
    continue;
  }

  stats.flagged += flaggedForIssue;
  flaggedIssues.push(issue.number);
}

console.log(`issues read       ${stats.issues}`);
console.log(`links flagged     ${stats.flagged}`);
console.log(`skipped, no URL   ${stats.noUrl}`);
console.log(`skipped, no match ${stats.unknownId}`);
console.log(`skipped, not owned ${stats.urlNotInCatalog}`);
if (flaggedIssues.length > 0) {
  console.log(`issues to clear   ${flaggedIssues.join(', ')}`);
}

if (write) {
  statusDoc.recheckQueueAt = new Date().toISOString();
  writeFileSync(statusPath, `${JSON.stringify(statusDoc, null, 2)}\n`, 'utf8');
  console.log(`\nwrote ${statusPath}`);
} else {
  console.log('\ndry run. pass --write to apply.');
}