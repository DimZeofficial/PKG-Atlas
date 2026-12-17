// Build data/package-links.json — every external package link the catalog's
// source pages publish, with the provider that hosts it.
//
//   node scripts/build-links.mjs                # decode cached source pages and write data/package-links.json
//   node scripts/build-links.mjs --dry-run      # report counts only
//
// Inputs, both offline:
//   .cache-harvest/dlpsgame.json   DLPSGAME posts; download links sit in a base64
//                                  "data-payload" block (or plain anchors on a few posts)
//   .cache-sizes/size-cache.json   cached PKGPS4 / SuperPSX pages
//
// URL forms that are not bare package links are skipped: "dlpsgame.com/guide-...",
// "downloadgameps3.com" portals, torrent info-hash links, archive passwords.
// Only the file-host URLs that appear in the source pages are kept; nothing is
// constructed or guessed.
//
// Output: { "generatedAt": "...", "games": { "<game id>": { "links": [ { "url", "provider",
//   "part", "status", "lastChecked" } ], "sourcePages": [ ... ] } } }
// A game with no links discovered keeps the entry with an empty links list so
// downstream code can tell "checked, nothing published" from "not checked".

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const DB_FILE = 'data/games.json';
const OUT_FILE = 'data/package-links.json';
const HARVEST_FILE = '.cache-harvest/dlpsgame.json';
const SIZE_CACHE_FILE = '.cache-sizes/size-cache.json';

// Known third-party package providers. Order controls the display hint only.
const PROVIDERS = [
  ['1fichier.com', '1fichier'],
  ['filecrypt.cc', 'FileCrypt'],
  ['filecrypt.co', 'FileCrypt'],
  ['akirabox.com', 'AkiraBox'],
  ['akirabox.to', 'AkiraBox'],
  ['mediafire.com', 'MediaFire'],
  ['vikingfile.com', 'VikingFile'],
  ['rootz.so', 'Rootz'],
  ['mega.nz', 'MEGA'],
  ['mega.io', 'MEGA'],
  ['terabox.com', 'TeraBox'],
  ['pixeldrain.com', 'Pixeldrain'],
  ['gofile.io', 'Gofile'],
  ['drive.google.com', 'Google Drive'],
  ['qiwi.gg', 'Qiwi'],
  ['ranoz.gg', 'Ranoz'],
  ['buzzheavier.com', 'BuzzHeavier'],
  ['uptobox.com', 'Uptobox'],
  ['datanodes.to', 'Datanodes'],
  ['filekeeper.net', 'FileKeeper']
];
const PROVIDER_BY_HOST = new Map(PROVIDERS);

// Portals that list a game but are not themselves a package host. Their URL is
// kept as a source page, not as a download link.
const PORTAL_HOSTS = new Set([
  'downloadgameps3.com', 'downloadgameps3.net', 'dlpsgame.com', 'www.dlpsgame.com',
  'pkgps4.click', 'www.pkgps4.click', 'superpsx.com', 'www.superpsx.com',
  'ducumon.click', 'www.ducumon.click'
]);

const cleanHost = host => host.toLowerCase().replace(/^www\./, '');

function decodePayloadHtml(html) {
  const out = [];
  const m = /data-payload="([^"]+)"/.exec(html);
  if (m) {
    try {
      out.push(Buffer.from(m[1].replace(/&amp;/g, '&'), 'base64').toString('utf8'));
    } catch { /* malformed payload, skip */ }
  }
  // Some posts carry the anchors inline instead of a payload block.
  if (!m || out.length === 0) out.push(html);
  return out.join('\n');
}

// Decode the numeric character references WordPress sometimes leaves in hrefs
// (&#091; / &#093; around "[DLPSGAME.COM]" in MediaFire file names).
function decodeEntities(value) {
  let out = value;
  for (let pass = 0; pass < 3; pass++) {
    const next = out
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"');
    if (next === out) break;
    out = next;
  }
  return out;
}

function normalizeUrl(raw) {
  if (typeof raw !== 'string') return null;
  let value = decodeEntities(raw).trim();
  if (!/^https?:\/\//i.test(value)) return null;
  // Base64 and HTML sometimes wrap long URLs with embedded newlines.
  value = value.replace(/[\r\n\t]+/g, '');
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url;
  } catch { return null; }
}

function labelOf(anchorText) {
  const text = String(anchorText || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  // "part 1", "Part 2", "1/3", "Mirror", "Update" ...
  const part = /^(part|pt|link|mirror|update|dlc|game)\s*(\d+)?$/i.exec(text);
  if (part) {
    const kind = part[1].toLowerCase();
    return /^\d+$/.test(part[2] || '') ? `${kind} ${part[2]}` : kind;
  }
  return text.slice(0, 60);
}

function extractFromHtml(html) {
  const found = [];
  const anchors = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = /\bhref\s*=\s*"([^"]*)"/i.exec(m[1])
      || /\bhref\s*=\s*'([^']*)'/i.exec(m[1]);
    if (!href) continue;
    anchors.push({ href: href[1], text: m[2] });
  }
  const seen = new Set();
  anchors.forEach((anchor, index) => {
    const url = normalizeUrl(anchor.href);
    if (!url) return;
    const host = cleanHost(url.hostname);
    if (PORTAL_HOSTS.has(host)) {
      found.push({ url: url.href, source: true, host, text: labelOf(anchor.text), index });
      return;
    }
    const provider = PROVIDER_BY_HOST.get(host) || null;
    if (!provider) return;
    if (seen.has(url.href)) return;
    seen.add(url.href);
    found.push({ url: url.href, host, provider, text: labelOf(anchor.text), index });
  });
  return found;
}

