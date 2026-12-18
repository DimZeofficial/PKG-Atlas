/**
 * Database health calculations for PKG-Atlas.
 *
 * Every number comes from the real data files:
 *   data/games.json          base games
 *   data/extras.json         updates + DLC (data/extras.json)
 *   data/package-links.json  discovered mirror links
 *   data/links-status.json   CI link-check results
 *   data/added-dates.json    catalog addition dates (optional)
 *   data/validation-report.json  written by scripts/validate-games.mjs
 *
 * No statistic here is hardcoded or fabricated: when a file is missing or
 * a value cannot be computed it is left null so the UI shows "Unknown".
 */
const DbHealth = {
  /** Worst status for one game's recorded link checks (same order the UI uses). */
  gameLinkStatus(statusRecord) {
    if (!statusRecord || !statusRecord.links) return '';
    const values = Object.values(statusRecord.links).map(i => i?.status).filter(Boolean);
    if (!values.length) return '';
    for (const s of ['Working', 'Redirected', 'Broken', 'Unchecked']) {
      if (values.includes(s)) return s;
    }
    return '';
  },

  /** Count duplicate package IDs (games sharing one CUSA/PPSA ID). */
  duplicateIds(games) {
    const seen = new Map();
    for (const game of games || []) {
      const id = game?.id;
      if (!id) continue;
      seen.set(id, (seen.get(id) || 0) + 1);
    }
    const dupes = [...seen.entries()].filter(([, n]) => n > 1);
    return {
      ids: dupes.length,
      extraEntries: dupes.reduce((sum, [, n]) => sum + n - 1, 0),
      list: dupes.map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    };
  },

  /**
   * Missing metadata per field. "Missing" means absent, empty, or the literal
   * placeholder "Unknown" the catalog uses for unknown values.
   */
  missingMetadata(games) {
    const fields = ['developer', 'publisher', 'releaseDate', 'genre', 'languages', 'description', 'firmware', 'size'];
    const counts = Object.fromEntries(fields.map(f => [f, 0]));
    const isBlank = value => value === null || value === undefined ||
      (typeof value === 'string' && (value.trim() === '' || value.toLowerCase() === 'unknown'));
    for (const game of games || []) {
      if (isBlank(game.developer)) counts.developer++;
      if (isBlank(game.publisher)) counts.publisher++;
      if (isBlank(game.releaseDate)) counts.releaseDate++;
      if (!Array.isArray(game.genre) || !game.genre.filter(g => !isBlank(g)).length) counts.genre++;
      if (!Array.isArray(game.languages) || !game.languages.filter(l => !isBlank(l)).length) counts.languages++;
      if (isBlank(game.description)) counts.description++;
      if (isBlank(game.firmware)) counts.firmware++;
      if (isBlank(game.size?.game)) counts.size++;
    }
    return counts;
  },

  /** Missing artwork: no cover field, an empty cover, or the placeholder image. */
  missingArtwork(games) {
    const list = [];
    for (const game of games || []) {
      const cover = game?.coverImage;
      if (!cover || typeof cover !== 'string' || cover.includes('placeholders.dev')) list.push(game.id);
    }
    return { count: list.length, list };
  },

  /**
   * Invalid URLs across the catalog: game cover/source links, mirror links,
   * and extra links, checked against the same CatalogURLs allowlists the
   * validation script uses. CatalogURLs must be passed in so this stays
   * usable in tests and in the browser.
   */
  invalidUrls(games, extras, packageLinks, CatalogURLs) {
    const checks = [];
    const fail = (where, url) => checks.push({ where, url: String(url ?? '') });
    const checker = CatalogURLs || null;
    if (!checker || typeof checker.valid !== 'function' || typeof checker.validMirrorUrl !== 'function') {
      return { count: null, list: [] };
    }
    const valid = (value, field) => checker.valid.call(checker, value, field);
    const validMirror = value => checker.validMirrorUrl.call(checker, value);
    for (const game of games || []) {
      if (!valid(game.coverImage, 'coverImage')) fail(`${game.id} coverImage`, game.coverImage);
      for (const [field, url] of Object.entries(game.links || {})) {
        if (!valid(url, field)) fail(`${game.id} links.${field}`, url);
      }
    }
    for (const [id, record] of Object.entries(packageLinks?.games || {})) {
      for (const link of record?.links || []) {
        if (!validMirror(link.url)) fail(`package-links ${id}`, link.url);
      }
      for (const page of record?.sourcePages || []) {
        if (!valid(page, page.includes('pkgps4') ? 'pkgps4' : page.includes('dlpsgame') ? 'dlpsgame' : 'superpsx')) {
          fail(`package-links ${id} source page`, page);
        }
      }
    }
    for (const [kind, map] of [['update', extras?.updates], ['dlc', extras?.dlc]]) {
      for (const [id, record] of Object.entries(map || {})) {
        for (const link of record?.links || []) {
          if (!validMirror(link.url)) fail(`extras.${kind} ${id}`, link.url);
        }
        if (record?.sourcePage && record?.source && !valid(record.sourcePage, record.source)) {
          fail(`extras.${kind} ${id} sourcePage`, record.sourcePage);
        }
      }
    }
    return { count: checks.length, list: checks };
  },

  /** Summarize shared link health records (data/links-status.json). */
  linkStatusSummary(statusDoc) {
    const counts = { Working: 0, Broken: 0, Redirected: 0, Unchecked: 0 };
    let checkedLinks = 0;
    let games = 0;
    for (const record of Object.values(statusDoc?.games || {})) {
      games++;
      for (const info of Object.values(record?.links || {})) {
        const status = ['Working', 'Broken', 'Redirected', 'Unchecked'].includes(info?.status) ? info.status : 'Unchecked';
        counts[status]++;
        if (info?.status && info.status !== 'Unchecked') checkedLinks++;
      }
    }
    return {
      games,
      counts,
      total: counts.Working + counts.Broken + counts.Redirected + counts.Unchecked,
      checked: checkedLinks,
      unchecked: counts.Unchecked,
      broken: counts.Broken
    };
  },

  /** Count unchecked links across the extras database (updates + DLC). */
  extrasLinkSummary(extras) {
    const out = { updateLinks: 0, updateUnchecked: 0, dlcLinks: 0, dlcUnchecked: 0, updateBroken: 0, dlcBroken: 0 };
    for (const record of Object.values(extras?.updates || {})) {
      for (const link of record?.links || []) {
        out.updateLinks++;
        if (link.status === 'Unchecked') out.updateUnchecked++;
        if (link.status === 'Broken') out.updateBroken++;
      }
    }
    for (const record of Object.values(extras?.dlc || {})) {
      for (const link of record?.links || []) {
        out.dlcLinks++;
        if (link.status === 'Unchecked') out.dlcUnchecked++;
        if (link.status === 'Broken') out.dlcBroken++;
      }
    }
    return out;
  },

  /** Latest recorded check across the link status and validation reports. */
  lastValidationDate(validationReport, statusDoc) {
    const candidates = [];
    if (validationReport?.generatedAt) candidates.push(validationReport.generatedAt);
    if (statusDoc?.generatedAt) candidates.push(statusDoc.generatedAt);
    for (const record of Object.values(statusDoc?.games || {})) {
      for (const info of Object.values(record?.links || {})) {
        if (info?.checkedAt) candidates.push(info.checkedAt);
        if (info?.lastChecked) candidates.push(`${info.lastChecked}T00:00:00Z`);
      }
    }
    const times = candidates.map(v => Date.parse(v)).filter(Number.isFinite);
    if (!times.length) return null;
    return new Date(Math.max(...times)).toISOString();
  },

  /**
   * Database completeness: percentage of the catalog's core fields that are
   * present. Field weights are equal. Returns null when there are no games.
   */
  completeness(games, missing) {
    if (!games || !games.length) return null;
    const total = games.length;
    const checks = [
      total - missing.developer,
      total - missing.publisher,
      total - missing.releaseDate,
      total - missing.genre,
      total - missing.languages,
      total - missing.description,
      total - missing.firmware,
      total - missing.size
    ];
    const filled = checks.reduce((a, b) => a + b, 0);
    const possible = total * checks.length;
    return possible ? Math.round((filled / possible) * 1000) / 10 : null;
  },

  /**
   * Build the whole health report from the raw documents.
   * Anything not passed in is treated as missing and reported as null/0.
   */
  build({ gamesDoc, extrasDoc, packageLinksDoc, statusDoc, addedDatesDoc, validationReport, CatalogURLs } = {}) {
    const games = gamesDoc?.games || [];
    const missing = this.missingMetadata(games);
    const dupes = this.duplicateIds(games);
    const artwork = this.missingArtwork(games);
    const urls = this.invalidUrls(games, extrasDoc, packageLinksDoc, CatalogURLs);
    const linkSummary = this.linkStatusSummary(statusDoc);
    const extrasLinks = this.extrasLinkSummary(extrasDoc);
    const updates = Object.keys(extrasDoc?.updates || {}).length;
    const dlc = Object.keys(extrasDoc?.dlc || {}).length;
    const dated = addedDatesDoc?.dates ? Object.keys(addedDatesDoc.dates).length : null;
    const validator = validationReport?.valid === true ? validationReport : null;

    return {
      generatedAt: validationReport?.generatedAt || null,
      totals: {
        games: games.length,
        dlc,
        updates,
        extras: dlc + updates,
        datedGames: dated,
        mirrorLinks: Object.values(packageLinksDoc?.games || {}).reduce((sum, r) => sum + (r?.links?.length || 0), 0)
      },
      duplicates: { ids: dupes.ids, extraEntries: dupes.extraEntries, list: dupes.list },
      missingMetadata: { total: Object.values(missing).reduce((a, b) => a + b, 0), fields: missing },
      missingArtwork: artwork,
      invalidUrls: urls,
      links: {
        checked: linkSummary.checked,
        unchecked: linkSummary.unchecked,
        broken: linkSummary.broken,
        redirected: linkSummary.counts.Redirected,
        working: linkSummary.counts.Working,
        gamesWithStatus: linkSummary.games,
        totalCheckedRecords: linkSummary.total,
        extras: extrasLinks
      },
      lastValidation: this.lastValidationDate(validationReport, statusDoc),
      completeness: this.completeness(games, missing),
      validation: validator ? {
        valid: true,
        checks: validator.checks || {},
        errors: validator.errors?.length || 0
      } : null
    };
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { DbHealth };
}
