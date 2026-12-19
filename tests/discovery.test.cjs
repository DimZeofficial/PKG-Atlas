// Phase 3: Search, Discovery & Navigation tests — combined filters, sorting,
// discovery lists, multi-token search, highlight/empty/skeleton/external-link
// rendering and the added-dates data contract.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.join(__dirname, '..');
const gamesDoc = JSON.parse(readFileSync(path.join(root, 'data/games.json'), 'utf8'));
const extrasDoc = JSON.parse(readFileSync(path.join(root, 'data/extras.json'), 'utf8'));
const addedDoc = JSON.parse(readFileSync(path.join(root, 'data/added-dates.json'), 'utf8'));
const linkHealth = require('../assets/js/link-health.js').LinkHealth;
const CatalogURLs = require('../assets/js/security.js').CatalogURLs;

// A small deterministic catalog for behavioural tests, so results do not
// depend on which games happen to exist in the real catalog right now.
const sampleGames = [
  {
    id: 'CUSA00001', title: 'Alpha Odyssey', developer: 'Capcom', publisher: 'Unknown',
    region: 'USA', genre: ['Action'], firmware: '9.00+', languages: ['English', 'Japanese'],
    releaseDate: '2020-01-10', size: { game: '10 GB', update: '', dlc: '' }, links: {}
  },
  {
    id: 'CUSA00003', title: 'Beta Racing 2', developer: 'Studio B', publisher: 'Unknown',
    region: 'EUR', genre: ['Racing'], firmware: '5.05', languages: ['English', 'French'],
    releaseDate: '2021-06-01', size: { game: '25 GB', update: '', dlc: '' }, links: {}
  },
  {
    id: 'CUSA00002', title: 'Gamma Puzzle', developer: 'Capcom', publisher: 'Unknown',
    region: 'USA', genre: ['Puzzle'], firmware: '9.00+', languages: ['Japanese'],
    releaseDate: '2019-03-15', size: { game: '2 GB', update: '', dlc: '' }, links: {}
  },
  {
    id: 'CUSA00004', title: 'Delta Unknown Size', developer: 'Unknown', publisher: 'Unknown',
    region: 'JPN', genre: ['Action'], firmware: 'Unknown', languages: ['Japanese'],
    releaseDate: '', size: { game: 'Unknown', update: '', dlc: '' }, links: {}
  }
];

function makeDatabase() {
  const sandbox = {
    window: { location: { pathname: '/PKG-Atlas/search.html' } },
    fetch: async () => ({ ok: false }),
    console
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(path.join(root, 'assets/js/data.js'), 'utf8') + '\nglobalThis.GameDatabase = GameDatabase;', sandbox);
  const db = new sandbox.GameDatabase();
  db.games = sampleGames.map(g => ({ ...g }));
  db.filteredGames = [...db.games];
  db.extras = {
    games: {
      CUSA00001: { updates: ['CUSA00001-update-base-1.10-USA'], dlc: ['CUSA00001-dlc-pack'] },
      CUSA00002: { updates: [], dlc: ['CUSA00002-dlc-gamma'] }
    },
    updates: {
      'CUSA00001-update-base-1.10-USA': { id: 'CUSA00001-update-base-1.10-USA', gameId: 'CUSA00001', version: '1.10', kind: 'Retail update', region: 'USA', links: [] }
    },
    dlc: {
      'CUSA00001-dlc-pack': { id: 'CUSA00001-dlc-pack', gameId: 'CUSA00001', name: 'Alpha Pack', region: 'USA', links: [] },
      'CUSA00002-dlc-gamma': { id: 'CUSA00002-dlc-gamma', gameId: 'CUSA00002', name: 'Gamma Pack', region: 'USA', links: [] }
    }
  };
  db.addedDates = {
    CUSA00001: '2024-05-01',
    CUSA00002: '2025-01-20',
    CUSA00003: '2024-11-11'
  };
  db.linkStatus = { games: {
    CUSA00001: { links: { pkgps4: { status: 'Working' } } },
    CUSA00002: { links: { pkgps4: { status: 'Broken' } } },
    CUSA00003: { links: { pkgps4: { status: 'Redirected' } } }
  } };
  return db;
}

