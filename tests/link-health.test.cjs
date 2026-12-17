const test = require('node:test');
const assert = require('node:assert/strict');
const { CatalogURLs } = require('../assets/js/security.js');
const { LinkHealth } = require('../assets/js/link-health.js');
const { readFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');

let classify;
test.before(async () => {
  ({ classify } = await import(pathToFileURL(join(__dirname, '..', 'scripts', 'check-links.mjs')).href));
});

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

test('mirror URLs allow only HTTPS on known provider hosts', () => {
  assert.equal(CatalogURLs.validMirrorUrl('https://1fichier.com/?abc'), true);
  assert.equal(CatalogURLs.validMirrorUrl('https://www.mediafire.com/file/x/file'), true);
  assert.equal(CatalogURLs.validMirrorUrl('https://mega.nz/file/AAA#key'), true);
  assert.equal(CatalogURLs.validMirrorUrl('http://1fichier.com/?abc'), false);
  assert.equal(CatalogURLs.validMirrorUrl('https://1fichier.com.evil.test/?abc'), false);
  assert.equal(CatalogURLs.validMirrorUrl('https://evil.test/1fichier.com'), false);
  assert.equal(CatalogURLs.validMirrorUrl('https://unknown-host.test/file'), false);
  assert.equal(CatalogURLs.validMirrorUrl('javascript:alert(1)'), false);
  assert.equal(CatalogURLs.validMirrorUrl('https://user:pass@1fichier.com/?abc'), false);
  assert.equal(CatalogURLs.validMirrorUrl('https://1fichier.com:444/?abc'), false);
  assert.equal(CatalogURLs.validMirrorUrl('https://1fichier.com/?a" onclick="alert(1)'), false);
  assert.equal(CatalogURLs.validMirrorUrl('https://1fichier.com/?a b'), false);
  assert.equal(CatalogURLs.mirrorProviderFor('https://1fichier.com/?x'), '1fichier');
  assert.equal(CatalogURLs.mirrorProviderFor('https://www.mediafire.com/file/abc/x'), 'MediaFire');
  assert.equal(CatalogURLs.mirrorProviderFor('https://evil.test/x'), null);
  assert.equal(CatalogURLs.validRedirectTarget('https://vik1ngf1le.online/f/x'), true);
  assert.equal(CatalogURLs.validRedirectTarget('https://evil.test/f/x'), false);
});

test('link checker never marks blocked or timed-out requests broken', () => {
  const base = { originalUrl: 'https://1fichier.com/?a', finalUrl: 'https://1fichier.com/?a' };
  const headers = new Headers();
  assert.equal(classify({ ...base, status: 200, headers }).status, 'Working');
  assert.equal(classify({ ...base, status: 200, headers, redirected: true, finalUrl: 'https://ark.y' }).status, 'Redirected');
  assert.equal(classify({ ...base, status: 404, headers }).status, 'Broken');
  assert.equal(classify({ ...base, status: 410, headers }).status, 'Broken');
  assert.equal(classify({ ...base, status: 403, headers }).status, 'Unchecked');
  assert.equal(classify({ ...base, status: 429, headers }).status, 'Unchecked');
  assert.equal(classify({ ...base, status: 503, headers }).status, 'Unchecked');
  assert.equal(classify({ ...base, status: 200, headers, body: '<title>Just a moment...</title>' }).status, 'Unchecked');
  assert.equal(classify({ ...base, timedOut: true }).status, 'Unchecked');
  assert.equal(classify({ ...base, error: 'ENOTFOUND' }).status, 'Unchecked');
  assert.equal(classify({ ...base, status: 301, headers }).status, 'Redirected');
  assert.equal(classify({ ...base, status: 302, headers }).status, 'Redirected');
  const deadMf = classify({
    originalUrl: 'https://www.mediafire.com/file/x/y/file',
    finalUrl: 'https://www.mediafire.com/error.php?errno=386&quickkey=x&origin=download',
    status: 404, headers
  });
  assert.equal(deadMf.status, 'Broken');
  const challenge = new Headers({ 'cf-mitigated': 'challenge' });
  assert.equal(classify({ ...base, status: 200, headers: challenge }).status, 'Unchecked');
});

test('manual recheck keeps blocked links unchecked and broken report is local state', () => {
  const store = memoryStorage();
  globalThis.localStorage = store;
  try {
    // Not present in shared data: recheck records a request, not a fake result.
    const recheck = LinkHealth.requestRecheck('https://1fichier.com/?x', {});
    assert.equal(recheck.status, 'Unchecked');
    assert.equal(recheck.recheckRequested, true);
    assert.equal(recheck.lastChecked, null);

    // A shared CI result stays as the visible status.
    const shared = {
      'https://1fichier.com/?x': { status: 'Working', lastChecked: '2026-01-02', confirmed: true }
    };
    const confirmed = LinkHealth.requestRecheck('https://1fichier.com/?x', shared);
    assert.equal(confirmed.status, 'Working');
    assert.equal(confirmed.lastChecked, '2026-01-02');

    // Reports never overwrite a CI-confirmed Working link.
    const report = LinkHealth.reportBroken('https://1fichier.com/?x', shared);
    assert.equal(report.status, 'Working');
    // Reported unconfirmed link becomes Broken locally.
    const report2 = LinkHealth.reportBroken('https://1fichier.com/?y', {});
    assert.equal(report2.status, 'Broken');
    assert.equal(report2.reported, true);

    const status = LinkHealth.statusFor('https://1fichier.com/?y', {});
    assert.equal(status.status, 'Broken');
    assert.equal(typeof status.lastChecked, 'string');
    assert.equal(LinkHealth.formatDate('2026-01-02'), 'Checked 2026-01-02');
    assert.equal(LinkHealth.formatDate(null), 'Never checked');
    assert.deepEqual(LinkHealth.summarize([{ status: 'Working' }, { status: 'Unchecked' }]),
      { Unchecked: 1, Working: 1, Broken: 0, Redirected: 0 });
  } finally {
    delete globalThis.localStorage;
  }
});

test('link status data uses only valid statuses, dates and providers', () => {
  const links = JSON.parse(readFileSync('data/package-links.json', 'utf8'));
  const status = JSON.parse(readFileSync('data/links-status.json', 'utf8'));
  const statuses = new Set(['Unchecked', 'Working', 'Broken', 'Redirected']);
  for (const [id, record] of Object.entries(links.games)) {
    for (const link of record.links) {
      assert.equal(CatalogURLs.validMirrorUrl(link.url), true, `${id} ${link.url}`);
      assert.equal(link.provider, CatalogURLs.mirrorProviderFor(link.url), `${id} provider`);
      assert.equal(statuses.has(link.status), true, `${id} status`);
    }
  }
  for (const [id, record] of Object.entries(status.games)) {
    for (const [url, info] of Object.entries(record.links)) {
      assert.equal(CatalogURLs.validMirrorUrl(url), true, `${id} ${url}`);
      assert.equal(statuses.has(info.status), true, `${id} ${info.status}`);
      assert.match(info.lastChecked, /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?$/);
    }
  }
});

test('the link health script loads before detail rendering on every page', () => {
  for (const page of ['index.html', 'search.html', 'game-detail.html', 'library.html', 'wishlist.html', 'owned.html', 'playing.html', 'backlog.html']) {
    const html = readFileSync(page, 'utf8');
    const healthAt = html.indexOf('assets/js/link-health.js');
    const uiAt = html.indexOf('assets/js/ui.js');
    assert.ok(healthAt > 0, `${page} loads link-health.js`);
    assert.ok(uiAt > healthAt, `${page} loads link-health.js before ui.js`);
  }
});
