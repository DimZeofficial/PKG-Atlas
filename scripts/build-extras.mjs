// Build data/extras.json — DLC packs and game updates published on the cached
// source pages, keyed to their base game with stable IDs.
//
//   node scripts/build-extras.mjs            # parse caches and write data/extras.json
//   node scripts/build-extras.mjs --dry-run  # report counts only
//
// Inputs (offline caches):
//   .cache-harvest/dlpsgame.json   base64 "data-payload" blocks; <p> lines labelled
//                                  "Game + Update 1.23 ... + DLC", "DLC (3)",
//                                  "DLC Content" with the download anchors inline
//   .cache-sizes/size-cache.json   cached PKGPS4 pages; region blocks
//                                  "CUSAxxxxx – USA:" listing
//                                  "Update 1.04 (Fix 5.05) (PKG - 291 MB)",
//                                  "DLC (PKG - 5.25 MB)" with their anchors
//
// Every record is tied to a base game by the CUSA/PPSA code of the block it was
// read from, so an update listed inside a different region block is associated
// with that region's base entry and never merged into another game.
// Nothing is inferred: fields are taken from the block text or left null.
//
// Stable IDs:
//   update: <baseGameId>-update-<kind>-<version>-<region>
//           kind: "base" for the retail update, "fix" for a backport / FW-fix build
//   dlc:    <baseGameId>-dlc-<slug>
//
// Output: { "generatedAt", "games": { "<gameId>": { "updates": [...], "dlc": [...] } },
//   "dlc": { "<dlcId>": ... }, "updates": { "<updateId>": ... } }
// A game with no published DLC/updates keeps empty arrays.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const DB_FILE = 'data/games.json';
const OUT_FILE = 'data/extras.json';
const HARVEST_FILE = '.cache-harvest/dlpsgame.json';
const SIZE_CACHE_FILE = '.cache-sizes/size-cache.json';

const CODE_RE = /\b((?:CUSA|PPSA)\d{5})\b/g;

function decodeEntities(value) {
  let out = String(value ?? '');
  for (let pass = 0; pass < 3; pass++) {
    const next = out
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#8211;/g, '–')
      .replace(/&#8217;/g, "'");
    if (next === out) break;
    out = next;
  }
  return out;
}

function decodePayloadHtml(html) {
  const m = /data-payload="([^"]+)"/.exec(html);
  if (m) {
    try {
      return Buffer.from(m[1].replace(/&amp;/g, '&'), 'base64').toString('utf8');
    } catch { /* malformed payload */ }
  }
  return html;
}