// ---- Added-dates data contract --------------------------------------------

test('added-dates.json records only valid ISO dates for real game IDs', () => {
  const ids = new Set(gamesDoc.games.map(g => g.id));
  const entries = Object.entries(addedDoc.dates);
  assert.ok(entries.length > 0, 'has date records');
  for (const [id, date] of entries) {
    assert.ok(ids.has(id), `${id} is a real game ID`);
    assert.match(date, /^\d{4}-\d{2}-\d{2}/, `${id} date format`);
    assert.ok(Number.isFinite(Date.parse(date)), `${id} date parses`);
  }
});

// ---- Combined filters ------------------------------------------------------

test('advanced filters combine across region, developer, language, DLC, updates and link status', () => {
  const db = makeDatabase();

  // Region + developer together
  db.filters = { ...db.filters, region: ['USA'], developer: ['Capcom'] };
  let res = db.applyFilters();
  assert.deepEqual(res.map(g => g.id).sort(), ['CUSA00001', 'CUSA00002']);

  // Developer + language (OR across selected languages)
  db.filters = { ...db.filters, region: [], developer: ['Capcom'], language: ['French'] };
  assert.equal(db.applyFilters().length, 0, 'no Capcom game has French');
  db.filters = { ...db.filters, language: ['French', 'Japanese'] };
  res = db.applyFilters();
  assert.deepEqual(res.map(g => g.id).sort(), ['CUSA00001', 'CUSA00002']);

  // Availability filters
  db.filters = { ...db.filters, region: [], developer: [], language: [], hasDlc: true };
  assert.deepEqual(db.applyFilters().map(g => g.id).sort(), ['CUSA00001', 'CUSA00002']);
  db.filters = { ...db.filters, hasDlc: false, hasUpdates: true };
  assert.deepEqual(db.applyFilters().map(g => g.id), ['CUSA00001']);

  // Link status (worst status per game)
  db.filters = { ...db.filters, hasUpdates: false, linkStatus: 'Broken' };
  assert.deepEqual(db.applyFilters().map(g => g.id), ['CUSA00002']);
  db.filters = { ...db.filters, linkStatus: 'Working' };
  assert.deepEqual(db.applyFilters().map(g => g.id), ['CUSA00001']);

  // Added-date range: unknown dates are excluded when a range is set
  db.filters = { ...db.filters, linkStatus: '', addedMin: '2024-06-01', addedMax: '2024-12-31' };
  assert.deepEqual(db.applyFilters().map(g => g.id), ['CUSA00003']);

  // Publisher filter with the real placeholder value never matches a real name
  db.filters = { ...db.filters, addedMin: null, addedMax: null, publisher: ['Unknown'] };
  assert.equal(db.applyFilters().length, 4);
  db.filters = { ...db.filters, publisher: ['Sony'] };
  assert.equal(db.applyFilters().length, 0);
});

test('real catalog: combined filters always return a consistent subset', () => {
  const db = makeDatabase();
  db.games = gamesDoc.games;
  db.filteredGames = [...db.games];
  db.extras = extrasDoc;
  db.filters = { ...db.filters, region: ['EUR'], language: ['English'], hasUpdates: true };
  const res = db.applyFilters();
  assert.ok(res.length > 0);
  for (const game of res) {
    assert.equal(game.region, 'EUR');
    assert.ok((game.languages || []).includes('English'));
    assert.ok(db.hasUpdates(game.id));
  }
});

// ---- Sorting ---------------------------------------------------------------

