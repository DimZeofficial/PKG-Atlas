// Automated link checker for third-party package mirrors.
//
//   node scripts/check-links.mjs                    # check a batch, write status report
//   node scripts/check-links.mjs --limit=500        # cap links checked this run
//   node scripts/check-links.mjs --game=CUSA00001   # restrict to one game
//   node scripts/check-links.mjs --all              # check every link (slow)
//   node scripts/check-links.mjs --dry-run          # report only, no writes
//
// Input: data/package-links.json (links discovered by scripts/build-links.mjs).
// Output: data/links-status.json — per-game, per-URL check record.
//
// Classification rules, in line with the request that blocked requests are
// never marked broken:
//   2xx final response, no cross-host redirect            -> Working
//   2xx final response after a redirect (any hop)          -> Redirected
//   404, 410                                               -> Broken
//   403, 429, 5xx, timeout, DNS/TLS failure, bot wall      -> Unchecked (kept as-is)
// Anything ambiguous stays Unchecked with a reason. Only unambiguous answers
// from the host move a link out of Unchecked.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { CatalogURLs } from '../assets/js/security.js';

const args = process.argv.slice(2);
const LIMIT = Number((args.find(a => a.startsWith('--limit=')) || '').split('=')[1] || 0);
const GAME = (args.find(a => a.startsWith('--game=')) || '').split('=')[1] || '';
const ALL = args.includes('--all');
const DRY = args.includes('--dry-run');
const LINKS_FILE = 'data/package-links.json';
const STATUS_FILE = 'data/links-status.json';
const TIMEOUT_MS = 12000;
const MAX_REDIRECTS = 5;
const CONCURRENCY = 8;

// Hosts whose responses are dominated by bot protection. Their 403/429/timeout
// answers mean "blocked", never "broken".
const BOT_WALL_HOSTS = new Set(['filecrypt.cc', 'filecrypt.co', 'dlpsgame.com']);

// A response that looks like a challenge/bot wall regardless of status.
function looksLikeChallenge(body, headers) {
  if (headers.get('cf-mitigated') === 'challenge') return true;
  if (!body) return false;
  const sample = body.slice(0, 4000).toLowerCase();
  return /just a moment|cf-chl-|challenge-platform|verify you are human|access denied|captcha|attention required/.test(sample);
}

// MediaFire answers a dead file with a 302 to /error.php?errno=320 (or 386,
// 387), which lands on a 404 page. Treat that redirect target as Broken.
function isDeadMediafireRedirect(url) {
  try {
    const parsed = new URL(url);
    return /(^|\.)mediafire\.com$/.test(parsed.hostname) &&
      /^\/error\.php/.test(parsed.pathname) &&
      /[?&]errno=(?:320|386|387)(?:&|$)/.test(parsed.search);
  } catch { return false; }
}

function classify({ status, finalUrl, originalUrl, redirected, timedOut, error, body, headers }) {
  if (timedOut) return { status: 'Unchecked', reason: 'Timed out — host did not answer in time' };
  if (error) return { status: 'Unchecked', reason: `Request failed: ${error}` };
  const code = Number(status);
  if (!code) return { status: 'Unchecked', reason: 'No HTTP response' };
  if (looksLikeChallenge(body, headers)) return { status: 'Unchecked', reason: `Blocked by host (HTTP ${code})` };
  if (isDeadMediafireRedirect(finalUrl)) {
    return { status: 'Broken', reason: `MediaFire says the file was removed (HTTP ${code})` };
  }
  if (code === 404 || code === 410) return { status: 'Broken', reason: `Host says not found (HTTP ${code})` };
  if (code === 403 || code === 429) return { status: 'Unchecked', reason: `Blocked or rate-limited (HTTP ${code})` };
  if (code >= 500) return { status: 'Unchecked', reason: `Host error (HTTP ${code})` };
  if (code >= 300 && code < 400) {
    return { status: 'Redirected', reason: `Redirects to ${finalUrl}`, redirectedTo: finalUrl };
  }
  if (code >= 200 && code < 300) {
    if (redirected && finalUrl !== originalUrl) {
      // A host that redirects to a different host (e.g. akirabox.com ->
      // akirabox.to, vikingfile.com -> vik1ngf1le.online) is still alive;
      // record the redirect target for display.
      return { status: 'Redirected', reason: `Redirects to ${finalUrl}`, redirectedTo: finalUrl };
    }
    return { status: 'Working', reason: null };
  }
  return { status: 'Unchecked', reason: `Unexpected HTTP ${code}` };
}