// Turn ordered anchors into records. If the anchor text carries part numbers,
// neighbouring same-host links are one package split across parts; otherwise
// each link is its own package.
function assemble(html, pageUrl) {
  const anchors = extractFromHtml(html);
  const out = [];
  let partCounter = 0;
  for (const anchor of anchors) {
    if (anchor.source) continue;
    const tagged = /^(?:part|pt|link)\s*\d+$/i.test(anchor.text);
    const update = /^update\b/i.test(anchor.text);
    const dlc = /^dlc\b/i.test(anchor.text);
    if (tagged) partCounter++;
    else partCounter = 0;
    out.push({
      url: anchor.url,
      provider: anchor.provider,
      part: tagged ? partCounter : null,
      kind: update ? 'Update' : dlc ? 'DLC' : 'Game',
      label: anchor.text || null,
      status: 'Unchecked',
      lastChecked: null
    });
  }
  return out;
}

function collectDlpsgame() {
  if (!existsSync(HARVEST_FILE)) return { map: new Map(), posts: 0 };
  const posts = JSON.parse(readFileSync(HARVEST_FILE, 'utf8'));
  const map = new Map();
  for (const post of posts) {
    const html = post?.content?.rendered || '';
    if (!html) continue;
    const pageUrl = post.link || `https://dlpsgame.com/${post.slug}/`;
    const links = assemble(decodePayloadHtml(html), pageUrl);
    if (links.length) map.set(pageUrl, links);
  }
  return { map, posts: posts.length };
}

function collectCachedPages(doc) {
  if (!existsSync(SIZE_CACHE_FILE)) return new Map();
  const cache = JSON.parse(readFileSync(SIZE_CACHE_FILE, 'utf8'));
  const byId = new Map(doc.games.map(game => [game.id, game]));
  const map = new Map();
  for (const [id, record] of Object.entries(cache)) {
    const links = [];
    const pageUrls = new Set();
    for (const source of ['pkgps4', 'superpsx']) {
      const html = record?.[source]?.html;
      if (!html) continue;
      const pageUrl = byId.get(id)?.links?.[source] || null;
      if (pageUrl) pageUrls.add(pageUrl);
      for (const link of assemble(html, pageUrl)) links.push(link);
    }
    if (links.length) map.set(id, { links, pageUrls });
  }
  return map;
}

export function buildLinkData() {
  const doc = JSON.parse(readFileSync(DB_FILE, 'utf8'));
  const dlps = collectDlpsgame();
  const cached = collectCachedPages(doc);
  const games = {};
  const providerCounts = {};
  let withLinks = 0;
  let totalLinks = 0;

  for (const game of doc.games) {
    const byUrl = new Map();
    const sourcePages = new Set();
    const add = link => {
      if (byUrl.has(link.url)) return;
      byUrl.set(link.url, link);
    };
    const dlpsUrl = game.links?.dlpsgame;
    if (dlpsUrl && dlps.map.has(dlpsUrl)) {
      sourcePages.add(dlpsUrl);
      for (const link of dlps.map.get(dlpsUrl)) add(link);
    }
    const cacheRecord = cached.get(game.id);
    if (cacheRecord) {
      for (const url of cacheRecord.pageUrls) sourcePages.add(url);
      for (const link of cacheRecord.links) add(link);
    }
    const links = [...byUrl.values()];
    if (links.length) {
      withLinks++;
      totalLinks += links.length;
      for (const link of links) providerCounts[link.provider] = (providerCounts[link.provider] || 0) + 1;
    }
    games[game.id] = {
      links,
      sourcePages: [...sourcePages].filter(Boolean)
    };
  }
  return { data: { generatedAt: new Date().toISOString(), games }, stats: { entries: doc.games.length, withLinks, totalLinks, providerCounts } };
}

// Included when this module runs directly; importable otherwise.
export function mergeCheckResults(existing, results) {
  const games = structuredClone(existing.games || {});
  for (const result of results) {
    const record = games[result.id];
    if (!record) continue;
    for (const link of record.links) {
      const next = result.links?.[link.url];
      if (!next) continue;
      link.status = next.status;
      link.lastChecked = next.checkedAt || null;
      if (next.redirectedTo) link.redirectedTo = next.redirectedTo;
      else delete link.redirectedTo;
      if (next.reason) link.checkReason = next.reason;
      else delete link.checkReason;
    }
  }
  return { generatedAt: new Date().toISOString(), games };
}

async function main() {
  const args = process.argv.slice(2);
  const { data, stats } = buildLinkData();
  console.log(`entries=${stats.entries} withLinks=${stats.withLinks} totalLinks=${stats.totalLinks}`);
  console.log(Object.entries(stats.providerCounts).sort((a, b) => b[1] - a[1])
    .map(([p, n]) => `${p}=${n}`).join(' '));
  if (!dryRun) {
    writeFileSync(OUT_FILE, `${JSON.stringify(data, null, 2)}\n`);
    console.log(`wrote ${OUT_FILE}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