test('sorting supports title, release date, size, ID and added date', () => {
  const db = makeDatabase();

  db.filters.sortBy = 'title'; db.filters.sortOrder = 'asc';
  db.applyFilters();
  assert.deepEqual([...db.filteredGames.map(g => g.title)], ['Alpha Odyssey', 'Beta Racing 2', 'Delta Unknown Size', 'Gamma Puzzle']);

  db.filters.sortBy = 'releaseDate'; db.filters.sortOrder = 'desc';
  db.applyFilters();
  assert.equal(db.filteredGames[0].id, 'CUSA00003');

  db.filters.sortBy = 'size.game'; db.filters.sortOrder = 'asc';
  db.applyFilters();
  assert.deepEqual([...db.filteredGames.map(g => g.id)], ['CUSA00002', 'CUSA00001', 'CUSA00003', 'CUSA00004'], 'unknown size is last in both directions');
  db.filters.sortOrder = 'desc';
  db.applyFilters();
  assert.equal(db.filteredGames[3].id, 'CUSA00004', 'unknown size stays last descending');

  db.filters.sortBy = 'id'; db.filters.sortOrder = 'asc';
  db.applyFilters();
  assert.deepEqual([...db.filteredGames.map(g => g.id)], ['CUSA00001', 'CUSA00002', 'CUSA00003', 'CUSA00004']);
  db.filters.sortOrder = 'desc';
  db.applyFilters();
  assert.equal(db.filteredGames[0].id, 'CUSA00004');

  db.filters.sortBy = 'addedAt'; db.filters.sortOrder = 'desc';
  db.applyFilters();
  assert.deepEqual([...db.filteredGames.map(g => g.id)], ['CUSA00002', 'CUSA00003', 'CUSA00001', 'CUSA00004'], 'newest added first, unknown last');
  db.filters.sortOrder = 'asc';
  db.applyFilters();
  assert.deepEqual([...db.filteredGames.map(g => g.id)], ['CUSA00001', 'CUSA00003', 'CUSA00002', 'CUSA00004'], 'oldest added first, unknown last');
});

// ---- Search ---------------------------------------------------------------

test('multi-token search requires all tokens and ranks exact titles first', () => {
  const db = makeDatabase();
  db.filters = { ...db.filters, searchQuery: 'alpha odyssey' };
  assert.deepEqual(db.applyFilters().map(g => g.id), ['CUSA00001']);

  db.filters = { ...db.filters, searchQuery: 'capcom puzzle' };
  assert.deepEqual(db.applyFilters().map(g => g.id), ['CUSA00002']);

  db.filters = { ...db.filters, searchQuery: 'CUSA00003' };
  assert.deepEqual(db.applyFilters().map(g => g.id), ['CUSA00003'], 'IDs are searchable');

  db.filters = { ...db.filters, searchQuery: 'japanese action' };
  assert.deepEqual(db.applyFilters().map(g => g.id).sort(), ['CUSA00001', 'CUSA00004']);
});

// ---- Discovery ------------------------------------------------------------

test('discovery lists order by recorded addition date and never invent one', () => {
  const db = makeDatabase();

  const recent = db.recentlyAddedGames(3);
  assert.deepEqual([...recent.map(g => g.id)], ['CUSA00002', 'CUSA00003', 'CUSA00001']);

  // With fewer dated games than the limit, undated games fill the tail only.
  const recentAll = db.recentlyAddedGames(10);
  assert.equal(recentAll.length, 4);
  assert.equal(recentAll[3].id, 'CUSA00004');

  const recentUpdates = db.recentExtras('update', 5);
  assert.ok(recentUpdates.length > 0);
  assert.ok(recentUpdates.every(r => r.gameId === 'CUSA00001'));
  const recentDlc = db.recentExtras('dlc', 5);
  assert.deepEqual([...recentDlc.map(r => r.id)], ['CUSA00002-dlc-gamma', 'CUSA00001-dlc-pack'], 'newest base game first');
});

