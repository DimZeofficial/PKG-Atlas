// Enumerate every PS4 game on pkgps4.click, dlpsgame.com and superpsx.com,
// and add the ones missing from data/games.json.
//
// Sources:
//   pkgps4.click     one page lists every article; PS5 pages end in -ps5
//   dlpsgame.com     WordPress REST API, category 4370 (PS4)
//   superpsx.com     WordPress REST API, category 46 (PS4)
//
// Usage:
//   node harvest-sources.mjs --apply
//   node harvest-sources.mjs --apply --source=dlpsgame,superpsx
//   node harvest-sources.mjs --apply --limit 50
//   node harvest-sources.mjs --apply --refresh

import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import vm from 'node:vm';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const refresh = args.includes('--refresh');
const limitIdx = args.findIndex(a => a === '--limit');
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : Infinity;
const sourceArg = args.find(a => a.startsWith('--source='));
const sources = sourceArg ? sourceArg.split('=')[1].split(',').map(s => s.trim()) : ['pkgps4', 'dlpsgame', 'superpsx'];

const DB_FILE = 'data/games.json';
const CACHE_DIR = '.cache-harvest';
const API = { dlpsgame: 'https://dlpsgame.com', superpsx: 'https://www.superpsx.com' };
const CATEGORY = { dlpsgame: 4370, superpsx: 46 };
const LINK_FIELD = { pkgps4: 'pkgps4', dlpsgame: 'dlpsgame', superpsx: 'superpsx' };
const SOURCE_LABEL = { pkgps4: 'PKGPS4', dlpsgame: 'DLPSGAME', superpsx: 'SuperPSX' };
const PLACEHOLDER_COVER = 'https://images.placeholders.dev/?width=300&height=400&text=PS4+PKG&bgColor=%231a2332&textColor=%2394a3b8';

