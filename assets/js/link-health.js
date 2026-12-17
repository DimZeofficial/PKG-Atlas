/**
 * Download link health store.
 *
 * Two layers:
 *  - data/links-status.json (CI-rechecked state, shared by every visitor) merged
 *    with data/package-links.json (discovered links, default Unchecked).
 *  - localStorage overrides: manual rechecks and broken-link reports made in the
 *    browser. localStorage cannot reach a third-party file host from the page
 *    (CSP connect-src 'self'), so a manual recheck resolves state from the
 *    shared report: if CI already recorded a result the badge updates from it,
 *    otherwise it becomes a "needs recheck" request that the next workflow run
 *    picks up.
 *
 * Status vocabulary: Unchecked | Working | Broken | Redirected.
 */
const LinkHealth = {
  STATUSES: ['Unchecked', 'Working', 'Broken', 'Redirected'],
  KEY: 'ps4_link_overrides',
  REPORT_KEY: 'ps4_broken_reports',

  normalizeStatus(status) {
    return this.STATUSES.includes(status) ? status : 'Unchecked';
  },

  readStore(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  },

  writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  },

  /** Resolve the status record for one link URL. */
  statusFor(url, sharedLinks) {
    const base = sharedLinks && sharedLinks[url] ? sharedLinks[url] : null;
    const overrides = this.readStore(this.KEY);
    const local = overrides[url] || null;
    const status = this.normalizeStatus(local?.status || base?.status || 'Unchecked');
    const recheckRequested = Boolean(local?.recheckRequested);
    return {
      status,
      lastChecked: local?.lastChecked || base?.lastChecked || null,
      reason: local?.reason || base?.reason || null,
      redirectedTo: local?.redirectedTo || base?.redirectedTo || null,
      confirmed: Boolean(local?.confirmed || base?.confirmed),
      reported: Boolean(local?.reported),
      recheckRequested
    };
  },

  /** Build the shared lookup table from data/links-status.json (game -> url -> record). */
  sharedIndex(statusDoc) {
    const index = {};
    const games = statusDoc?.games || {};
    for (const record of Object.values(games)) {
      for (const [url, info] of Object.entries(record?.links || {})) {
        index[url] = { ...info, confirmed: true };
      }
    }
    return index;
  },

  /**
   * Manual recheck. A browser cannot fetch third-party file hosts (CSP
   * connect-src 'self'), so this records the request with the best status the
   * shared report can prove: a CI-verified result stays confirmed; without one
   * the link stays Unchecked and is flagged as needing a recheck.
   */
  requestRecheck(url, sharedLinks) {
    const base = sharedLinks && sharedLinks[url] ? sharedLinks[url] : null;
    const overrides = this.readStore(this.KEY);
    const now = new Date().toISOString();
    let record;
    if (base && base.status && base.status !== 'Unchecked') {
      record = { ...base, lastChecked: base.lastChecked || today(now), confirmed: true, recheckRequested: true, recheckedAt: now };
    } else {
      record = {
        status: 'Unchecked',
        lastChecked: null,
        confirmed: false,
        recheckRequested: true,
        recheckedAt: now,
        reason: 'Recheck requested from the site. The automated checker will update this link on its next run.'
      };
    }
    overrides[url] = record;
    this.writeStore(this.KEY, overrides);
    return record;
  },

  /** Mark a link as broken from the UI. Never overwrites a CI-confirmed Working result. */
  reportBroken(url, sharedLinks) {
    const base = sharedLinks && sharedLinks[url] ? sharedLinks[url] : null;
    const overrides = this.readStore(this.KEY);
    const now = new Date().toISOString();
    const record = {
      status: base?.confirmed && base.status === 'Working' ? base.status : 'Broken',
      lastChecked: today(now),
      confirmed: Boolean(base?.confirmed),
      reported: true,
      reason: 'Reported as broken by a visitor. Pending automated verification.'
    };
    overrides[url] = record;
    this.writeStore(this.KEY, overrides);

    const reports = this.readStore(this.REPORT_KEY);
    const list = Array.isArray(reports.list) ? reports.list : [];
    list.push({ url, reportedAt: now });
    this.writeStore(this.REPORT_KEY, { list: list.slice(-50) });
    return record;
  },

  formatDate(value) {
    if (!value) return 'Never checked';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Never checked';
    return `Checked ${date.toISOString().slice(0, 10)}`;
  },

  statusLabel(status) {
    return this.normalizeStatus(status);
  },

  statusClass(status) {
    return `link-status--${this.normalizeStatus(status).toLowerCase()}`;
  },

  /** Aggregate per-status counts for a list of resolved status records. */
  summarize(records) {
    const counts = { Unchecked: 0, Working: 0, Broken: 0, Redirected: 0 };
    for (const record of records) counts[this.normalizeStatus(record?.status)]++;
    return counts;
  }
};

function today(iso) {
  return iso.slice(0, 10);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { LinkHealth };
}
if (typeof window !== 'undefined') {
  window.LinkHealth = LinkHealth;
}