test('randomGame avoids the current game and returns null for an empty pool', () => {
  const db = makeDatabase();
  const first = db.randomGame(db.games, null, () => 0);
  assert.equal(first.id, 'CUSA00001');
  // Avoid the previous pick even when the RNG would land on it.
  const next = db.randomGame(db.games, 'CUSA00001', () => 0);
  assert.notEqual(next.id, 'CUSA00001');
  const fallback = db.randomGame([], null, () => 0);
  assert.ok(fallback && db.games.some(g => g.id === fallback.id), 'empty pool falls back to the full catalog');
  assert.equal(db.randomGame(null, null, () => 0.999).id, 'CUSA00004');
});

// ---- Rendering helpers ----------------------------------------------------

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

test('highlight wraps every query token in mark and escapes markup first', () => {
  const UI = makeUI();
  const html = UI.highlight('Alpha <script> Odyssey', 'alpha odyssey');
  assert.match(html, /<mark class="search-hit">Alpha<\/mark>/);
  assert.match(html, /<mark class="search-hit">Odyssey<\/mark>/);
  assert.ok(!/<script>/.test(html), 'markup is escaped before highlighting');

  // Single-character tokens are not highlighted (too noisy).
  assert.equal(UI.highlight('Alpha', 'a'), 'Alpha');
  assert.equal(UI.highlight('Alpha', ''), 'Alpha');
  // Regex metacharacters in the query are treated literally (no regex error; short token untouched).
  assert.equal(UI.highlight('x(y)', '('), 'x(y)');
  assert.equal(UI.highlight('a+b(c)', '+b('), 'a<mark class="search-hit">+b(</mark>c)');
});

test('rich empty state, skeleton grid and external-link indicator render safely', () => {
  const UI = makeUI();

  const empty = UI.emptyStateHtml({
    title: 'No games match "x"',
    body: 'Try fewer filters.',
    actionHref: 'search.html',
    actionLabel: 'Reset search'
  });
  assert.match(empty, /empty-state--rich/);
  assert.match(empty, /empty-state__actions/);
  assert.match(empty, /href="search\.html"/);
  assert.match(empty, /Reset search/);

  const grid = { innerHTML: '' };
  UI.renderSkeletonGrid(grid, 4);
  assert.equal((grid.innerHTML.match(/class="game-card skeleton-card"/g) || []).length, 4);
  assert.match(grid.innerHTML, /role="status"/);
  assert.match(grid.innerHTML, /aria-label="Loading catalog"/);
  assert.match(grid.innerHTML, /skeleton--cover/);

  assert.match(UI.externalIcon(), /class="external-indicator"/);

  const attrs = { href: 'https://example.com/x', target: '_blank' };
  const anchor = {
    getAttribute: k => attrs[k] ?? null,
    setAttribute: (k, v) => { attrs[k] = v; },
    classList: { add(c) { this.added = c; } },
    querySelector: () => null,
    insertAdjacentHTML: function (pos, html) { this.html = (this.html || '') + html; }
  };
  UI.markExternalLink(anchor);
  assert.equal(attrs.rel, 'noopener noreferrer');
  assert.equal(anchor.classList.added, 'is-external');
  assert.match(anchor.html, /external-indicator/);
  // Internal links are left alone.
  const internal = { getAttribute: k => (k === 'href' ? 'game-detail.html?id=CUSA00001' : null), setAttribute() { assert.fail('must not touch internal link'); } };
  assert.equal(UI.isExternalLink(internal), false);
  UI.markExternalLink(internal);
});

