// Phase 2: DLC and update database tests — relationships, stable IDs,
// search/filter behaviour and safe rendering.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.join(__dirname, '..');
const extras = JSON.parse(readFileSync(path.join(root, 'data/extras.json'), 'utf8'));
const gamesDoc = JSON.parse(readFileSync(path.join(root, 'data/games.json'), 'utf8'));
const linkHealth = require('../assets/js/link-health.js').LinkHealth;
const CatalogURLs = require('../assets/js/security.js').CatalogURLs;

const gameIds = new Set(gamesDoc.games.map(g => g.id));

test('every update and DLC record references an existing base game and is indexed back', () => {
  for (const [id, record] of Object.entries(extras.updates)) {
    assert.equal(record.id, id);
    assert.match(id, /^[A-Z]{4}\d{5}-update-(base|fix)-\d+\.\d[^-]*-[A-Z]{3,4}$/);
    assert.ok(gameIds.has(record.gameId), `update ${id} base game exists`);
    assert.ok(extras.games[record.gameId], `base game ${record.gameId} has an extras entry`);
    assert.ok(extras.games[record.gameId].updates.includes(id), `update ${id} indexed under ${record.gameId}`);
  }
  for (const [id, record] of Object.entries(extras.dlc)) {
    assert.equal(record.id, id);
    assert.match(id, /^[A-Z]{4}\d{5}-dlc-/);
    assert.ok(gameIds.has(record.gameId), `dlc ${id} base game exists`);
    assert.ok(extras.games[record.gameId], `base game ${record.gameId} has an extras entry`);
    assert.ok(extras.games[record.gameId].dlc.includes(id), `dlc ${id} indexed under ${record.gameId}`);
  }
  // No dangling IDs in the per-game index.
  for (const [gameId, index] of Object.entries(extras.games)) {
    assert.ok(gameIds.has(gameId), `index game ${gameId} exists`);
    for (const uid of index.updates) assert.ok(extras.updates[uid], `dangling update ${uid}`);
    for (const did of index.dlc) assert.ok(extras.dlc[did], `dangling dlc ${did}`);
  }
});

test('update records carry a version and only real mirror URLs from the allowlist', () => {
  for (const [id, record] of Object.entries(extras.updates)) {
    assert.match(record.version, /^\d+(?:\.\d+)+$/, `${id} version`);
    assert.ok(record.kind === 'Retail update' || record.kind === 'FW-fix build', `${id} kind`);
    assert.ok(Array.isArray(record.links), `${id} has a links array`);
    for (const link of record.links) {
      assert.equal(CatalogURLs.validMirrorUrl(link.url), true, `${id} URL ${link.url}`);
      assert.equal(link.provider, CatalogURLs.mirrorProviderFor(link.url), `${id} provider`);
      assert.equal(link.status, 'Unchecked', `${id} new links start unchecked`);
      assert.equal(link.lastChecked, null, `${id} lastChecked starts null`);
    }
    if (record.sourcePage) {
      const field = record.source === 'pkgps4' ? 'pkgps4' : 'dlpsgame';
      assert.equal(CatalogURLs.valid(record.sourcePage, field), true, `${id} source page`);
    }
  }
});

test('DLC records are stored separately from base games and keep their own fields', () => {
  for (const [id, record] of Object.entries(extras.dlc)) {
    assert.ok(record.name && typeof record.name === 'string', `${id} name`);
    assert.ok(record.kind === undefined, `${id} is not an update`);
    assert.ok(Array.isArray(record.links), `${id} has a links array`);
    for (const link of record.links) {
      assert.equal(CatalogURLs.validMirrorUrl(link.url), true, `${id} URL ${link.url}`);
      assert.equal(link.provider, CatalogURLs.mirrorProviderFor(link.url), `${id} provider`);
    }
  }
  // Base game records never absorb DLC/update fields.
  for (const game of gamesDoc.games) {
    assert.ok(!('updates' in game), `game ${game.id} has no updates field`);
    assert.ok(!('dlc' in game), `game ${game.id} has no dlc field`);
  }
});

