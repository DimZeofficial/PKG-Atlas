const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { CatalogURLs, safeSearchHash, safeAvatarPath, validBackupFileSize, validateBackup } =
  require('../assets/js/security.js');

test('catalog URLs allow only HTTPS on the exact host for each field', () => {
  assert.equal(CatalogURLs.valid('https://images.igdb.com/igdb/image/upload/t_cover_big/x.jpg', 'coverImage'), true);
  assert.equal(CatalogURLs.valid('https://images.placeholders.dev/?width=300&height=400&text=PS4+PKG', 'coverImage'), true);
  assert.equal(CatalogURLs.valid('https://images.placeholders.dev.evil.test/x', 'coverImage'), false);
  assert.equal(CatalogURLs.valid('assets/covers/cover-0001-game.webp', 'coverImage'), true);
  assert.equal(CatalogURLs.valid('assets/covers/..%2Fsecret.jpg', 'coverImage'), false);
  assert.equal(CatalogURLs.valid('assets/covers/../secret.jpg', 'coverImage'), false);
  assert.equal(CatalogURLs.valid('assets/covers/game.svg', 'coverImage'), false);
  assert.equal(CatalogURLs.valid('assets/covers/game.jpg', 'dlpsgame'), false);
  assert.equal(CatalogURLs.valid('https://www.pkgps4.click/game/', 'pkgps4'), true);
  assert.equal(CatalogURLs.valid('https://dlpsgame.com/game/', 'dlpsgame'), true);
  assert.equal(CatalogURLs.valid('https://www.superpsx.com/game-ps4/', 'superpsx'), true);
  assert.equal(CatalogURLs.valid('https://superpsx.com/game-ps4/', 'superpsx'), false);
  assert.equal(CatalogURLs.valid('http://www.superpsx.com/game-ps4/', 'superpsx'), false);
  assert.equal(CatalogURLs.valid('https://www.superpsx.com.evil.test/game-ps4/', 'superpsx'), false);
  for (const url of [
    'javascript:alert(1)', 'http://www.pkgps4.click/game/',
    'https://www.pkgps4.click.evil.test/game/',
    'https://www.pkgps4.click@evil.test/game/',
    'https://evil.test@www.pkgps4.click/game/',
    'https://www.pkgps4.click:444/game/',
    'https://www.pkgps4.click/game/" onclick="alert(1)',
    'https://www.pkgps4.click/game/#fragment',
    '//www.pkgps4.click/game/'
  ]) assert.equal(CatalogURLs.valid(url, 'pkgps4'), false, url);
  assert.equal(CatalogURLs.valid('https://www.pkgps4.click/game/', 'coverImage'), false);
  assert.equal(CatalogURLs.valid('https://www.pkgps4.click/game/', 'unknown'), false);
});

test('malformed search hashes do not throw or become search text', () => {
  assert.equal(safeSearchHash('/search/hello%20world/'), 'hello world');
  assert.equal(safeSearchHash('q=Bloodborne'), 'Bloodborne');
  assert.equal(safeSearchHash('q=%ZZ'), '');
  assert.equal(safeSearchHash('/search/%E0%A4%A'), '');
});

const backup = () => ({
  version: '1.0', exportedAt: new Date().toISOString(),
  collection: { CUSA12345: 'owned' }, wishlist: ['PPSA12345'],
  username: '<img src=x onerror=alert(1)>', avatar: '',
  avatar_name: '', theme: 'dark', pageSize: '24', lowRes: 'false'
});

test('backup schema rejects malformed and hostile state before import', () => {
  assert.equal(validBackupFileSize(1024 * 1024), true);
  assert.equal(validBackupFileSize(1024 * 1024 + 1), false);
  assert.equal(validBackupFileSize(-1), false);
  assert.equal(validateBackup(backup()), true);
  for (const change of [
    b => { b.collection.CUSA12345 = 'admin'; },
    b => { Object.defineProperty(b.collection, '__proto__', { value: 'owned', enumerable: true }); },
    b => { b.wishlist = ['invalid']; },
    b => { b.avatar = 'javascript:alert(1)'; },
    b => { b.avatar = 'assets/avatars/..%2Fsecret/x.png'; },
    b => { b.theme = 'dark" onmouseover="alert(1)'; },
    b => { b.username = 'a'.repeat(101); },
    b => { b.pageSize = '99999'; },
    b => { b.lowRes = true; },
    b => { b.extra = 'unexpected'; }
  ]) {
    const value = backup();
    change(value);
    assert.equal(validateBackup(value), false);
  }
  assert.equal(safeAvatarPath('assets/avatars/FINAL%20FANTASY/cloud.png'), true);
});

