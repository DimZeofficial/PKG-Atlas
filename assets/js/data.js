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
      hidePlaceholderSizes: false
    };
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
    const slug = (game.slug || '').toLowerCase();
    const developer = (game.developer || '').toLowerCase();
    const publisher = (game.publisher || '').toLowerCase();
    const firmware = (game.firmware || '').toLowerCase();
    const aliases = (game.aliases || []).map(a => String(a).toLowerCase());

    const startsWord = text => text.split(/[^a-z0-9]+/).some(word => word.startsWith(query));
    const matchesCredit = text => startsWord(text) || (query.length >= 4 && text.includes(query));

    if (title === query) return 0;
    if (title.startsWith(query)) return 1;
    if (startsWord(title)) return 2;
    if (aliases.some(alias => alias === query)) return 3;
    if (aliases.some(alias => alias.startsWith(query))) return 4;
    if (title.includes(query)) return 5;
    if (aliases.some(alias => alias.includes(query))) return 6;
    if (id === query) return 7;
    if (id.includes(query) || slug.includes(query)) return 8;
    if (matchesCredit(developer) || matchesCredit(publisher)) return 9;
    if (firmware.includes(query)) return 10;
    return null;
  }

  /**
   * Sort the filtered games based on current sort settings.
   */
  sortGames() {
    const { sortBy, sortOrder } = this.filters;
    this.filteredGames.sort((a, b) => {
      let valueA = a[sortBy];
      let valueB = b[sortBy];
      
      // Handle nested properties (e.g., 'size.game')
      if (sortBy.includes('.')) {
        const [parent, child] = sortBy.split('.');
        valueA = a[parent]?.[child] ?? '';
        valueB = b[parent]?.[child] ?? '';
      }
      
      // Keep unknown placeholder sizes at the end in either sort direction.
      if (sortBy === 'size.game') {
        const aUnknown = this.isPlaceholderSize(valueA);
        const bUnknown = this.isPlaceholderSize(valueB);
        if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;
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
   * Get a single game by its ID.
   */
  getGameById(id) {
    if (!id) return null;
    const key = id.toLowerCase();
    return this.games.find(game => game.id.toLowerCase() === key)
      || this.games.find(game => (game.legacyId || '').toLowerCase() === key)
      || null;
  }
}