test('a known base game resolves to its updates and DLC', () => {
  const withBoth = Object.entries(extras.games).find(([, idx]) => idx.updates.length && idx.dlc.length);
  assert.ok(withBoth, 'at least one game has both updates and DLC');
  const [gameId, idx] = withBoth;
  for (const uid of idx.updates) assert.equal(extras.updates[uid].gameId, gameId);
  for (const did of idx.dlc) assert.equal(extras.dlc[did].gameId, gameId);
  // Ids stay stable across the map/index (same string used everywhere).
  assert.deepEqual(Object.keys(extras.games[gameId].updates), [...idx.updates.keys()].map(String));
});

// ---- GameDatabase filtering ------------------------------------------------

function makeDatabase(games, extrasDoc) {
  const sandbox = {
    window: { location: { pathname: '/PKG-Atlas/search.html' } },
    fetch: async () => ({ ok: false }),
    console
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(path.join(root, 'assets/js/data.js'), 'utf8') + '\nglobalThis.GameDatabase = GameDatabase;', sandbox);
  const db = new sandbox.GameDatabase();
  db.games = games;
  db.filteredGames = [...games];
  db.extras = extrasDoc;
  return db;
}

test('DLC search and filters work against the real extras data', () => {
  const db = makeDatabase(gamesDoc.games, extras);

  const all = db.filterDlc({});
  assert.equal(all.length, Object.keys(extras.dlc).length);

  // region filter keeps only matching records
  const usa = db.filterDlc({ region: 'USA' });
  assert.ok(usa.length > 0 && usa.length < all.length);
  assert.ok(usa.every(r => r.region === 'USA'));

  // query matches a DLC name case-insensitively
  const sample = all.find(r => /[a-z]{4}/i.test(r.name || ''));
  assert.ok(sample, 'sample DLC exists');
  const word = sample.name.split(/[^a-z]/i).find(w => w.length >= 4);
  const hit = db.filterDlc({ query: word });
  assert.ok(hit.some(r => r.id === sample.id), `query "${word}" finds ${sample.id}`);

  // count filter splits known vs unknown pack counts
  const withCount = db.filterDlc({ count: 'with' });
  const unknownCount = db.filterDlc({ count: 'unknown' });
  assert.equal(withCount.length + unknownCount.length, all.length);
  assert.ok(withCount.every(r => r.count > 0));
  assert.ok(unknownCount.every(r => r.count === null));

  // gameId filter restricts to one base game
  const one = db.filterDlc({ gameId: sample.gameId });
  assert.ok(one.every(r => r.gameId === sample.gameId));
});

test('update search and filters work against the real extras data', () => {
  const db = makeDatabase(gamesDoc.games, extras);
  const all = db.filterUpdates({});
  assert.equal(all.length, Object.keys(extras.updates).length);

  const sample = all.find(r => r.version);
  const eur = db.filterUpdates({ region: 'EUR' });
  assert.ok(eur.every(r => r.region === 'EUR'));
  const byVersion = db.filterUpdates({ query: sample.version });
  assert.ok(byVersion.some(r => r.id === sample.id));

  // The base game exposes both lists through the database API.
  const gameId = sample.gameId;
  assert.ok(db.getUpdatesForGame(gameId).some(r => r.id === sample.id));
  assert.ok(Array.isArray(db.getDlcForGame(gameId)));
  assert.equal(db.getUpdatesForGame('RNAME99999').length, 0);
});

// ---- Rendering --------------------------------------------------------------

function makeUI() {
  const encode = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const element = () => ({
    get content() { return this; },
    set textContent(value) { this.innerHTML = encode(value); },
    setAttribute(name, value) { this[name] = value; },
    get outerHTML() { return `<span data-value="${encode(this['data-value'] ?? '')}"></span>`; },
    querySelector() { return null; }
  });
  const sandbox = {
    document: { createElement: element, addEventListener() {} },
    localStorage: { getItem() { return null; } },
    CatalogURLs, URL,
    window: {},
    LinkHealth: linkHealth
  };
  sandbox.window = sandbox;
  vm.runInNewContext(readFileSync(path.join(root, 'assets/js/ui.js'), 'utf8') + '\nglobalThis.testUI = UI;', sandbox);
  return sandbox.testUI;
}

