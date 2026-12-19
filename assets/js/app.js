/**
 * Main Application Orchestrator
 * Coordinates database, animations, theme switching, settings, profile setup, and page interactions.
 */
document.addEventListener('DOMContentLoaded', async () => {
// Safe localStorage wrapper — prevents crashes in private mode / blocked cookies
const LS = {
  get(key, fallback = null) {
    try { return localStorage.getItem(key) ?? fallback; }
    catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); }
    catch { /* ignore */ }
  },
  remove(key) {
    try { localStorage.removeItem(key); }
    catch { /* ignore */ }
  },
  parse(key, fallback = null) {
    try {
      const val = localStorage.getItem(key);
      if (val === null) return fallback;
      return JSON.parse(val);
    }
    catch { return fallback; }
  }
};

  // Current page name, tolerant of clean URLs (no .html extension)
  const pageName = (window.location.pathname.split('/').pop() || 'index').replace(/\.html$/, '') || 'index';

  // 1. Initialize Database (show a loading skeleton while the catalog fetches)
  const bootGrid = document.getElementById('gameGrid');
  if (bootGrid && typeof UI.renderSkeletonGrid === 'function') UI.renderSkeletonGrid(bootGrid, 8);
  const bootDetail = document.getElementById('gameDetailContainer');
  if (bootDetail) bootDetail.setAttribute('aria-busy', 'true');

  // The catalog only exists on pages that load data.js (the store, library,
  // detail, and list pages). Legal pages and other chrome-only pages skip it,
  // so the whole catalog-dependent block is guarded rather than throwing
  // GameDatabase is not defined.
  if (typeof GameDatabase === 'function') {
    const db = new GameDatabase();
    window.db = db;
    await db.load();

    // Old saves were keyed with generated ids (PPSA00003); move them onto the
    // real title IDs.
    const legacyIds = {};
    db.games.forEach(g => { if (g.legacyId) legacyIds[g.legacyId] = g.id; });
    if (Object.keys(legacyIds).length) {
      const collection = LS.parse('ps4_collection', {});
      const movedCollection = {};
      let changed = false;
      for (const key of Object.keys(collection)) {
        const id = legacyIds[key] || key;
        if (id !== key) changed = true;
        movedCollection[id] = collection[key];
      }
      if (changed) LS.set('ps4_collection', JSON.stringify(movedCollection));
      for (const key of ['ps4_wishlist', 'ps4_recent']) {
        const list = LS.parse(key, []);
        const moved = list.map(id => legacyIds[id] || id);
        if (moved.some((id, i) => id !== list[i])) LS.set(key, JSON.stringify(moved));
      }
    }
  }
  if (bootDetail) bootDetail.removeAttribute('aria-busy');

  // 2. Initial UI Sync (Profile, Wishlist Badges, Themes, Settings)
  UI.applySettings();
  UI.syncProfileUI();
  UI.syncWishlistBadges();

  // Process hash AFTER database is loaded and UI is initialized
  if (pageName === 'search') {
    let initialQuery = '';
    if (window.location.hash) {
      const hash = window.location.hash.slice(1);
      initialQuery = safeSearchHash(hash);
    } else {
      const urlParams = new URLSearchParams(window.location.search);
      initialQuery = urlParams.get('q') || '';
    }
    if (initialQuery) {
      // Use setTimeout to ensure DOM is ready and searchInput exists
      setTimeout(() => {
        const searchInput = document.getElementById('searchInput');
        if (searchInput) {
          searchInput.value = initialQuery;
          db.updateFilter('searchQuery', initialQuery);
          applyFilterAndReset();
        }
      }, 0);
    }

  }
  // 3. First visit: notice first, then the username & avatar prompt once it is dismissed
  const needsProfile = !LS.get('ps4_username');
  const promptProfile = () => {
    if (needsProfile) setTimeout(() => UI.openProfileModal(), 400);
  };
  if (!LS.get('ps4_notice')) {
    setTimeout(() => UI.showFirstVisitNotice(promptProfile), 400);
  } else {
    promptProfile();
  }

  // 4. Wire Profile modal triggers
  const profileTriggers = [
    document.getElementById('userProfileBtn'),
    document.getElementById('profileOpenBtn'),
    document.getElementById('sidebarProfileLink')
  ];
  profileTriggers.forEach(btn => {
    if (btn) btn.addEventListener('click', (e) => {
      e.preventDefault();
      UI.openProfileModal();
    });
  });

  // 5. Wire Settings modal triggers
  const settingsTriggers = [
    document.getElementById('sidebarSettingsLink'),
    document.getElementById('headerSettingsBtn')
  ];
  settingsTriggers.forEach(btn => {
    if (btn) btn.addEventListener('click', (e) => {
      e.preventDefault();
      UI.openSettingsModal();
    });
  });

  // 6. Smooth Scroll & Staggered Reveal Observer for Grid Cards
  const revealObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('revealed');
        revealObserver.unobserve(entry.target);
      }
    });
  }, {
    threshold: 0.05,
    rootMargin: '0px 0px -20px 0px'
  });

  function attachScrollReveals(parent = document) {
    const elements = parent.querySelectorAll('.reveal');
    elements.forEach((el, i) => {
      if (!el.style.getPropertyValue('--reveal-delay')) {
        el.style.setProperty('--reveal-delay', `${Math.min(i % 16, 10) * 35}ms`);
      }
      revealObserver.observe(el);
    });
  }

  // Trigger initial elements on page
  attachScrollReveals();

  // 7. Page Entrance and Smooth In-Between Navigation
  requestAnimationFrame(() => {
    document.body.classList.add('page-loaded');
  });

  function navigateSmoothly(url) {
    document.body.classList.add('page-fade-out');
    setTimeout(() => {
      window.location.href = url;
    }, 180);
  }

  document.querySelectorAll('a[data-nav="smooth"], .sidebar__nav-item[href$=".html"]').forEach(link => {
    link.addEventListener('click', (e) => {
      const href = link.getAttribute('href');
      if (!href || href === '#' || href.startsWith('javascript:')) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      navigateSmoothly(href);
    });
  });

  // 8. Themes Switching (10 Fully-Working PlayStation Themes)
  const themeToggle = document.getElementById('themeToggle');

  const themes = [
    { value: 'dark', label: 'Obsidian', icon: 'M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z', logo: 'dark_navy' },
    { value: 'light', label: 'PS5 Clean', icon: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6L4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M16 12a4 4 0 11-8 0 4 4 0 018 0z', logo: 'ps5clean' },
    { value: 'ocean', label: 'Ocean Trench', icon: 'M2 7c2 2.5 4.5 3.5 7 3.5S14 9.5 17 7s4.5-3.5 5-3.5M2 13c2 2.5 4.5 3.5 7 3.5s5-1 8-3.5 4.5-3.5 5-3.5M2 19c2 2.5 4.5 3.5 7 3.5s5-1 8-3.5 4.5-3.5 5-3.5', logo: 'ocean' },
    { value: 'cyberpunk', label: 'Cyberpunk', icon: 'M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z', logo: 'cyberpunk' },
    { value: 'forest', label: 'Emerald Forest', icon: 'M12 2L6 11h3v7h6v-7h3zM12 18v4', logo: 'emerald' },
    { value: 'amber', label: 'Molten Amber', icon: 'M12 2c3.2 4.4 5.5 7.2 5.5 10a5.5 5.5 0 11-11 0c0-2.8 2.3-5.6 5.5-10z', logo: 'molten' },
    { value: 'violet', label: 'Cosmic Violet', icon: 'M12 3a9 9 0 109 9c0-2-4.5-3.5-9-3.5S3 10 3 12a9 9 0 009-9z', logo: 'violet' },
    { value: 'sunset', label: 'Synth Sunset', icon: 'M12 4a5 5 0 015 5v1H7V9a5 5 0 015-5zM3 18h18M6 14h12', logo: 'sunset' },
    { value: 'classic', label: 'Classic PS', icon: 'M6 12h4M8 10v4M15 13h.01M18 11h.01M17.5 6H6.5A4.5 4.5 0 002 10.5v3A4.5 4.5 0 006.5 18h11a4.5 4.5 0 004.5-4.5v-3A4.5 4.5 0 0017.5 6z', logo: 'classicPS' },
    { value: 'catppuccin', label: 'Catppuccin', icon: 'M12 5c.67 0 1.35.09 2 .26 1.78-2 5.03-2.84 6.42-2.26 1.4.58-.42 7-.42 7 .57 1.07 1 2.24 1 3.44C21 17.9 17.9 21 15 21S9 17.9 9 15c0-1.25.5-2.43 1.35-3.26v0C9.31 9.97 5.6 7.05 4.3 6.02A2.1 2.1 0 018.6 4a7.24 7.24 0 013.4 1z', logo: 'catppuccin' }
  ];

  function themeIconSVG(themeObj) {
    const d = (themeObj && themeObj.icon) || themes[0].icon;
    return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  }

  function applyTheme(themeName) {
    const themeObj = themes.find(t => t.value === themeName) || themes[0];
    document.documentElement.setAttribute('data-theme', themeObj.value);
    LS.set('ps4_theme', themeObj.value);

    if (themeToggle) themeToggle.innerHTML = themeIconSVG(themeObj);

    // Tab favicon follows the active theme
    const faviconLink = document.querySelector('link[rel="icon"]');
    if (faviconLink) faviconLink.href = `favicon_${themeObj.logo}.png`;

    // Header logo follows the active theme
    const headerLogo = document.getElementById('headerLogo');
    if (headerLogo) headerLogo.src = `favicon_${themeObj.logo}.png`;
  }

  const initialTheme = LS.get('ps4_theme', 'dark');
  applyTheme(initialTheme);

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'dark';
      const idx = themes.findIndex(t => t.value === current);
      const nextTheme = themes[(idx + 1) % themes.length];
      applyTheme(nextTheme.value);
      UI.showToast(`Theme: ${nextTheme.label}`);
    });
  }

  // 9. Dedicated Game Detail Page (game-detail.html)
  const gameDetailContainer = document.getElementById('gameDetailContainer');
  if (gameDetailContainer) {
    const urlParams = new URLSearchParams(window.location.search);
    const gameId = urlParams.get('id');
    const game = gameId ? db.resolveGame(gameId, urlParams.get('edition')) : null;

    if (game) {
      UI.recordRecent(game.id);
      document.title = `PKG Atlas - ${game.title}`;
      const editions = db.getGameEditions(game.id);
      gameDetailContainer.innerHTML = `
        <div style="margin-bottom: var(--space-lg);">
          <a href="search.html" class="btn btn--secondary" data-nav="smooth">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px; margin-right:4px;"><path d="M19 12H5M12 19l-7-7 7-7"/></svg> Back to Store
          </a>
        </div>
      `;
      if (editions.length > 1) {
        const editionBar = document.createElement('div');
        editionBar.className = 'edition-bar';
        editionBar.appendChild(UI.buildEditionSwitcher(game, editions));
        gameDetailContainer.appendChild(editionBar);
      }
      gameDetailContainer.appendChild(UI.buildDetailElement(game));
      const detailMirrors = gameDetailContainer.querySelector(`.download-mirrors`);
      if (detailMirrors) {
        UI.renderMirrorLinks(
          detailMirrors,
          game.id,
          db.getPackageLinks(game.id),
          db.getSharedLinkIndex(),
          { updates: db.getUpdatesForGame(game.id), dlc: db.getDlcForGame(game.id) }
        );
      }
      const detailExtras = gameDetailContainer.querySelector('.detail__extras');
      if (detailExtras) {
        UI.renderExtras(
          detailExtras,
          db.getUpdatesForGame(game.id),
          db.getDlcForGame(game.id),
          db.getSharedLinkIndex()
        );
      }

      // Wishlist toggle listener on dedicated page
      const wishlistBtn = gameDetailContainer.querySelector('.modal-wishlist-toggle');
      if (wishlistBtn) {
        wishlistBtn.addEventListener('click', () => {
          let wishlist = LS.parse('ps4_wishlist', []);
          if (wishlist.includes(game.id)) {
            wishlist = wishlist.filter(id => id !== game.id);
            wishlistBtn.classList.remove('btn--wishlist--active');
            wishlistBtn.innerHTML = `
              <svg width="17" height="17" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
              </svg> Add to Wishlist
            `;
            UI.showToast(`Removed "${game.title}" from Wishlist`);
          } else {
            wishlist.push(game.id);
            wishlistBtn.classList.add('btn--wishlist--active');
            wishlistBtn.innerHTML = `
              <svg width="17" height="17" fill="currentColor" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
              </svg> In Wishlist
            `;
            UI.showToast(`Added "${game.title}" to Wishlist!`);
          }
          LS.set('ps4_wishlist', JSON.stringify(wishlist));
          UI.syncWishlistBadges();
        });
      }

      // Collection status selector on dedicated page
      const detailCollectionSelect = gameDetailContainer.querySelector('#detailCollectionSelect');
      if (detailCollectionSelect) {
        detailCollectionSelect.addEventListener('change', (e) => {
          const newStatus = e.target.value;
          UI.setCollectionStatus(game.id, newStatus);
          UI.showToast(`"${game.title}" \u2192 ${UI.getCollectionLabel(newStatus)}`);
        });
      }
    } else {
      gameDetailContainer.innerHTML = `
        <div class="empty-state">
          <h3>Game Not Found</h3>
          <p>The requested game ID could not be located in the database.</p>
          <a href="search.html" class="btn btn--primary" style="margin-top: var(--space-md);" data-nav="smooth">Browse Games</a>
        </div>
      `;
    }
  }

  // 10. Dedicated Wishlist Page (wishlist.html)
  const wishlistGrid = document.getElementById('wishlistGrid');
  if (wishlistGrid) {
    function renderWishlistPage() {
      const wishlist = LS.parse('ps4_wishlist', []);
      const savedGames = db.games.filter(g => wishlist.includes(g.id));

      const countEl = document.getElementById('wishlistCountText');
      if (countEl) {
        countEl.textContent = `${savedGames.length} game${savedGames.length !== 1 ? 's' : ''} saved`;
      }

      if (savedGames.length === 0) {
        wishlistGrid.innerHTML = `
          <div class="empty-state">
            <svg class="empty-state__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
            </svg>
            <h3>Your Wishlist is Empty</h3>
            <p>Save games you want to download later by clicking the heart icon on any game card.</p>
            <a href="search.html" class="btn btn--primary" style="margin-top: var(--space-md);" data-nav="smooth">Browse Games</a>
          </div>
        `;
        return;
      }

      UI.renderGameGrid(savedGames, wishlistGrid);
      attachScrollReveals(wishlistGrid);
    }

    renderWishlistPage();

    const clearWishlistBtn = document.getElementById('clearWishlistBtn');
    if (clearWishlistBtn) {
      clearWishlistBtn.addEventListener('click', () => {
        if (confirm('Are you sure you want to clear your entire wishlist?')) {
          LS.set('ps4_wishlist', JSON.stringify([]));
          UI.syncWishlistBadges();
          renderWishlistPage();
          UI.showToast('Wishlist cleared.');
        }
      });
    }
  }


  // 11b. Collection pages (backlog, playing, owned, library)
  const collectionGrid = document.getElementById('collectionGrid');
  const libraryGrid = document.getElementById('libraryGrid');
  if (collectionGrid || libraryGrid) {
    const targetGrid = libraryGrid || collectionGrid;
    const countText = document.getElementById('collectionCountText') || document.getElementById('libraryCountText');
    
    function renderCollectionPage() {
      const collection = LS.parse('ps4_collection', {});
      let games = [];
      
      if (pageName === 'backlog') {
        games = db.games.filter(g => collection[g.id] === 'backlog');
        if (countText) countText.textContent = `${games.length} game${games.length !== 1 ? 's' : ''} in backlog`;
      } else if (pageName === 'playing') {
        games = db.games.filter(g => collection[g.id] === 'playing');
        if (countText) countText.textContent = `${games.length} game${games.length !== 1 ? 's' : ''} playing`;
      } else if (pageName === 'owned') {
        games = db.games.filter(g => collection[g.id] === 'owned');
        if (countText) countText.textContent = `${games.length} game${games.length !== 1 ? 's' : ''} owned`;
      } else if (pageName === 'library') {
        games = db.games.filter(g => collection[g.id] && collection[g.id] !== 'none');
        if (countText) countText.textContent = `${games.length} game${games.length !== 1 ? 's' : ''} in library`;
      }
      
      if (games.length === 0) {
        targetGrid.innerHTML = `
          <div class="empty-state">
            <svg class="empty-state__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"></path>
            </svg>
            <h3>No Games Found</h3>
            <p>Mark games as owned/playing/backlog by clicking the status icon on any game card.</p>
            <a href="search.html" class="btn btn--primary" style="margin-top: var(--space-md);" data-nav="smooth">Browse Games</a>
          </div>
        `;
        return;
      }
      
      UI.renderGameGrid(games, targetGrid);
      attachScrollReveals(targetGrid);
    }

    // Totals for the library page: per-status counts plus the size of everything collected
    function renderLibraryStats() {
      const statsEl = document.getElementById('libraryStats');
      if (!statsEl) return;

      const collection = LS.parse('ps4_collection', {});
      const counts = { owned: 0, playing: 0, backlog: 0 };
      let totalGB = 0;
      let unknownSize = 0;

      db.games.forEach(g => {
        const status = collection[g.id];
        // only the three real statuses count, so the buckets always add up to the total
        if (counts[status] === undefined) return;
        counts[status]++;
        const sizeStr = g.size && g.size.game;
        const gb = db.parseSizeToGB(sizeStr);
        // Count a size only when it is a real measurement.
        if (!isNaN(gb) && !db.isPlaceholderSize(sizeStr)) totalGB += gb;
        else unknownSize++;
      });

      const total = counts.owned + counts.playing + counts.backlog;
      if (total === 0) {
        statsEl.hidden = true;
        return;
      }

      const cells = [
        ['Owned', String(counts.owned)],
        ['Playing', String(counts.playing)],
        ['Backlog', String(counts.backlog)],
        ['Total size', `${totalGB.toFixed(1)} GB`]
      ];

      statsEl.innerHTML = cells.map(([label, value]) => `
          <div class="library-stat">
            <span class="library-stat__value">${value}</span>
            <span class="library-stat__label">${label}</span>
          </div>
        `).join('') + (unknownSize > 0
        ? `<p class="library-stats__note">Size is not listed for ${unknownSize} of ${total} games, so the total covers the rest.</p>`
        : '');

      statsEl.hidden = false;
    }
    
    renderCollectionPage();
    renderLibraryStats();
  }


  // 11. Pagination & Filtering for Store & Home (index.html & search.html)
  const gridContainer = document.getElementById('gameGrid');
  const searchInput = document.getElementById('searchInput');
  const pageSizeSelect = document.getElementById('pageSize');
  const paginationEl = document.getElementById('pagination');
  const sortSelect = document.getElementById('sortSelect');

  if (gridContainer) {
    // Read saved page size or default to 24 (options: 12, 24, 48)
    const savedPageSize = parseInt(LS.get('ps4_pageSize') || pageSizeSelect?.value || '24', 10);
    const validSizes = [12, 24, 48];
    const initialPageSize = validSizes.includes(savedPageSize) ? savedPageSize : 24;

    if (pageSizeSelect) {
      pageSizeSelect.value = String(initialPageSize);
    }

    const state = {
      pageSize: initialPageSize,
      currentPage: 1,
      results: db.games
    };

    // Export the current result set. These buttons only exist on index and
    // search, so both lookups are guarded.
    const csvExportBtn = document.getElementById('exportResultsCsvBtn');
    if (csvExportBtn) {
      csvExportBtn.addEventListener('click', () => UI.exportResults(state.results, 'csv'));
    }
    const jsonExportBtn = document.getElementById('exportResultsJsonBtn');
    if (jsonExportBtn) {
      jsonExportBtn.addEventListener('click', () => UI.exportResults(state.results, 'json'));
    }

    function renderMainGrid() {
      const total = state.results.length;
      const totalPages = Math.max(1, Math.ceil(total / state.pageSize));

      if (state.currentPage > totalPages) state.currentPage = totalPages;
      if (state.currentPage < 1) state.currentPage = 1;

      const start = (state.currentPage - 1) * state.pageSize;
      const end = start + state.pageSize;
      const pageItems = state.results.slice(start, end);

      // Highlight the active search terms inside result titles
      window.__searchHighlight = db.filters.searchQuery || '';
      if (total === 0) {
        UI.renderGameGrid([], gridContainer, {
          title: db.filters.searchQuery ? `No games match "${db.filters.searchQuery}"` : 'No games match these filters',
          body: 'Try a different spelling, fewer filters, or clear everything and start again.',
          actionHref: 'search.html',
          actionLabel: 'Reset search',
          actionNav: true
        });
      } else {
        UI.renderGameGrid(pageItems, gridContainer);
      }
      updateResultCount(total, start, end);
      renderPaginationControls(totalPages);

      attachScrollReveals(gridContainer);
    }

    function updateResultCount(total, start, end) {
      const el = document.getElementById('resultCount');
      if (!el) return;
      if (total === 0) {
        el.textContent = 'No games found';
      } else {
        el.textContent = `Showing ${start + 1}–${Math.min(end, total)} of ${total} games`;
      }
    }

    function renderPaginationControls(totalPages) {
      if (!paginationEl) return;
      paginationEl.innerHTML = '';
      if (totalPages <= 1) return;

      const createBtn = (label, page, opts = {}) => {
        const btn = document.createElement('button');
        btn.className = 'pagination__btn' + (opts.active ? ' active' : '');
        btn.textContent = label;
        if (opts.disabled) btn.disabled = true;
        if (!opts.disabled && !opts.active) {
          btn.addEventListener('click', () => {
            state.currentPage = page;
            renderMainGrid();
            window.scrollTo({ top: gridContainer.offsetTop - 90, behavior: 'smooth' });
          });
        }
        return btn;
      };

      const createEllipsis = () => {
        const span = document.createElement('span');
        span.className = 'pagination__ellipsis';
        span.textContent = '…';
        return span;
      };

      paginationEl.appendChild(createBtn('‹ Prev', state.currentPage - 1, { disabled: state.currentPage === 1 }));

      const current = state.currentPage;
      const delta = 2;
      const range = [];
      for (let i = 1; i <= totalPages; i++) {
        if (i === 1 || i === totalPages || (i >= current - delta && i <= current + delta)) {
          range.push(i);
        }
      }

      let last;
      for (const i of range) {
        if (last) {
          if (i - last === 2) paginationEl.appendChild(createBtn(String(last + 1), last + 1, { active: last + 1 === current }));
          else if (i - last > 2) paginationEl.appendChild(createEllipsis());
        }
        paginationEl.appendChild(createBtn(String(i), i, { active: i === current }));
        last = i;
      }

      paginationEl.appendChild(createBtn('Next ›', state.currentPage + 1, { disabled: state.currentPage === totalPages }));
    }

    // Keep the address bar shareable: filters live in the query string, the search term in the hash
    function writeUrl() {
      if (pageName !== 'search') return;

      const params = new URLSearchParams();
      db.filters.genre.forEach(g => params.append('genre', g));
      db.filters.firmware.forEach(f => params.append('fw', f));
      db.filters.region.forEach(r => params.append('region', r));
      db.filters.developer.forEach(d => params.append('dev', d));
      db.filters.publisher.forEach(pv => params.append('pub', pv));
      db.filters.language.forEach(l => params.append('lang', l));
      if (db.filters.linkStatus) params.set('links', db.filters.linkStatus);
      if (db.filters.hasDlc) params.set('dlc', '1');
      if (db.filters.hasUpdates) params.set('updates', '1');
      if (db.filters.addedMin) params.set('addedMin', db.filters.addedMin);
      if (db.filters.addedMax) params.set('addedMax', db.filters.addedMax);
      if (db.filters.sizeRangeMin !== null) params.set('min', String(db.filters.sizeRangeMin));
      if (db.filters.sizeRangeMax !== null) params.set('max', String(db.filters.sizeRangeMax));
      if (db.filters.hidePlaceholderSizes) params.set('hide', '1');
      if (db.filters.sortBy !== 'title' || db.filters.sortOrder !== 'asc') {
        params.set('sort', `${db.filters.sortBy}:${db.filters.sortOrder}`);
      }

      // ":" is legal in a query string, and %3A in a shared link is just noise
      const qs = params.toString().replace(/%3A/g, ':');
      const query = db.filters.searchQuery || '';
      const hash = query ? `#/search/${encodeURIComponent(query)}/` : '';
      const url = `${window.location.pathname}${qs ? '?' + qs : ''}${hash}`;
      if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        history.replaceState(null, '', url);
      }
    }

    // Read filters back out of the query string so a filtered list can be linked
    function readUrlFilters() {
      if (pageName !== 'search') return;
      const params = new URLSearchParams(window.location.search);

      const genres = params.getAll('genre');
      if (genres.length) {
        db.filters.genre = genres;
        document.querySelectorAll('input[name="genreFilter"]').forEach(cb => {
          if (genres.includes(cb.value)) cb.checked = true;
        });
      }

      const firmware = params.getAll('fw');
      if (firmware.length) {
        db.filters.firmware = firmware;
        document.querySelectorAll('input[name="fwFilter"]').forEach(cb => {
          if (firmware.includes(cb.value)) cb.checked = true;
        });
      }

      const regions = params.getAll('region');
      if (regions.length) db.filters.region = regions;

      const developers = params.getAll('dev');
      if (developers.length) db.filters.developer = developers;

      const publishers = params.getAll('pub');
      if (publishers.length) db.filters.publisher = publishers;

      const languages = params.getAll('lang');
      if (languages.length) db.filters.language = languages;

      const linkStatus = params.get('links') || '';
      if (/^(Working|Redirected|Broken|Unchecked)$/.test(linkStatus)) db.filters.linkStatus = linkStatus;

      if (params.get('dlc') === '1') db.filters.hasDlc = true;
      if (params.get('updates') === '1') db.filters.hasUpdates = true;

      const addedMin = params.get('addedMin') || '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(addedMin)) db.filters.addedMin = addedMin;
      const addedMax = params.get('addedMax') || '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(addedMax)) db.filters.addedMax = addedMax;

      const min = parseFloat(params.get('min'));
      if (!isNaN(min)) {
        db.filters.sizeRangeMin = min;
        if (sizeMin) sizeMin.value = String(min);
      }

      const max = parseFloat(params.get('max'));
      if (!isNaN(max)) {
        db.filters.sizeRangeMax = max;
        if (sizeMax) sizeMax.value = String(max);
      }

      if (params.get('hide') === '1') {
        db.filters.hidePlaceholderSizes = true;
        if (sizeHide) sizeHide.checked = true;
      }

      const sort = params.get('sort') || '';
      if (/^[\w.]+:(asc|desc)$/.test(sort)) {
        const [sortBy, sortOrder] = sort.split(':');
        db.filters.sortBy = sortBy;
        db.filters.sortOrder = sortOrder;
        if (sortSelect) sortSelect.value = sort;
      }

      updateSizeFilterUI();
    }

    function updateActiveFilterCount() {
      const countEl = document.getElementById('activeFilterCount');
      if (!countEl) return;
      const f = db.filters;
      const active = f.genre.length + f.firmware.length + f.region.length + f.developer.length +
        f.publisher.length + f.language.length + (f.linkStatus ? 1 : 0) + (f.hasDlc ? 1 : 0) +
        (f.hasUpdates ? 1 : 0) + (f.addedMin ? 1 : 0) + (f.addedMax ? 1 : 0) +
        (f.sizeRangeMin !== null ? 1 : 0) + (f.sizeRangeMax !== null ? 1 : 0) +
        (f.hidePlaceholderSizes ? 1 : 0) + (f.searchQuery ? 1 : 0);
      countEl.textContent = active ? `${active} active` : '';
      countEl.hidden = active === 0;
    }

    function applyFilterAndReset() {
      state.results = db.applyFilters();
      state.currentPage = 1;
      renderMainGrid();
      writeUrl();
      updateActiveFilterCount();
      document.dispatchEvent(new CustomEvent('filters:applied'));
    }

    // Custom event from the reset button (which clears filters before calling applyFilterAndReset)
    document.addEventListener('filters:reset', updateActiveFilterCount);

    // Read URL query on search page
    if (searchInput) {
      let timeout;
      searchInput.addEventListener('input', (e) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => {
          db.updateFilter('searchQuery', e.target.value.trim());
          applyFilterAndReset();
        }, 220);
      });

      // keydown, not keypress: cancelling the implicit form submission must happen
      // before the browser acts on Enter (the command bar form still serves no-JS pages)
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const q = e.target.value.trim();
          if (pageName === 'search') {
            db.updateFilter('searchQuery', q);
            applyFilterAndReset();
          } else {
            // Navigate to search page with hash
            navigateSmoothly(`search.html#/search/${encodeURIComponent(q)}/`);
          }
        }
      });
    }

    // Listen for hash changes (back/forward navigation, direct link)
    window.addEventListener('hashchange', () => {
      if (searchInput && pageName === 'search') {
        const hash = window.location.hash.slice(1);
        const query = safeSearchHash(hash);
        if (query !== (db.filters.searchQuery || '')) {
          searchInput.value = query;
          db.updateFilter('searchQuery', query);
          applyFilterAndReset();
        }
      }
    });

    if (pageSizeSelect) {
      pageSizeSelect.addEventListener('change', (e) => {
        const newSize = parseInt(e.target.value, 10);
        state.pageSize = newSize;
        state.currentPage = 1;
        LS.set('ps4_pageSize', String(newSize));
        renderMainGrid();
      });
    }

    if (sortSelect) {
      // Options carry "<field>:<direction>" so every field sorts both ways
      sortSelect.addEventListener('change', (e) => {
        const [sortBy, sortOrder] = String(e.target.value).split(':');
        if (!sortBy) return;
        db.updateFilter('sortBy', sortBy);
        db.updateFilter('sortOrder', sortOrder === 'desc' ? 'desc' : 'asc');
        applyFilterAndReset();
      });
    }

    // Size range filter inputs
    const sizeMin = document.getElementById('sizeRangeMin');
    const sizeMax = document.getElementById('sizeRangeMax');
    const sizeHide = document.getElementById('sizeFilterHidePlaceholder');
    const sizeClear = document.getElementById('sizeFilterClear');

    function updateSizeFilterUI() {
      const min = sizeMin ? sizeMin.value.trim() : '';
      const max = sizeMax ? sizeMax.value.trim() : '';
      const hasValues = min !== '' || max !== '';
      if (sizeClear) sizeClear.style.display = hasValues ? 'inline-flex' : 'none';
    }

    function applySizeFilter() {
      const min = sizeMin ? (sizeMin.value.trim() === '' ? null : parseFloat(sizeMin.value)) : null;
      const max = sizeMax ? (sizeMax.value.trim() === '' ? null : parseFloat(sizeMax.value)) : null;
      const hide = sizeHide ? sizeHide.checked : false;
      db.updateFilter('sizeRangeMin', min);
      db.updateFilter('sizeRangeMax', max);
      db.updateFilter('hidePlaceholderSizes', hide);
      applyFilterAndReset();
      updateSizeFilterUI();
    }

    [sizeMin, sizeMax].forEach(input => {
      if (input) {
        input.addEventListener('input', () => {
          updateSizeFilterUI();
        });
        input.addEventListener('change', applySizeFilter);
      }
    });

    if (sizeHide) {
      sizeHide.addEventListener('change', applySizeFilter);
    }

    if (sizeClear) {
      sizeClear.addEventListener('click', () => {
        if (sizeMin) sizeMin.value = '';
        if (sizeMax) sizeMax.value = '';
        if (sizeHide) sizeHide.checked = false;
        db.updateFilter('sizeRangeMin', null);
        db.updateFilter('sizeRangeMax', null);
        db.updateFilter('hidePlaceholderSizes', false);
        applyFilterAndReset();
        updateSizeFilterUI();
      });
    }




    // Genre Filters Sidebar Setup
    const genreListContainer = document.getElementById('genreFiltersList');
    if (genreListContainer) {
      const allGenres = new Set();
      db.games.forEach(g => (g.genre || []).forEach(x => allGenres.add(x)));
      const sortedGenres = Array.from(allGenres).sort();

      sortedGenres.forEach(genre => {
        const label = document.createElement('label');
        label.className = 'filter-option';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.name = 'genreFilter';
        cb.value = genre;
        const name = document.createElement('span');
        name.textContent = genre;
        label.append(cb, name);
        cb.addEventListener('change', () => {
          const selected = Array.from(document.querySelectorAll('input[name="genreFilter"]:checked')).map(el => el.value);
          db.updateFilter('genre', selected);
          applyFilterAndReset();
        });
        genreListContainer.appendChild(label);
      });
    }

    // Firmware Filters Sidebar Setup (Clean version numbers: 5.05, 6.72, 7.02, 7.55, 9.00, 9.50, 10.00, 11.00)
    const fwListContainer = document.getElementById('fwFiltersList');
    if (fwListContainer) {
      const targetFws = ['5.05', '6.72', '7.02', '7.55', '9.00', '9.50', '10.00', '11.00'];
      targetFws.forEach(fw => {
        const label = document.createElement('label');
        label.className = 'filter-option';
        label.innerHTML = `
          <input type="checkbox" name="fwFilter" value="${fw}">
          <span>${fw}</span>
        `;
        const cb = label.querySelector('input');
        cb.addEventListener('change', () => {
          const selected = Array.from(document.querySelectorAll('input[name="fwFilter"]:checked')).map(el => el.value);
          db.updateFilter('firmware', selected);
          applyFilterAndReset();
        });
        fwListContainer.appendChild(label);
      });
    }

    // ---------- Mobile filter drawer (below 900px the sidebar becomes a slide-in panel) ----------
    const filterToggleEl = document.getElementById('filterToggle');
    const filterCloseEl = document.getElementById('filterClose');
    const filterBackdropEl = document.getElementById('filterBackdrop');
    const filterApplyEl = document.getElementById('filterApply');
    const filterToggleCountEl = document.getElementById('filterToggleCount');
    const setFiltersOpen = (open) => {
      document.body.classList.toggle('filters-open', open);
      if (filterToggleEl) filterToggleEl.setAttribute('aria-expanded', String(open));
      if (filterBackdropEl) filterBackdropEl.hidden = !open;
    };
    if (filterToggleEl) filterToggleEl.addEventListener('click', () => setFiltersOpen(!document.body.classList.contains('filters-open')));
    if (filterCloseEl) filterCloseEl.addEventListener('click', () => setFiltersOpen(false));
    if (filterApplyEl) filterApplyEl.addEventListener('click', () => setFiltersOpen(false));
    if (filterBackdropEl) filterBackdropEl.addEventListener('click', () => setFiltersOpen(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('filters-open')) setFiltersOpen(false);
    });
    // Mirror the active count onto the mobile Filters button
    const syncFilterToggleCount = () => {
      if (!filterToggleCountEl) return;
      const countEl = document.getElementById('activeFilterCount');
      const text = countEl && !countEl.hidden ? countEl.textContent : '';
      const match = text.match(/^(\d+)/);
      filterToggleCountEl.textContent = match ? match[1] : '';
      filterToggleCountEl.hidden = !match;
    };
    document.addEventListener('filters:applied', syncFilterToggleCount);
    document.addEventListener('filters:reset', syncFilterToggleCount);
    syncFilterToggleCount();

    // Random Game Surprise Me Button: pick from filtered results, never the same twice in a row
    const randomBtn = document.getElementById('randomGameBtn');
    if (randomBtn) {
      let lastRandomId = null;
      randomBtn.addEventListener('click', () => {
        const pool = state.results && state.results.length > 0 ? state.results : db.games;
        const chosen = db.randomGame(pool, lastRandomId);
        if (!chosen) return;
        lastRandomId = chosen.id;
        UI.showToast(`Random pick: ${chosen.title}`);
        UI.showGameDetail(chosen);
      });
    }

    // ---------- DLC & Updates database (search page) ----------
    const dlcResultsEl = document.getElementById('dlcResults');
    const updateResultsEl = document.getElementById('updateResults');
    if (dlcResultsEl && updateResultsEl) {
      const dlcQueryEl = document.getElementById('dlcQuery');
      const dlcRegionEl = document.getElementById('dlcRegion');
      const dlcCountEl = document.getElementById('dlcCount');
      const updateQueryEl = document.getElementById('updateQuery');
      const updateRegionEl = document.getElementById('updateRegion');
      const updateStatusEl = document.getElementById('updateStatus');
      const dlcStatusEl = document.getElementById('dlcStatus');
      const updateVersionEl = document.getElementById('updateVersion');
      const dlcCountBadge = document.getElementById('dlcCountBadge');
      const updateCountBadge = document.getElementById('updateCountBadge');
      const tabDlc = document.getElementById('extrasTabDlc');
      const tabUpdates = document.getElementById('extrasTabUpdates');
      const sharedLinks = db.getSharedLinkIndex();

      const populateStatusSelect = (selectEl) => {
        if (!selectEl) return;
        ['Unchecked', 'Working', 'Broken', 'Redirected'].forEach(status => {
          const option = document.createElement('option');
          option.value = status;
          option.textContent = status;
          selectEl.appendChild(option);
        });
      };
      populateStatusSelect(dlcStatusEl);
      populateStatusSelect(updateStatusEl);

      const showExtrasTab = (which) => {
        const isDlc = which === 'dlc';
        dlcResultsEl.hidden = !isDlc;
        updateResultsEl.hidden = isDlc;
        document.querySelectorAll('#extrasSearch [data-extras-tab]').forEach(el => {
          const forDlc = el.getAttribute('data-extras-tab') === 'dlc';
          el.hidden = forDlc !== isDlc;
          const field = el.closest('.extras-search__field');
          if (field) field.hidden = forDlc !== isDlc;
        });
        if (tabDlc) {
          tabDlc.setAttribute('aria-selected', String(isDlc));
          tabDlc.className = `btn btn--sm ${isDlc ? 'btn--secondary' : 'btn--ghost'}`;
        }
        if (tabUpdates) {
          tabUpdates.setAttribute('aria-selected', String(!isDlc));
          tabUpdates.className = `btn btn--sm ${!isDlc ? 'btn--secondary' : 'btn--ghost'}`;
        }
      };

      const extrasItemHtml = (record, kind) => {
        const game = db.getGameById(record.gameId);
        const gameLabel = game ? game.title : record.gameId;
        const meta = [];
        if (record.version) meta.push(`<span class="extras-item__meta"><strong>Version</strong> ${UI.text(record.version)}</span>`);
        if (record.kind) meta.push(`<span class="extras-item__meta"><strong>Build</strong> ${UI.text(record.kind)}</span>`);
        if (record.firmware) meta.push(`<span class="extras-item__meta"><strong>Firmware</strong> ${UI.text(record.firmware)}</span>`);
        if (record.size) meta.push(`<span class="extras-item__meta"><strong>Size</strong> ${UI.text(UI.displaySize(record.size))}</span>`);
        if (record.region) meta.push(`<span class="extras-item__meta"><strong>Region</strong> ${UI.text(record.region)}</span>`);
        if (record.count != null) meta.push(`<span class="extras-item__meta"><strong>Packs</strong> ${UI.text(record.count)}</span>`);
        const providerNames = [...new Set((record.links || []).map(l => l.provider).filter(Boolean))];
        const mirrors = providerNames.length
          ? `<span class="extras-item__meta"><strong>Mirrors</strong> ${providerNames.map(p => UI.text(p)).join(', ')}</span>` : '';
        return `
          <article class="extras-item extras-item--${kind}" data-extra-id="${UI.attribute(record.id)}">
            <div class="extras-item__head">
              <h4 class="extras-item__title">${UI.text(record.name || `Update ${record.version}`)}</h4>
              <span class="badge badge--${kind}">${kind === 'dlc' ? 'DLC' : 'Update'}</span>
              <a class="extras-item__game" href="game-detail.html?id=${encodeURIComponent(record.gameId)}" data-nav="smooth">${UI.text(gameLabel)} (${UI.text(record.gameId)})</a>
            </div>
            <div class="extras-item__meta-row">${meta.join('')}${mirrors}</div>
          </article>`;
      };

      const extrasStatusMatches = (record, wanted) => {
        if (!wanted) return true;
        const links = Array.isArray(record.links) ? record.links : [];
        if (!links.length) return wanted === 'Unchecked';
        return links.some(link => {
          const health = typeof LinkHealth !== 'undefined' && LinkHealth
            ? LinkHealth.statusFor(link.url, sharedLinks) : { status: 'Unchecked' };
          return health.status === wanted;
        });
      };

      const renderDlcResults = () => {
        const statusWanted = dlcStatusEl ? dlcStatusEl.value : '';
        const records = db.filterDlc({
          query: dlcQueryEl ? dlcQueryEl.value : '',
          region: dlcRegionEl ? dlcRegionEl.value : '',
          count: dlcCountEl ? dlcCountEl.value : ''
        }).filter(record => extrasStatusMatches(record, statusWanted));
        if (dlcCountBadge) dlcCountBadge.textContent = String(records.length);
        dlcResultsEl.innerHTML = records.length
          ? `${records.slice(0, 60).map(r => extrasItemHtml(r, 'dlc')).join('')}
             ${records.length > 60 ? `<p class="extras-search__more">Showing 60 of ${records.length} DLC records. Narrow the search to see more.</p>` : ''}`
          : '<p class="extras-search__more">No DLC records match these filters.</p>';
      };

      const renderUpdateResults = () => {
        const statusWanted = updateStatusEl ? updateStatusEl.value : '';
        const versionWanted = (updateVersionEl ? updateVersionEl.value : '').trim().toLowerCase();
        const records = db.filterUpdates({
          query: updateQueryEl ? updateQueryEl.value : '',
          region: updateRegionEl ? updateRegionEl.value : ''
        }).filter(record => {
          if (statusWanted && !extrasStatusMatches(record, statusWanted)) return false;
          if (versionWanted && !String(record.version || '').toLowerCase().startsWith(versionWanted)) return false;
          return true;
        });
        if (updateCountBadge) updateCountBadge.textContent = String(records.length);
        updateResultsEl.innerHTML = records.length
          ? `${records.slice(0, 60).map(r => extrasItemHtml(r, 'update')).join('')}
             ${records.length > 60 ? `<p class="extras-search__more">Showing 60 of ${records.length} update records. Narrow the search to see more.</p>` : ''}`
          : '<p class="extras-search__more">No update records match these filters.</p>';
      };

      let debounce;
      const rerender = () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          renderDlcResults();
          renderUpdateResults();
        }, 160);
      };

      if (dlcQueryEl) dlcQueryEl.addEventListener('input', rerender);
      if (dlcRegionEl) dlcRegionEl.addEventListener('change', rerender);
      if (dlcCountEl) dlcCountEl.addEventListener('change', rerender);
      if (updateQueryEl) updateQueryEl.addEventListener('input', rerender);
      if (updateRegionEl) updateRegionEl.addEventListener('change', rerender);
      if (updateStatusEl) updateStatusEl.addEventListener('change', rerender);
      if (dlcStatusEl) dlcStatusEl.addEventListener('change', rerender);
      if (tabDlc) tabDlc.addEventListener('click', () => showExtrasTab('dlc'));
      if (tabUpdates) tabUpdates.addEventListener('click', () => showExtrasTab('updates'));

      // The reset button also clears the extras controls; resetAllFilters fires
      // a reset event so this block can stay independent of the sidebar wiring.
      document.addEventListener('filters:reset', () => {
        renderDlcResults();
        renderUpdateResults();
      });

      showExtrasTab('dlc');
      renderDlcResults();
      renderUpdateResults();
    }

    // Initial render: the search page starts from the URL so filtered lists stay shareable
    if (pageName === 'search') {
      readUrlFilters();
      state.results = db.applyFilters();
    } else {
      state.results = db.games;
    }
    renderMainGrid();
    updateActiveFilterCount();
    document.dispatchEvent(new CustomEvent('filters:applied'));

    const resetBtn = document.getElementById('resetFilters');
    const resetAllFilters = () => {
      document.querySelectorAll('.filter-sidebar input[type="checkbox"]').forEach(cb => cb.checked = false);
      document.querySelectorAll('.filter-sidebar input[type="search"], .filter-sidebar input[type="date"], .filter-sidebar select').forEach(el => {
        if (el.tagName === 'SELECT') el.selectedIndex = 0;
        else el.value = '';
      });
      if (searchInput) searchInput.value = '';
      db.filters.genre = [];
      db.filters.firmware = [];
      db.filters.region = [];
      db.filters.developer = [];
      db.filters.publisher = [];
      db.filters.language = [];
      db.filters.linkStatus = '';
      db.filters.hasDlc = false;
      db.filters.hasUpdates = false;
      db.filters.addedMin = null;
      db.filters.addedMax = null;
      db.filters.sizeRangeMin = null;
      db.filters.sizeRangeMax = null;
      db.filters.hidePlaceholderSizes = false;
      db.filters.searchQuery = '';
      if (sizeMin) sizeMin.value = '';
      if (sizeMax) sizeMax.value = '';
      if (sizeHide) sizeHide.checked = false;
      updateSizeFilterUI();
      applyFilterAndReset();
      document.dispatchEvent(new CustomEvent('filters:reset'));
    };
    if (resetBtn) resetBtn.addEventListener('click', resetAllFilters);

    // ---------- Advanced filters (Region, Developer, Publisher, Language, Link status, DLC, Updates, Added date) ----------
    const advancedFilters = document.getElementById('advancedFilters');
    if (advancedFilters && pageName === 'search') {
      const regionEl = document.getElementById('regionFilter');
      const developerEl = document.getElementById('developerFilter');
      const developerOptionsEl = document.getElementById('developerOptions');
      const publisherEl = document.getElementById('publisherFilter');
      const publisherOptionsEl = document.getElementById('publisherOptions');
      const languageEl = document.getElementById('languageFilter');
      const linkStatusEl = document.getElementById('linkStatusFilter');
      const hasDlcEl = document.getElementById('hasDlcFilter');
      const hasUpdatesEl = document.getElementById('hasUpdatesFilter');
      const addedMinEl = document.getElementById('addedMin');
      const addedMaxEl = document.getElementById('addedMax');
      const advancedResetEl = document.getElementById('advancedReset');

      // Region: one checkbox per region value present in the catalog
      const populateCheckboxGroup = (container, name, values, onChange, selected = []) => {
        if (!container) return;
        values.forEach(value => {
          const label = document.createElement('label');
          label.className = 'filter-option';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.name = name;
          cb.value = value;
          if (selected.includes(value)) cb.checked = true;
          cb.addEventListener('change', onChange);
          const text = document.createElement('span');
          text.textContent = value;
          label.append(cb, text);
          container.appendChild(label);
        });
      };

      populateCheckboxGroup(
        regionEl,
        'regionFilter',
        db.allRegions(),
        () => {
          db.updateFilter('region', Array.from(document.querySelectorAll('input[name="regionFilter"]:checked')).map(el => el.value));
          applyFilterAndReset();
        },
        db.filters.region
      );

      // Developer / publisher: a filter box narrows the checkbox list, so 1,300+
      // names stay usable without a giant static list.
      const populateSearchableGroup = (inputEl, container, name, allValues, filterKey, searchKey, selected = []) => {
        if (!container) return;
        const build = () => {
          const q = (inputEl?.value || '').trim().toLowerCase();
          const current = new Set(Array.from(document.querySelectorAll(`input[name="${name}"]:checked`)).map(el => el.value));
          for (const value of selected) current.add(value);
          const visible = allValues.filter(value => !q || value.toLowerCase().includes(q) || current.has(value));
          container.replaceChildren();
          // Selected values always stay visible, then the first 24 matches.
          const selectedFirst = [...visible.filter(v => current.has(v)), ...visible.filter(v => !current.has(v))];
          const limit = selectedFirst.slice(0, Math.max(24, current.size));
          limit.forEach(value => {
            const label = document.createElement('label');
            label.className = 'filter-option';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.name = name;
            cb.value = value;
            cb.checked = current.has(value);
            cb.addEventListener('change', () => {
              const picked = Array.from(document.querySelectorAll(`input[name="${name}"]:checked`)).map(el => el.value);
              db.updateFilter(filterKey, picked);
              applyFilterAndReset();
              build();
            });
            const text = document.createElement('span');
            text.textContent = value;
            label.append(cb, text);
            container.appendChild(label);
          });
          if (visible.length > limit.length) {
            const note = document.createElement('p');
            note.className = 'filter-option__more';
            note.textContent = `+${visible.length - limit.length} more — keep typing to narrow`;
            container.appendChild(note);
          }
          if (!visible.length) {
            const note = document.createElement('p');
            note.className = 'filter-option__more';
            note.textContent = 'No match in the catalog';
            container.appendChild(note);
          }
        };
        if (inputEl) inputEl.addEventListener('input', build);
        build();
      };

      populateSearchableGroup(developerEl, developerOptionsEl, 'developerFilter', db.allDevelopers(), 'developer', 'ps4_devFilter', db.filters.developer);
      populateSearchableGroup(publisherEl, publisherOptionsEl, 'publisherFilter', db.allPublishers(), 'publisher', 'ps4_pubFilter', db.filters.publisher);

      populateCheckboxGroup(
        languageEl,
        'languageFilter',
        db.allLanguages(),
        () => {
          db.updateFilter('language', Array.from(document.querySelectorAll('input[name="languageFilter"]:checked')).map(el => el.value));
          applyFilterAndReset();
        },
        db.filters.language
      );

      if (linkStatusEl) {
        const statuses = db.allLinkStatuses();
        statuses.forEach(status => {
          const option = document.createElement('option');
          option.value = status;
          option.textContent = status;
          linkStatusEl.appendChild(option);
        });
        linkStatusEl.value = db.filters.linkStatus || '';
        linkStatusEl.addEventListener('change', () => {
          db.updateFilter('linkStatus', linkStatusEl.value);
          applyFilterAndReset();
        });
      }

      if (hasDlcEl) {
        hasDlcEl.checked = Boolean(db.filters.hasDlc);
        hasDlcEl.addEventListener('change', () => {
          db.updateFilter('hasDlc', hasDlcEl.checked);
          applyFilterAndReset();
        });
      }
      if (hasUpdatesEl) {
        hasUpdatesEl.checked = Boolean(db.filters.hasUpdates);
        hasUpdatesEl.addEventListener('change', () => {
          db.updateFilter('hasUpdates', hasUpdatesEl.checked);
          applyFilterAndReset();
        });
      }

      const applyAddedDates = () => {
        const min = addedMinEl && /^\d{4}-\d{2}-\d{2}$/.test(addedMinEl.value) ? addedMinEl.value : null;
        const max = addedMaxEl && /^\d{4}-\d{2}-\d{2}$/.test(addedMaxEl.value) ? addedMaxEl.value : null;
        db.updateFilter('addedMin', min);
        db.updateFilter('addedMax', max);
        applyFilterAndReset();
      };
      if (addedMinEl) addedMinEl.addEventListener('change', applyAddedDates);
      if (addedMaxEl) addedMaxEl.addEventListener('change', applyAddedDates);

      if (advancedResetEl) {
        advancedResetEl.addEventListener('click', resetAllFilters);
      }

      // Reflect values read from the URL back into the widgets
      if (db.filters.addedMin && addedMinEl) addedMinEl.value = db.filters.addedMin;
      if (db.filters.addedMax && addedMaxEl) addedMaxEl.value = db.filters.addedMax;

    }


    // Discovery sections on the home page: Recently Added, Random pick, recent DLC/updates
    const discoverySection = document.getElementById('discoverySections');
    if (discoverySection) {
      const miniGameHtml = (game) => `
        <a class="discovery-mini" href="game-detail.html?id=${encodeURIComponent(game.id)}" data-nav="smooth">
          <img class="discovery-mini__cover" src="${UI.attribute(UI.cover(game.coverImage))}" alt="" loading="lazy" data-fallback-src="https://images.placeholders.dev/?width=300&amp;height=400&amp;text=PS4+PKG&amp;bgColor=%2318181b&amp;textColor=%23a1a1aa">
          <span class="discovery-mini__title">${UI.text(game.title)}</span>
          <span class="discovery-mini__meta">${[UI.titleIdText(game), UI.displaySize(game.size?.game)].filter(Boolean).map(v => UI.text(v)).join(' · ')}</span>
        </a>`;

      const recentlyAddedRow = document.getElementById('recentlyAddedRow');
      if (recentlyAddedRow) {
        const newest = db.recentlyAddedGames(6);
        recentlyAddedRow.innerHTML = newest.length
          ? newest.map(miniGameHtml).join('')
          : '<p class="discovery-panel__note">No addition dates are on file yet.</p>';
      }

      const recentExtrasItemHtml = (record, kind) => {
        const game = db.getGameById(record.gameId);
        const title = record.name || (record.version ? `Update ${record.version}` : record.id);
        const bits = [];
        if (record.version) bits.push(`v${record.version}`);
        if (record.firmware) bits.push(`FW ${record.firmware}`);
        if (record.size) bits.push(UI.displaySize(record.size));
        if (record.region) bits.push(record.region);
        return `
          <a class="discovery-extra" href="game-detail.html?id=${encodeURIComponent(record.gameId)}" data-nav="smooth">
            <span class="badge badge--${kind}">${kind === 'dlc' ? 'DLC' : 'Update'}</span>
            <span class="discovery-extra__title">${UI.text(title)}</span>
            <span class="discovery-extra__game">${UI.text(game ? game.title : record.gameId)} · ${UI.text(record.gameId)}</span>
            <span class="discovery-extra__meta">${UI.text(bits.join(' · '))}</span>
          </a>`;
      };

      const recentUpdatesList = document.getElementById('recentUpdatesList');
      if (recentUpdatesList) {
        const recentUpdates = db.recentExtras('update', 5);
        recentUpdatesList.innerHTML = recentUpdates.length
          ? recentUpdates.map(r => recentExtrasItemHtml(r, 'update')).join('')
          : '<p class="discovery-panel__note">No update records yet.</p>';
      }
      const recentDlcList = document.getElementById('recentDlcList');
      if (recentDlcList) {
        const recentDlc = db.recentExtras('dlc', 5);
        recentDlcList.innerHTML = recentDlc.length
          ? recentDlc.map(r => recentExtrasItemHtml(r, 'dlc')).join('')
          : '<p class="discovery-panel__note">No DLC records yet.</p>';
      }

      // Random pick card: never identical to the previous roll
      const randomCard = document.getElementById('homeRandomCard');
      const randomRollBtn = document.getElementById('homeRandomBtn');
      let lastRandomId = null;
      const rollRandom = () => {
        if (!randomCard) return;
        const chosen = db.randomGame(db.games, lastRandomId);
        if (!chosen) return;
        lastRandomId = chosen.id;
        const genres = Array.isArray(chosen.genre) ? chosen.genre.slice(0, 2).join(' · ') : '';
        randomCard.innerHTML = `
          <img class="discovery-random__cover" src="${UI.attribute(UI.cover(chosen.coverImage))}" alt="" loading="lazy" data-fallback-src="https://images.placeholders.dev/?width=300&amp;height=400&amp;text=PS4+PKG&amp;bgColor=%2318181b&amp;textColor=%23a1a1aa">
          <div class="discovery-random__body">
            <p class="discovery-random__title">${UI.text(chosen.title)}</p>
            <p class="discovery-random__meta">${UI.text([UI.titleIdText(chosen), chosen.region, genres, UI.displaySize(chosen.size?.game)].filter(Boolean).join(' · '))}</p>
            <div class="discovery-random__actions">
              <a class="btn btn--primary btn--sm" href="game-detail.html?id=${encodeURIComponent(chosen.id)}" data-nav="smooth">Open game page</a>
              <button type="button" class="btn btn--ghost btn--sm" data-roll-again>Roll again</button>
            </div>
          </div>`;
        randomCard.querySelector('[data-roll-again]')?.addEventListener('click', rollRandom);
      };
      if (randomCard) rollRandom();
      if (randomRollBtn) {
        randomRollBtn.addEventListener('click', () => {
          rollRandom();
          const chosen = lastRandomId ? db.getGameById(lastRandomId) : null;
          if (chosen) UI.showGameDetail(chosen);
        });
      }
    }

    // Recently viewed strip (home page only)
    const recentStrip = document.getElementById('recentStrip');
    const recentRow = document.getElementById('recentStripRow');
    if (recentStrip && recentRow) {
      const stored = LS.parse('ps4_recent', []);
      const recents = [...new Set(Array.isArray(stored) ? stored : [])]
        .filter(id => typeof id === 'string')
        .map(id => db.getGameById(id))
        .filter(Boolean)
        .slice(0, 8);
      if (recents.length > 0) {
        recentRow.replaceChildren(...recents.map(g => {
          const link = document.createElement('a');
          link.className = 'recent-strip__item';
          link.href = `game-detail.html?id=${encodeURIComponent(g.id)}`;
          const img = document.createElement('img');
          img.src = UI.cover(g.coverImage);
          img.alt = '';
          img.loading = 'lazy';
          img.dataset.fallbackSrc = 'https://images.placeholders.dev/?width=300&height=400&text=PS4+PKG&bgColor=%231a2332&textColor=%2394a3b8';
          const label = document.createElement('span');
          label.textContent = g.title;
          link.append(img, label);
          return link;
        }));
        recentStrip.hidden = false;
      }
    }
  }

  // 12. Modal Close Listeners
  const gameModal = document.getElementById('gameModal');
  if (gameModal) {
    gameModal.querySelector('.modal__close')?.addEventListener('click', () => UI.closeModal());
    gameModal.addEventListener('click', (e) => {
      if (e.target === gameModal) UI.closeModal();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      UI.closeModal();
      document.getElementById('profileModal')?.classList.remove('modal--active');
      document.getElementById('settingsModal')?.classList.remove('modal--active');
      UI.dismissFirstVisitNotice?.();
    }
  });

  // Command bar shortcuts: Ctrl/Cmd+K or "/" focuses search, unless a field or a modal owns the keys
  const commandBarInput = document.getElementById('searchInput');
  if (commandBarInput) {
    document.addEventListener('keydown', (e) => {
      const isCommandK = e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey);
      if (!isCommandK && !(e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey)) return;

      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
      if (document.querySelector('.modal--active')) return;

      e.preventDefault();
      commandBarInput.focus();
      commandBarInput.select();
    });
  }

  // 13. Global Card Click & Wishlist Delegations
  document.addEventListener('click', (e) => {
    const downloadBtn = e.target.closest('.btn--download');
    const wishlistBtn = e.target.closest('.btn--wishlist');
    const shareBtn = e.target.closest('[data-share-id]');
    const gameCard = e.target.closest('.game-card');
    const reportBtn = e.target.closest('.report-btn');
    const exportGameBtn = e.target.closest('[data-export-game-id]');

    if (exportGameBtn) {
      e.preventDefault();
      e.stopPropagation();
      const game = db.getGameById(exportGameBtn.dataset.exportGameId);
      if (game) UI.exportGameMetadata(game);
      return;
    }

    if (reportBtn) {
      e.preventDefault();
      e.stopPropagation();
      UI.openReportDialog({
        gameId: reportBtn.dataset.reportGame || '',
        url: reportBtn.dataset.reportUrl || '',
        category: reportBtn.dataset.reportCategory || 'broken-link',
        extraId: reportBtn.dataset.reportExtra || '',
        extraKind: reportBtn.dataset.reportExtraKind || ''
      });
      return;
    }

    if (downloadBtn) {
      e.stopPropagation();
      const game = db.getGameById(downloadBtn.dataset.gameId);
      if (game) UI.showGameDetail(game);
      return;
    }

    if (shareBtn) {
      const base = window.location.origin + window.location.pathname.replace(/[^/]*$/, '');
      navigator.clipboard.writeText(`${base}game-detail.html?id=${shareBtn.dataset.shareId}`)
        .then(() => UI.showToast('Game link copied to clipboard!'));
      return;
    }

    if (wishlistBtn) {
      e.stopPropagation();
      const gameId = wishlistBtn.dataset.gameId;
      const game = db.getGameById(gameId);
      let wishlist = LS.parse('ps4_wishlist', []);

      if (wishlist.includes(gameId)) {
        wishlist = wishlist.filter(id => id !== gameId);
        wishlistBtn.classList.remove('btn--wishlist--active');
        const heartSvg = wishlistBtn.querySelector('svg');
        if (heartSvg) heartSvg.setAttribute('fill', 'none');
        UI.showToast(`Removed from Wishlist`);

        if (pageName === 'wishlist' && gameCard) {
          gameCard.classList.add('card-removing');
          setTimeout(() => {
            gameCard.remove();
            const remaining = document.querySelectorAll('#wishlistGrid .game-card:not(.card-removing)');
            if (remaining.length === 0) {
              const countEl = document.getElementById('wishlistCountText');
              if (countEl) countEl.textContent = '0 games saved';
              const grid = document.getElementById('wishlistGrid');
              if (grid) {
                grid.innerHTML = `
                  <div class="empty-state">
                    <svg class="empty-state__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
                    </svg>
                    <h3>Your Wishlist is Empty</h3>
                    <p>Save games you want to download later by clicking the heart icon on any game card.</p>
                    <a href="search.html" class="btn btn--primary" style="margin-top: var(--space-md);" data-nav="smooth">Browse Games</a>
                  </div>
                `;
              }
            } else {
              const countEl = document.getElementById('wishlistCountText');
              if (countEl) countEl.textContent = `${remaining.length} game${remaining.length !== 1 ? 's' : ''} saved`;
            }
          }, 320);
        }
      } else {
        wishlist.push(gameId);
        wishlistBtn.classList.add('btn--wishlist--active');
        const heartSvg = wishlistBtn.querySelector('svg');
        if (heartSvg) heartSvg.setAttribute('fill', 'currentColor');
        UI.showToast(`Saved "${game ? game.title : 'Game'}" to Wishlist!`);
      }

      LS.set('ps4_wishlist', JSON.stringify(wishlist));
      UI.syncWishlistBadges();
      return;
    }

    if (gameCard) {
      const game = db.getGameById(gameCard.dataset.gameId);
      if (game) UI.showGameDetail(game);
    }
  });

});
