/**
 * Data Management Layer
 * Handles fetching, filtering, and sorting of game data.
 */
class GameDatabase {
  constructor() {
    this.games = [];
    this.filteredGames = [];
    this.filters = {
      genre: [],
      firmware: [],
      searchQuery: '',
      sortBy: 'title',
      sortOrder: 'asc',
      sizeRangeMin: null,
      sizeRangeMax: null,
      hidePlaceholderSizes: false,
      region: [],
      developer: [],
      publisher: [],
      language: [],
      linkStatus: '',
      hasDlc: false,
      hasUpdates: false,
      addedMin: null,
      addedMax: null
    };
    this.addedDates = {};
  }

  /**
   * Load games from the JSON file.
   * Automatically handles localhost, subpaths, and GitHub Pages hosting.
   */
  async load() {
    try {
      const basePath = window.location.pathname.replace(/\/[^/]*$/, '');
      const primaryUrl = `${basePath}/data/games.json`;
      console.log('📂 Fetching games from:', primaryUrl);

      let response;
      try {
        response = await fetch(primaryUrl);
      } catch (e) {
        response = null;
      }

      if (!response || !response.ok) {
        // Fallback to relative path
        response = await fetch('data/games.json');
      }

      if (!response.ok) throw new Error(`Failed to load games data (${response.status})`);
      const data = await response.json();
      this.games = data.games || [];
      this.filteredGames = [...this.games];
      this.packageLinks = {};
      this.linkStatus = { games: {} };
      this.extras = { games: {}, updates: {}, dlc: {} };
      await Promise.all([this.loadLinkData(basePath), this.loadExtras(basePath)]);
      await this.loadAddedDates(basePath);
      return this;
    } catch (error) {
      console.error('Error loading game database:', error);
      this.games = [];
      this.filteredGames = [];
      return this;
    }
  }

  /**
   * Load the optional mirror-link catalog and shared link-status data.
   * Both files are enhancements: a missing or broken one must not stop the
   * game catalog from loading.
   */
  async loadLinkData(basePath) {
    const get = async name => {
      for (const url of [`${basePath}/data/${name}`, `data/${name}`]) {
        try {
          const res = await fetch(url);
          if (res && res.ok) return await res.json();
        } catch { /* try next path */ }
      }
      return null;
    };
    const [links, status] = await Promise.all([
      get('package-links.json'),
      get('links-status.json')
    ]);
    this.packageLinks = links?.games || {};
    this.linkStatus = status && typeof status === 'object' ? status : { games: {} };
  }

  /**
   * Load the optional DLC / update database (data/extras.json).
   * Records are keyed by stable IDs and reference their base game by gameId.
   * Like the link data, a missing file must not stop the catalog loading.
   */
  async loadExtras(basePath) {
    const get = async () => {
      for (const url of [`${basePath}/data/extras.json`, 'data/extras.json']) {
        try {
          const res = await fetch(url);
          if (res && res.ok) return await res.json();
        } catch { /* try next path */ }
      }
      return null;
    };
    const doc = await get();
    if (doc && typeof doc === 'object') {
      this.extras = {
        games: doc.games && typeof doc.games === 'object' ? doc.games : {},
        updates: doc.updates && typeof doc.updates === 'object' ? doc.updates : {},
        dlc: doc.dlc && typeof doc.dlc === 'object' ? doc.dlc : {}
      };
    } else {
      this.extras = { games: {}, updates: {}, dlc: {} };
    }
  }