async function checkOne(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const headers = {
    'user-agent': 'PKG-Atlas-LinkChecker/1.0 (+https://github.com/DimZeofficial/PKG-Atlas)',
    accept: 'text/html,application/xhtml+xml,*/*;q=0.8'
  };
  try {
    let current = url;
    let redirected = false;
    let last;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      last = await fetch(current, { method: 'GET', redirect: 'manual', signal: controller.signal, headers });
      if (last.status >= 300 && last.status < 400) {
        const loc = last.headers.get('location');
        if (loc) {
          const next = new URL(loc, current).href;
          // Only follow redirects to http(s) URLs.
          if (!/^https?:/i.test(next)) {
            return { status: 'Unchecked', reason: `Redirects to unsupported URL ${next}` };
          }
          if (next !== current) redirected = true;
          current = next;
          if (hop === MAX_REDIRECTS) {
            return { status: 'Redirected', reason: `Too many redirects, last target ${current}`, redirectedTo: current };
          }
          continue;
        }
      }
      break;
    }
    // Only 2xx bodies are read (for challenge-page detection); 3xx/4xx
    // responses stop at the redirect hop and are classified from status.
    const body = last.status >= 200 && last.status < 300 ? await last.text().catch(() => '') : '';
    const result = classify({
      status: last.status,
      finalUrl: current,
      originalUrl: url,
      redirected,
      body,
      headers: last.headers
    });
    if (result.status !== 'Redirected') delete result.redirectedTo;
    return result;
  } catch (err) {
    if (err?.name === 'AbortError') return { status: 'Unchecked', reason: 'Timed out — host did not answer in time' };
    const cause = err?.cause?.code || err?.cause?.message;
    return { status: 'Unchecked', reason: `Request failed: ${cause || err?.message || err}` };
  } finally {
    clearTimeout(timer);
  }
}

async function mapPool(items, worker, concurrency) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function main() {
  if (!existsSync(LINKS_FILE)) {
    console.error(`Missing ${LINKS_FILE} — run node scripts/build-links.mjs first`);
    process.exit(1);
  }
  const linksDoc = JSON.parse(readFileSync(LINKS_FILE, 'utf8'));
const statusDoc = existsSync(STATUS_FILE) ? JSON.parse(readFileSync(STATUS_FILE, 'utf8')) : { generatedAt: null, games: {} };
  statusDoc.games ||= {};

  const jobs = [];
  for (const [gameId, record] of Object.entries(linksDoc.games || {})) {
    if (GAME && gameId !== GAME) continue;
    for (const link of record.links || []) {
      if (!CatalogURLs.validMirrorUrl(link.url)) continue;
      const prior = statusDoc.games?.[gameId]?.links?.[link.url];
      const needsCheck = ALL || !prior || prior.status === 'Unchecked' || prior.recheckRequested;
      if (!needsCheck) continue;
      jobs.push({ gameId, url: link.url });
      if (!ALL && LIMIT && jobs.length >= LIMIT) break;
    }
    if (!ALL && LIMIT && jobs.length >= LIMIT) break;
  }

  console.log(`links to check: ${jobs.length}${ALL ? ' (all)' : LIMIT ? ` (limit ${LIMIT})` : ' (unchecked only)'}`);
  if (DRY || jobs.length === 0) {
    console.log('nothing written');
    return;
  }

  const startedAt = new Date().toISOString();
  const results = await mapPool(jobs, async job => ({ ...job, result: await checkOne(job.url) }), CONCURRENCY);

  statusDoc.generatedAt = startedAt;
  statusDoc.games ||= {};
  const counts = { Working: 0, Broken: 0, Redirected: 0, Unchecked: 0 };
  for (const { gameId, url, result } of results) {
    counts[result.status] = (counts[result.status] || 0) + 1;
    statusDoc.games[gameId] ||= { links: {} };
    statusDoc.games[gameId].links[url] = {
      status: result.status,
      lastChecked: today(),
      checkedAt: startedAt,
      reason: result.reason || null,
      redirectedTo: result.redirectedTo || null
    };
    if (result.status === 'Broken') {
      statusDoc.games[gameId].links[url].brokenCount =
        (statusDoc.games[gameId].links[url].brokenCount || 0) + 1;
    }
  }
  // Prune games that no longer exist in the link catalog.
  for (const gameId of Object.keys(statusDoc.games)) {
    if (!linksDoc.games?.[gameId]) delete statusDoc.games[gameId];
  }
  writeFileSync(STATUS_FILE, `${JSON.stringify(statusDoc, null, 2)}\n`);
  console.log(`checked ${results.length}: ${JSON.stringify(counts)}`);
  console.log(`wrote ${STATUS_FILE}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}

export { classify, checkOne };