test('all catalog URLs conform to the same renderer allowlist', () => {
  const { games } = JSON.parse(readFileSync('data/games.json', 'utf8'));
  for (const game of games) {
    assert.equal(CatalogURLs.valid(game.coverImage, 'coverImage'), true, game.id);
    for (const [field, url] of Object.entries(game.links || {}))
      assert.equal(CatalogURLs.valid(url, field), true, `${game.id} ${field}`);
  }
});

test('all shipped avatar paths remain usable under path validation', () => {
  const avatars = JSON.parse(readFileSync('data/avatars.json', 'utf8'));
  for (const [game, items] of Object.entries(avatars))
    for (const item of items)
      assert.equal(safeAvatarPath(`assets/avatars/${encodeURIComponent(game)}/${encodeURIComponent(item.file)}`),
        true, `${game}/${item.file}`);
});

test('cards, details, and profile text cannot create markup from data', () => {
  const encode = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const element = () => ({
    dataset: {},
    get content() { return this; },
    set textContent(value) { this.innerHTML = encode(value); },
    setAttribute(name, value) { this[name] = value; },
    get outerHTML() { return `<span data-value="${encode(this['data-value'])}"></span>`; },
    querySelector() { return null; },
    replaceChildren(...children) { this.children = children; }
  });
  const sandbox = {
    document: { createElement: element, addEventListener() {} },
    localStorage: { getItem() { return null; } },
    CatalogURLs, safeAvatarPath, validateBackup, URL, window: {},
    LinkHealth: require('../assets/js/link-health.js').LinkHealth
  };
  vm.runInNewContext(readFileSync('assets/js/ui.js', 'utf8') + '\nglobalThis.testUI = UI;', sandbox);
  const game = {
    id: 'CUSA12345', title: '"><img src=x onerror=alert(1)>',
    description: '<script>alert(1)</script>', coverImage: 'javascript:alert(1)',
    aliases: ['<svg onload=alert(1)>'], genre: ['<img src=x>'],
    links: { pkgps4: 'javascript:alert(1)', dlpsgame: 'https://dlpsgame.com/game/' }
  };
  const card = sandbox.testUI.createGameCard(game).innerHTML;
  const detail = sandbox.testUI.buildDetailElement(game).innerHTML;
  for (const html of [card, detail]) {
    assert.doesNotMatch(html, /<script>|<img src=x|<svg onload|javascript:alert/);
    assert.match(html, /&lt;img src=x/);
  }
  assert.match(detail, /href="https:\/\/dlpsgame.com\/game\/"/);
  assert.doesNotMatch(detail, /Open PKGPS4 Link/);
  assert.doesNotMatch(detail, /Open SuperPSX Link/);
  const withSuperPSX = sandbox.testUI.buildDetailElement({ ...game, links: { superpsx: 'https://www.superpsx.com/game-ps4/' } }).innerHTML;
  assert.match(withSuperPSX, /href="https:\/\/www\.superpsx\.com\/game-ps4\/"/);
  assert.match(withSuperPSX, /Open SuperPSX Link/);
  const preview = element();
  sandbox.testUI.updateBigAvatarPreview(preview, 'assets/avatars/GAME/hero.png', game.title);
  assert.equal(preview.children[0].alt, game.title);
  assert.equal(preview.children[0].src, 'assets/avatars/GAME/hero.png');
});

