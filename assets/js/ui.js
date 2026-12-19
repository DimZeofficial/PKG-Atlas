/**
 * PlayStation Database UI Module
 * Handles game rendering, modals, settings, profile/avatar selection, and toast notifications.
 */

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

// The Content-Security-Policy forbids inline onerror attributes, so image fallbacks
// run through one delegated listener instead: data-fallback-src swaps in a placeholder
// image, and data-fallback-initial replaces the avatar with the first letter of its alt.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || img.dataset.fallbackDone) return;
  if (img.dataset.fallbackSrc) {
    img.dataset.fallbackDone = '1';
    img.src = img.dataset.fallbackSrc;
  } else if (img.hasAttribute('data-fallback-initial') && img.parentElement) {
    img.dataset.fallbackDone = '1';
    img.parentElement.textContent = (img.alt || '').charAt(0).toUpperCase();
  }
}, true);

const UI = {
  avatarsData: null,
  selectedAvatar: null,
  text(value) {
    const node = document.createElement('span');
    node.textContent = String(value);
    return node.innerHTML;
  },
  attribute(value) {
    const node = document.createElement('span');
    node.setAttribute('data-value', String(value));
    return node.outerHTML.match(/data-value="([^"]*)"/)[1];
  },
  cover(value) {
    return CatalogURLs.valid(value, 'coverImage') ? value :
      'https://images.placeholders.dev/?width=300&height=400&text=PS4+PKG&bgColor=%231a2332&textColor=%2394a3b8';
  },
  source(value, field) {
    return CatalogURLs.valid(value, field) ? value : '';
  },
  mirror(value) {
    if (typeof CatalogURLs.validMirrorUrl !== 'function' || !CatalogURLs.validMirrorUrl(value)) return '';
    return value;
  },
  mirrorProvider(value) {
    if (typeof CatalogURLs.mirrorProviderFor !== 'function') return '';
    return CatalogURLs.mirrorProviderFor(value) || '';
  },
  displaySize(value) {
    return !value || value === 'Unknown' || value === '15 GB' ? 'Size unknown' : value;
  },

  /**
   * Apply saved global settings (Low-res mode, Page size)
   */
  applySettings() {
    // 1. Low-res / Performance mode
    const lowResMode = LS.get('ps4_lowRes') === 'true';
    document.documentElement.setAttribute('data-low-res', lowResMode ? 'true' : 'false');

    // 2. Page size sync
    const pageSize = parseInt(LS.get('ps4_pageSize') || '24', 10);
    const pageSizeSelect = document.getElementById('pageSize');
    if (pageSizeSelect) {
      pageSizeSelect.value = String(pageSize);
    }
  },

  /**
   * Render games grid into container
   */
  renderGameGrid(games, container, emptyOptions = {}) {
    if (!container) return;
    if (!games || games.length === 0) {
      container.innerHTML = this.emptyStateHtml(emptyOptions);
      return;
    }
    const fragment = document.createDocumentFragment();
    games.forEach(game => {
      const card = this.createGameCard(game);
      fragment.appendChild(card);
    });
    container.innerHTML = '';
    container.appendChild(fragment);
  },

  /**
   * Empty-state markup for a grid with no matching entries.
   * Options: title, body, actionHref, actionLabel, secondary (all optional).
   */
  emptyStateHtml(options = {}) {
    const title = options.title || 'No games found';
    const body = options.body || 'Try adjusting your search query or filters.';
    const action = options.actionHref
      ? `<a href="${this.attribute(options.actionHref)}" class="btn btn--primary empty-state__action" ${options.actionNav ? 'data-nav="smooth"' : ''}>${this.text(options.actionLabel || 'Browse Games')}</a>`
      : '';
    const secondary = options.secondaryHref
      ? `<a href="${this.attribute(options.secondaryHref)}" class="btn btn--secondary empty-state__action" data-nav="smooth">${this.text(options.secondaryLabel || 'Clear filters')}</a>`
      : '';
    return `
      <div class="empty-state empty-state--rich">
        <svg class="empty-state__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path>
        </svg>
        <h3>${this.text(title)}</h3>
        <p>${this.text(body)}</p>
        ${(action || secondary) ? `<div class="empty-state__actions">${action}${secondary}</div>` : ''}
      </div>
    `;
  },

  /** Loading skeleton cards shown while the catalog is being fetched. */
  renderSkeletonGrid(container, count = 8) {
    if (!container) return;
    const cards = Array.from({ length: count }, () => `
      <div class="game-card skeleton-card" aria-hidden="true">
        <div class="skeleton skeleton--cover"></div>
        <div class="skeleton-card__body">
          <div class="skeleton skeleton--line skeleton--line-lg"></div>
          <div class="skeleton skeleton--line skeleton--line-sm"></div>
        </div>
      </div>
    `).join('');
    container.innerHTML = `<div class="skeleton-grid" role="status" aria-label="Loading catalog">${cards}</div>`;
  },

  /** Escape a user string for use inside a RegExp. */
  escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  },

  /**
   * Wrap every occurrence of the query terms in <mark> after escaping the text.
   * Returns escaped HTML; a blank query returns the escaped text unchanged.
   */
  highlight(text, query) {
    const raw = String(text ?? '');
    const tokens = String(query || '').toLowerCase().split(/\s+/).filter(t => t.length >= 2);
    if (!tokens.length) return this.text(raw);
    const pattern = new RegExp(`(${tokens.map(t => this.escapeRegExp(t)).join('|')})`, 'gi');
    return raw.split(pattern).map((part, index) => index % 2 === 1
      ? `<mark class="search-hit">${this.text(part)}</mark>`
      : this.text(part)).join('');
  },

  /** External-link indicator markup used on links that leave the site. */
  externalIcon() {
    return '<span class="external-indicator" aria-hidden="true">↗</span>';
  },

  /** Whether an anchor is an external link that should show the indicator. */
  isExternalLink(anchor) {
    if (!anchor || !anchor.getAttribute) return false;
    const href = anchor.getAttribute('href') || '';
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:')) return false;
    const target = anchor.getAttribute('target') || '';
    if (target === '_blank') return true;
    return /^https?:\/\//i.test(href) && !href.startsWith(window.location.origin);
  },

  /** Add rel/target hardening and the visual external indicator to an anchor. */
  markExternalLink(anchor) {
    if (!this.isExternalLink(anchor)) return;
    anchor.classList.add('is-external');
    anchor.setAttribute('rel', 'noopener noreferrer');
    anchor.setAttribute('target', '_blank');
    if (!anchor.querySelector('.external-indicator')) {
      anchor.insertAdjacentHTML('beforeend', ' ' + this.externalIcon());
    }
  },

  /**
   * Create a single game card (firmware badge removed)
   */  createGameCard(game) {
    const article = document.createElement('article');
    article.className = 'game-card reveal reveal--scale';
    article.dataset.gameId = game.id;

    const wishlist = LS.parse('ps4_wishlist', []);
    const isWishlisted = wishlist.includes(game.id);

    const collectionStatus = this.getCollectionStatus(game.id);
    const collectionIcon = this.getCollectionIcon(collectionStatus);
    const collectionLabel = this.getCollectionLabel(collectionStatus);

    const year = game.releaseDate ? new Date(game.releaseDate).getFullYear() : 'PS4';
    const genres = Array.isArray(game.genre) ? game.genre.slice(0, 2) : [];
    const size = this.displaySize(game.size?.game);

    const meta = [this.titleIdText(game), game.region, year].filter(Boolean).join(' \u2022 ');
    const activeQuery = (typeof window !== 'undefined' && window.__searchHighlight) || '';

    article.innerHTML = `
      <div class="game-card__cover">
        <img src="${this.attribute(this.cover(game.coverImage))}" alt="" loading="lazy" data-fallback-src="https://images.placeholders.dev/?width=300&amp;height=400&amp;text=PS4+PKG&amp;bgColor=%2318181b&amp;textColor=%23a1a1aa">
        <button class="game-card__collection" data-game-id="${this.attribute(game.id)}" data-status="${collectionStatus}" title="${collectionLabel}" aria-label="Collection status: ${collectionLabel}">
          ${collectionIcon}
        </button>
        <div class="game-card__quick">
          <button class="btn btn--primary btn--download" data-game-id="${this.attribute(game.id)}">
            <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path>
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"></path>
            </svg>
            Details
          </button>
          <button class="btn btn--icon btn--wishlist ${isWishlisted ? 'btn--wishlist--active' : ''}" data-game-id="${this.attribute(game.id)}" title="${isWishlisted ? 'Remove from Wishlist' : 'Add to Wishlist'}" aria-label="${isWishlisted ? 'Remove from Wishlist' : 'Add to Wishlist'}">
            <svg width="17" height="17" fill="${isWishlisted ? 'currentColor' : 'none'}" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
            </svg>
          </button>
        </div>
      </div>
      <div class="game-card__info">
        <div class="game-card__titlerow">
          <h3 class="game-card__title" title="${this.attribute(game.title)}">${this.highlight(game.title, activeQuery)}</h3>
          ${size ? `<span class="game-card__size">${this.text(size)}</span>` : ''}
        </div>
        ${(game.aliases || []).length ? `<p class="game-card__aliases">${game.aliases.map(a => `<span class="alias-chip">${this.text(a)}</span>`).join('')}</p>` : ''}
        <p class="game-card__meta">${this.text(meta)}</p>
        ${genres.length ? `<p class="game-card__genres">${this.text(genres.join(' \u2022 '))}</p>` : ''}
      </div>
    `;

    // Attach collection status click handler
    const collectionEl = article.querySelector('.game-card__collection');
    if (collectionEl) {
      collectionEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const statuses = ['none', 'owned', 'playing', 'backlog'];
        const current = this.getCollectionStatus(game.id);
        const idx = statuses.indexOf(current);
        const next = statuses[(idx + 1) % statuses.length];
        this.setCollectionStatus(game.id, next);
        collectionEl.dataset.status = next;
        collectionEl.innerHTML = this.getCollectionIcon(next);
        collectionEl.title = this.getCollectionLabel(next);
        collectionEl.setAttribute('aria-label', `Collection status: ${this.getCollectionLabel(next)}`);
        UI.showToast(`"${game.title}" \u2192 ${this.getCollectionLabel(next)}`);
      });
    }

    return article;
  },

  // Newest first, capped, so the home strip stays short
  recordRecent(gameId) {
    if (!gameId) return;
    const stored = LS.parse('ps4_recent', []);
    const list = (Array.isArray(stored) ? stored : []).filter(id => id !== gameId);
    list.unshift(gameId);
    LS.set('ps4_recent', JSON.stringify(list.slice(0, 12)));
  },

  /**
   * Display game detail modal with instant 100% visibility (no hidden reveal classes)
   */
  showGameDetail(game) {
    if (!game) return;
    this.recordRecent(game.id);
    const modal = document.getElementById('gameModal');
    if (!modal) return;

    modal.querySelector('.modal__title').textContent = game.title;
    const bodyEl = modal.querySelector('.modal__body');
    bodyEl.replaceChildren(this.buildDetailElement(game));
    const modalMirrors = bodyEl.querySelector(`.download-mirrors`);
    if (modalMirrors && typeof window !== "undefined" && window.db) {
      this.renderMirrorLinks(
        modalMirrors,
        game.id,
        window.db.getPackageLinks(game.id),
        window.db.getSharedLinkIndex(),
        {
          updates: window.db.getUpdatesForGame(game.id),
          dlc: window.db.getDlcForGame(game.id)
        }
      );
    }
    const modalExtras = bodyEl.querySelector('.detail__extras');
    if (modalExtras && typeof window !== "undefined" && window.db && typeof window.db.getUpdatesForGame === 'function') {
      this.renderExtras(
        modalExtras,
        window.db.getUpdatesForGame(game.id),
        window.db.getDlcForGame(game.id),
        window.db.getSharedLinkIndex()
      );
    }
    modal.classList.add('modal--active');

    // Attach wishlist button listener inside modal
    const modalWishlistBtn = modal.querySelector('.modal-wishlist-toggle');
    if (modalWishlistBtn) {
      modalWishlistBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const gameId = game.id;
        let wishlist = LS.parse('ps4_wishlist', []);
        if (wishlist.includes(gameId)) {
          wishlist = wishlist.filter(id => id !== gameId);
          modalWishlistBtn.classList.remove('btn--wishlist--active');
          modalWishlistBtn.innerHTML = `
            <svg width="17" height="17" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
            </svg> Add to Wishlist
          `;
          UI.showToast(`Removed "${game.title}" from Wishlist`);
        } else {
          wishlist.push(gameId);
          modalWishlistBtn.classList.add('btn--wishlist--active');
          modalWishlistBtn.innerHTML = `
            <svg width="17" height="17" fill="currentColor" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
            </svg> In Wishlist
          `;
          UI.showToast(`Added "${game.title}" to Wishlist!`);
        }
        LS.set('ps4_wishlist', JSON.stringify(wishlist));
        UI.syncWishlistBadges();

        // Sync cards on page
        document.querySelectorAll('.btn--wishlist[data-game-id]').forEach(btn => {
          if (btn.dataset.gameId !== gameId) return;
          if (wishlist.includes(gameId)) btn.classList.add('btn--wishlist--active');
          else btn.classList.remove('btn--wishlist--active');
        });
      });
    }

    // Collection status selector in modal
    const collectionSelect = modal.querySelector('#detailCollectionSelect');
    if (collectionSelect) {
      collectionSelect.addEventListener('change', (e) => {
        e.stopPropagation();
        const newStatus = e.target.value;
        UI.setCollectionStatus(game.id, newStatus);
        // Update game card badge
        document.querySelectorAll('.game-card__collection[data-game-id]').forEach(el => {
          if (el.dataset.gameId !== game.id) return;
          el.dataset.status = newStatus;
          el.innerHTML = UI.getCollectionIcon(newStatus);
          el.title = UI.getCollectionLabel(newStatus);
          el.setAttribute('aria-label', `Collection status: ${UI.getCollectionLabel(newStatus)}`);
        });
        UI.showToast(`"${game.title}" → ${UI.getCollectionLabel(newStatus)}`);
      });
    }

    const closeBtn = modal.querySelector('.modal__close');
    if (closeBtn) closeBtn.focus();
  },


  /**
   * Report button for an external link or a game record. Opens the report
   * dialog, which builds a GitHub issue draft carrying the game title, CUSA ID
   * and URL so no account on this site is needed.
   */
  reportButton(target, attrs = {}) {
    const { category, url = '', extraId = '', extraKind = '' } = attrs;
    const parts = ['type="button"', 'class="btn btn--ghost btn--sm report-btn"', `data-report-category="${this.attribute(category || 'broken-link')}"`];
    if (url) parts.push(`data-report-url="${this.attribute(url)}"`);
    if (target?.id) parts.push(`data-report-game="${this.attribute(target.id)}"`);
    if (extraId) parts.push(`data-report-extra="${this.attribute(extraId)}"`);
    if (extraKind) parts.push(`data-report-extra-kind="${this.attribute(extraKind)}"`);
    return `<button ${parts.join(' ')} title="Report a problem">Report</button>`;
  },

  /** Build the report dialog markup for the current page. */
  openReportDialog({ gameId, url = '', category = 'broken-link', extraId = '', extraKind = '' } = {}) {
    if (typeof ReportIssues === 'undefined') return;
    const db = (typeof window !== 'undefined' && window.db) ? window.db : null;
    const game = gameId && db ? db.getGameById(gameId) : null;
    if (!game) { if (typeof this.showToast === 'function') this.showToast('Could not open report: game not found.'); return; }
    let modal = document.getElementById('reportModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'reportModal';
      modal.className = 'modal report-modal';
      modal.innerHTML = `
        <div class="modal__content modal__content--report" role="dialog" aria-modal="true" aria-labelledby="reportModalTitle">
          <div class="modal__header">
            <h2 class="modal__title" id="reportModalTitle">Report an issue</h2>
            <button class="modal__close" type="button" aria-label="Close report dialog"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
          </div>
          <div class="modal__body"></div>
        </div>`;
      document.body.appendChild(modal);
      modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('modal--active'); });
      modal.querySelector('.modal__close').addEventListener('click', () => modal.classList.remove('modal--active'));
    }
    const body = modal.querySelector('.modal__body');
    let extra = null;
    if (extraId && db) {
      const map = extraKind === 'dlc' ? db.extras?.dlc : db.extras?.updates;
      const rec = map && map[extraId];
      if (rec) extra = { id: rec.id || extraId, kind: extraKind === 'dlc' ? 'dlc' : 'update' };
    }
    const options = ReportIssues.CATEGORIES.map(c =>
      `<option value="${this.attribute(c.id)}" ${c.id === category ? 'selected' : ''}>${this.text(c.label)}</option>`).join('');
    const gameLine = [this.titleIdText(game), game.region, game.developer].filter(Boolean).map(v => this.text(v)).join(' · ');
    body.innerHTML = `
      <form class="report-form" novalidate>
        <div class="report-form__context">
          <div class="report-form__cover-wrap"><img class="report-form__cover" src="${this.attribute(this.cover(game.coverImage))}" alt=""></div>
          <div class="report-form__context-text">
            <p class="report-form__game-title">${this.text(game.title)}</p>
            <p class="report-form__game-meta">${gameLine}</p>
            ${url ? `<p class="report-form__url"><span class="report-form__label">Link</span> <code>${this.text(url)}</code></p>` : ''}
            ${extra ? `<p class="report-form__url"><span class="report-form__label">Related record</span> <code>${this.text(extra.id)}</code> <span class="badge badge--${extra.kind === 'dlc' ? 'dlc' : 'update'}">${extra.kind === 'dlc' ? 'DLC' : 'Update'}</span></p>` : ''}
          </div>
        </div>
        <label class="report-form__field">
          <span class="report-form__label">What kind of issue is it?</span>
          <select class="form-select" name="category">${options}</select>
        </label>
        <label class="report-form__field">
          <span class="report-form__label">Tell us more (optional)</span>
          <textarea class="form-input report-form__textarea" name="description" rows="3" placeholder="e.g. 404 not found, file removed, wrong region, size should be 12.4 GB"></textarea>
        </label>
        <p class="report-form__hint">This opens a prefilled GitHub issue in a new tab. No PKG Atlas account is needed; GitHub will ask you to sign in to submit.</p>
        <p class="report-form__hint">Link reports and recheck requests join a queue. Once five are in, CI re-verifies them and writes the real status back to the site.</p>
        <div class="report-form__actions">
          <button type="submit" class="btn btn--primary report-form__submit">Open GitHub issue</button>
          <button type="button" class="btn btn--ghost" data-report-cancel>Cancel</button>
        </div>
      </form>`;
    const form = body.querySelector('form');
    form.querySelector('[data-report-cancel]').addEventListener('click', () => modal.classList.remove('modal--active'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const selected = form.querySelector('[name="category"]').value;
      const description = form.querySelector('[name="description"]').value.trim();
      const report = ReportIssues.buildReport({
        category: selected,
        game,
        url,
        extra: extra ? { id: extra.id, kind: extra.kind === 'dlc' ? 'DLC' : 'Update' } : null,
        description,
        page: window.location.pathname.split('/').pop() + window.location.search
      });
      window.open(report.url, '_blank', 'noopener');
      modal.classList.remove('modal--active');
      if (typeof this.showToast === 'function') this.showToast('GitHub issue opened in a new tab.');
    });
    modal.classList.add('modal--active');
    form.querySelector('[name="category"]').focus();
  },

  /**
   * Build HTML for game detail modal / dedicated game page
   * (Removed .reveal classes so contents are immediately visible)
   * (Removed firmware references per user request)
   */
  buildDetailElement(game) {
    if (!game) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Game details not available.';
      return empty;
    }

    const wishlist = LS.parse('ps4_wishlist', []);
    const isWishlisted = wishlist.includes(game.id);

    const detail = document.createElement('template');
    detail.innerHTML = `
      <div class="detail__header" style="opacity:1 !important; transform:none !important;">
        <img src="${this.attribute(this.cover(game.coverImage))}" alt="${this.attribute(game.title)}" class="detail__cover" data-fallback-src="https://images.placeholders.dev/?width=300&amp;height=400&amp;text=PS4+PKG&amp;bgColor=%231a2332&amp;textColor=%2394a3b8">
        <div class="detail__meta">
          <h2>${this.text(game.title)}</h2>
          <p class="detail__id">${this.titleId(game)}</p>
          <div class="detail__badges">
            ${game.region ? `<span class="badge">${this.text(game.region)}</span>` : ''}
            ${(game.aliases || []).map(a => `<span class="badge badge--alias" title="Short name — usable in search">${this.text(a)}</span>`).join('')}
            ${Array.isArray(game.genre) ? game.genre.map(g => `<span class="badge">${this.text(g)}</span>`).join('') : ''}
          </div>
          ${game.description ? `<p class="detail__description">${this.text(game.description)}</p>` : ''}
          <div class="detail__actions-row">
            <div class="detail__collection-selector">
              <label for="detailCollectionSelect">Status:</label>
              <select id="detailCollectionSelect" class="form-select">
                <option value="none" ${this.getCollectionStatus(game.id) === 'none' ? 'selected' : ''}>None</option>
                <option value="owned" ${this.getCollectionStatus(game.id) === 'owned' ? 'selected' : ''}>Owned</option>
                <option value="playing" ${this.getCollectionStatus(game.id) === 'playing' ? 'selected' : ''}>Playing</option>
                <option value="backlog" ${this.getCollectionStatus(game.id) === 'backlog' ? 'selected' : ''}>Backlog</option>
              </select>
            </div>
            <button class="btn btn--secondary modal-wishlist-toggle ${isWishlisted ? 'btn--wishlist--active' : ''}">
              <svg width="17" height="17" fill="${isWishlisted ? 'currentColor' : 'none'}" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
              </svg>
              ${isWishlisted ? 'In Wishlist' : 'Add to Wishlist'}
            </button>
            <a href="game-detail.html?id=${encodeURIComponent(game.id)}" class="btn btn--primary" data-nav="smooth">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/></svg> Open Game Page
            </a>
            <button class="btn btn--ghost" data-share-id="${this.attribute(game.id)}">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><path d="M9 9h10v10H9zM5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg> Copy Link
            </button>
            <button class="btn btn--ghost" data-export-game-id="${this.attribute(game.id)}" title="Download this game's full metadata as JSON">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg> Export Metadata
            </button>
          </div>
        </div>
      </div>

      <div class="detail__downloads" style="opacity:1 !important; transform:none !important;">
        <h3>Downloads & Packages</h3>
        ${this.source(game.links?.pkgps4, 'pkgps4') ? `
          <div class="download-item" style="border-left: 3px solid var(--color-accent-primary);">
            <div class="download-item__info">
              <span class="download-item__type">PKGPS4</span>
              ${game.firmware ? `<span class="download-item__notes" style="color: var(--color-accent-text); font-weight: 600;">Firmware requirements: ${this.text(game.firmware)}</span>` : ''}
            </div>
            <div class="download-item__actions">
              <a href="${this.source(game.links?.pkgps4, 'pkgps4')}" class="btn btn--primary is-external" target="_blank" rel="noopener noreferrer">Open PKGPS4 Link ${this.externalIcon()}</a>
              ${this.reportButton(game, { category: 'broken-link', url: this.source(game.links?.pkgps4, 'pkgps4') })}
            </div>
          </div>
        ` : ''}
        <div class="download-item">
          <div class="download-item__info">
            <span class="download-item__type">DLPSGAME</span>
            ${this.source(game.links?.dlpsgame, 'dlpsgame') ? '' : '<span class="download-item__notes">No matching page found</span>'}
          </div>
          <div class="download-item__actions">
            ${this.source(game.links?.dlpsgame, 'dlpsgame')
              ? `<a href="${this.source(game.links?.dlpsgame, 'dlpsgame')}" class="btn btn--secondary is-external" target="_blank" rel="noopener noreferrer">Open DLPSGAME Link ${this.externalIcon()}</a>
                 ${this.reportButton(game, { category: 'broken-link', url: this.source(game.links?.dlpsgame, 'dlpsgame') })}`
              : `<span class="download-item__unavailable">Unavailable</span>`}
          </div>
        </div>
        <div class="download-item">
          <div class="download-item__info">
            <span class="download-item__type">SuperPSX</span>
            ${this.source(game.links?.superpsx, 'superpsx')
              ? ''
              : '<span class="download-item__notes">No matching page found</span>'}
          </div>
          <div class="download-item__actions">
            ${this.source(game.links?.superpsx, 'superpsx')
              ? `<a href="${this.source(game.links?.superpsx, 'superpsx')}" class="btn btn--secondary is-external" target="_blank" rel="noopener noreferrer">Open SuperPSX Link ${this.externalIcon()}</a>
                 ${this.reportButton(game, { category: 'broken-link', url: this.source(game.links?.superpsx, 'superpsx') })}`
              : `<span class="download-item__unavailable">Unavailable</span>`}
          </div>
        </div>
        <div class="download-mirrors" data-downloads-for="${this.attribute(game.id)}">
          <div class="download-mirrors__header">
            <h4>Package Mirrors</h4>
            <span class="download-mirrors__note">Third-party hosts. External links open in a new tab. PKG Atlas hosts no files.</span>
          </div>
          <div class="mirror-tabs" role="tablist" data-mirror-tabs hidden>
            <button type="button" class="mirror-tabs__tab is-active" role="tab" data-mirror-tab="game" aria-selected="true">Game <span class="mirror-tabs__count" data-mirror-count="game">0</span></button>
            <button type="button" class="mirror-tabs__tab" role="tab" data-mirror-tab="updates" aria-selected="false">Updates <span class="mirror-tabs__count" data-mirror-count="updates">0</span></button>
            <button type="button" class="mirror-tabs__tab" role="tab" data-mirror-tab="dlc" aria-selected="false">DLC <span class="mirror-tabs__count" data-mirror-count="dlc">0</span></button>
          </div>
          ${this.mirrorPanel('game', 'No game mirrors recorded for this entry yet.')}
          ${this.mirrorPanel('updates', 'No update mirrors recorded for this entry yet.')}
          ${this.mirrorPanel('dlc', 'No DLC mirrors recorded for this entry yet.')}
        </div>
      </div>


      <div class="detail__info" style="opacity:1 !important; transform:none !important;">
        <h3>Game Information</h3>
        <dl class="info-grid">
          <dt>Entry Type</dt><dd><span class="badge badge--base">Base Game</span></dd>
          <dt>Title ID</dt><dd>${this.titleId(game)}</dd>
          ${game.region ? `<dt>Region</dt><dd>${this.text(game.region)}</dd>` : ''}
          ${game.developer ? `<dt>Developer</dt><dd>${this.text(game.developer)}</dd>` : ''}
          ${game.publisher ? `<dt>Publisher</dt><dd>${this.text(game.publisher)}</dd>` : ''}
          ${game.releaseDate ? `<dt>Release Date</dt><dd>${this.text(game.releaseDate)}</dd>` : ''}
          ${Array.isArray(game.genre) && game.genre.length ? `<dt>Genre</dt><dd>${this.text(game.genre.join(', '))}</dd>` : ''}
          ${game.firmware ? `<dt>Firmware</dt><dd><span class="badge">${this.text(game.firmware)}</span></dd>` : ''}
          <dt>Password</dt><dd><code>${this.text(game.password || 'N/A')}</code></dd>
          ${Array.isArray(game.languages) && game.languages.length ? `<dt>Languages</dt><dd>${this.text(game.languages.join(', '))}</dd>` : ''}
          ${game.size?.game ? `<dt>Game Size</dt><dd>${this.text(this.displaySize(game.size.game))}</dd>` : ''}
          ${game.size?.update ? `<dt>Update Size</dt><dd>${this.text(this.displaySize(game.size.update))}</dd>` : ''}
          ${game.size?.dlc ? `<dt>DLC Size</dt><dd>${this.text(this.displaySize(game.size.dlc))}</dd>` : ''}
        </dl>
      </div>

      <section class="detail__extras" data-extras-for="${this.attribute(game.id)}">
        <div class="extras-block" data-updates-block>
          <div class="extras-block__header">
            <h3>Game Updates</h3>
            <span class="extras-block__note">Separate from the base game. Version, firmware and region compatibility as published by the source page.</span>
          </div>
          <div class="extras-list" data-updates-list></div>
          <div class="extras-empty" data-updates-empty>No updates recorded for this entry yet.</div>
        </div>
        <div class="extras-block" data-dlc-block>
          <div class="extras-block__header">
            <h3>DLC</h3>
            <span class="extras-block__note">Downloadable content stored separately from the base game.</span>
          </div>
          <div class="extras-list" data-dlc-list></div>
          <div class="extras-empty" data-dlc-empty>No DLC recorded for this entry yet.</div>
        </div>
      </section>
    `;
    return detail.content;
  },

  /**
   * Render the related updates and DLC of a base game inside the detail view.
   * Data comes from data/extras.json through GameDatabase; each record keeps
   * its own stable ID and references its base game by gameId.
   */
  renderExtras(container, updates, dlc, sharedLinks) {
    if (!container) return;
    if (typeof CatalogURLs === "undefined") return;
    const renderList = (listEl, emptyEl, records, kind) => {
      if (!listEl) return;
      const items = Array.isArray(records) ? records : [];
      if (!items.length) {
        listEl.hidden = true;
        if (emptyEl) emptyEl.hidden = false;
        return;
      }
      if (emptyEl) emptyEl.hidden = true;
      listEl.hidden = false;
      listEl.innerHTML = items.map(record => {
        const links = Array.isArray(record.links) ? record.links : [];
        const linkRows = links.map(link => {
          const url = this.mirror(link?.url);
          if (!url) return '';
          const health = typeof LinkHealth !== 'undefined' && LinkHealth
            ? LinkHealth.statusFor(url, sharedLinks)
            : { status: 'Unchecked', lastChecked: null, reason: null, redirectedTo: null };
          const provider = this.text(link.provider || this.mirrorProvider(url) || 'Mirror');
          const statusClass = typeof LinkHealth !== 'undefined' && LinkHealth
            ? LinkHealth.statusClass(health.status) : 'link-status--unchecked';
          const dateText = typeof LinkHealth !== 'undefined' && LinkHealth
            ? LinkHealth.formatDate(health.lastChecked) : 'Never checked';
          const part = Number.isInteger(link.part) ? ` · Part ${link.part}` : '';
          return `
            <li class="download-mirror extras-link" data-link-url="${this.attribute(url)}">
              <div class="download-mirror__main">
                <span class="download-mirror__provider">${provider}${part}</span>
                <span class="download-mirror__status ${statusClass}" data-link-status>${this.text(health.status)}</span>
                <span class="download-mirror__date" data-link-date>${this.text(dateText)}</span>
              </div>
              <div class="download-mirror__actions">
                <a href="${this.attribute(url)}" class="btn btn--secondary btn--sm is-external" target="_blank" rel="noopener noreferrer">Open Mirror ${this.externalIcon()}</a>
                <button type="button" class="btn btn--ghost btn--sm report-btn" data-report-issue data-report-url="${this.attribute(url)}" data-report-game="${this.attribute(record.gameId)}" data-report-extra="${this.attribute(record.id)}" data-report-extra-kind="${kind}">Report issue</button>
              </div>
            </li>`;
        }).join('');
        const meta = [];
        if (record.version) meta.push(`<span class="extras-item__meta"><strong>Version</strong> ${this.text(record.version)}</span>`);
        if (record.kind) meta.push(`<span class="extras-item__meta"><strong>Build</strong> ${this.text(record.kind)}</span>`);
        if (record.firmware) meta.push(`<span class="extras-item__meta"><strong>Firmware</strong> ${this.text(record.firmware)}</span>`);
        if (record.size) meta.push(`<span class="extras-item__meta"><strong>Size</strong> ${this.text(this.displaySize(record.size))}</span>`);
        if (record.region) meta.push(`<span class="extras-item__meta"><strong>Region</strong> ${this.text(record.region)}</span>`);
        if (record.count != null) meta.push(`<span class="extras-item__meta"><strong>Packs</strong> ${this.text(record.count)}</span>`);
        const sourcePage = record.sourcePage && CatalogURLs.valid(record.sourcePage, record.source === 'pkgps4' ? 'pkgps4' : record.source === 'superpsx' ? 'superpsx' : 'dlpsgame')
          ? `<a class="extras-item__source is-external" href="${this.attribute(record.sourcePage)}" target="_blank" rel="noopener noreferrer">Source page ${this.externalIcon()}</a>
             <button type="button" class="btn btn--ghost btn--sm report-btn" data-report-issue data-report-url="${this.attribute(record.sourcePage)}" data-report-game="${this.attribute(record.gameId)}" data-report-extra="${this.attribute(record.id)}" data-report-extra-kind="${kind}" data-report-category="wrong-file-info">Report</button>` : '';
        return `
          <article class="extras-item extras-item--${kind}" data-extra-id="${this.attribute(record.id)}">
            <div class="extras-item__head">
              <h4 class="extras-item__title">${this.text(record.name || `Update ${record.version}`)}</h4>
              <span class="badge badge--${kind === 'dlc' ? 'dlc' : 'update'}">${kind === 'dlc' ? 'DLC' : 'Update'}</span>
              <code class="extras-item__id" title="Stable ID">${this.text(record.id)}</code>
            </div>
            <div class="extras-item__meta-row">${meta.join('')}${sourcePage}</div>
            <ul class="extras-links">${linkRows}</ul>
          </article>`;
      }).join('');
    };
    renderList(container.querySelector('[data-updates-list]'), container.querySelector('[data-updates-empty]'), updates, 'update');
    renderList(container.querySelector('[data-dlc-list]'), container.querySelector('[data-dlc-empty]'), dlc, 'dlc');
  },

  /**
   * Title ID for the detail grid.
   *
   * Entries whose sources never published a code still carry a sequential
   * placeholder in the catalog. Rendering one would hand the visitor a serial
   * that resolves to nothing when searched, so those read "Not published" and
   * the placeholder stays internal.
   */
  titleId(game) {
    const id = String(game?.id || '');
    if (/^CUSA\d{5}$/i.test(id)) return `<code>${this.text(id.toUpperCase())}</code>`;
    return '<span class="detail__no-id" title="No title ID published for this entry">Not published</span>';
  },

  /** Plain-text title ID for meta lines. Empty where no code is published. */
  titleIdText(game) {
    const id = String(game?.id || '');
    return /^CUSA\d{5}$/i.test(id) ? id.toUpperCase() : '';
  },

  /**
   * Edition switcher for a title ID shared by more than one entry.
   *
   * Two editions can carry the same title ID, so the ID alone does not pick
   * an entry. Each edition is a link carrying its own legacy ID, which stays
   * distinct and is already the key saved lists use. Returns null when the
   * game is the only entry under its ID, so no empty control is rendered.
   */
  buildEditionSwitcher(game, editions) {
    if (!Array.isArray(editions) || editions.length < 2) return null;

    const label = document.createElement('label');
    label.className = 'edition-bar__label';
    label.setAttribute('for', 'editionSelect');
    label.textContent = `${editions.length} editions share this title ID`;

    const select = document.createElement('select');
    select.className = 'edition-bar__select';
    select.id = 'editionSelect';

    editions.forEach((edition, index) => {
      const option = document.createElement('option');
      option.value = edition.legacyId || '';
      option.textContent = edition.title || edition.id;
      const current = (edition.legacyId || '') === (game.legacyId || '');
      if (current || (index === 0 && !game.legacyId)) option.selected = true;
      select.appendChild(option);
    });

    select.addEventListener('change', () => {
      const params = new URLSearchParams(window.location.search);
      params.set('id', game.id);
      if (select.value) params.set('edition', select.value);
      else params.delete('edition');
      window.location.href = `game-detail.html?${params.toString()}`;
    });

    const wrap = document.createElement('div');
    wrap.className = 'edition-bar__control';
    wrap.append(label, select);
    return wrap;
  },

  /**
   * One mirror panel: summary line, list, and empty message.
   * The Game panel is the visible default; the others start hidden.
   */
  mirrorPanel(kind, emptyText) {
    return `
      <div class="download-mirrors__panel" data-mirror-panel="${this.attribute(kind)}"${kind === 'game' ? '' : ' hidden'}>
        <div class="download-mirrors__summary" data-link-summary></div>
        <ul class="download-mirrors__list" data-link-list></ul>
        <div class="download-mirrors__empty">${this.text(emptyText)}</div>
      </div>`;
  },

  /**
   * Split a game's mirrors into the three groups the tabs show.
   * Base-game mirrors come from package-links.json. Update and DLC mirrors are
   * collected from the extras records and tagged with the record they belong
   * to, so a row says which patch or pack it is a mirror of.
   */
  mirrorLinkSets(links, extras) {
    const collect = (records) => {
      const out = [];
      for (const rec of Array.isArray(records) ? records : []) {
        const label = rec.name
          || (rec.version ? `Update ${rec.version}` : '')
          || rec.id
          || 'Package';
        for (const link of Array.isArray(rec.links) ? rec.links : []) {
          out.push({ ...link, groupLabel: label });
        }
      }
      return out;
    };
    return {
      game: Array.isArray(links) ? links : [],
      updates: collect(extras?.updates),
      dlc: collect(extras?.dlc)
    };
  },

  /**
   * Render one mirror group into its panel.
   * Links are validated through CatalogURLs (host allowlist) before rendering.
   * Status comes from LinkHealth, which merges data/links-status.json with
   * localStorage overrides (manual recheck / broken report).
   */
  renderMirrorGroup(panel, gameId, links, sharedLinks) {
    if (!panel) return 0;
    const list = panel.querySelector('[data-link-list]');
    const summary = panel.querySelector('[data-link-summary]');
    const empty = panel.querySelector('.download-mirrors__empty');
    if (!list) return 0;

    const valid = [];
    for (const link of Array.isArray(links) ? links : []) {
      const url = this.mirror(link?.url);
      if (!url) continue;
      valid.push({ ...link, url });
    }

    if (!valid.length) {
      list.hidden = true;
      if (summary) summary.hidden = true;
      if (empty) empty.hidden = false;
      return 0;
    }
    if (empty) empty.hidden = true;
    list.hidden = false;

    const resolved = [];
    const rows = [];
    for (const link of valid) {
      const health = typeof LinkHealth !== 'undefined' && LinkHealth
        ? LinkHealth.statusFor(link.url, sharedLinks)
        : { status: 'Unchecked', lastChecked: null, reason: null, redirectedTo: null };
      resolved.push(health);
      rows.push(this.mirrorRow(link, gameId, health));
    }
    list.innerHTML = rows.join('');

    if (summary) {
      const counts = typeof LinkHealth !== 'undefined' && LinkHealth
        ? LinkHealth.summarize(resolved) : null;
      if (counts) {
        summary.hidden = false;
        summary.textContent = `${valid.length} link${valid.length === 1 ? '' : 's'} · ` +
          `${counts.Working} working · ${counts.Broken} broken · ` +
          `${counts.Redirected} redirected · ${counts.Unchecked} unchecked`;
      } else {
        summary.hidden = true;
      }
    }

    this.wireMirrorActions(list, sharedLinks);
    return valid.length;
  },

  /** One mirror row. */
  mirrorRow(link, gameId, health) {
    const provider = this.text(link.provider || this.mirrorProvider(link.url) || 'Mirror');
    const kind = link.kind && link.kind !== 'Game' ? ` · ${this.text(link.kind)}` : '';
    const part = Number.isInteger(link.part) ? ` · Part ${link.part}` : '';
    const group = link.groupLabel
      ? `<span class="download-mirror__group">${this.text(link.groupLabel)}</span>` : '';
    const statusClass = typeof LinkHealth !== 'undefined' && LinkHealth
      ? LinkHealth.statusClass(health.status) : 'link-status--unchecked';
    const dateText = typeof LinkHealth !== 'undefined' && LinkHealth
      ? LinkHealth.formatDate(health.lastChecked) : 'Never checked';
    const redirect = health.redirectedTo &&
      ((CatalogURLs.validRedirectTarget && CatalogURLs.validRedirectTarget(health.redirectedTo)) ||
       this.mirror(health.redirectedTo))
      ? ` <span class="download-mirror__redirect">→ ${this.text(new URL(health.redirectedTo).hostname)}</span>` : '';
    const reason = health.reason ? `<span class="download-mirror__reason">${this.text(health.reason)}</span>` : '';
    return `
      <li class="download-mirror" data-link-url="${this.attribute(link.url)}">
        <div class="download-mirror__main">
          <span class="download-mirror__provider">${provider}${kind}${part}</span>
          ${group}
          <span class="download-mirror__status ${statusClass}" data-link-status>${this.text(health.status)}</span>${redirect}
          <span class="download-mirror__date" data-link-date>${this.text(dateText)}</span>
          ${reason}
        </div>
        <div class="download-mirror__actions">
          <a href="${this.attribute(link.url)}" class="btn btn--secondary btn--sm is-external" target="_blank" rel="noopener noreferrer">Open Mirror ${this.externalIcon()}</a>
          <button type="button" class="btn btn--ghost btn--sm" data-recheck>Recheck</button>
          <button type="button" class="btn btn--ghost btn--sm btn--danger-ghost" data-report>Report broken</button>
          <button type="button" class="btn btn--ghost btn--sm report-btn" data-report-issue data-report-url="${this.attribute(link.url)}" data-report-game="${this.attribute(gameId)}">Report issue</button>
        </div>
      </li>`;
  },

  /** Recheck and report handlers, shared by every panel. */
  wireMirrorActions(list, sharedLinks) {
    list.querySelectorAll('[data-recheck]').forEach(btn => {
      btn.addEventListener('click', () => {
        const row = btn.closest('.download-mirror');
        const url = row?.dataset.linkUrl;
        if (!url || typeof LinkHealth === 'undefined') return;
        const record = LinkHealth.requestRecheck(url, sharedLinks);
        this.updateMirrorRow(row, url, sharedLinks);
        if (typeof this.showToast === 'function') this.showToast(
          record.confirmed
            ? 'Recheck recorded. Last verified result is shown.'
            : 'Recheck requested. The automated checker will verify this link on its next run.'
        );
      });
    });

    list.querySelectorAll('[data-report]').forEach(btn => {
      btn.addEventListener('click', () => {
        const row = btn.closest('.download-mirror');
        const url = row?.dataset.linkUrl;
        if (!url || typeof LinkHealth === 'undefined') return;
        LinkHealth.reportBroken(url, sharedLinks);
        this.updateMirrorRow(row, url, sharedLinks);
        if (typeof this.showToast === 'function') this.showToast('Broken link reported. It will be verified automatically.');
      });
    });
  },

  /** Show one mirror group and mark its tab active. */
  selectMirrorPanel(container, kind) {
    const all = (selector) => (typeof container?.querySelectorAll === 'function'
      ? container.querySelectorAll(selector)
      : []);
    for (const btn of all('[data-mirror-tab]')) {
      const on = btn.dataset.mirrorTab === kind;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (const panel of all('[data-mirror-panel]')) {
      panel.hidden = panel.dataset.mirrorPanel !== kind;
    }
  },

  /** Attach the tab click handlers. */
  wireMirrorTabs(tabs, container) {
    if (typeof tabs?.querySelectorAll !== 'function') return;
    for (const btn of tabs.querySelectorAll('[data-mirror-tab]')) {
      btn.addEventListener('click', () => this.selectMirrorPanel(container, btn.dataset.mirrorTab));
    }
  },

  /**
   * Render the mirror tabs and their panels.
   * Base-game mirrors, update mirrors and DLC mirrors are kept apart so a
   * game's download links are never mixed in with its patch links.
   */
  renderMirrorLinks(container, gameId, links, sharedLinks, extras) {
    if (!container) return;
    const sets = this.mirrorLinkSets(links, extras);
    const counts = {};

    for (const kind of ['game', 'updates', 'dlc']) {
      const panel = container.querySelector(`[data-mirror-panel="${kind}"]`);
      counts[kind] = this.renderMirrorGroup(panel, gameId, sets[kind], sharedLinks);
      const badge = container.querySelector(`[data-mirror-count="${kind}"]`);
      if (badge) badge.textContent = String(counts[kind]);
    }

    const tabs = container.querySelector('[data-mirror-tabs]');
    const groupsWithData = Object.values(counts).filter(n => n > 0).length;
    if (tabs) {
      // One populated group reads straight through without a tab bar; the bar
      // only appears once there is something to switch between.
      tabs.hidden = !(groupsWithData > 1);
    }

    // Default to the game group, falling back to the first group that has
    // links so an entry carrying only update mirrors is still readable.
    const defaultKind = counts.game > 0 ? 'game'
      : counts.updates > 0 ? 'updates'
      : counts.dlc > 0 ? 'dlc' : 'game';
    this.selectMirrorPanel(container, defaultKind);

    if (tabs && !tabs.hidden) this.wireMirrorTabs(tabs, container);
  },
  /** Refresh the visible status cell of one mirror row from LinkHealth. */
  updateMirrorRow(row, url, sharedLinks) {
    if (!row || typeof LinkHealth === 'undefined') return;
    const health = LinkHealth.statusFor(url, sharedLinks);
    const statusEl = row.querySelector('[data-link-status]');
    const dateEl = row.querySelector('[data-link-date]');
    const reasonEl = row.querySelector('.download-mirror__reason');
    if (statusEl) {
      statusEl.textContent = health.status;
      statusEl.className = `download-mirror__status ${LinkHealth.statusClass(health.status)}`;
    }
    if (dateEl) dateEl.textContent = LinkHealth.formatDate(health.lastChecked);
    if (reasonEl) {
      if (health.reason) reasonEl.textContent = health.reason;
      else reasonEl.remove();
    }
  },

  /**
   * Close any open game modal
   */
  closeModal() {
    const modal = document.getElementById('gameModal');
    if (modal) modal.classList.remove('modal--active');
  },

  /**
   * Sync wishlist badges across header & sidebar
   */
  syncWishlistBadges() {
    const wishlist = LS.parse('ps4_wishlist', []);
    const count = wishlist.length;

    const headerBadge = document.getElementById('headerWishlistBadge');
    if (headerBadge) {
      headerBadge.textContent = count;
      headerBadge.style.display = count > 0 ? 'inline-block' : 'none';
    }

    const sidebarBadge = document.getElementById('sidebarWishlistBadge');
    if (sidebarBadge) {
      sidebarBadge.textContent = count;
      sidebarBadge.style.display = count > 0 ? 'inline-block' : 'none';
    }
  },

  /**
   * Collection status helper
   */
  getCollectionStatus(gameId) {
    const map = LS.parse('ps4_collection', {});
    return map[gameId] || 'none';
  },

  setCollectionStatus(gameId, status) {
    const map = LS.parse('ps4_collection', {});
    if (status === 'none') {
      delete map[gameId];
    } else {
      map[gameId] = status;
    }
    LS.set('ps4_collection', JSON.stringify(map));
  },

  getCollectionIcon(status) {
    const icons = {
      owned: '<svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>',
      playing: '<svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
      backlog: '<svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-7 14H7v-2h5v2zm0-4H7v-2h5v2zm0-4H7V7h5v2z"/></svg>',
      none: '<svg width="14" height="14" stroke="currentColor" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-width="1.5"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 9l-6 6"/></svg>'
    };
    return icons[status] || icons.none;
  },

  getCollectionLabel(status) {
    const labels = { owned: 'Owned', playing: 'Playing', backlog: 'Backlog', none: 'Set status' };
    return labels[status] || labels.none;
  },

  getCollectionIcon(status) {
    const icons = {
      owned: '<svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>',
      playing: '<svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
      backlog: '<svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-7 14H7v-2h5v2zm0-4H7v-2h5v2zm0-4H7V7h5v2z"/></svg>',
      none: '<svg width="14" height="14" stroke="currentColor" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-width="1.5"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 9l-6 6"/></svg>'
    };
    return icons[status] || icons.none;
  },

  /**
   * Display a floating toast notification
   */
  showToast(message) {
    let container = document.querySelector('.toast-container');
    if (!container) {
      container = document.createElement('div');
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><path d="M6 12h4M8 10v4M15 13h.01M18 11h.01M17.5 6H6.5A4.5 4.5 0 002 10.5v3A4.5 4.5 0 006.5 18h11a4.5 4.5 0 004.5-4.5v-3A4.5 4.5 0 0017.5 6z"/></svg><span></span>';
    toast.querySelector('span').textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('toast-out');
      setTimeout(() => toast.remove(), 250);
    }, 2800);
  },

  /**
   * Sync username & avatar in sidebar and header
   */
  syncProfileUI() {
    const username = LS.get('ps4_username', '');
    const avatar = LS.get('ps4_avatar', '');

    // Sidebar username
    const sidebarUserEl = document.getElementById('sidebarUsername');
    if (sidebarUserEl) sidebarUserEl.textContent = username;

    // Header username
    const headerUserEl = document.getElementById('headerUsername');
    if (headerUserEl) headerUserEl.textContent = username;

    // Sidebar avatar
    const sidebarAvatarImg = document.getElementById('userAvatarImg');
    const sidebarAvatarInitial = document.getElementById('userAvatarInitial');

    if (sidebarAvatarImg && sidebarAvatarInitial) {
      if (safeAvatarPath(avatar)) {
        sidebarAvatarImg.src = avatar;
        sidebarAvatarImg.style.display = 'block';
        sidebarAvatarInitial.style.display = 'none';
      } else {
        sidebarAvatarImg.style.display = 'none';
        sidebarAvatarInitial.textContent = username.charAt(0).toUpperCase();
        sidebarAvatarInitial.style.display = 'block';
      }
    }

    // Header avatar preview
    const headerAvatarPreview = document.getElementById('headerAvatarPreview');
    if (headerAvatarPreview) {
      if (safeAvatarPath(avatar)) {
        const img = document.createElement('img');
        img.src = avatar;
        img.alt = username;
        img.setAttribute('data-fallback-initial', '');
        headerAvatarPreview.replaceChildren(img);
      } else {
        headerAvatarPreview.textContent = username.charAt(0).toUpperCase();
      }
    }
  },

  /**
   * Load avatars index (data/avatars.json)
   */
  async loadAvatarsData() {
    if (this.avatarsData) return this.avatarsData;
    try {
      const basePath = window.location.pathname.replace(/\/[^/]*$/, '');
      let res;
      try {
        res = await fetch(`${basePath}/data/avatars.json`);
      } catch (e) {
        res = null;
      }
      if (!res || !res.ok) {
        res = await fetch('data/avatars.json');
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.avatarsData = await res.json();
      return this.avatarsData;
    } catch (e) {
      console.warn('Could not load avatars.json:', e);
      return {};
    }
  },

  /**
   * Open Settings Modal
   * Controls: Lower Resource Mode (on/off), Games Per Page (12, 24, 48), Backup & Restore
   */
  /**
   * Save serialized export content. Every catalog export ends up here so a
   * blocked download is reported instead of silently doing nothing.
   */
  saveExport(filename, content, mime, message) {
    if (typeof CatalogExport === 'undefined' || !CatalogExport.download(filename, content, mime)) {
      this.showToast('Export failed: this browser blocked the download.');
      return false;
    }
    this.showToast(message || `Exported ${filename}`);
    return true;
  },

  /** Context for the serializers, built from whatever the catalog has loaded. */
  exportContext(games) {
    if (typeof CatalogExport === 'undefined') return null;
    const db = window.db;
    return CatalogExport.makeContext({
      games: Array.isArray(games) ? games : [],
      extras: db?.extras || null,
      addedDates: db?.addedDates || null,
      linkStatus: db?.linkStatus || null,
      packageLinks: db?.packageLinks || null
    });
  },

  /**
   * Catalog-level export. `kind` selects the document: 'database' (full JSON),
   * 'gamesCsv', 'updatesCsv', 'dlcCsv', or 'extrasJson'. Mirror links are left
   * out of the bulk documents — they are the largest part of the catalog.
   */
  exportCatalog(kind) {
    if (typeof CatalogExport === 'undefined') {
      this.showToast('Export unavailable: the exporter did not load.');
      return false;
    }
    const db = window.db;
    if (!db || !Array.isArray(db.games)) {
      this.showToast('Export unavailable: the catalog is still loading.');
      return false;
    }
    const extras = db.extras || null;
    const ctx = this.exportContext(db.games);
    const stamp = CatalogExport.stamp();
    const updates = Object.values(extras?.updates || {});
    const dlc = Object.values(extras?.dlc || {});

    if (kind === 'gamesCsv') {
      return this.saveExport(
        `pkg-atlas-games-${stamp}.csv`,
        CatalogExport.gamesToCsv(db.games, ctx, { bom: true }),
        'text/csv;charset=utf-8',
        `Exported ${db.games.length} games as CSV.`
      );
    }
    if (kind === 'updatesCsv') {
      return this.saveExport(
        `pkg-atlas-updates-${stamp}.csv`,
        CatalogExport.updatesToCsv(updates, ctx, { bom: true }),
        'text/csv;charset=utf-8',
        `Exported ${updates.length} updates as CSV.`
      );
    }
    if (kind === 'dlcCsv') {
      return this.saveExport(
        `pkg-atlas-dlc-${stamp}.csv`,
        CatalogExport.dlcToCsv(dlc, ctx, { bom: true }),
        'text/csv;charset=utf-8',
        `Exported ${dlc.length} DLC packs as CSV.`
      );
    }
    if (kind === 'extrasJson') {
      return this.saveExport(
        `pkg-atlas-extras-${stamp}.json`,
        JSON.stringify(CatalogExport.extrasToJson(updates, dlc, ctx), null, 2),
        'application/json',
        `Exported ${updates.length} updates and ${dlc.length} DLC packs.`
      );
    }
    return this.saveExport(
      `pkg-atlas-database-${stamp}.json`,
      JSON.stringify(CatalogExport.databaseToJson({
        games: db.games, extras,
        addedDates: db.addedDates || null,
        linkStatus: db.linkStatus || null,
        packageLinks: db.packageLinks || null
      }), null, 2),
      'application/json',
      `Exported the full database (${db.games.length} games).`
    );
  },

  /** Export an arbitrary game set — the current search or filter results. */
  exportResults(games, format = 'csv', label = 'filtered results') {
    if (typeof CatalogExport === 'undefined') {
      this.showToast('Export unavailable: the exporter did not load.');
      return false;
    }
    const list = Array.isArray(games) ? games : [];
    if (!list.length) {
      this.showToast('Nothing to export: no games match right now.');
      return false;
    }
    const ctx = this.exportContext(list);
    const stamp = CatalogExport.stamp();
    if (format === 'json') {
      const doc = CatalogExport.gamesToJson(list, ctx, { label, includeMirrorLinks: false });
      return this.saveExport(
        `pkg-atlas-results-${stamp}.json`,
        JSON.stringify(doc, null, 2),
        'application/json',
        `Exported ${list.length} games as JSON.`
      );
    }
    return this.saveExport(
      `pkg-atlas-results-${stamp}.csv`,
      CatalogExport.gamesToCsv(list, ctx, { bom: true }),
      'text/csv;charset=utf-8',
      `Exported ${list.length} games as CSV.`
    );
  },

  /** Export one game's complete metadata, mirror links included. */
  exportGameMetadata(game) {
    if (typeof CatalogExport === 'undefined' || !game) {
      this.showToast('Export unavailable for this game.');
      return false;
    }
    // The game is passed as its own set so its extras records resolve a title.
    const ctx = this.exportContext([game]);
    const doc = CatalogExport.gameToDocument(game, ctx, { includeMirrorLinks: true });
    const safeId = String(game.id).replace(/[^A-Za-z0-9._-]+/g, '_');
    return this.saveExport(
      `pkg-atlas-${safeId}-${CatalogExport.stamp()}.json`,
      JSON.stringify(doc, null, 2),
      'application/json',
      `Exported metadata for ${game.title}.`
    );
  },

  openSettingsModal() {
    let modal = document.getElementById('settingsModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal';
      modal.id = 'settingsModal';
      modal.innerHTML = `
        <div class="modal__content" style="max-width: 620px;">
          <div class="modal__header">
            <div>
              <h2 class="modal__title" style="display:flex; align-items:center; gap:8px;">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 008 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H2a2 2 0 110-4h.09A1.65 1.65 0 004.6 8a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V2a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H22a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>
                Website Settings
              </h2>
              <p style="font-size:0.85rem; color:var(--color-text-secondary); margin-top:2px;">
                Customize performance, display, and backup options
              </p>
            </div>
            <button class="modal__close" id="closeSettingsModal" aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
          </div>
          <div class="modal__body">
            <div class="settings-list">
              <!-- Setting 1: Low-res / Lower resource mode -->
              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-title" style="display:inline-flex;align-items:center;gap:7px;"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><path d="M13 2L3 14h8l-1 8 10-12h-8z"/></svg> Low Resource Mode</span>
                  <span class="setting-desc">Disables heavy blur effects and animations for maximum speed on lower-end devices</span>
                </div>
                <label class="switch">
                  <input type="checkbox" id="settingLowResToggle" />
                  <span class="slider"></span>
                </label>
              </div>

              <!-- Setting 2: Number of games on page (12, 24, 48) -->
              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-title" style="display:inline-flex;align-items:center;gap:7px;"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><path d="M6 12h4M8 10v4M15 13h.01M18 11h.01M17.5 6H6.5A4.5 4.5 0 002 10.5v3A4.5 4.5 0 006.5 18h11a4.5 4.5 0 004.5-4.5v-3A4.5 4.5 0 0017.5 6z"/></svg> Games Per Page</span>
                  <span class="setting-desc">Choose how many game cards to display before paginating</span>
                </div>
                <div class="page-size-toggle-group">
                  <button type="button" class="btn btn--secondary page-size-pill" data-size="12">12</button>
                  <button type="button" class="btn btn--secondary page-size-pill" data-size="24">24</button>
                  <button type="button" class="btn btn--secondary page-size-pill" data-size="48">48</button>
                </div>
              </div>

              <!-- Setting 3: Profile & Avatars shortcut -->
              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-title" style="display:inline-flex;align-items:center;gap:7px;"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8z"/></svg>PlayStation Profile &amp; Avatar</span>
                  <span class="setting-desc">Change your username or select an avatar from 450+ PS3/PS4 game collections</span>
                </div>
                <button class="btn btn--secondary" id="settingsOpenProfileBtn">
                  Edit Profile
                </button>
              </div>

              <!-- Setting 4: Backup & Restore Data -->
              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-title" style="display:inline-flex;align-items:center;gap:7px;"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>Backup &amp; Restore Library</span>
                  <span class="setting-desc">Export or import your saved collection, wishlist, profile, and settings as JSON</span>
                </div>
                <div style="display:inline-flex; gap:8px;">
                  <button class="btn btn--secondary" id="exportDataBtn" type="button">Export</button>
                  <label class="btn btn--secondary" style="margin:0; cursor:pointer;">
                    Import
                    <input type="file" id="importDataInput" accept=".json" style="display:none;" />
                  </label>
                </div>
              </div>

              <!-- Setting 5: Account and sync -->
              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-title" style="display:inline-flex;align-items:center;gap:7px;"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2.1a10 10 0 010 19.8M2 12h14M16 8l4 4-4 4"/></svg>Account &amp; Sync</span>
                  <span class="setting-desc">Sign in with Google or email to keep your wishlist, library, and settings in sync</span>
                </div>
                <button class="btn btn--secondary" id="settingsOpenAccountBtn" type="button">
                  Manage Account
                </button>
              </div>

              <!-- Setting 6: Database export -->
              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-title" style="display:inline-flex;align-items:center;gap:7px;"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0018 0V5M3 12a9 3 0 0018 0"/></svg>Export Database</span>
                  <span class="setting-desc">Download the whole catalog as JSON, or individual tables as CSV</span>
                </div>
                <div style="display:inline-flex; flex-wrap:wrap; gap:8px;">
                  <button class="btn btn--secondary" id="exportDatabaseBtn" type="button" title="Full database as JSON">Database</button>
                  <button class="btn btn--secondary" id="exportGamesCsvBtn" type="button" title="All games as CSV">Games CSV</button>
                  <button class="btn btn--secondary" id="exportUpdatesCsvBtn" type="button" title="All updates as CSV">Updates CSV</button>
                  <button class="btn btn--secondary" id="exportDlcCsvBtn" type="button" title="All DLC packs as CSV">DLC CSV</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      modal.querySelector('#closeSettingsModal').addEventListener('click', () => {
        modal.classList.remove('modal--active');
      });

      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('modal--active');
      });

      modal.querySelector('#settingsOpenProfileBtn').addEventListener('click', () => {
        modal.classList.remove('modal--active');
        UI.openProfileModal();
      });

      modal.querySelector('#settingsOpenAccountBtn').addEventListener('click', () => {
        modal.classList.remove('modal--active');
        UI.openAccountModal();
      });
    }

    modal.classList.add('modal--active');

    // Populate current settings
    const lowResToggle = modal.querySelector('#settingLowResToggle');
    const pageSizePills = modal.querySelectorAll('.page-size-pill');

    const lowRes = LS.get('ps4_lowRes') === 'true';
    lowResToggle.checked = lowRes;

    const currentPageSize = LS.get('ps4_pageSize', '24');
    pageSizePills.forEach(pill => {
      if (pill.dataset.size === currentPageSize) {
        pill.classList.add('btn--primary');
        pill.classList.remove('btn--secondary');
      } else {
        pill.classList.remove('btn--primary');
        pill.classList.add('btn--secondary');
      }

      pill.onclick = () => {
        pageSizePills.forEach(p => {
          p.classList.remove('btn--primary');
          p.classList.add('btn--secondary');
        });
        pill.classList.add('btn--primary');
        pill.classList.remove('btn--secondary');

        const newSize = pill.dataset.size;
        LS.set('ps4_pageSize', newSize);
        UI.applySettings();

        // Trigger page size update on active page
        const select = document.getElementById('pageSize');
        if (select) {
          select.value = newSize;
          select.dispatchEvent(new Event('change'));
        }
        UI.showToast(`Displaying ${newSize} games per page.`);
      };
    });

    lowResToggle.onchange = () => {
      const isLow = lowResToggle.checked;
      LS.set('ps4_lowRes', isLow ? 'true' : 'false');
      UI.applySettings();
      UI.showToast(isLow ? 'Low Resource Mode enabled (Blur & effects off).' : 'High visual quality restored.');
    };

    const exportBtn = modal.querySelector('#exportDataBtn');
    if (exportBtn) {
      exportBtn.onclick = () => {
        const payload = {
          version: '1.0',
          exportedAt: new Date().toISOString(),
          collection: LS.parse('ps4_collection', {}),
          wishlist: LS.parse('ps4_wishlist', []),
          username: LS.get('ps4_username', ''),
          avatar: LS.get('ps4_avatar', ''),
          avatar_name: LS.get('ps4_avatar_name', ''),
          theme: LS.get('ps4_theme', 'dark'),
          pageSize: LS.get('ps4_pageSize', '24'),
          lowRes: LS.get('ps4_lowRes', 'false')
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `ps4_content_backup_${new Date().toISOString().slice(0, 10)}.json`;
        // Append before the click: Firefox ignores clicks on detached anchors.
        // Revoke on the next tick so the download has started first.
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        UI.showToast('Library data exported successfully.');
      };
    }

    const importInput = modal.querySelector('#importDataInput');
    if (importInput) {
      importInput.onchange = (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        if (!validBackupFileSize(file.size)) {
          UI.showToast('Failed to import: Backup exceeds 1 MB.');
          return;
        }
        reader.onload = (evt) => {
          try {
            const data = JSON.parse(evt.target.result);
            if (!validateBackup(data)) throw new Error('Invalid backup');
            LS.set('ps4_collection', JSON.stringify(data.collection));
            LS.set('ps4_wishlist', JSON.stringify(data.wishlist));
            LS.set('ps4_username', data.username);
            LS.set('ps4_avatar', data.avatar);
            LS.set('ps4_avatar_name', data.avatar_name);
            LS.set('ps4_theme', data.theme);
            LS.set('ps4_pageSize', data.pageSize);
            LS.set('ps4_lowRes', data.lowRes);

            UI.applySettings();
            UI.syncProfileUI();
            UI.syncWishlistBadges();
            UI.showToast('Data imported successfully! Reloading...');
            setTimeout(() => window.location.reload(), 800);
          } catch (err) {
            UI.showToast('Failed to import: Invalid backup file.');
          }
        };
        reader.onerror = () => UI.showToast('Failed to import: Could not read backup.');
        reader.readAsText(file);
      };
    }

    // Database export row. Each button maps to one CatalogExport document.
    const databaseExports = {
      '#exportDatabaseBtn': 'database',
      '#exportGamesCsvBtn': 'gamesCsv',
      '#exportUpdatesCsvBtn': 'updatesCsv',
      '#exportDlcCsvBtn': 'dlcCsv'
    };
    for (const [selector, kind] of Object.entries(databaseExports)) {
      const btn = modal.querySelector(selector);
      if (btn) btn.onclick = () => UI.exportCatalog(kind);
    }
    const extrasExportBtn = modal.querySelector('#exportExtrasJsonBtn');
    if (extrasExportBtn) extrasExportBtn.onclick = () => UI.exportCatalog('extrasJson');
  },

  /**
   * Show the first-visit notice: no cookies, where your settings live, who publishes the files.
   * Shown once per browser (ps4_notice); onNext runs when it is dismissed.
   */
  showFirstVisitNotice(onNext) {
    let modal = document.getElementById('noticeModal');
    let done = false;

    const dismiss = () => {
      if (done) return;
      done = true;
      modal.classList.remove('modal--active');
      LS.set('ps4_notice', 'v1');
      if (typeof onNext === 'function') onNext();
    };

    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal';
      modal.id = 'noticeModal';
      modal.innerHTML = `
        <div class="modal__content notice-modal">
          <div class="modal__header">
            <h2 class="modal__title">Cookies and credits</h2>
            <button class="modal__close" id="closeNoticeModal" aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
          </div>
          <div class="modal__body">
            <p class="notice-modal__lead">PKG Atlas sets no cookies and runs no analytics or tracking.</p>
            <p>Your username, avatar, theme, lists, and recently viewed games are stored in this browser's local storage on this device. None of it is uploaded, and clearing your browser data removes all of it. Cover images load from IGDB and the font from Google Fonts, so those two services see your IP address; nothing else leaves your browser.</p>

            <h3 class="notice-modal__heading">Credits</h3>
            <p><a href="https://www.igdb.com/" target="_blank" rel="noopener">IGDB</a> provides the cover art and game metadata.</p>
            <p><a href="https://dlpsgame.com/" target="_blank" rel="noopener">DLPSGAME</a>, <a href="https://www.pkgps4.click/" target="_blank" rel="noopener">PKGPS4</a> and <a href="https://www.superpsx.com/" target="_blank" rel="noopener">SuperPSX</a> publish the pages this site links to. Those files are theirs, not ours.</p>
            <p class="notice-modal__fine">Game titles and artwork belong to their respective owners. PKG Atlas is not connected to Sony.</p>

            <button class="btn btn--primary notice-modal__ok" id="noticeOkBtn">Got it</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      modal.querySelector('#noticeOkBtn').addEventListener('click', dismiss);
      modal.querySelector('#closeNoticeModal').addEventListener('click', dismiss);
      modal.addEventListener('click', (e) => {
        if (e.target === modal) dismiss();
      });
    }

    modal.classList.add('modal--active');
    modal.querySelector('#noticeOkBtn').focus();
    // Escape key handler in app.js closes it through this
    UI.dismissFirstVisitNotice = dismiss;
  },

  /**
   * Show Profile & Avatar Setup Modal
   */
  // Sync targets are keyed by the localStorage keys that hold each list, so a
  // later Firebase backend can read them without a mapping layer.
  SYNC_TARGETS: [
    { key: 'wishlist', label: 'Wishlist', storageKey: 'ps4_wishlist' },
    { key: 'collection', label: 'Library, playing, owned, backlog', storageKey: 'ps4_collection' },
    { key: 'profile', label: 'Profile and avatar', storageKey: 'ps4_username' },
    { key: 'settings', label: 'Site settings', storageKey: 'ps4_lowRes' }
  ],

  /**
   * Always returns a `targets` map, so callers can read
   * `prefs.targets[key]` without a guard on a first run where nothing has been
   * stored yet. A target absent from the map means "on", which is why readers
   * compare against `=== false` rather than checking truthiness.
   */
  getSyncPrefs() {
    try {
      const raw = LS.get('ps4_syncPrefs');
      const parsed = raw ? JSON.parse(raw) : null;
      const prefs = parsed && typeof parsed === 'object' ? parsed : {};
      return {
        ...prefs,
        targets: prefs.targets && typeof prefs.targets === 'object' ? prefs.targets : {}
      };
    } catch {
      return { targets: {} };
    }
  },

  setSyncPrefs(prefs) {
    LS.set('ps4_syncPrefs', JSON.stringify(prefs));
  },

  /**
   * Account and sync modal. Email/password sign-in runs through the Firebase
   * REST endpoints in auth.js. When the deployed config is missing, the panel
   * says so instead of pretending sign-in works.
   */
  openAccountModal() {
    let modal = document.getElementById('accountModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal';
      modal.id = 'accountModal';
      const targetRows = UI.SYNC_TARGETS.map(t => `
        <label class="sync-row">
          <span class="sync-row__label">${this.text(t.label)}</span>
          <span class="switch switch--sm">
            <input type="checkbox" class="sync-toggle" data-sync-target="${this.attribute(t.key)}" />
            <span class="slider"></span>
          </span>
        </label>`).join('');

      modal.innerHTML = `
        <div class="modal__content" style="max-width: 520px;">
          <div class="modal__header">
            <div>
              <h2 class="modal__title" style="display:flex; align-items:center; gap:8px;">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2.1a10 10 0 010 19.8M2 12h14M16 8l4 4-4 4"/></svg>
                Account &amp; Sync
              </h2>
              <p style="font-size:0.85rem; color:var(--color-text-secondary); margin-top:2px;">
                Keep your lists on more than one device
              </p>
            </div>
            <button class="modal__close" id="closeAccountModal" aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
          </div>
          <div class="modal__body">
            <div class="account-status" id="accountStatus" role="status"></div>

            <!-- Signed out: credential form -->
            <form class="account-form" id="accountForm" hidden novalidate>
              <div class="account-google" id="accountGoogle" hidden></div>
              <div class="account-divider" id="accountDivider" hidden><span>or</span></div>
              <label class="account-field">
                <span class="account-field__label">Email address</span>
                <input type="email" class="form-input" id="accountEmail" placeholder="you@example.com" autocomplete="email" />
              </label>
              <label class="account-field">
                <span class="account-field__label">Password</span>
                <input type="password" class="form-input" id="accountPassword" placeholder="At least 6 characters" autocomplete="current-password" />
              </label>
              <div class="account-actions">
                <button type="button" class="btn btn--primary" id="accountSignInBtn">Sign in</button>
                <button type="button" class="btn btn--secondary" id="accountSignUpBtn">Create account</button>
              </div>
              <p class="account-error" id="accountError" role="alert" hidden></p>
            </form>

            <!-- Signed in: sync controls -->
            <div id="accountSyncPanel" hidden>
              <div class="account-sync">
                <p class="account-sync__heading">Keep these in sync</p>
                ${targetRows}
              </div>
              <div class="account-actions">
                <button type="button" class="btn btn--primary" id="accountSyncNowBtn">Sync now</button>
                <button type="button" class="btn btn--ghost" id="accountSignOutBtn">Sign out</button>
              </div>
            </div>

            <p class="account-note" id="accountNote"></p>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      modal.querySelector('#closeAccountModal').addEventListener('click', () => {
        modal.classList.remove('modal--active');
      });
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('modal--active');
      });

      const errorEl = modal.querySelector('#accountError');

      function showError(message) {
        errorEl.textContent = message;
        errorEl.hidden = !message;
      }

      // One path for both buttons: the only difference is which endpoint gets
      // called, and both need the same validation and busy handling.
      async function authenticate(mode) {
        const email = modal.querySelector('#accountEmail').value.trim();
        const password = modal.querySelector('#accountPassword').value;

        showError('');
        if (!email || !password) {
          showError('Enter your email and password.');
          return;
        }

        const buttons = modal.querySelectorAll('#accountSignInBtn, #accountSignUpBtn');
        buttons.forEach(b => { b.disabled = true; });

        try {
          const session = mode === 'up'
            ? await Auth.signUp(email, password)
            : await Auth.signIn(email, password);
          await UI.syncWithAccount(modal, session);
        } catch (err) {
          showError(err && err.message ? err.message : 'Something went wrong. Try again.');
        } finally {
          buttons.forEach(b => { b.disabled = false; });
        }
      }

      modal.querySelector('#accountSignInBtn').addEventListener('click', () => authenticate('in'));
      modal.querySelector('#accountSignUpBtn').addEventListener('click', () => authenticate('up'));

      // Enter submits, without nesting a real submit button inside the modal.
      modal.querySelector('#accountForm').addEventListener('submit', (e) => {
        e.preventDefault();
        authenticate('in');
      });

      // Google button rendering is handled by UI.renderGoogleButton, called
      // from renderAccountModal whenever the signed-out form becomes visible.
      // The click path lives there so it survives a re-render of the panel.

      modal.querySelector('#accountSyncNowBtn').addEventListener('click', async () => {
        const button = modal.querySelector('#accountSyncNowBtn');
        button.disabled = true;
        button.textContent = 'Syncing…';
        try {
          const session = await Auth.getSession();
          if (!session) throw new Error('Your session expired. Sign in again.');
          await UI.syncWithAccount(modal, session);
        } catch (err) {
          UI.showToast(err && err.message ? err.message : 'Sync failed', 'error');
        } finally {
          button.disabled = false;
          button.textContent = 'Sync now';
        }
      });

      modal.querySelector('#accountSignOutBtn').addEventListener('click', () => {
        Auth.signOut();
        UI.renderAccountModal(modal);
        UI.showToast('Signed out');
      });
    }

    UI.renderAccountModal(modal);
    modal.classList.add('modal--active');
  },

  /**
   * Merge this device's lists with the account and push the result back.
   * Called after a successful sign-in and from the manual Sync now button.
   */
  async syncWithAccount(modal, session) {
    const prefs = UI.getSyncPrefs();
    const selected = UI.SYNC_TARGETS
      .filter(t => prefs.targets[t.key] !== false)   // on by default
      .map(t => t.key);

    const merged = await Auth.syncAll(session.uid, selected);
    const count = Object.keys(merged || {}).length;

    UI.renderAccountModal(modal);
    UI.showToast(count ? `Synced ${count} item${count === 1 ? '' : 's'}` : 'Nothing to sync');
  },

  /** Paint the modal for the current sign-in state. */
  renderAccountModal(modal) {
    const configured = typeof Auth !== 'undefined' && Auth.isConfigured();
    const form = modal.querySelector('#accountForm');
    const panel = modal.querySelector('#accountSyncPanel');
    const note = modal.querySelector('#accountNote');

    const prefs = UI.getSyncPrefs();
    modal.querySelectorAll('.sync-toggle').forEach(toggle => {
      const target = UI.SYNC_TARGETS.find(t => t.key === toggle.dataset.syncTarget);
      toggle.checked = target ? prefs.targets[target.key] !== false : false;
    });

    if (!configured) {
      form.hidden = true;
      panel.hidden = true;
      note.textContent = 'Sign-in is not configured on this deployment. Your lists stay on this device.';
      UI.renderAccountStatus(modal, null);
      return;
    }

    Auth.getSession().then(session => {
      form.hidden = Boolean(session);
      panel.hidden = !session;
      note.textContent = session
        ? `Lists merge across devices; where both have changed, nothing is dropped.`
        : 'Create an account to keep your wishlist and library on every device.';
      UI.renderAccountStatus(modal, session && session.email);
      if (!session) UI.renderGoogleButton(modal);
    }).catch(() => {
      form.hidden = false;
      panel.hidden = true;
      UI.renderAccountStatus(modal, null);
      UI.renderGoogleButton(modal);
    });
  },

  /**
   * Show and wire the Google sign-in button. Rendered only when the deployed
   * config carries a Google OAuth client ID, so an unconfigured deployment
   * never presents a button that would fail. The GIS script is loaded on first
   * render, and the official button is drawn into its container by Google
   * itself rather than a popup opened here.
   */
  renderGoogleButton(modal) {
    const host = modal.querySelector('#accountGoogle');
    const divider = modal.querySelector('#accountDivider');
    if (!host) return;

    const hasGoogle = typeof Auth !== 'undefined'
      && (window.PKG_FIREBASE || {}).googleClientId;
    host.hidden = !hasGoogle;
    if (divider) divider.hidden = !hasGoogle;
    if (!hasGoogle) return;

    // Render once. Re-rendering would stack buttons or re-trigger the popup.
    // Two guards, because renderAccountModal can be re-entered while a slow
    // getSession() is still pending: the dataset flag catches sequential calls,
    // and the child check catches a concurrent re-entry before the flag from a
    // previous frame has been written.
    if (host.dataset.googleRendered === '1' || host.children.length > 0) return;
    host.dataset.googleRendered = '1';

    Auth.googleSignIn(host).then(session => {
      UI.syncWithAccount(modal, session);
    }).catch(err => {
      const errorEl = modal.querySelector('#accountError');
      if (errorEl) {
        errorEl.textContent = err && err.message ? err.message : 'Google sign-in failed.';
        errorEl.hidden = false;
      }
    });
  },

  /**
   * Status pill. Takes the signed-in email, or null when signed out, so it
   * reflects the real session rather than a stored preference.
   */
  renderAccountStatus(modal, email) {
    const status = modal.querySelector('#accountStatus');
    if (!status) return;

    const signedIn = Boolean(email);
    status.className = `account-status ${signedIn ? 'account-status--on' : 'account-status--off'}`;
    status.innerHTML = signedIn
      ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg> Signed in as ${this.text(email)}`
      : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg> Not signed in. Your lists live in this browser only.`;
  },

  async openProfileModal() {
    let modal = document.getElementById('profileModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal';
      modal.id = 'profileModal';
      modal.innerHTML = `
        <div class="modal__content profile-modal">
          <div class="modal__header">
            <div>
              <h2 class="modal__title">PlayStation Profile & Avatars</h2>
              <p style="font-size:0.85rem; color:var(--color-text-secondary); margin-top:2px;">
                Choose your username and an authentic PlayStation avatar
              </p>
            </div>
            <button class="modal__close" id="closeProfileModal" aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
          </div>
          <div class="modal__body">
            <!-- Profile Setup Bar -->
            <div class="profile-setup-bar">
              <div class="profile-preview-row">
                <div class="profile-avatar-big" id="profileBigPreview">
                  <span id="profileBigInitial">D</span>
                </div>
                <div class="profile-inputs">
                  <label class="profile-input-label">PlayStation Network ID / Username</label>
                  <input type="text" id="profileUsernameInput" class="profile-username-input" placeholder="Enter your username..." maxlength="24" />
                </div>
                <button class="btn btn--primary" id="saveProfileBtn" style="height:44px; align-self: flex-end;">
                  Save Profile
                </button>
              </div>

              <div class="profile-avatar-search-row">
                <input type="text" id="avatarSearchInput" class="profile-avatar-search" placeholder="Search games or avatar names (e.g. Ellie, Drake, Sackboy)..." />
                <select id="gameJumpSelect" class="profile-game-jump" aria-label="Jump to game">
                  <option value="">Jump to Game...</option>
                </select>
              </div>
            </div>

            <!-- Avatars Grid Sections -->
            <div class="avatar-sections-container" id="avatarSectionsContainer">
              <div style="text-align:center; padding: 40px; color:var(--color-text-secondary);">
                Loading PlayStation avatar library...
              </div>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      modal.querySelector('#closeProfileModal').addEventListener('click', () => {
        modal.classList.remove('modal--active');
      });

      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('modal--active');
      });
    }

    modal.classList.add('modal--active');

    // Populate current username and avatar
    const currentUsername = LS.get('ps4_username', '');
    const currentAvatar = LS.get('ps4_avatar', '');
    const currentAvatarName = LS.get('ps4_avatar_name', '');

    const usernameInput = modal.querySelector('#profileUsernameInput');
    const previewEl = modal.querySelector('#profileBigPreview');
    usernameInput.value = currentUsername;

    this.selectedAvatar = currentAvatar ? { url: currentAvatar, name: currentAvatarName } : null;
    this.updateBigAvatarPreview(previewEl, currentAvatar, currentUsername);

    usernameInput.addEventListener('input', () => {
      if (!this.selectedAvatar) {
        this.updateBigAvatarPreview(previewEl, '', usernameInput.value.trim());
      }
    });

    // Save profile handler
    const saveBtn = modal.querySelector('#saveProfileBtn');
    saveBtn.onclick = () => {
      const newUsername = usernameInput.value.trim() || 'Player';
      LS.set('ps4_username', newUsername);
      if (this.selectedAvatar) {
        LS.set('ps4_avatar', this.selectedAvatar.url);
        LS.set('ps4_avatar_name', this.selectedAvatar.name);
      }
      this.syncProfileUI();
      modal.classList.remove('modal--active');
      this.showToast(`Profile updated! Welcome, ${newUsername}.`);
    };

    // Load and render avatar sections
    await this.renderAvatarSections(modal);
  },

  /**
   * Update the large preview circle
   */
  updateBigAvatarPreview(container, avatarUrl, username) {
    if (!container) return;
    if (safeAvatarPath(avatarUrl)) {
      const img = document.createElement('img');
      img.src = avatarUrl;
      img.alt = username || '';
      img.setAttribute('data-fallback-initial', '');
      container.replaceChildren(img);
    } else {
      const initial = (username || '').charAt(0).toUpperCase();
      container.textContent = initial;
    }
  },

  /**
   * Render avatar sections with search & jump functionality
   */
  async renderAvatarSections(modal) {
    const container = modal.querySelector('#avatarSectionsContainer');
    const gameSelect = modal.querySelector('#gameJumpSelect');
    const searchInput = modal.querySelector('#avatarSearchInput');

    const data = await this.loadAvatarsData();
    const gameNames = Object.keys(data);

    if (gameNames.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>No avatars loaded</h3>
          <p>Could not load avatar data index.</p>
        </div>
      `;
      return;
    }

    // Populate Jump selector
    gameSelect.innerHTML = '<option value="">Jump to Game (' + gameNames.length + ' Games)...</option>';
    gameNames.forEach(game => {
      const opt = document.createElement('option');
      opt.value = game;
      opt.textContent = `${game} (${data[game].length})`;
      gameSelect.appendChild(opt);
    });

    gameSelect.onchange = (e) => {
      const selectedGame = e.target.value;
      if (selectedGame) {
        const targetSection = container.querySelector(`[data-game="${CSS.escape(selectedGame)}"]`);
        if (targetSection) {
          targetSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    };

    const currentSavedAvatar = this.selectedAvatar?.url || LS.get('ps4_avatar', '');

    // Render function with search filter
    const renderList = (filterQuery = '') => {
      container.innerHTML = '';
      const q = filterQuery.toLowerCase().trim();

      const visibleGames = gameNames.filter(game => {
        if (!q) return true;
        if (game.toLowerCase().includes(q)) return true;
        return data[game].some(a => a.name.toLowerCase().includes(q));
      });

      if (visibleGames.length === 0) {
        container.innerHTML = `
          <div class="empty-state">
            <h3>No avatars match "${this.text(filterQuery)}"</h3>
            <p>Try searching for a different game title or character.</p>
          </div>
        `;
        return;
      }

      const maxGamesToRender = q ? visibleGames.length : 35;
      const gamesToRender = visibleGames.slice(0, maxGamesToRender);

      gamesToRender.forEach(game => {
        let avatars = data[game];
        if (q && !game.toLowerCase().includes(q)) {
          avatars = avatars.filter(a => a.name.toLowerCase().includes(q));
        }

        if (avatars.length === 0) return;

        const section = document.createElement('div');
        section.className = 'avatar-game-section';
        section.dataset.game = game;

        section.innerHTML = `
          <div class="avatar-game-header">
            <span style="display:inline-flex;align-items:center;gap:6px;"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><path d="M6 12h4M8 10v4M15 13h.01M18 11h.01M17.5 6H6.5A4.5 4.5 0 002 10.5v3A4.5 4.5 0 006.5 18h11a4.5 4.5 0 004.5-4.5v-3A4.5 4.5 0 0017.5 6z"/></svg> ${this.text(game)}</span>
            <span class="avatar-game-badge">${avatars.length} avatar${avatars.length !== 1 ? 's' : ''}</span>
          </div>
          <div class="avatar-grid"></div>
        `;

        const grid = section.querySelector('.avatar-grid');

        avatars.forEach(item => {
          if (typeof item.name !== 'string' || typeof item.file !== 'string') return;
          const avatarUrl = `assets/avatars/${encodeURIComponent(game)}/${encodeURIComponent(item.file)}`;
          if (!safeAvatarPath(avatarUrl)) return;
          const isSelected = currentSavedAvatar === avatarUrl || this.selectedAvatar?.url === avatarUrl;

          const card = document.createElement('div');
          card.className = `avatar-card ${isSelected ? 'avatar-card--selected' : ''}`;
          card.title = `${item.name} (${game})`;

          card.innerHTML = `
            <div class="avatar-card__img-wrap">
              <img src="${this.attribute(avatarUrl)}" alt="${this.attribute(item.name)}" loading="lazy" data-fallback-src="https://images.placeholders.dev/?width=60&amp;height=60&amp;text=PSN&amp;bgColor=%230a0e17&amp;textColor=%230070f3">
            </div>
            <span class="avatar-card__name">${this.text(item.name)}</span>
          `;

          card.onclick = () => {
            modal.querySelectorAll('.avatar-card--selected').forEach(c => c.classList.remove('avatar-card--selected'));
            card.classList.add('avatar-card--selected');

            this.selectedAvatar = { url: avatarUrl, name: item.name };
            const previewEl = modal.querySelector('#profileBigPreview');
            const usernameInput = modal.querySelector('#profileUsernameInput');
            this.updateBigAvatarPreview(previewEl, avatarUrl, usernameInput.value.trim());
          };

          grid.appendChild(card);
        });

        container.appendChild(section);
      });

      if (!q && visibleGames.length > maxGamesToRender) {
        const moreNote = document.createElement('div');
        moreNote.style.cssText = 'text-align:center; padding: 16px; color: var(--color-text-secondary);';
        moreNote.innerHTML = `
          <p>Showing ${maxGamesToRender} of ${visibleGames.length} games. Use search above or dropdown to find any of the 450+ games!</p>
          <button class="btn btn--secondary" style="margin-top: 10px;" id="loadAllAvatarsBtn">Show All Games</button>
        `;
        moreNote.querySelector('#loadAllAvatarsBtn').onclick = () => {
          moreNote.remove();
          visibleGames.slice(maxGamesToRender).forEach(game => {
            const section = document.createElement('div');
            section.className = 'avatar-game-section';
            section.dataset.game = game;
            section.innerHTML = `
              <div class="avatar-game-header">
                <span style="display:inline-flex;align-items:center;gap:6px;"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><path d="M6 12h4M8 10v4M15 13h.01M18 11h.01M17.5 6H6.5A4.5 4.5 0 002 10.5v3A4.5 4.5 0 006.5 18h11a4.5 4.5 0 004.5-4.5v-3A4.5 4.5 0 0017.5 6z"/></svg> ${this.text(game)}</span>
                <span class="avatar-game-badge">${data[game].length} avatars</span>
              </div>
              <div class="avatar-grid"></div>
            `;
            const grid = section.querySelector('.avatar-grid');
            data[game].forEach(item => {
              if (typeof item.name !== 'string' || typeof item.file !== 'string') return;
              const avatarUrl = `assets/avatars/${encodeURIComponent(game)}/${encodeURIComponent(item.file)}`;
              if (!safeAvatarPath(avatarUrl)) return;
              const isSelected = currentSavedAvatar === avatarUrl || this.selectedAvatar?.url === avatarUrl;
              const card = document.createElement('div');
              card.className = `avatar-card ${isSelected ? 'avatar-card--selected' : ''}`;
              card.title = `${item.name} (${game})`;
              card.innerHTML = `
                <div class="avatar-card__img-wrap">
                  <img src="${this.attribute(avatarUrl)}" alt="${this.attribute(item.name)}" loading="lazy" data-fallback-src="https://images.placeholders.dev/?width=60&amp;height=60&amp;text=PSN&amp;bgColor=%230a0e17&amp;textColor=%230070f3">
                </div>
                <span class="avatar-card__name">${this.text(item.name)}</span>
              `;
              card.onclick = () => {
                modal.querySelectorAll('.avatar-card--selected').forEach(c => c.classList.remove('avatar-card--selected'));
                card.classList.add('avatar-card--selected');
                this.selectedAvatar = { url: avatarUrl, name: item.name };
                const previewEl = modal.querySelector('#profileBigPreview');
                const usernameInput = modal.querySelector('#profileUsernameInput');
                this.updateBigAvatarPreview(previewEl, avatarUrl, usernameInput.value.trim());
              };
              grid.appendChild(card);
            });
            container.appendChild(section);
          });
        };
        container.appendChild(moreNote);
      }
    };

    renderList();

    let debounceTimer;
    searchInput.oninput = (e) => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        renderList(e.target.value);
      }, 200);
    };
  }

};

// Make UI globally accessible
window.UI = UI;