test('detail view renders related updates and DLC with stable IDs and escaped text', () => {
  const UI = makeUI();
  const record = {
    id: 'CUSA99999-dlc-<x>',
    gameId: 'CUSA99999',
    name: '<img src=x onerror=alert(1)>',
    region: 'USA',
    links: [{ url: 'https://1fichier.com/?abc', provider: '1fichier', part: null, status: 'Unchecked', lastChecked: null },
            { url: 'javascript:alert(1)', provider: 'evil' }]
  };
  const update = {
    id: 'CUSA99999-update-base-1.05-USA',
    gameId: 'CUSA99999',
    version: '1.05',
    kind: 'Retail update',
    firmware: '9.00+',
    region: 'USA',
    sourcePage: 'javascript:alert(1)',
    links: [{ url: 'https://www.mediafire.com/file/x', provider: 'MediaFire', part: null, status: 'Unchecked', lastChecked: null }]
  };

  const updatesList = { innerHTML: '', hidden: true };
  const updatesEmpty = { hidden: false };
  const dlcList = { innerHTML: '', hidden: true };
  const dlcEmpty = { hidden: false };
  const container = {
    querySelector(selector) {
      if (selector === '[data-updates-list]') return updatesList;
      if (selector === '[data-updates-empty]') return updatesEmpty;
      if (selector === '[data-dlc-list]') return dlcList;
      if (selector === '[data-dlc-empty]') return dlcEmpty;
      return null;
    }
  };

  UI.renderExtras(container, [update], [record], {});
  assert.equal(updatesList.hidden, false);
  assert.equal(dlcList.hidden, false);
  assert.equal(updatesEmpty.hidden, true);
  assert.equal(dlcEmpty.hidden, true);
  assert.match(updatesList.innerHTML, /data-extra-id="CUSA99999-update-base-1\.05-USA"/);
  assert.match(updatesList.innerHTML, /Update/);
  assert.match(updatesList.innerHTML, /9\.00\+/);
  assert.match(updatesList.innerHTML, /https:\/\/www\.mediafire\.com\/file\/x/);
  assert.doesNotMatch(updatesList.innerHTML, /javascript:alert/);
  assert.match(dlcList.innerHTML, /<img src=x onerror=alert\(1\)>|&lt;img src=x/);
  assert.doesNotMatch(dlcList.innerHTML, /<img src=x/);
  assert.doesNotMatch(dlcList.innerHTML, /href="javascript:alert/);
  assert.match(dlcList.innerHTML, /DLC/);
  assert.match(dlcList.innerHTML, /https:\/\/1fichier\.com\/\?abc/);

  // Empty lists show the empty state instead of an empty shell.
  UI.renderExtras(container, [], [], {});
  assert.equal(updatesList.hidden, true);
  assert.equal(dlcList.hidden, true);
  assert.equal(updatesEmpty.hidden, false);
  assert.equal(dlcEmpty.hidden, false);
});

test('detail markup separates base game, updates and DLC sections', () => {
  const UI = makeUI();
  const game = {
    id: 'CUSA12345', title: 'Test Game', region: 'USA', genre: ['Action'],
    size: { game: '10 GB', update: '', dlc: '' },
    links: {}
  };
  const html = UI.buildDetailElement(game).innerHTML;
  assert.match(html, /Base Game/);
  assert.match(html, /Game Updates/);
  assert.match(html, /<h3>DLC<\/h3>/);
  assert.ok(html.indexOf('Game Updates') < html.indexOf('<h3>DLC</h3>'), 'updates section before DLC section');
  assert.match(html, /data-extras-for="CUSA12345"/);
});

test('extras.json records do not reference status labels that are not real checks', () => {
  for (const record of [...Object.values(extras.updates), ...Object.values(extras.dlc)]) {
    for (const link of record.links) {
      assert.equal(link.status, 'Unchecked', `${record.id} starts unchecked`);
      assert.equal(link.lastChecked, null, `${record.id} has no fabricated check date`);
    }
  }
});