  /**
   * Load the optional catalog addition dates (data/added-dates.json), keyed by
   * game ID. These are the dates a catalog entry first appeared on its source
   * page (the DLPSGAME post date), so "database addition date" sorting and
   * filtering use real recorded dates and never a guessed one.
   */
  async loadAddedDates(basePath) {
    const get = async () => {
      for (const url of [`${basePath}/data/added-dates.json`, 'data/added-dates.json']) {
        try {
          const res = await fetch(url);
          if (res && res.ok) return await res.json();
        } catch { /* try next path */ }
      }
      return null;
    };
    const doc = await get();
    const dates = doc && typeof doc === 'object' && doc.dates && typeof doc.dates === 'object' ? doc.dates : {};
    this.addedDates = {};
    for (const [id, date] of Object.entries(dates)) {
      if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date)) this.addedDates[id] = date;
    }
  }

  /** Timestamp of the catalog addition date for sorting, or NaN when not known. */
  addedTime(gameId) {
    const value = this.addedDates?.[gameId];
    if (!value) return NaN;
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : NaN;
  }

  /** Link-health status recorded for a game in data/links-status.json, or ''. */
  linkStatusOf(gameId) {
    const record = this.linkStatus?.games?.[gameId];
    if (!record || !record.links) return '';
    const values = Object.values(record.links).map(info => info?.status).filter(Boolean);
    if (!values.length) return '';
    for (const status of ['Working', 'Redirected', 'Broken', 'Unchecked']) {
      if (values.includes(status)) return status;
    }
    return '';
  }

  /** Known regions in a stable list, plus any odd values present in the catalog. */
  allRegions() {
    const known = ['USA', 'EUR', 'JPN', 'ASIA'];
    const extra = new Set();
    for (const game of this.games) {
      const region = (game.region || '').trim();
      if (region && !known.includes(region)) extra.add(region);
    }
    return [...known, ...[...extra].sort()];
  }

  /** Distinct developer names, sorted, excluding the placeholder value. */
  allDevelopers() {
    const set = new Set();
    for (const game of this.games) {
      const developer = (game.developer || '').trim();
      if (developer && developer.toLowerCase() !== 'unknown') set.add(developer);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  /** Distinct publisher names, sorted, excluding the placeholder value. */
  allPublishers() {
    const set = new Set();
    for (const game of this.games) {
      const publisher = (game.publisher || '').trim();
      if (publisher && publisher.toLowerCase() !== 'unknown') set.add(publisher);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  /** Distinct language names, sorted. */
  allLanguages() {
    const set = new Set();
    for (const game of this.games) {
      for (const language of game.languages || []) {
        const value = String(language || '').trim();
        if (value) set.add(value);
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  /** Distinct link-status values present in the catalog (Working, Broken, ...). */
  allLinkStatuses() {
    const set = new Set();
    for (const record of Object.values(this.linkStatus?.games || {})) {
      for (const info of Object.values(record?.links || {})) {
        if (info?.status) set.add(info.status);
      }
    }
    return ['Working', 'Redirected', 'Broken', 'Unchecked'].filter(s => set.has(s) || s === 'Unchecked');
  }

  /** Whether a base game has any update or DLC records in the extras database. */
  hasDlc(gameId) {
    return this.getDlcForGame(gameId).length > 0;
  }

  hasUpdates(gameId) {
    return this.getUpdatesForGame(gameId).length > 0;
  }

  /** The DLC and update IDs recorded for a base game. */
  getExtrasForGame(gameId) {
    const rec = this.extras?.games?.[gameId];
    return { updates: rec?.updates || [], dlc: rec?.dlc || [] };
  }

  /** Resolve ID lists to their records, dropping dangling references. */
  resolveRecords(ids, map) {
    const out = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      const record = map?.[id];
      if (record) out.push(record);
    }
    return out;
  }

  /** Update records associated with a base game. */
  getUpdatesForGame(gameId) {
    const { updates } = this.getExtrasForGame(gameId);
    return this.resolveRecords(updates, this.extras?.updates);
  }

  /** DLC records associated with a base game. */
  getDlcForGame(gameId) {
    const { dlc } = this.getExtrasForGame(gameId);
    return this.resolveRecords(dlc, this.extras?.dlc);
  }

  /** All update records in the database. */
  getAllUpdates() {
    return Object.values(this.extras?.updates || {});
  }

  /** All DLC records in the database. */
  getAllDlc() {
    return Object.values(this.extras?.dlc || {});
  }

  /**
   * Search and filter the DLC database.
   * Query matches DLC name, its base game title/id, region and source page.
   */
  filterDlc({ query = '', region = '', gameId = '', count = '' } = {}) {
    const q = String(query || '').toLowerCase().trim();
    const regionFilter = String(region || '').toUpperCase().trim();
    const countFilter = String(count || '').trim();
    return this.getAllDlc().filter(item => {
      const game = this.getGameById(item.gameId);
      if (gameId && item.gameId.toLowerCase() !== String(gameId).toLowerCase()) return false;
      if (regionFilter && (item.region || '').toUpperCase() !== regionFilter) return false;
      if (countFilter === 'with' && !(item.count > 0)) return false;
      if (countFilter === 'unknown' && item.count != null) return false;
      if (!q) return true;
      const haystack = [
        item.id, item.name, item.gameId, item.region, game?.title || ''
      ].join(' ').toLowerCase();
      return q.split(/\s+/).every(part => haystack.includes(part));
    });
  }

  /** Search and filter the game updates database. */
  filterUpdates({ query = '', region = '', gameId = '' } = {}) {
    const q = String(query || '').toLowerCase().trim();
    const regionFilter = String(region || '').toUpperCase().trim();
    return this.getAllUpdates().filter(item => {
      const game = this.getGameById(item.gameId);
      if (gameId && item.gameId.toLowerCase() !== String(gameId).toLowerCase()) return false;
      if (regionFilter && (item.region || '').toUpperCase() !== regionFilter) return false;
      if (!q) return true;
      const haystack = [
        item.id, item.version, item.firmware || '', item.kind, item.gameId, item.region,
        game?.title || ''
      ].join(' ').toLowerCase();
      return q.split(/\s+/).every(part => haystack.includes(part));
    });
  }

  /** Return the discovered mirror links for one game id. */
  getPackageLinks(gameId) {
    return this.packageLinks?.[gameId]?.links || [];
  }

  /** Flat URL -> status lookup built from data/links-status.json. */
  getSharedLinkIndex() {
    if (this._sharedLinkIndex) return this._sharedLinkIndex;
    const index = {};
    for (const record of Object.values(this.linkStatus?.games || {})) {
      for (const [url, info] of Object.entries(record?.links || {})) {
        index[url] = { ...info, confirmed: true };
      }
    }
    this._sharedLinkIndex = index;
    return index;
  }

  /**
   * Return whether a size is the catalog's legacy unknown-size placeholder.
   */
  isPlaceholderSize(s) {
    return !s || s === 'Unknown' || s === '15 GB';
  }

  /**
   * Parse real size strings like "28.40 GB" and "725.35 MB" into GB.
   * Returns NaN for unknown placeholder sizes or if parsing fails.
   */
  parseSizeToGB(s) {
    if (!s || this.isPlaceholderSize(s)) return NaN;
    const m = s.match(/^([\d.]+)\s*(GB|MB|KB|TB)$/i);
    if (!m) return NaN;
    const num = parseFloat(m[1]);
    const unit = m[2].toUpperCase();
    const mult = {KB: 1/1024, MB: 1/1024, GB: 1, TB: 1024}[unit] ?? 1;
    return num * mult;
  }

  /**
   * Apply current filters and sorting to the game list.
   */
  applyFilters() {
    const query = (this.filters.searchQuery || '').toLowerCase().trim();
    const { sizeRangeMin, sizeRangeMax, hidePlaceholderSizes } = this.filters;
    const matchScores = new Map();

    this.filteredGames = this.games.filter(game => {
      // Genre filter
      if (this.filters.genre.length > 0 && 
          !(game.genre || []).some(g => this.filters.genre.includes(g))) return false;
      
      // Firmware filter (matches clean version numbers e.g. 5.05, 9.00, 9.50)
      if (this.filters.firmware.length > 0) {
        const gameFw = (game.firmware || '').toLowerCase();
        const matchesFw = this.filters.firmware.some(selected => {
          const major = selected.split('.')[0];
          return gameFw.includes(selected) ||
                 gameFw.includes(`${major}.xx`) ||
                 gameFw.includes(`${major} or higher`) ||
                 gameFw.includes(`${major}.0`) ||
                 gameFw.includes(`${major}+`);
        });
        if (!matchesFw) return false;
      }
      
      // Region filter (exact, case-insensitive)
      if (this.filters.region.length > 0) {
        const region = (game.region || '').toUpperCase();
        if (!this.filters.region.some(r => String(r).toUpperCase() === region)) return false;
      }

      // Developer / publisher filters (exact, case-insensitive)
      if (this.filters.developer.length > 0) {
        const developer = (game.developer || '').toLowerCase();
        if (!this.filters.developer.some(d => String(d).toLowerCase() === developer)) return false;
      }
      if (this.filters.publisher.length > 0) {
        const publisher = (game.publisher || '').toLowerCase();
        if (!this.filters.publisher.some(p => String(p).toLowerCase() === publisher)) return false;
      }

      // Language filter: the game must offer at least one selected language
      if (this.filters.language.length > 0) {
        const languages = (game.languages || []).map(l => String(l).toLowerCase());
        if (!this.filters.language.some(l => languages.includes(String(l).toLowerCase()))) return false;
      }

      // Download-link status filter (matches the worst recorded status for the game)
      if (this.filters.linkStatus) {
        if (this.linkStatusOf(game.id) !== this.filters.linkStatus) return false;
      }

      // Availability of DLC / updates in the extras database
      if (this.filters.hasDlc && !this.hasDlc(game.id)) return false;
      if (this.filters.hasUpdates && !this.hasUpdates(game.id)) return false;

      // Catalog addition date range (ISO date strings, inclusive)
      const added = this.addedTime(game.id);
      if (this.filters.addedMin !== null && this.filters.addedMin !== undefined) {
        if (isNaN(added) || added < Date.parse(this.filters.addedMin)) return false;
      }
      if (this.filters.addedMax !== null && this.filters.addedMax !== undefined) {
        if (isNaN(added) || added > Date.parse(this.filters.addedMax) + 24 * 3600 * 1000 - 1) return false;
      }

      // Unknown placeholder sizes cannot satisfy a numeric size filter.
      const sizeStr = game.size?.game;
      const hasSizeRange = sizeRangeMin !== null || sizeRangeMax !== null;
      if (this.isPlaceholderSize(sizeStr) && (hidePlaceholderSizes || hasSizeRange)) return false;

      const sizeGB = this.parseSizeToGB(sizeStr);
      if (!isNaN(sizeGB)) {
        if (sizeRangeMin !== null && sizeGB < sizeRangeMin) return false;
        if (sizeRangeMax !== null && sizeGB > sizeRangeMax) return false;
      }
      
      // Search query — scored so the closest title match sorts first
      if (query) {
        const score = this.searchScore(game, query);
        if (score === null) return false;
        matchScores.set(game, score);
      }

      return true;
    });

    this.sortGames();
    // Relevance first while a query is active; the sort is stable, so the
    // chosen sort order still breaks ties inside each tier.
    if (query) {
      this.filteredGames.sort((a, b) => matchScores.get(a) - matchScores.get(b));
    }
    return this.filteredGames;
  }

  /**
   * Rank a game against a search query. Lower is better; null means no match.
   * Developer needs a word-start hit for short queries: plain substring
   * matching made "gta" match "Eggtart" and outrank the actual GTA titles.
   */
  searchScore(game, query) {
    const title = (game.title || '').toLowerCase();
    const id = (game.id || '').toLowerCase();
    const legacyId = (game.legacyId || '').toLowerCase();
    const slug = (game.slug || '').toLowerCase();
    const developer = (game.developer || '').toLowerCase();
    const publisher = (game.publisher || '').toLowerCase();
    const firmware = (game.firmware || '').toLowerCase();
    const region = (game.region || '').toLowerCase();
    const genres = (game.genre || []).map(g => String(g).toLowerCase());
    const languages = (game.languages || []).map(l => String(l).toLowerCase());
    const aliases = (game.aliases || []).map(a => String(a).toLowerCase());

    const startsWord = (text, token) => text.split(/[^a-z0-9]+/).some(word => word.startsWith(token));
    const matchesCredit = (text, token) => startsWord(text, token) || (token.length >= 4 && text.includes(token));

    // Multi-word queries match when every token appears somewhere; the tokens
    // then each get a granularity check so "resident evil" finds the series
    // and an exact full-title query still ranks first.
    const tokens = query.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      const haystack = [title, id, legacyId, slug, developer, publisher, firmware, region,
        ...genres, ...languages, ...aliases].join(' ');
      if (!tokens.every(token => haystack.includes(token))) return null;
      // Exact full title match always wins
      if (title === query) return 0;
      // Score by the best token match, plus a small penalty per extra token
      let best = Infinity;
      for (const token of tokens) {
        const tokenScore = this.searchScore(game, token);
        if (tokenScore === null) return null;
        best = Math.min(best, tokenScore);
      }
      return best + 0.5;
    }

    if (title === query) return 0;
    if (title.startsWith(query)) return 1;
    if (startsWord(title, query)) return 2;
    if (aliases.some(alias => alias === query)) return 3;
    if (aliases.some(alias => alias.startsWith(query))) return 4;
    if (title.includes(query)) return 5;
    if (aliases.some(alias => alias.includes(query))) return 6;
    if (id === query) return 7;
    if (id.includes(query) || legacyId.includes(query) || slug.includes(query)) return 8;
    if (matchesCredit(developer, query) || matchesCredit(publisher, query)) return 9;
    if (genres.some(g => g === query || g.startsWith(query))) return 10;
    if (firmware.includes(query)) return 11;
    if (region === query) return 12;
    if (languages.some(l => l === query || l.startsWith(query))) return 13;
    if (slug.includes(query)) return 14;
    return null;
  }

  /**
   * Sort the filtered games based on current sort settings.
   */
  sortGames() {
    const { sortBy, sortOrder } = this.filters;
    // 'title' and 'name' are sort keys for the same field (catalog entries use title)
    const sortKey = sortBy === 'name' ? 'title' : sortBy;
    this.filteredGames.sort((a, b) => {
      let valueA = a[sortKey];
      let valueB = b[sortKey];
      
      // Handle nested properties (e.g., 'size.game')
      if (sortKey.includes('.')) {
        const [parent, child] = sortKey.split('.');
        valueA = a[parent]?.[child] ?? '';
        valueB = b[parent]?.[child] ?? '';
      }
      
      // Keep unknown placeholder sizes at the end in either sort direction.
      if (sortKey === 'size.game') {
        const aUnknown = this.isPlaceholderSize(valueA);
        const bUnknown = this.isPlaceholderSize(valueB);
        if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;
      }

      // Database addition date: numeric timestamp, unknown dates always last
      if (sortKey === 'addedAt') {
        const aTime = this.addedTime(a.id);
        const bTime = this.addedTime(b.id);
        const aMissing = isNaN(aTime);
        const bMissing = isNaN(bTime);
        if (aMissing !== bMissing) return aMissing ? 1 : -1;
        if (!aMissing && aTime !== bTime) return sortOrder === 'asc' ? aTime - bTime : bTime - aTime;
        return 0;
      }

      // CUSA / PPSA ID: alphanumeric comparison of the ID itself
      if (sortKey === 'id') {
        const aId = String(a.id || '').toLowerCase();
        const bId = String(b.id || '').toLowerCase();
        if (aId < bId) return sortOrder === 'asc' ? -1 : 1;
        if (aId > bId) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      }

      const aNum = this.parseSizeToGB(valueA);
      const bNum = this.parseSizeToGB(valueB);
      if (!isNaN(aNum) && !isNaN(bNum)) {
        // numeric comparison (ascending or descending)
        const diff = sortOrder === 'asc' ? aNum - bNum : bNum - aNum;
        if (diff !== 0) return diff;
      }
      // fallback to string comparison
      if (typeof valueA === 'string' && typeof valueB === 'string') {
        valueA = valueA.toLowerCase();
        valueB = valueB.toLowerCase();
      }
      
      if (valueA < valueB) return sortOrder === 'asc' ? -1 : 1;
      if (valueA > valueB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });
  }

  /**
   * Update a specific filter and re-apply.
   */
  updateFilter(key, value) {
    this.filters[key] = value;
    return this.applyFilters();
  }

  /**
   * Most recently added catalog entries by recorded addition date.
   * Entries without a date are never included rather than guessed.
   */
  recentlyAddedGames(limit = 8) {
    const dated = this.games
      .map(game => ({ game, time: this.addedTime(game.id) }))
      .filter(entry => !isNaN(entry.time))
      .sort((a, b) => b.time - a.time);
    if (dated.length >= limit) return dated.slice(0, limit).map(entry => entry.game);
    // Fallback when fewer dates are on file: the catalog order is the
    // publication order of the harvest, newest first.
    const seen = new Set(dated.map(entry => entry.game.id));
    const rest = this.games.filter(game => !seen.has(game.id));
    return [...dated.map(entry => entry.game), ...rest].slice(0, limit);
  }

  /**
   * Extras (updates / DLC) ordered by the addition date of their base game,
   * newest first. `kind` is 'update' or 'dlc'.
   */
  recentExtras(kind = 'dlc', limit = 6) {
    const records = kind === 'update' ? this.getAllUpdates() : this.getAllDlc();
    const dated = records
      .map(record => ({ record, time: this.addedTime(record.gameId) }))
      .filter(entry => !isNaN(entry.time))
      .sort((a, b) => b.time - a.time || String(a.record.id).localeCompare(String(b.record.id)))
      .map(entry => entry.record);
    if (dated.length >= limit) return dated.slice(0, limit);
    // Undated records come after the dated ones, in stable catalog order.
    const seen = new Set(dated.map(r => r.id));
    const rest = records.filter(r => !seen.has(r.id));
    return [...dated, ...rest].slice(0, limit);
  }

  /**
   * Pick a random game from a list, avoiding the currently shown game when the
   * list has more than one entry.
   */
  randomGame(pool, avoidId = null, rng = Math.random) {
    const list = Array.isArray(pool) && pool.length ? pool : this.games;
    if (!list || !list.length) return null;
    let candidates = list;
    if (avoidId && list.length > 1) {
      const filtered = list.filter(game => game.id !== avoidId);
      if (filtered.length) candidates = filtered;
    }
    const index = Math.min(candidates.length - 1, Math.floor(rng() * candidates.length));
    return candidates[index];
  }

  /**
   * Get a single game by its ID.
   */
  getGameById(id) {
    if (!id) return null;
    const key = id.toLowerCase();
    return this.games.find(game => game.id.toLowerCase() === key)
      || this.games.find(game => (game.legacyId || '').toLowerCase() === key)
      || null;
  }

  /**
   * Every catalog entry sharing one ID.
   *
   * Different editions of one game can be published under the same title ID,
   * so an ID alone does not identify a single entry. Returns the entries in
   * catalog order; a lone entry comes back as a one-item array rather than
   * null so callers can treat every ID the same way.
   */
  getGamesById(id) {
    if (!id) return [];
    const key = id.toLowerCase();
    const matches = this.games.filter(game => game.id.toLowerCase() === key);
    if (matches.length > 0) return matches;
    return this.games.filter(game => (game.legacyId || '').toLowerCase() === key);
  }

  /**
   * Editions of one game, in catalog order.
   *
   * `edition` is the entry's legacy ID: the value that stays distinct when
   * two editions share a title ID, and already the key saved lists use.
   * Returns an empty array when the ID names only one entry.
   */
  getGameEditions(id) {
    const siblings = this.getGamesById(id);
    return siblings.length > 1 ? siblings : [];
  }

  /**
   * Resolve one entry by title ID, optionally narrowed to one edition.
   *
   * Falls back to the first entry when the edition is unknown, so a stale or
   * hand-edited URL still lands on a real game instead of an empty page.
   */
  resolveGame(id, edition) {
    const siblings = this.getGamesById(id);
    if (siblings.length <= 1) return siblings[0] || null;
    if (edition) {
      const key = String(edition).toLowerCase();
      const match = siblings.find(game => (game.legacyId || '').toLowerCase() === key);
      if (match) return match;
    }
    return siblings[0];
  }
}
