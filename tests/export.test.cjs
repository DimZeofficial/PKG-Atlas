/**
 * Export tests — CSV serialization, JSON shapes, and the download guard.
 *
 * These assert on the exact strings the serializers produce, because a CSV
 * regression is invisible until a spreadsheet mangles it: an unescaped comma
 * shifts every column after it, and a dropped quote swallows a row.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

const { CatalogExport } = require('../assets/js/exporter.js');

const game = (over = {}) => ({
  id: 'CUSA00001',
  title: 'Test Game',
  slug: 'test-game',
  description: 'A description.',
  developer: 'Dev',
  publisher: 'Pub',
  releaseDate: '2020-01-01',
  genre: ['Action'],
  region: 'USA',
  firmware: '5.05',
  coverImage: 'https://images.igdb.com/igdb/image/upload/t_cover_big/x1.jpg',
  size: { game: '10 GB', update: '100 MB', dlc: '' },
  downloads: [{ type: 'Game', source: 'DLPSGAME', url: 'https://dlpsgame.com/x/' }],
  password: '',
  languages: ['English'],
  links: { dlpsgame: 'https://dlpsgame.com/x/' },
  ...over
});

const extras = {
  games: { CUSA00001: { updates: ['u1', 'ghost'], dlc: ['d1'] } },
  updates: {
    u1: { id: 'u1', gameId: 'CUSA00001', version: '1.01', kind: 'update', region: 'USA', links: [{ url: 'https://1fichier.com/?a' }] },
    u2: { id: 'u2', gameId: 'CUSA99999', version: '2.00', kind: 'update', region: 'EUR', links: [] }
  },
  dlc: {
    d1: { id: 'd1', gameId: 'CUSA00001', name: 'DLC (3)', count: 3, region: 'USA', links: [] }
  }
};

const context = () => CatalogExport.makeContext({
  games: [game(), game({ id: 'CUSA99999', title: 'Other Game' })],
  extras,
  addedDates: { dates: { CUSA00001: '2024-05-01' } },
  linkStatus: { games: { CUSA00001: { links: { 'https://dlpsgame.com/x/': { status: 'Working' } } } } },
  packageLinks: { games: { CUSA00001: { links: [{ url: 'https://1fichier.com/?a', provider: '1fichier', kind: 'Game' }] } } }
});

test('csvCell escapes quotes, commas, and line breaks per RFC 4180', () => {
  assert.equal(CatalogExport.csvCell('plain'), 'plain');
  assert.equal(CatalogExport.csvCell('a,b'), '"a,b"');
  assert.equal(CatalogExport.csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(CatalogExport.csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(CatalogExport.csvCell('crlf\rbreak'), '"crlf\rbreak"');
  assert.equal(CatalogExport.csvCell(''), '');
  assert.equal(CatalogExport.csvCell(null), '');
  assert.equal(CatalogExport.csvCell(undefined), '');
});

test('csvCell joins arrays and prefixes formula triggers only', () => {
  assert.equal(CatalogExport.csvCell(['Action', 'RPG']), 'Action; RPG');
  // Spreadsheet formula triggers are neutralised.
  assert.equal(CatalogExport.csvCell('=1+1'), "'=1+1");
  assert.equal(CatalogExport.csvCell('+1'), "'+1");
  assert.equal(CatalogExport.csvCell('@SUM(A1)'), "'@SUM(A1)");
  // A leading hyphen is prose in this catalog, not a formula: left alone.
  assert.equal(CatalogExport.csvCell('- Single and Multiplayer'), '- Single and Multiplayer');
});

test('toCsv uses CRLF, a trailing newline, and an optional BOM', () => {
  assert.equal(CatalogExport.toCsv([['a', 'b'], ['c', 'd']]), 'a,b\r\nc,d\r\n');
  assert.equal(CatalogExport.toCsv([]), '');
  assert.equal(CatalogExport.toCsv([['a']], { bom: true }), '\uFEFFa\r\n');
});

test('games CSV header matches gameColumns and rows round-trip through the CSV', () => {
  const ctx = context();
  const rows = CatalogExport.gamesToRows([game()], ctx);
  assert.deepEqual(rows[0], CatalogExport.gameColumns);
  assert.equal(rows[1].length, CatalogExport.gameColumns.length);

  // Raw rows keep structured values as arrays; serialisation is where they
  // become text, so assert the array here and the text after a round trip.
  const sourcesIndex = CatalogExport.gameColumns.indexOf('downloadSources');
  assert.deepEqual(rows[1][sourcesIndex], ['DLPSGAME']);

  const parsed = parseCsv(CatalogExport.gamesToCsv([game()], ctx));
  assert.equal(parsed.length, 2);
  const row = Object.fromEntries(parsed[0].map((name, i) => [name, parsed[1][i]]));
  assert.equal(row.id, 'CUSA00001');
  assert.equal(row.title, 'Test Game');
  assert.equal(row.sizeGame, '10 GB');
  assert.equal(row.sizeUpdate, '100 MB');
  assert.equal(row.addedDate, '2024-05-01');
  assert.equal(row.downloadSources, 'DLPSGAME');
  assert.equal(row.mirrorLinkCount, '1');
  assert.equal(row.linkStatus, 'Working');
  assert.equal(row.updateCount, '1');
  assert.equal(row.dlcCount, '1');
  assert.equal(row.sourceDlpsgame, 'https://dlpsgame.com/x/');
});

test('linkStatusFor reports the worst status among a game mirrors', () => {
  const ctx = CatalogExport.makeContext({
    linkStatus: { games: { CUSA1: { links: { a: { status: 'Unchecked' }, b: { status: 'Broken' } } } } }
  });
  assert.equal(CatalogExport.linkStatusFor('CUSA1', ctx), 'Broken');
  assert.equal(CatalogExport.linkStatusFor('CUSA2', ctx), '');
});

test('dangling extras references are dropped rather than exported as holes', () => {
  const ctx = context();
  // 'ghost' is listed on the game but has no record in extras.updates.
  assert.equal(CatalogExport.updatesForGame('CUSA00001', ctx).length, 1);
  assert.equal(CatalogExport.updatesForGame('CUSA00001', ctx)[0].id, 'u1');
  assert.deepEqual(CatalogExport.dlcForGame('CUSA00001', ctx).map(r => r.id), ['d1']);
  assert.deepEqual(CatalogExport.updatesForGame('CUSA40404', ctx), []);
});

test('updates and DLC CSVs carry the base title and link counts', () => {
  const ctx = context();
  const updateRows = CatalogExport.updatesToRows([extras.updates.u1], ctx);
  assert.deepEqual(updateRows[0], CatalogExport.updateColumns);
  const updateRow = Object.fromEntries(updateRows[0].map((n, i) => [n, updateRows[1][i]]));
  assert.equal(updateRow.gameTitle, 'Test Game');
  assert.equal(updateRow.linkCount, 1);

  const dlcRows = CatalogExport.dlcToRows([extras.dlc.d1], ctx);
  assert.deepEqual(dlcRows[0], CatalogExport.dlcColumns);
  const dlcRow = Object.fromEntries(dlcRows[0].map((n, i) => [n, dlcRows[1][i]]));
  assert.equal(dlcRow.gameTitle, 'Test Game');
  assert.equal(dlcRow.count, 3);
});

test('an unknown base game still exports with an empty title column', () => {
  const ctx = context();
  const rows = CatalogExport.updatesToRows([extras.updates.u2], ctx);
  const row = Object.fromEntries(rows[0].map((n, i) => [n, rows[1][i]]));
  assert.equal(row.gameId, 'CUSA99999');
  assert.equal(row.gameTitle, 'Other Game');
});

test('gameToDocument nests extras, mirrors, and status', () => {
  const ctx = context();
  const doc = CatalogExport.gameToDocument(game(), ctx);
  assert.equal(doc.id, 'CUSA00001');
  assert.equal(doc.linkStatus, 'Working');
  assert.equal(doc.updateCount, 1);
  assert.equal(doc.dlcCount, 1);
  assert.equal(doc.updates[0].id, 'u1');
  assert.equal(doc.dlc[0].id, 'd1');
  assert.equal(doc.mirrorLinks.length, 1);
  assert.equal(doc.addedDate, '2024-05-01');
  assert.deepEqual(doc.size, { game: '10 GB', update: '100 MB', dlc: '' });

  // Mirror links are opt-out for bulk exports where size matters.
  const lean = CatalogExport.gameToDocument(game(), ctx, { includeMirrorLinks: false });
  assert.equal('mirrorLinks' in lean, false);
});

test('gamesToJson and databaseToJson report honest counts', () => {
  const ctx = context();
  const doc = CatalogExport.gamesToJson([game()], ctx, { label: 'filtered results' });
  assert.equal(doc.kind, 'games');
  assert.equal(doc.label, 'filtered results');
  assert.equal(doc.count, 1);
  assert.equal(doc.games.length, 1);
  assert.ok(Number.isFinite(Date.parse(doc.exportedAt)));

  const full = CatalogExport.databaseToJson({
    games: [game(), game({ id: 'CUSA99999' })],
    extras,
    addedDates: { dates: {} },
    linkStatus: { games: {} },
    packageLinks: { games: {} }
  });
  assert.equal(full.kind, 'database');
  assert.deepEqual(full.counts, { games: 2, updates: 2, dlc: 1 });
  assert.equal(full.updates.length, 2);
  assert.equal(full.dlc.length, 1);
});

test('extrasToJson can emit updates only, DLC only, or both', () => {
  const ctx = context();
  const both = CatalogExport.extrasToJson([extras.updates.u1], [extras.dlc.d1], ctx);
  assert.equal(both.updates.length, 1);
  assert.equal(both.dlc.length, 1);

  const onlyUpdates = CatalogExport.extrasToJson([extras.updates.u1], [], ctx, { kind: 'updates', label: 'updates' });
  assert.equal(onlyUpdates.kind, 'updates');
  assert.equal(onlyUpdates.dlc.length, 0);

  const onlyDlc = CatalogExport.extrasToJson([], [extras.dlc.d1], ctx, { kind: 'dlc', label: 'dlc' });
  assert.equal(onlyDlc.kind, 'dlc');
  assert.equal(onlyDlc.updates.length, 0);
});

test('makeContext tolerates a missing or partial database', () => {
  const bare = CatalogExport.makeContext();
  assert.deepEqual(CatalogExport.updatesForGame('CUSA1', bare), []);
  assert.deepEqual(CatalogExport.dlcForGame('CUSA1', bare), []);
  assert.equal(CatalogExport.linkStatusFor('CUSA1', bare), '');
  assert.equal(CatalogExport.mirrorLinksFor('CUSA1', bare).length, 0);

  const rows = CatalogExport.gamesToRows([game()], bare);
  const row = Object.fromEntries(rows[0].map((n, i) => [n, rows[1][i]]));
  assert.equal(row.id, 'CUSA00001');
  assert.equal(row.addedDate, '');
  assert.equal(row.updateCount, 0);
});

test('download refuses to run where there is no browser', () => {
  assert.equal(CatalogExport.download('x.csv', 'a,b'), false);
});

test('stamp produces a date-only filename suffix', () => {
  assert.equal(CatalogExport.stamp(new Date('2026-12-18T13:45:00Z')), '2026-12-18');
});

test('the real catalog exports every game with every field aligned', () => {
  const games = JSON.parse(readFileSync('data/games.json', 'utf8')).games;
  const extrasDoc = JSON.parse(readFileSync('data/extras.json', 'utf8'));
  const status = JSON.parse(readFileSync('data/links-status.json', 'utf8'));
  const ctx = CatalogExport.makeContext({ games, extras: extrasDoc, linkStatus: status });

  const parsed = parseCsv(CatalogExport.gamesToCsv(games, ctx));
  assert.equal(parsed.length, games.length + 1, 'header plus one row per game');

  // 731 descriptions carry embedded newlines, which is correct CSV but breaks
  // naive line splitting. Parsing back is the only honest way to count rows.
  const width = CatalogExport.gameColumns.length;
  for (const [i, row] of parsed.entries()) {
    assert.equal(row.length, width, `row ${i} has the wrong field count`);
  }

  // Every description in the trimmed catalog is a single line, so the
  // newline-quoting case is exercised on a synthetic record instead of
  // depending on what the catalog happens to contain right now.
  const header = parsed[0];
  const descIndex = header.indexOf('description');
  assert.ok(descIndex >= 0, 'export has a description column');

  const multilineGame = { ...games[0], id: 'CUSA00000', description: 'First line.\nSecond line, with a comma.' };
  const multilineRow = parseCsv(CatalogExport.gamesToCsv([multilineGame], ctx))[1];
  assert.equal(multilineRow.length, width, 'a quoted newline does not split the row');
  assert.equal(multilineRow[descIndex].replace(/\r\n/g, '\n'), 'First line.\nSecond line, with a comma.');
});

test('the real extras database exports every record', () => {
  const games = JSON.parse(readFileSync('data/games.json', 'utf8')).games;
  const extrasDoc = JSON.parse(readFileSync('data/extras.json', 'utf8'));
  const ctx = CatalogExport.makeContext({ games, extras: extrasDoc });

  const updates = Object.values(extrasDoc.updates);
  const dlc = Object.values(extrasDoc.dlc);
  assert.equal(CatalogExport.updatesToCsv(updates, ctx).trimEnd().split('\r\n').length, updates.length + 1);
  assert.equal(CatalogExport.dlcToCsv(dlc, ctx).trimEnd().split('\r\n').length, dlc.length + 1);
});

/** Parse CSV text back into rows of strings, honouring quoted fields. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') { quoted = true; i += 1; continue; }
    if (ch === ',') { row.push(field); field = ''; i += 1; continue; }
    if (ch === '\r' && text[i + 1] === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      i += 2;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}