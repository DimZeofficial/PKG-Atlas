/**
 * Catalog export — CSV and JSON serialization for the PKG-Atlas database.
 *
 * Every serializer is a pure function over plain data: it takes records and
 * returns a string or a plain object, with no DOM and no fetch. That is what
 * lets tests/export.test.cjs require this file directly and assert on the exact
 * bytes it produces. The single DOM touch is `download()`, which checks for the
 * browser globals before using them and returns false when they are absent.
 *
 * Loaded as a classic script on the pages that offer export, so `CatalogExport`
 * is visible to the other scripts; the CommonJS tail is for Node only.
 */

const CatalogExport = {
  version: '1.0',

  /** Column order for the games CSV. Keeps exports diffable between runs. */
  gameColumns: [
    'id', 'legacyId', 'title', 'slug', 'region', 'releaseDate', 'developer',
    'publisher', 'genre', 'firmware', 'sizeGame', 'sizeUpdate', 'sizeDlc',
    'languages', 'addedDate', 'downloadSources', 'mirrorLinkCount',
    'linkStatus', 'updateCount', 'dlcCount', 'coverImage',
    'sourceDlpsgame', 'sourceSuperpsx', 'sourcePkgps4', 'aliases', 'description'
  ],

  updateColumns: [
    'id', 'gameId', 'gameTitle', 'version', 'kind', 'firmware', 'region',
    'size', 'label', 'source', 'sourcePage', 'linkCount', 'links'
  ],

  dlcColumns: [
    'id', 'gameId', 'gameTitle', 'name', 'count', 'region', 'size',
    'source', 'sourcePage', 'linkCount', 'links'
  ],

  /**
   * Escape one CSV field per RFC 4180.
   *
   * Two things happen here. Structurally: a field containing a quote, comma, or
   * line break is wrapped in quotes and its quotes doubled. Defensively: a
   * leading =, +, @, tab, or CR makes spreadsheet applications evaluate the cell
   * as a formula, so it is prefixed with a quote to force literal text. Hyphen
   * is deliberately not in that set — the catalog carries prose descriptions
   * that begin "- Single and Multiplayer..." and quoting those would corrupt
   * real data to guard against a formula shape that does not occur.
   */
  csvCell(value) {
    if (value === null || value === undefined) return '';
    let text = Array.isArray(value) ? value.join('; ') : String(value);
    if (/^[=+@\t\r]/.test(text)) text = `'${text}`;
    if (/["\n\r,]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
  },

  /** Rows (arrays of cells) to a CSV document. RFC 4180 line endings. */
  toCsv(rows, { bom = false } = {}) {
    const body = rows.map(row => row.map(cell => this.csvCell(cell)).join(',')).join('\r\n');
    const csv = rows.length ? `${body}\r\n` : '';
    return bom ? `\uFEFF${csv}` : csv;
  },

  /**
   * Build the lookups the serializers read from. Every argument is optional;
   * a missing piece leaves its columns empty rather than throwing, because a
   * partial database still exports usefully.
   */
  makeContext({ games = [], extras = null, addedDates = null, linkStatus = null, packageLinks = null } = {}) {
    const titles = new Map();
    for (const game of games) {
      const id = String(game?.id || '').toLowerCase();
      if (id) titles.set(id, game.title || '');
    }
    const statusIndex = {};
    for (const record of Object.values(linkStatus?.games || {})) {
      for (const [url, info] of Object.entries(record?.links || {})) statusIndex[url] = info;
    }
    return {
      titles,
      extrasByGame: extras?.games || {},
      updates: extras?.updates || {},
      dlc: extras?.dlc || {},
      addedDates: addedDates?.dates || addedDates || {},
      packageLinks: packageLinks?.games || packageLinks || {},
      statusIndex,
      statusByGame: linkStatus?.games || {}
    };
  },

  /** Base title for an extras record, falling back to the id when unknown. */
  titleFor(gameId, ctx) {
    return ctx?.titles?.get(String(gameId || '').toLowerCase()) || '';
  },

  /**
   * Worst status among a game's recorded mirrors, worst-first. Mirrors
   * data.js linkStatusOf so the CSV and the UI agree.
   */
  linkStatusFor(gameId, ctx) {
    const values = [];
    for (const info of Object.values(ctx?.statusByGame?.[gameId]?.links || {})) {
      if (info?.status) values.push(info.status);
    }
    if (!values.length) return '';
    for (const status of ['Working', 'Redirected', 'Broken', 'Unchecked']) {
      if (values.includes(status)) return status;
    }
    return '';
  },

  /** Update records associated with a base game, dangling ids dropped. */
  updatesForGame(gameId, ctx) {
    const ids = ctx?.extrasByGame?.[gameId]?.updates;
    if (!Array.isArray(ids)) return [];
    return ids.map(id => ctx.updates[id]).filter(Boolean);
  },

  /** DLC records associated with a base game, dangling ids dropped. */
  dlcForGame(gameId, ctx) {
    const ids = ctx?.extrasByGame?.[gameId]?.dlc;
    if (!Array.isArray(ids)) return [];
    return ids.map(id => ctx.dlc[id]).filter(Boolean);
  },

  /** Mirror links discovered for a game, newest shape first. */
  mirrorLinksFor(gameId, ctx) {
    return ctx?.packageLinks?.[gameId]?.links || [];
  },

  /** One game flattened to a row aligned with gameColumns. */
  gameToRow(game, ctx) {
    const links = game.links || {};
    const downloads = Array.isArray(game.downloads) ? game.downloads : [];
    return [
      game.id,
      game.legacyId || '',
      game.title,
      game.slug,
      game.region || '',
      game.releaseDate || '',
      game.developer || '',
      game.publisher || '',
      Array.isArray(game.genre) ? game.genre : [],
      game.firmware || '',
      game.size?.game || '',
      game.size?.update || '',
      game.size?.dlc || '',
      Array.isArray(game.languages) ? game.languages : [],
      ctx?.addedDates?.[game.id] || '',
      downloads.map(d => d?.source).filter(Boolean),
      this.mirrorLinksFor(game.id, ctx).length,
      this.linkStatusFor(game.id, ctx),
      this.updatesForGame(game.id, ctx).length,
      this.dlcForGame(game.id, ctx).length,
      game.coverImage || '',
      links.dlpsgame || '',
      links.superpsx || '',
      links.pkgps4 || '',
      Array.isArray(game.aliases) ? game.aliases : [],
      game.description || ''
    ];
  },

  /** Games to CSV rows, header first. */
  gamesToRows(games, ctx) {
    return [this.gameColumns, ...games.map(game => this.gameToRow(game, ctx))];
  },

  /** Games to a CSV document. */
  gamesToCsv(games, ctx, options) {
    return this.toCsv(this.gamesToRows(games, ctx), options);
  },

  /**
   * One update record flattened to a row aligned with updateColumns.
   * `linkCount` is the discovered mirror count; `links` keeps the URLs so an
   * export can be re-checked elsewhere.
   */
  updateToRow(record, ctx) {
    const links = Array.isArray(record.links) ? record.links : [];
    return [
      record.id,
      record.gameId,
      this.titleFor(record.gameId, ctx),
      record.version || '',
      record.kind || '',
      record.firmware || '',
      record.region || '',
      record.size || '',
      record.label || '',
      record.source || '',
      record.sourcePage || '',
      links.length,
      links.map(l => l?.url).filter(Boolean)
    ];
  },

  updatesToRows(updates, ctx) {
    return [this.updateColumns, ...updates.map(r => this.updateToRow(r, ctx))];
  },

  updatesToCsv(updates, ctx, options) {
    return this.toCsv(this.updatesToRows(updates, ctx), options);
  },

  /** One DLC record flattened to a row aligned with dlcColumns. */
  dlcToRow(record, ctx) {
    const links = Array.isArray(record.links) ? record.links : [];
    return [
      record.id,
      record.gameId,
      this.titleFor(record.gameId, ctx),
      record.name || '',
      record.count ?? '',
      record.region || '',
      record.size || '',
      record.source || '',
      record.sourcePage || '',
      links.length,
      links.map(l => l?.url).filter(Boolean)
    ];
  },

  dlcToRows(dlc, ctx) {
    return [this.dlcColumns, ...dlc.map(r => this.dlcToRow(r, ctx))];
  },

  dlcToCsv(dlc, ctx, options) {
    return this.toCsv(this.dlcToRows(dlc, ctx), options);
  },

  /**
   * One game as a self-contained metadata document: the catalog record plus
   * everything the site derives from it (extras, mirrors, status, added date).
   * `includeMirrorLinks` is opt-in because the full mirror set across the
   * catalog is several megabytes and only matters for a single-game export.
   */
  gameToDocument(game, ctx, { includeMirrorLinks = true } = {}) {
    const updates = this.updatesForGame(game.id, ctx);
    const dlc = this.dlcForGame(game.id, ctx);
    const doc = {
      id: game.id,
      title: game.title,
      slug: game.slug,
      description: game.description || '',
      developer: game.developer || '',
      publisher: game.publisher || '',
      releaseDate: game.releaseDate || '',
      genre: Array.isArray(game.genre) ? game.genre : [],
      region: game.region || '',
      firmware: game.firmware || '',
      coverImage: game.coverImage || '',
      size: {
        game: game.size?.game || '',
        update: game.size?.update || '',
        dlc: game.size?.dlc || ''
      },
      languages: Array.isArray(game.languages) ? game.languages : [],
      aliases: Array.isArray(game.aliases) ? game.aliases : [],
      links: game.links || {},
      downloads: Array.isArray(game.downloads) ? game.downloads : [],
      password: game.password || '',
      addedDate: ctx?.addedDates?.[game.id] || '',
      linkStatus: this.linkStatusFor(game.id, ctx),
      updateCount: updates.length,
      dlcCount: dlc.length,
      updates: updates.map(r => ({
        id: r.id, version: r.version || '', kind: r.kind || '',
        firmware: r.firmware || '', region: r.region || '', size: r.size || '',
        source: r.source || '', sourcePage: r.sourcePage || '',
        linkCount: Array.isArray(r.links) ? r.links.length : 0
      })),
      dlc: dlc.map(r => ({
        id: r.id, name: r.name || '', count: r.count ?? null, region: r.region || '',
        size: r.size || '', source: r.source || '', sourcePage: r.sourcePage || '',
        linkCount: Array.isArray(r.links) ? r.links.length : 0
      }))
    };
    if (game.legacyId) doc.legacyId = game.legacyId;
    if (includeMirrorLinks) {
      doc.mirrorLinks = this.mirrorLinksFor(game.id, ctx).map(l => ({
        url: l.url, provider: l.provider || '', kind: l.kind || '',
        part: l.part ?? null, status: l.status || 'Unchecked'
      }));
    }
    return doc;
  },

  /**
   * A set of games as a JSON export document. `label` describes what the set
   * is ("filtered results", "full database") so a downloaded file identifies
   * itself without needing its filename.
   */
  gamesToJson(games, ctx, { label = 'catalog', includeMirrorLinks = false } = {}) {
    return {
      version: this.version,
      kind: 'games',
      label,
      exportedAt: new Date().toISOString(),
      count: games.length,
      games: games.map(game => this.gameToDocument(game, ctx, { includeMirrorLinks }))
    };
  },

  /** Extras (updates + DLC) as a JSON export document. */
  extrasToJson(updates, dlc, ctx, { kind = 'extras', label = 'extras' } = {}) {
    return {
      version: this.version,
      kind,
      label,
      exportedAt: new Date().toISOString(),
      updateCount: updates.length,
      dlcCount: dlc.length,
      updates: kind === 'extras' || kind === 'updates' ? updates.map(r => ({
        ...r, gameTitle: this.titleFor(r.gameId, ctx)
      })) : [],
      dlc: kind === 'extras' || kind === 'dlc' ? dlc.map(r => ({
        ...r, gameTitle: this.titleFor(r.gameId, ctx)
      })) : []
    };
  },

  /**
   * The whole database as one document. Mirror links are included only when
   * asked for: they are the largest part of the catalog and the games/DLC/
   * update records are what a reader usually wants.
   */
  databaseToJson({ games = [], extras = null, addedDates = null, linkStatus = null, packageLinks = null, includeMirrorLinks = false } = {}) {
    const ctx = this.makeContext({ games, extras, addedDates, linkStatus, packageLinks });
    return {
      version: this.version,
      kind: 'database',
      label: 'full database',
      exportedAt: new Date().toISOString(),
      counts: {
        games: games.length,
        updates: Object.keys(extras?.updates || {}).length,
        dlc: Object.keys(extras?.dlc || {}).length
      },
      games: games.map(game => this.gameToDocument(game, ctx, { includeMirrorLinks })),
      updates: Object.values(extras?.updates || {}).map(r => ({ ...r, gameTitle: this.titleFor(r.gameId, ctx) })),
      dlc: Object.values(extras?.dlc || {}).map(r => ({ ...r, gameTitle: this.titleFor(r.gameId, ctx) }))
    };
  },

  /**
   * Save a string as a file. Returns false when there is no browser to do it
   * in, so callers can report honestly instead of failing silently.
   *
   * The anchor is appended before the click: Firefox ignores clicks on detached
   * elements, and revoking the object URL on the next tick gives the browser
   * time to start the download before the URL stops resolving.
   */
  download(filename, content, mime = 'text/plain;charset=utf-8') {
    if (typeof Blob === 'undefined' || typeof URL === 'undefined' ||
        typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return false;
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    return true;
  },

  /** Timestamped filename suffix, e.g. "2026-12-18". */
  stamp(date = new Date()) {
    const iso = date.toISOString();
    return iso.slice(0, 10);
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CatalogExport };
}