const BROWSER_HEADERS = [
  'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept: application/json, text/html, */*',
  'Accept-Language: en-US,en;q=0.9',
  'sec-ch-ua: "Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile: ?0',
  'sec-ch-ua-platform: "Windows"',
  'Sec-Fetch-Dest: empty',
  'Sec-Fetch-Mode: cors',
  'Sec-Fetch-Site: same-origin'
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const slugify = t => String(t || '').toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-');

function curl(url, timeoutMs = 30000) {
  return new Promise(resolve => {
    const argv = ['-sS', '--compressed', '-m', String(Math.round(timeoutMs / 1000)), '-D', '-', '-w', '\n__STATUS__%{http_code}'];
    for (const h of BROWSER_HEADERS) argv.push('-H', h);
    argv.push(url);
    const child = spawn('curl', argv, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.on('close', () => {
      const m = out.match(/\n__STATUS__(\d{3})$/);
      const status = m ? Number(m[1]) : 0;
      const rest = m ? out.slice(0, m.index) : out;
      const sep = rest.search(/\r?\n\r?\n/);
      const headerText = sep >= 0 ? rest.slice(0, sep) : '';
      const text = sep >= 0 ? rest.slice(sep).replace(/^\r?\n\r?\n/, '') : rest;
      const blocks = headerText.split(/\r?\n\r?\n/).filter(b => /^HTTP\//.test(b));
      const last = blocks[blocks.length - 1] || '';
      const headers = new Map();
      for (const line of last.split(/\r?\n/).slice(1)) {
        const i = line.indexOf(':');
        if (i > 0) headers.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
      }
      resolve({ status, text, headers: { get: k => headers.get(String(k).toLowerCase()) ?? null } });
    });
  });
}

async function get(url, timeout = 30000) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await curl(url, timeout);
    if (r.status === 200) return r;
    if (r.status === 404 || r.status === 410) return r;
    await sleep(3000 * (attempt + 1));
  }
  return { status: 0, text: '', headers: { get: () => null } };
}

function decodeHtml(s) {
  return String(s ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#8217;|&#x2019;/gi, '\u2019')
    .replace(/&#8211;|&#x2013;/gi, '-').replace(/&#8212;|&#x2014;/gi, '-')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&hellip;/g, '\u2026').replace(/&rsquo;/g, '\u2019').replace(/&lsquo;/g, '\u2018')
    .replace(/&ldquo;/g, '\u201c').replace(/&rdquo;/g, '\u201d').replace(/&ndash;/g, '-')
    .replace(/&mdash;/g, '-').replace(/&copy;/g, '\u00a9').replace(/&reg;/g, '\u00ae')
    .replace(/&eacute;/g, '\u00e9').replace(/&egrave;/g, '\u00e8').replace(/&agrave;/g, '\u00e0')
    .replace(/&ccedil;/g, '\u00e7').replace(/&uuml;/g, '\u00fc').replace(/&ouml;/g, '\u00f6')
    .replace(/&auml;/g, '\u00e4').replace(/&ntilde;/g, '\u00f1').replace(/&iacute;/g, '\u00ed');
}

const stripTags = html => decodeHtml(String(html ?? '')
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const decodeStable = s => { let prev = String(s ?? ''); for (let i = 0; i < 3; i++) { const next = decodeHtml(prev); if (next === prev) break; prev = next; } return prev; };
const cleanPostTitle = raw => decodeStable(String(raw || '').replace(/<[^>]+>/g, '')).replace(/\s+PS4\s*$/i, '').trim();

// ---------------------------------------------------------------- source indexes

function cached(name) {
  const file = `${CACHE_DIR}/${name}.json`;
  if (refresh || !existsSync(file) || Date.now() - statSync(file).mtimeMs > 24 * 60 * 60 * 1000) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function cachePut(name, value) {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(`${CACHE_DIR}/${name}.json`, JSON.stringify(value), 'utf8');
}

async function pkgps4Slugs() {
  const hit = cached('pkgps4');
  if (hit) return hit;
  const { status, text } = await get('https://www.pkgps4.click/');
  if (status !== 200) throw new Error(`pkgps4 listing failed (${status})`);
  const slugs = [...new Set([...text.matchAll(/href="\/([a-z0-9-]+)\/"/g)].map(m => m[1]))]
    .filter(s => s !== 'about' && !s.endsWith('-ps5'));
  cachePut('pkgps4', slugs);
  return slugs;
}

async function fetchPage(source, page, fields) {
  const api = API[source], cat = CATEGORY[source];
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await get(`${api}/wp-json/wp/v2/posts?per_page=100&categories=${cat}&page=${page}&_fields=${fields}`);
    if (r.status === 200) {
      let rows;
      try { rows = JSON.parse(r.text); } catch { rows = null; }
      if (Array.isArray(rows)) return { rows, headers: r.headers };
    }
    await sleep(3000 * (attempt + 1));
  }
  throw new Error(`${source} page ${page} failed`);
}

async function wpRows(source) {
  const hit = cached(source);
  if (hit && hit.length && hit[0].content) return hit;
  const fields = 'slug,link,title,content,date';
  const first = await fetchPage(source, 1, fields);
  const pages = Number(first.headers.get('x-wp-totalpages') || 1);
  const rows = [...first.rows];
  const rest = [];
  for (let page = 2; page <= pages; page++) rest.push(page);
  const workers = 4;
  let cursor = 0;
  const results = new Map();
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= rest.length) return;
      const page = rest[i];
      const r = await fetchPage(source, page, fields);
      results.set(page, r.rows);
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  for (const page of rest) rows.push(...results.get(page));
  console.log(`${source}: fetched ${rows.length} posts over ${pages} pages`);
  cachePut(source, rows);
  return rows;
}

// ---------------------------------------------------------------- page parsing

function parseDlpsgame(row) {
  const content = row.content?.rendered || '';
  const ids = [...new Set([...content.matchAll(/CUSA\d{5}/g)].map(m => m[0]))];
  const regions = {};
  const decoded = content.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  for (const m of decoded.matchAll(/(CUSA\d{5})\s*(?:-|\u2013|\u2014)?\s*(USA|EUR|JPN|ASIA|KOR|CHN|HK|TWN|AUS|RUS)\b/gi)) {
    regions[m[1]] = m[2].toUpperCase();
  }
  const flat = stripTags(content);
  const pick = re => (flat.match(re) || [])[1]?.trim() || '';
  const language = pick(/LANGUAGE\s+(.+?)\s+RELEASE/i);
  const release = pick(/RELEASE\s+(\d{4})/i);
  const genreRaw = pick(/GENRE\s+(.+?)\s+(?:Download|$)/i);
  const genres = genreRaw.split(/\s{2,}|,/).map(g => g.trim()).filter(g => g.length > 2 && g.length < 40).slice(0, 6);
  // Description: the prose after the download/region block.
  let description = '';
  const prose = content.split(/<[^>]+>/).map(x => decodeHtml(x).trim()).filter(Boolean);
  const marker = prose.findIndex(x => /Đang giải mã|Download Link|Link Download/i.test(x));
  const start = marker >= 0 ? marker + 1 : 0;
  const body = prose.slice(start).filter(x => !/^(?:CUSA\d{5}|LINK|DOWNLOAD)/i.test(x) &&
    x.length > 10 && !/(?:Đang giải mã)/i.test(x));
  description = body.join(' ').replace(/\s+/g, ' ').slice(0, 3000);
  return {
    ids,
    regions,
    language: language && /multi/i.test(language) ? ['English'] : language ? [language] : [],
    releaseYear: /^\d{4}$/.test(release) ? `${release}-01-01` : '',
    genres,
    description
  };
}

function parseSuperpsx(row) {
  const content = row.content?.rendered || '';
  const ids = [...new Set([...content.matchAll(/CUSA\d{5}/g)].map(m => m[0]))];
  const flat = stripTags(content);
  const sizeMatch = flat.match(/Size[\s:]*([\d.]+)\s?([GMK]B)/i);
  const size = sizeMatch ? `${sizeMatch[1]} ${sizeMatch[2].toUpperCase()}` : '';
  let description = '';
  const paras = content.split(/<\/p>/i).map(p => stripTags(p)).filter(Boolean);
  const prose = paras.find(p => p.length > 80 && !/CUSA\d{5}/.test(p) && !/(?:Download|Password)/i.test(p));
  if (prose) description = prose.slice(0, 3000);
  return { ids, size, description };
}

function parsePkgps4Page(html, slug) {
  const title = decodeStable((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '').replace(/\s*❖.*$/, '').trim();
  const main = (html.match(/<main[\s\S]*?<\/main>/i) || [])[0] || html;
  const firstH3 = main.search(/<h3\b/i);
  let description = '';
  if (firstH3 > 0) {
    const bodyStart = main.search(/<main\b/i);
    const body = main.slice(bodyStart + 6, firstH3);
    description = [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map(m => stripTags(m[1])).filter(Boolean).join('\n\n').slice(0, 4000);
  }
  const firmware = stripTags((html.match(/Firmware requirements:\s*([^<]+)/i) || [])[1] || '').trim();
  const cusa = (html.match(/CUSA\d{5}/) || [])[0] || '';
  const region = (html.match(new RegExp(cusa + '\\s*[–-]\\s*([A-Z]{2,4})')) || [])[1] || '';
  const metaBlock = stripTags(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));
  const voice = (metaBlock.match(/Voice:\s*(.*?)\s*Screen Languages:/i) || [])[1] || '';
  const screen = (metaBlock.match(/Screen Languages:\s*(.*?)(?:\s{2,}|$)/i) || [])[1] || '';
  const splitLangs = t => t.split(',').map(x => x.trim()).filter(x => x && x.length < 40 && !/^[\W\d_]+$/.test(x));
  const languages = [...new Set([...splitLangs(voice), ...splitLangs(screen)])].slice(0, 20);
  return { title, slug, description, firmware, cusa, region, languages };
}

// ---------------------------------------------------------------- matching

function slugCandidates(slug) {
  const out = new Set([slug]);
  for (const suf of ['-ps4-fpkg', '-ps4-pkg', '-ps4-iso', '-ps4', '-fpkg', '-ps4-download-free']) {
    if (slug.endsWith(suf)) out.add(slug.slice(0, -suf.length));
    else out.add(slug + suf);
  }
  for (const v of [...out]) out.add(v.replace(/-ps4-pkg-2$/, '-ps4-pkg'));
  return [...out];
}

function buildIndex(games) {
  const byTitle = new Map(), bySlug = new Map(), byId = new Map(), byUrl = new Map();
  for (const g of games) {
    for (const k of [g.title, ...(g.aliases || [])]) {
      const n = norm(k);
      if (n && !byTitle.has(n)) byTitle.set(n, g);
    }
    if (g.slug && !bySlug.has(g.slug)) bySlug.set(g.slug, g);
    if (g.id && !byId.has(g.id)) byId.set(g.id, g);
    for (const u of Object.values(g.links || {})) byUrl.set(u, g);
  }
  return { byTitle, bySlug, byId, byUrl };
}

function findExisting(index, { title, slug, url }) {
  if (url && index.byUrl.has(url)) return index.byUrl.get(url);
  for (const c of slugCandidates(slug)) { const g = index.bySlug.get(c); if (g) return g; }
  const t = norm(title);
  if (t && index.byTitle.has(t)) return index.byTitle.get(t);
  return null;
}

// ---------------------------------------------------------------- main

async function main() {
  mkdirSync(CACHE_DIR, { recursive: true });
  const db = JSON.parse(readFileSync(DB_FILE, 'utf8'));
  const games = db.games;
  const index = buildIndex(games);
  const usedIds = new Set(games.map(g => g.id));
  let nextPpsa = (() => {
    const nums = games.map(g => Number((g.legacyId || g.id || '').match(/(\d{5})$/)?.[1] || 0));
    return Math.max(0, ...nums) + 1;
  })();
  const newPpsa = () => `PPSA${String(nextPpsa++).padStart(5, '0')}`;

  const jobs = [];  // { source, title, slug, url, row? }
  const linkFixes = [];

  // pkgps4: page metadata needed for new entries only
  if (sources.includes('pkgps4')) {
    const slugs = await pkgps4Slugs();
    console.log(`pkgps4 listing: ${slugs.length} PS4 slugs`);
    for (const slug of slugs) {
      const url = `https://www.pkgps4.click/${slug}/`;
      const existing = findExisting(index, { slug, url });
      if (existing) {
        if (!existing.links) existing.links = {};
        if (!existing.links.pkgps4) { existing.links.pkgps4 = url; linkFixes.push([existing, 'pkgps4']); }
        continue;
      }
      jobs.push({ source: 'pkgps4', slug, url, title: null });
    }
  }

  // dlpsgame + superpsx: index rows already carry link, title and content
  for (const source of ['dlpsgame', 'superpsx']) {
    if (!sources.includes(source)) continue;
    const rows = await wpRows(source);
    console.log(`${source} PS4 posts: ${rows.length}`);
    for (const row of rows) {
      const title = cleanPostTitle(row.title?.rendered || '');
      const slug = row.slug;
      const existing = findExisting(index, { title, slug, url: row.link });
      if (existing) {
        if (!existing.links) existing.links = {};
        if (!existing.links[source]) { existing.links[source] = row.link; linkFixes.push([existing, source]); }
        continue;
      }
      jobs.push({ source, title, slug, url: row.link, row });
    }
  }

  console.log(`Existing entries linked: ${linkFixes.length}; new entries to build: ${jobs.length}`);

  // Dedupe new jobs by title across sources (dlpsgame first, then superpsx, then pkgps4)
  const seenTitle = new Map();
  const ordered = [...jobs].sort((a, b) => {
    const rank = s => (s === 'dlpsgame' ? 0 : s === 'superpsx' ? 1 : 2);
    return rank(a.source) - rank(b.source);
  });
  const unique = [];
  for (const job of ordered) {
    const key = job.title ? norm(job.title) : '';
    if (key) {
      if (seenTitle.has(key)) { job.mergeInto = seenTitle.get(key); continue; }
      seenTitle.set(key, job);
    }
    unique.push(job);
  }

  const added = [];
  let processed = 0;
  for (const job of unique) {
    if (added.length >= limit) break;
    processed++;
    let title = job.title, slug = job.slug, url = job.url;
    let ids = [], regions = {}, description = '', firmware = '', languages = [], genres = [], releaseDate = '';

    if (job.source === 'pkgps4') {
      const page = await get(url);
      if (page.status !== 200) continue;
      const meta = parsePkgps4Page(page.text, slug);
      title = meta.title || slugify(slug).replace(/-/g, ' ');
      description = meta.description;
      firmware = meta.firmware || '';
      languages = meta.languages;
      if (meta.cusa) ids = [meta.cusa];
      if (meta.region) regions[meta.cusa] = meta.region;
    } else if (job.source === 'dlpsgame') {
      const meta = parseDlpsgame(job.row);
      ids = meta.ids; regions = meta.regions; description = meta.description;
      languages = meta.language; genres = meta.genres; releaseDate = meta.releaseYear;
      languages = languages.map(l => /^multi$/i.test(l) ? 'Multi' : l).filter(l => l !== 'Multi');
      if (!languages.length) languages = ['English'];
    } else {
      const meta = parseSuperpsx(job.row);
      ids = meta.ids;
      description = meta.description;
      if (meta.size) job.size = meta.size;
    }

    // If this source's CUSA id belongs to a different catalog title, treat the
    // page as another edition of that title and link instead of duplicating.
    const idMatch = ids.find(id => {
      const owner = index.byId.get(id);
      return owner && owner !== job.owner;
    });
    if (idMatch) {
      const owner = index.byId.get(idMatch);
      if (owner) {
        if (!owner.links) owner.links = {};
        if (!owner.links[job.source]) owner.links[job.source] = url;
        continue;
      }
    }

    const id = ids[0] || newPpsa();
    const region = Object.values(regions)[0] || (job.source === 'dlpsgame' ? 'USA' : 'Unknown');
    const entry = {
      id,
      title,
      slug,
      description,
      developer: 'Unknown',
      publisher: 'Unknown',
      releaseDate,
      genre: genres,
      region,
      firmware,
      coverImage: PLACEHOLDER_COVER,
      size: { game: job.size || '', update: '', dlc: '' },
      downloads: [{ type: 'Game', source: SOURCE_LABEL[job.source], url }],
      password: '',
      languages: languages.length ? languages : ['English'],
      links: { [job.source]: url }
    };
    added.push(entry);
    index.byTitle.set(norm(title), entry);
    index.bySlug.set(slug, entry);
    for (const idxId of ids) if (!index.byId.has(idxId)) index.byId.set(idxId, entry);
    usedIds.add(id);

    // Merge cross-source links from jobs that matched this title.
    for (const other of ordered.filter(j => j.mergeInto === job)) {
      if (!entry.links[other.source]) entry.links[other.source] = other.url;
    }
  }

  // fill cross-source links among new entries by slug/title
  for (const job of ordered) {
    if (job.mergeInto) continue;
  }

  // Merge same-title duplicates across sources into one entry: prefer the
  // record with the real CUSA id and most links.
  const dedupe = () => {
    const byTitle = new Map();
    for (const g of added) {
      const k = norm(g.title);
      if (!byTitle.has(k)) { byTitle.set(k, [g]); continue; }
      byTitle.get(k).push(g);
    }
    const drop = new Set();
    for (const [, group] of byTitle) {
      if (group.length < 2) continue;
      group.sort((a, b) => (b.links ? Object.keys(b.links).length : 0) - (a.links ? Object.keys(a.links).length : 0) ||
        (/^CUSA/.test(b.id) ? 1 : 0) - (/^CUSA/.test(a.id) ? 1 : 0) ||
        (b.description || '').length - (a.description || '').length);
      const keep = group[0];
      for (const other of group.slice(1)) {
        for (const [src, url] of Object.entries(other.links || {})) if (!keep.links[src]) keep.links[src] = url;
        if (!keep.description && other.description) keep.description = other.description;
        if (!keep.size?.game && other.size?.game) keep.size = other.size;
        if ((keep.genre || []).length === 0 && other.genre?.length) keep.genre = other.genre;
        if (!keep.releaseDate && other.releaseDate) keep.releaseDate = other.releaseDate;
        if ((keep.languages || []).length <= 1 && (other.languages || []).length > 1) keep.languages = other.languages;
        drop.add(other);
      }
    }
    return [...added.filter(g => !drop.has(g))];
  };
  const finalAdded = dedupe();
  added.length = 0;
  added.push(...finalAdded);

  const total = games.length + added.length;
  console.log(`Added ${added.length} new entries (${processed} processed); catalog ${games.length} -> ${total}`);
  const bySrc = { pkgps4: 0, dlpsgame: 0, superpsx: 0 };
  for (const g of added) bySrc[Object.keys(g.links)[0]]++;
  console.log('new by source:', bySrc);
  if (process.argv.includes('--verbose')) {
    for (const g of added.slice(0, 5)) {
      const { description, ...rest } = g;
      console.log(JSON.stringify({ ...rest, description: description.slice(0, 120) }));
    }
  }
  if (!apply) { console.log('dry run: not writing'); return; }
  writeFileSync(DB_FILE, JSON.stringify({ games: [...games, ...added] }, null, 2), 'utf8');
  console.log(`Wrote ${DB_FILE}`);
}

main().catch(err => { console.error(err); process.exit(1); });