test('mirror link rows validate URLs and escape provider and reason text', () => {
  // The mirrors panel is three tabs, each with its own list and summary, so
  // the fake container answers per-panel selectors the way the DOM does.
  const makePanel = () => {
    const list = { innerHTML: '', hidden: false, querySelectorAll() { return []; }, querySelector() { return null; } };
    const summary = { textContent: '', hidden: true };
    const empty = { hidden: false };
    return {
      list, summary, empty, hidden: false,
      querySelector(selector) {
        if (selector === '[data-link-list]') return list;
        if (selector === '[data-link-summary]') return summary;
        if (selector === '.download-mirrors__empty') return empty;
        return null;
      }
    };
  };
  const panels = { game: makePanel(), updates: makePanel(), dlc: makePanel() };
  const { list, summary } = panels.game;
  const container = {
    querySelector(selector) {
      const m = /^\[data-mirror-panel="(\w+)"\]$/.exec(selector);
      return m && panels[m[1]] ? panels[m[1]] : null;
    },
    querySelectorAll() { return []; }
  };
  const encode = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const sandbox = {
    document: {
      createElement: () => ({
        set textContent(value) { this.innerHTML = encode(value); },
        setAttribute(name, value) { this[name] = value; },
        get outerHTML() { return `<span data-value="${encode(this['data-value'] ?? '')}"></span>`; }
      }),
      addEventListener() {}
    },
    localStorage: { getItem() { return null; } },
    CatalogURLs, URL, window: {},
    LinkHealth: require('../assets/js/link-health.js').LinkHealth
  };
  vm.runInNewContext(readFileSync('assets/js/ui.js', 'utf8') + '\nglobalThis.testUI = UI;', sandbox);
  sandbox.testUI.renderMirrorLinks(container, 'CUSA12345', [
    { url: 'https://1fichier.com/?abc', provider: '<img src=x onerror=alert(1)>', kind: 'Game', part: 1 },
    { url: 'javascript:alert(1)', provider: 'Evil' },
    { url: 'https://unknown-host.test/x', provider: 'Unknown' }
  ], {
    'https://1fichier.com/?abc': { status: 'Redirected', lastChecked: '2026-01-02', reason: '<script>alert(1)</script>', redirectedTo: 'https://vik1ngf1le.online/f/x' }
  });
  assert.doesNotMatch(list.innerHTML, /<img src=x|<script>|javascript:alert|unknown-host/);
  assert.match(list.innerHTML, /&lt;img src=x/);
  assert.match(list.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(list.innerHTML, /href="https:\/\/1fichier\.com\/\?abc"/);
  assert.match(list.innerHTML, /Redirected/);
  assert.match(list.innerHTML, /Checked 2026-01-02/);
  assert.match(list.innerHTML, /vik1ngf1le\.online/);
  assert.match(summary.textContent, /1 link/);
  // Update and DLC tabs stay empty for a base-game-only entry.
  assert.equal(panels.updates.list.innerHTML, '');
  assert.equal(panels.dlc.list.innerHTML, '');
});

test('update and DLC mirrors render into their own tab, not the game tab', () => {
  const makePanel = () => {
    const list = { innerHTML: '', hidden: false, querySelectorAll() { return []; }, querySelector() { return null; } };
    return {
      list, hidden: false,
      summary: { textContent: '', hidden: true },
      empty: { hidden: false },
      querySelector(selector) {
        if (selector === '[data-link-list]') return list;
        if (selector === '[data-link-summary]') return { textContent: '', hidden: true };
        if (selector === '.download-mirrors__empty') return { hidden: false };
        return null;
      }
    };
  };
  const panels = { game: makePanel(), updates: makePanel(), dlc: makePanel() };
  const container = {
    querySelector(selector) {
      const m = /^\[data-mirror-panel="(\w+)"\]$/.exec(selector);
      return m && panels[m[1]] ? panels[m[1]] : null;
    },
    querySelectorAll() { return []; }
  };
  const encode = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const sandbox = {
    document: {
      createElement: () => ({
        set textContent(value) { this.innerHTML = encode(value); },
        setAttribute(name, value) { this[name] = value; },
        get outerHTML() { return `<span data-value="${encode(this['data-value'] ?? '')}"></span>`; }
      }),
      addEventListener() {}
    },
    localStorage: { getItem() { return null; } },
    CatalogURLs, URL, window: {},
    LinkHealth: require('../assets/js/link-health.js').LinkHealth
  };
  vm.runInNewContext(readFileSync('assets/js/ui.js', 'utf8') + '\nglobalThis.testUI = UI;', sandbox);

  sandbox.testUI.renderMirrorLinks(container, 'CUSA12345', [
    { url: 'https://1fichier.com/?base', provider: 'Base', kind: 'Game' }
  ], {}, {
    updates: [{
      id: 'CUSA12345-update-base-1.02-USA', gameId: 'CUSA12345', version: '1.02',
      kind: 'Fpkg', region: 'USA', size: '114 MB',
      links: [{ url: 'https://1fichier.com/?upd', provider: 'Base', kind: 'Update', part: 1 }]
    }],
    dlc: [{
      id: 'CUSA12345-dlc-season', gameId: 'CUSA12345', name: 'Season Pass',
      region: 'USA', size: '512 MB',
      links: [{ url: 'https://1fichier.com/?dlc', provider: 'Base', kind: 'DLC', part: 2 }]
    }]
  });

  assert.match(panels.game.list.innerHTML, /\?base/);
  assert.doesNotMatch(panels.game.list.innerHTML, /\?upd|\?dlc/);
  assert.match(panels.updates.list.innerHTML, /\?upd/);
  assert.match(panels.updates.list.innerHTML, /Update 1\.02/);
  assert.match(panels.dlc.list.innerHTML, /\?dlc/);
  assert.match(panels.dlc.list.innerHTML, /Season Pass/);
  // An internal record id never reaches the row as a label.
  assert.doesNotMatch(panels.dlc.list.innerHTML, /CUSA12345-dlc-/);
});


test('source title matching folds editions, aliases and keeps years distinct', async () => {
  const {
    baseTitle, titleTokens, compactKey, buildMatchIndex, matchBase, matchExact
  } = await import('../source-match.mjs');

  assert.equal(baseTitle('Yakuza Kiwami 3 & Dark Ties Deluxe Edition'), 'yakuza kiwami 3 and dark ties');
  assert.equal(baseTitle('Ghost of Tsushima Directors Cut'), 'ghost of tsushima');
  assert.equal(baseTitle('Cities Skylines - PlayStation 4 Edition'), 'cities skylines');
  assert.equal(baseTitle('Mafia 2 Definitive Edition'), 'mafia 2');
  assert.equal(baseTitle('Darkest Dungeon Ancestral Edition'), 'darkest dungeon');
  assert.equal(baseTitle('Persona 5 Tactica Digital Deluxe'), 'persona 5 tactica');
  assert.equal(baseTitle('LEGO NINJAGO Movie Video Game'), 'lego ninjago movie video game');
  assert.deepEqual(titleTokens('God of War Ragnarök'), ['god', 'of', 'war', 'ragnarok']);
  assert.equal(baseTitle('ABZÛ'), 'abzu');
  assert.equal(baseTitle('Cat Quest III'), baseTitle('Cat Quest 3'));
  assert.equal(baseTitle('Romance of The Three Kingdoms XIII'), baseTitle('Romance of the Three Kingdoms 13'));
  assert.equal(
    compactKey(baseTitle('Dungeons of The Hinterberg')),
    compactKey(baseTitle('Dungeons of Hinterberg'))
  );

  const index = buildMatchIndex([
    { id: 'CUSA00001', title: 'Resident Evil 2', slug: 'resident-evil-2' },
    { id: 'CUSA00002', title: 'Resident Evil 2 (1998)', slug: 'resident-evil-2-1998' },
    { id: 'CUSA00003', title: 'DOOM', slug: 'doom' },
    { id: 'CUSA00004', title: 'DOOM (1993)', slug: 'doom-1993' },
    { id: 'CUSA00010', title: 'Yakuza Kiwami 3 & Dark Ties', slug: 'yakuza-kiwami-3-dark-ties' },
    { id: 'PPSA00011', title: 'Yakuza Kiwami 3 & Dark Ties Deluxe Edition', slug: 'yakuza-kiwami-3-deluxe' },
    { id: 'PPSA00020', title: 'R-Type Final 3 Evolved', slug: 'r-type-final-3-evolved' },
    { id: 'CUSA00021', title: 'XIII', slug: 'xiii' },
    { id: 'CUSA00022', title: 'The Persistence', slug: 'the-persistence' },
    { id: 'CUSA00023', title: 'One Punch Man A Hero Nobody Knows AS', slug: 'one-punch-man-as' },
    { id: 'CUSA00024', title: 'Resonance of Fate 4K HD Edition', slug: 'resonance-of-fate' },
    { id: 'CUSA00025', title: 'God of War', slug: 'god-of-war' },
    { id: 'CUSA00026', title: 'God of War Ragnarök', slug: 'god-of-war-ragnarok' }
  ]);
  const ids = title => matchBase(index, { title }).map(g => g.id).sort();
  const first = title => matchBase(index, { title })[0]?.id;

  assert.deepEqual(ids('Resident Evil 2'), ['CUSA00001']);
  assert.deepEqual(ids('Resident Evil 2 (1998)'), ['CUSA00002']);
  assert.deepEqual(ids('Resident Evil 2 Deluxe Edition'), ['CUSA00001']);
  assert.deepEqual(ids('DOOM'), ['CUSA00003']);
  assert.deepEqual(ids('DOOM (1993)'), ['CUSA00004']);
  assert.deepEqual(ids('DOOM (2016)'), ['CUSA00003']);
  assert.deepEqual(ids('Yakuza Kiwami 3 and Dark Ties Deluxe Edition'), ['CUSA00010', 'PPSA00011']);
  assert.equal(matchExact(index, 'Yakuza Kiwami 3 and Dark Ties Deluxe Edition').length, 1);
  assert.equal(first('R Type Final 3'), 'PPSA00020');
  assert.equal(first('XIII Remake'), 'CUSA00021');
  assert.equal(first('The Persistence VR'), 'CUSA00022');
  assert.equal(first('One Punch Man A Hero Nobody Knows'), 'CUSA00023');
  assert.equal(first('End of Eternity 4K HD Edtion'), 'CUSA00024');
  assert.equal(first('God of War 2018'), 'CUSA00025');
  assert.equal(first('God of War Ragnarok'), 'CUSA00026');
});