function htmlToLines(html) {
  return decodeEntities(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function regionOf(text) {
  const upper = text.toUpperCase();
  if (/\bUSA\b/.test(upper)) return 'USA';
  if (/\bEUR\b/.test(upper)) return 'EUR';
  if (/\bJPN\b/.test(upper)) return 'JPN';
  if (/\bASIA\b/.test(upper)) return 'ASIA';
  return null;
}

function extractFirmware(text) {
  // "(Fix 5.05/6.72/7.02/7.55/9.00)" or "(10.00+)" or "FW 9.00"
  const fix = /\(Fix\s*([\d.\/xX ]+)\)/.exec(text);
  if (fix) {
    return 'Fix ' + fix[1].trim().replace(/\s+/g, ' ').replace(/\.xx/gi, '.xx');
  }
  const fw = /\((\d+\.\d+\+?)\)/.exec(text);
  if (fw) return fw[1].trim();
  const fwWord = /FW\s*(\d+\.\d+\+?)/.exec(text);
  if (fwWord) return fwWord[1];
  return null;
}

function versionOf(text) {
  const m = /\bUpdate\s+v?(\d+(?:\.\d+)+)\b/i.exec(text);
  return m ? m[1] : null;
}

function isFixBuild(text) {
  return /\(Fix\b/i.test(text) || /\bBackport\b/i.test(text);
}

function sizeOf(text) {
  const m = /\(\s*PKG\s*[–-]\s*~?([\d.]+)\s*(GB|MB)\s*\)/i.exec(text);
  if (!m) return null;
  return `${m[1]} ${m[2].toUpperCase()}`;
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'pack';
}

function normalizeName(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Anchor URLs from an HTML fragment, only file-host links (same allowlist as
// scripts/build-links.mjs, kept in sync through assets/js/security.js at runtime).
const FILE_HOSTS = new Set([
  '1fichier.com', 'filecrypt.cc', 'filecrypt.co', 'akirabox.com', 'akirabox.to',
  'mediafire.com', 'vikingfile.com', 'rootz.so', 'mega.nz', 'mega.io',
  'terabox.com', 'pixeldrain.com', 'gofile.io', 'drive.google.com', 'qiwi.gg',
  'ranoz.gg', 'buzzheavier.com', 'uptobox.com', 'datanodes.to', 'filekeeper.net'
]);

function cleanHost(host) {
  return host.toLowerCase().replace(/^www\./, '');
}

function linksFromFragment(fragment) {
  const out = [];
  const seen = new Set();
  for (const m of String(fragment).matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let raw = decodeEntities(m[1]).trim();
    if (!/^https?:\/\//i.test(raw)) continue;
    raw = raw.replace(/[\r\n\t]+/g, '');
    let url;
    try {
      url = new URL(raw);
    } catch { continue; }
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (!FILE_HOSTS.has(cleanHost(url.hostname))) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    out.push({ url: url.href, label: decodeEntities(m[2]).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || null });
  }
  return out;
}

// "part 1" / "Part 2" anchors are one package split across parts; the rest are
// separate mirrors. Keep the same provider naming the Phase 1 link catalog uses.
const PROVIDER_BY_HOST = {
  '1fichier.com': '1fichier', 'filecrypt.cc': 'FileCrypt', 'filecrypt.co': 'FileCrypt',
  'akirabox.com': 'AkiraBox', 'akirabox.to': 'AkiraBox', 'mediafire.com': 'MediaFire',
  'vikingfile.com': 'VikingFile', 'rootz.so': 'Rootz', 'mega.nz': 'MEGA', 'mega.io': 'MEGA',
  'terabox.com': 'TeraBox', 'pixeldrain.com': 'Pixeldrain', 'gofile.io': 'Gofile',
  'drive.google.com': 'Google Drive', 'qiwi.gg': 'Qiwi', 'ranoz.gg': 'Ranoz',
  'buzzheavier.com': 'BuzzHeavier', 'uptobox.com': 'Uptobox', 'datanodes.to': 'Datanodes',
  'filekeeper.net': 'FileKeeper'
};

function mirrorRecords(fragment) {
  const links = linksFromFragment(fragment);
  let partCounter = 0;
  return links.map(link => {
    const isPart = /^(?:part|pt|link)\s*\d+$/i.test(link.label || '');
    if (isPart) partCounter++;
    else partCounter = 0;
    let host = '';
    try { host = cleanHost(new URL(link.url).hostname); } catch { /* ignore */ }
    return {
      url: link.url,
      provider: PROVIDER_BY_HOST[host] || host || 'External',
      part: isPart ? partCounter : null,
      label: link.label,
      status: 'Unchecked',
      lastChecked: null
    };
  });
}

// ---- DLPSGAME ---------------------------------------------------------------

function isUpdateLine(text) {
  return /\bUpdate\s+v?\d+(?:\.\d+)+\b/i.test(text) || /\bOnly\s+Update\b/i.test(text);
}

function isDlcLine(text) {
  return /(?:^|\+|\s)(?:\bAll\s+)?\bDLC(?:s|\s+v\d+|\s*\([^)]*\))*(?:\s+Content(?:s)?)?(?:\s*:|\s*$)/i.test(text)
    && !isUpdateLine(text);
}

// Lines of a DLPSGAME payload: <p> paragraphs, one download section each.
function parseDlpsgamePost(post) {
  const html = post?.content?.rendered || '';
  if (!html) return null;
  const payload = decodePayloadHtml(html);
  const paragraphs = (payload.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || []);
  const pageUrl = post.link || `https://dlpsgame.com/${post.slug}/`;
  const updates = [];
  const dlc = [];
  const region = regionOf(htmlToLines(payload).join(' '));
  let postCodes = [];
  for (const p of paragraphs) {
    const codes = [...p.matchAll(CODE_RE)].map(m => m[1]);
    if (codes.length && !postCodes.length) postCodes = codes;
  }

  for (const p of paragraphs) {
    const text = htmlToLines(p).join(' ');
    if (!text) continue;
    const paragraphCodes = [...p.matchAll(CODE_RE)].map(m => m[1]);
    const codes = paragraphCodes.length ? paragraphCodes : postCodes;
    if (!codes.length) continue;

    const updateMatch = /\bUpdate\s+v?(\d+(?:\.\d+)+)\b/i.exec(text);
    const isUpdate = Boolean(updateMatch);
    const isDlc = !isUpdate && isDlcLine(text);
    if (!isUpdate && !isDlc) continue;

    // Anchors in the "Download" portal point at the same release without a file
    // host; the file-host anchors (if any) sit after the line's colon.
    const fragment = p.replace(/^[\s\S]*?(?:\bUpdate\b|\bDLC\b)[^<]*:/i, '');
    const links = mirrorRecords(fragment);
    const code = codes[0];

    if (isUpdate) {
      const version = updateMatch[1];
      const firmware = extractFirmware(text);
      // Backport / FW-fix builds are labelled either in the text or in the
      // file names they were published with (v1.01_BACKPORT, _FIX_, ...).
      const fix = isFixBuild(text) ||
        links.some(l => /backport|[_\-]fix[\-_\d]/i.test(l.url.split('/').pop() || ''));
      updates.push({
        id: `${code}-update-${fix ? 'fix' : 'base'}-${version}-${region || 'UNK'}`,
        gameId: code,
        version,
        kind: fix ? 'FW-fix build' : 'Retail update',
        firmware,
        region,
        size: sizeOf(text),
        label: text.slice(0, 120),
        source: 'dlpsgame',
        sourcePage: pageUrl,
        links
      });
      continue;
    }

    const labelMatch = /((?:\bAll\s+)?\bDLC(?:s|\s+v\d+|\s*\([^)]*\))*(?:\s+Content(?:s)?)?)/i.exec(text);
    const label = (labelMatch ? labelMatch[1] : 'DLC').trim().replace(/\s*:\s*$/, '');
    const packName = /content/i.test(label) ? 'DLC Content' : label;
    const count = /\((\d+)\)/.exec(label);
    dlc.push({
      id: `${code}-dlc-${slugify(packName)}`,
      gameId: code,
      name: packName,
      count: count ? Number(count[1]) : null,
      region,
      size: sizeOf(text),
      source: 'dlpsgame',
      sourcePage: pageUrl,
      links
    });
  }
  return { pageUrl, codes: postCodes, region, updates, dlc };
}

// ---- PKGPS4 -----------------------------------------------------------------

// Split the HTML of one region block into item chunks: every anchor that starts
// with "Update ..." / "DLC ..." is its own item (the anchor text is the label).
const stripLabelSuffix = label => label
  .replace(/\((?:CUSA|PPSA)\d{5}[^)]*\)/gi, ' ')
  .replace(/\(\s*PKG\s*(?:[–-][^)]*)?\)/gi, ' ')
  .replace(/\(@[^)]*\)/g, ' ')
  .replace(/\(\s*\)/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function parsePkgps4Page(html, pageUrl) {
  const updates = [];
  const dlc = [];
  // Region headings carry the code: "CUSA12345 – USA:".
  const headingRe = /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi;
  const headings = [];
  let hm;
  while ((hm = headingRe.exec(html))) {
    const headText = decodeEntities(hm[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const code = /((?:CUSA|PPSA)\d{5})\s*[–-]\s*(USA|EUR|JPN|ASIA)/i.exec(headText);
    if (code) {
      headings.push({ code: code[1].toUpperCase(), region: code[2].toUpperCase(), start: hm.index, bodyStart: headingRe.lastIndex });
    }
  }
  for (let i = 0; i < headings.length; i++) {
    const heading = headings[i];
    const end = i + 1 < headings.length ? headings[i + 1].start : html.length;
    const body = html.slice(heading.bodyStart, end);

    // Anchors whose *text* names an update or DLC (ducumon-linked pages carry
    // the label in the anchor text; plain pages put it in the text before the
    // anchor). Both end up as one chunk per item.
    const chunks = [];
    for (const am of body.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const label = decodeEntities(am[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (!/^(?:Update\b|DLC\b)/i.test(label)) continue;
      let href = decodeEntities(am[1]).trim();
      try { href = new URL(href, 'https://www.pkgps4.click/').href; } catch { continue; }
      const host = cleanHost(new URL(href).hostname);
      const isPortal = host === 'ducumon.click' || host === 'pkgps4.click' || host === 'superpsx.com';
      chunks.push({ label, href, host, isPortal });
    }
    for (const chunk of chunks) {
      const label = chunk.label;
      const update = /^Update\s+v?(\d+(?:\.\d+)+)/i.exec(label);
      const isDlc = !update && /^DLC\b/i.test(label);
      if (!update && !isDlc) continue;
      // Portal links are source links, not file mirrors; the phase 1 link
      // catalog already keeps them as sourcePages. Records without a direct
      // file-host link keep an empty links list (never a fabricated mirror).
      const links = [];
      if (!chunk.isPortal) {
        const rec = mirrorRecords(`<a href="${chunk.href}">${label}</a>`);
        links.push(...rec);
      }
      if (update) {
        const version = update[1];
        const fix = isFixBuild(label);
        updates.push({
          id: `${heading.code}-update-${fix ? 'fix' : 'base'}-${version}-${heading.region}`,
          gameId: heading.code,
          version,
          kind: fix ? 'FW-fix build' : 'Retail update',
          firmware: extractFirmware(label),
          region: heading.region,
          size: sizeOf(label),
          source: 'pkgps4',
          sourcePage: pageUrl,
          links
        });
        continue;
      }
      const suffix = stripLabelSuffix(label.replace(/^DLC\b/i, ''));
      const packName = suffix ? `DLC ${suffix}` : 'DLC';
      const count = /\((\d+)\)/.exec(label);
      dlc.push({
        id: `${heading.code}-dlc-${slugify(packName)}`,
        gameId: heading.code,
        name: packName,
        count: count ? Number(count[1]) : null,
        region: heading.region,
        size: sizeOf(label),
        source: 'pkgps4',
        sourcePage: pageUrl,
        links
      });
    }

    // Plain pages: "Update 1.04 (Fix 5.05) (PKG - 299 MB): <a>1fichier</a> - <a>mediafire</a>"
    // inside one <p>. Split the body into segments starting at each label so
    // every label owns exactly the anchors that follow it.
    const segments = [];
    const labelRe = /<(?:a|strong|b|span)\b[^>]*>|\bUpdate\s+v?\d+(?:\.\d+)+\b|\bDLC\b/gi;
    // Work on the decoded HTML, tokenising tags and label words in order.
    const bodyTokens = decodeEntities(body);
    const tokens = [];
    for (const tm of bodyTokens.matchAll(/<[^>]+>|[^<]+/g)) {
      const raw = tm[0];
      if (raw.startsWith('<')) {
        tokens.push({ type: 'tag', raw });
        continue;
      }
      // text may contain several labels: split it into pieces at label starts
      let offset = 0;
      const pieceRe = /\bUpdate\s+v?\d+(?:\.\d+)+\b|\bDLC\b/gi;
      let lm;
      while ((lm = pieceRe.exec(raw))) {
        if (lm.index > offset) tokens.push({ type: 'text', raw: raw.slice(offset, lm.index) });
        tokens.push({ type: 'label', raw: lm[0] });
        offset = lm.index + lm[0].length;
      }
      if (offset === 0) tokens.push({ type: 'text', raw });
      else if (offset < raw.length) tokens.push({ type: 'text', raw: raw.slice(offset) });
    }

    let current = null;
    const flush = () => {
      if (!current) return;
      const label = current.label;
      const chunkHtml = current.parts.join('');
      const update = /^Update\s+v?(\d+(?:\.\d+)+)/i.exec(label);
      const isDlc = !update && /^DLC\b/i.test(label);
      if (update || isDlc) {
        const links = mirrorRecords(chunkHtml);
        if (update) {
          const version = update[1];
          const fix = isFixBuild(label);
          updates.push({
            id: `${heading.code}-update-${fix ? 'fix' : 'base'}-${version}-${heading.region}`,
            gameId: heading.code,
            version,
            kind: fix ? 'FW-fix build' : 'Retail update',
            firmware: extractFirmware(label),
            region: heading.region,
            size: sizeOf(label),
            source: 'pkgps4',
            sourcePage: pageUrl,
            links
          });
        } else {
          const suffix = stripLabelSuffix(label.replace(/^DLC\b/i, ''));
          const packName = suffix ? `DLC ${suffix}` : 'DLC';
          const count = /\((\d+)\)/.exec(label);
          dlc.push({
            id: `${heading.code}-dlc-${slugify(packName)}`,
            gameId: heading.code,
            name: packName,
            count: count ? Number(count[1]) : null,
            region: heading.region,
            size: sizeOf(label),
            source: 'pkgps4',
            sourcePage: pageUrl,
            links
          });
        }
      }
      current = null;
    };

    for (const token of tokens) {
      if (token.type === 'label') {
        flush();
        current = { label: token.raw, parts: [], labelDone: false };
      } else if (token.type === 'text' && current && !current.labelDone) {
        const colon = token.raw.indexOf(':');
        if (colon === -1) {
          // continue the label: "(Fix 5.05) (PKG - 299 MB)"
          current.label += ' ' + token.raw.trim();
        } else {
          current.label += ' ' + token.raw.slice(0, colon).trim();
          current.labelDone = true;
          current.parts.push(token.raw.slice(colon + 1));
        }
      } else if (current) {
        current.parts.push(token.raw);
      }
    }
    flush();
  }
  return { updates, dlc };
}

// ---- merge ------------------------------------------------------------------

function dedupe(items) {
  const byId = new Map();
  for (const item of items) {
    const key = item.id;
    if (!byId.has(key)) {
      byId.set(key, { ...item, links: [...item.links] });
      continue;
    }
    const existing = byId.get(key);
    const seen = new Set(existing.links.map(l => l.url));
    for (const link of item.links) {
      if (seen.has(link.url)) continue;
      seen.add(link.url);
      existing.links.push(link);
    }
    // Prefer the first-known size/firmware; only fill blanks.
    if (!existing.size && item.size) existing.size = item.size;
    if (!existing.firmware && item.firmware) existing.firmware = item.firmware;
    if (existing.count == null && item.count != null) existing.count = item.count;
    if (!existing.sourcePage && item.sourcePage) existing.sourcePage = item.sourcePage;
  }
  return [...byId.values()];
}

export function buildExtras() {
  const doc = JSON.parse(readFileSync(DB_FILE, 'utf8'));
  const byCode = new Map();
  for (const game of doc.games) {
    const codes = [game.id, game.legacyId].filter(Boolean);
    for (const code of codes) if (!byCode.has(code)) byCode.set(code, game.id);
  }

  const updates = [];
  const dlc = [];
  let dlpsPosts = 0;

  if (existsSync(HARVEST_FILE)) {
    const posts = JSON.parse(readFileSync(HARVEST_FILE, 'utf8'));
    dlpsPosts = posts.length;
    for (const post of posts) {
      const parsed = parseDlpsgamePost(post);
      if (!parsed) continue;
      for (const u of parsed.updates) updates.push(u);
      for (const d of parsed.dlc) dlc.push(d);
    }
  }

  if (existsSync(SIZE_CACHE_FILE)) {
    const cache = JSON.parse(readFileSync(SIZE_CACHE_FILE, 'utf8'));
    const byId = new Map(doc.games.map(game => [game.id, game]));
    for (const [id, record] of Object.entries(cache)) {
      const html = record?.pkgps4?.html;
      if (!html) continue;
      const pageUrl = byId.get(id)?.links?.pkgps4 || record?.pkgps4?.url || null;
      const parsed = parsePkgps4Page(html, pageUrl);
      for (const u of parsed.updates) updates.push(u);
      for (const d of parsed.dlc) dlc.push(d);
    }
  }

  // Only keep records whose base game exists in the catalog.
  const allUpdates = dedupe(updates.filter(u => byCode.has(u.gameId)));
  const allDlc = dedupe(dlc.filter(d => byCode.has(d.gameId)));

  const byGame = new Map();
  const ensure = gameId => {
    if (!byGame.has(gameId)) byGame.set(gameId, { updates: [], dlc: [] });
    return byGame.get(gameId);
  };
  for (const u of allUpdates) ensure(u.gameId).updates.push(u.id);
  for (const d of allDlc) ensure(d.gameId).dlc.push(d.id);

  const updatesMap = {};
  for (const u of allUpdates) updatesMap[u.id] = u;
  const dlcMap = {};
  for (const d of allDlc) dlcMap[d.id] = d;
  const games = {};
  for (const game of doc.games) {
    const rec = ensure(game.id);
    games[game.id] = { updates: rec.updates, dlc: rec.dlc };
  }

  return {
    data: { generatedAt: new Date().toISOString(), games, updates: updatesMap, dlc: dlcMap },
    stats: {
      entries: doc.games.length,
      posts: dlpsPosts,
      updates: allUpdates.length,
      dlc: allDlc.length,
      gamesWithUpdates: Object.values(games).filter(g => g.updates.length).length,
      gamesWithDlc: Object.values(games).filter(g => g.dlc.length).length
    }
  };
}

async function main() {
  const { data, stats } = buildExtras();
  console.log(`entries=${stats.entries} posts=${stats.posts} updates=${stats.updates} dlc=${stats.dlc} gamesWithUpdates=${stats.gamesWithUpdates} gamesWithDlc=${stats.gamesWithDlc}`);
  if (!dryRun) {
    writeFileSync(OUT_FILE, `${JSON.stringify(data, null, 2)}\n`);
    console.log(`wrote ${OUT_FILE}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