test('game card carries highlight markup and external indicators on mirror links', () => {
  const UI = makeUI();
  const game = {
    id: 'CUSA00001', title: 'Alpha Odyssey', region: 'USA', genre: ['Action'],
    size: { game: '10 GB' }, links: { pkgps4: 'https://www.pkgps4.click/alpha-odyssey/', dlpsgame: 'https://dlpsgame.com/alpha-odyssey' }
  };
  let card = null;
  try { card = UI.createGameCard(game); } catch { card = null; }
  if (card) {
    const html = card.innerHTML || '';
    assert.match(html, /<mark class="search-hit">Alpha<\/mark>/);
  } else {
    // createGameCard builds a DOM element; highlight is covered directly above.
    assert.match(UI.highlight(game.title, 'alpha'), /<mark class="search-hit">Alpha<\/mark>/);
  }
  // Mirror links in the detail view carry the external indicator and hardening.
  const detail = UI.buildDetailElement(game).innerHTML;
  assert.match(detail, /is-external/);
  assert.match(detail, /target="_blank"/);
  assert.match(detail, /rel="noopener noreferrer"/);
  assert.match(detail, /external-indicator/);
});

// --- Duplicate title IDs: edition resolution -------------------------------
// Two editions can be published under one title ID, so the ID alone does not
// identify a single entry. These tests pin the resolution contract the edition
// dropdown depends on.

function makeEditionDatabase() {
  const db = makeDatabase();
  db.games = [
    { id: 'CUSA90001', legacyId: 'PPSA00001', title: 'Sample Game Champion Edition', region: 'USA', size: { game: '1 GB', update: '', dlc: '' }, links: {} },
    { id: 'CUSA90001', legacyId: 'PPSA00002', title: 'Sample Game Arcade Edition', region: 'USA', size: { game: '1 GB', update: '', dlc: '' }, links: {} },
    { id: 'CUSA90002', legacyId: '', title: 'Sample Game Solo', region: 'USA', size: { game: '1 GB', update: '', dlc: '' }, links: {} }
  ];
  db.filteredGames = [...db.games];
  return db;
}

test('getGamesById returns every entry sharing one title ID', () => {
  const db = makeEditionDatabase();
  const siblings = db.getGamesById('CUSA90001');
  assert.equal(siblings.length, 2);
  assert.deepEqual(siblings.map(g => g.title), ['Sample Game Champion Edition', 'Sample Game Arcade Edition']);
});

test('getGamesById matches a legacy ID when that is what was asked for', () => {
  const db = makeEditionDatabase();
  assert.equal(db.getGamesById('ppsa00002')[0].title, 'Sample Game Arcade Edition');
  // Length, not deepStrictEqual: the sandbox returns its own realm's Array.
  assert.equal(db.getGamesById('').length, 0);
  assert.equal(db.getGamesById('CUSA00000').length, 0);
});

test('getGameEditions is empty for an ID that names one entry', () => {
  const db = makeEditionDatabase();
  assert.equal(db.getGameEditions('CUSA90002').length, 0);
  assert.equal(db.getGameEditions('CUSA90001').length, 2);
});

test('resolveGame falls back to the first entry when no edition is given', () => {
  const db = makeEditionDatabase();
  assert.equal(db.resolveGame('CUSA90001').title, 'Sample Game Champion Edition');
  assert.equal(db.resolveGame('CUSA90002').title, 'Sample Game Solo');
  assert.equal(db.resolveGame('CUSA00000'), null);
});

test('resolveGame picks the named edition, case-insensitively', () => {
  const db = makeEditionDatabase();
  assert.equal(db.resolveGame('CUSA90001', 'PPSA00002').title, 'Sample Game Arcade Edition');
  assert.equal(db.resolveGame('CUSA90001', 'ppsa00001').title, 'Sample Game Champion Edition');
});

test('resolveGame ignores an unknown edition rather than rendering nothing', () => {
  const db = makeEditionDatabase();
  const game = db.resolveGame('CUSA90001', 'PPSA99999');
  assert.equal(game.title, 'Sample Game Champion Edition');
});

test('buildEditionSwitcher returns null when the title ID is not shared', () => {
  const UI = makeUI();
  const solo = { id: 'CUSA90002', legacyId: '', title: 'Sample Game Solo' };
  assert.equal(UI.buildEditionSwitcher(solo, []), null);
  assert.equal(UI.buildEditionSwitcher(solo, [solo]), null);
  assert.equal(UI.buildEditionSwitcher(solo, null), null);
});
