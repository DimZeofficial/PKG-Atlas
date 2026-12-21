const CatalogURLs = {
  hosts: {
    coverImage: ['images.igdb.com', 'images.placeholders.dev'],
    pkgps4: ['www.pkgps4.click'],
    dlpsgame: ['dlpsgame.com'],
    superpsx: ['www.superpsx.com']
  },
  // Third-party file hosts that package links point to. Keyed by the host part
  // of the URL; a link's provider element is validated by its own hostname, so
  // every new provider needs a row here before a game may carry it.
  mirrorHosts: {
    '1fichier.com': '1fichier',
    'filecrypt.cc': 'FileCrypt',
    'filecrypt.co': 'FileCrypt',
    'akirabox.com': 'AkiraBox',
    'akirabox.to': 'AkiraBox',
    'www.mediafire.com': 'MediaFire',
    'mediafire.com': 'MediaFire',
    'vikingfile.com': 'VikingFile',
    'rootz.so': 'Rootz',
    'www.rootz.so': 'Rootz',
    'mega.nz': 'MEGA',
    'mega.io': 'MEGA',
    'terabox.com': 'TeraBox',
    'www.terabox.com': 'TeraBox',
    'pixeldrain.com': 'Pixeldrain',
    'gofile.io': 'Gofile',
    'drive.google.com': 'Google Drive',
    'qiwi.gg': 'Qiwi',
    'ranoz.gg': 'Ranoz',
    'buzzheavier.com': 'BuzzHeavier',
    'uptobox.com': 'Uptobox',
    'datanodes.to': 'Datanodes',
    'filekeeper.net': 'FileKeeper'
  },
  // Current redirect targets for hosts that moved domains. Links keep their
  // original host; the checker follows the redirect and records the target.
  redirectHosts: {
    'vik1ngf1le.online': 'VikingFile'
  },
  mirrorStatuses: ['Unchecked', 'Working', 'Broken', 'Redirected'],
  valid(value, field) {
    if (typeof value !== 'string' || !value || /[\s\\<>"'`]/.test(value)) return false;
    if (field === 'coverImage' && !value.includes('..') &&
      /^assets\/covers\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:jpg|jpeg|png|webp)$/.test(value)) return true;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.port === '' &&
        !url.username && !url.password && !url.hash &&
        (this.hosts[field] || []).includes(url.hostname) &&
        url.href === value;
    } catch {
      return false;
    }
  },
  validMirrorUrl(value) {
    if (typeof value !== 'string' || !value || /[\s\\<>`]/.test(value)) return false;
    try {
      const url = new URL(value);
      // MEGA's share links carry the decryption key in the fragment (#...),
      // and file names in MediaFire links contain apostrophes. Both are part
      // of the published URL, not an injection surface.
      return url.protocol === 'https:' && url.port === '' &&
        !url.username && !url.password &&
        Object.prototype.hasOwnProperty.call(this.mirrorHosts, url.hostname) &&
        url.href === value;
    } catch {
      return false;
    }
  },
  mirrorProviderFor(value) {
    if (!this.validMirrorUrl(value)) return null;
    return this.mirrorHosts[new URL(value).hostname] || null;
  },
  validRedirectTarget(value) {
    if (typeof value !== 'string' || !value || /[\s\\<>`]/.test(value)) return false;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return false;
      if (url.href !== value) return false;
      if (Object.prototype.hasOwnProperty.call(this.redirectHosts, url.hostname)) return true;
      // MediaFire (and similar hosts) hand out downloads from numbered
      // subdomains like download1234.mediafire.com. Only the provider can
      // create those, so a redirect landing on a subdomain of a known mirror
      // host is a valid target even though it is not itself a mirror link.
      return Object.keys(this.mirrorHosts).some(host =>
        url.hostname.length > host.length && url.hostname.endsWith('.' + host));
    } catch {
      return false;
    }
  }
};

function safeSearchHash(hash) {
  const value = hash.startsWith('/search/') ? hash.slice(8).replace(/\/$/, '') :
    hash.startsWith('q=') ? hash.slice(2) : '';
  try { return decodeURIComponent(value); }
  catch { return ''; }
}

function safeAvatarPath(value) {
  return typeof value === 'string' && value.length <= 500 &&
    /^assets\/avatars\/(?:[A-Za-z0-9._%!'()*~-]+)\/(?:[A-Za-z0-9._%!'()*~-]+\.(?:png|jpg|jpeg|webp))$/i.test(value) &&
    !/%(?:2f|5c|2e)/i.test(value) &&
    !value.split('/').some(part => part === '.' || part === '..');
}

function validBackupFileSize(size) {
  return Number.isInteger(size) && size >= 0 && size <= 1024 * 1024;
}

function validateBackup(data) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const string = (value, max) => typeof value === 'string' && value.length <= max;
  const id = value => typeof value === 'string' && /^(?:CUSA|PPSA)\d{5}$/.test(value);
  if (!record(data) || Object.keys(data).some(key => ![
    'version', 'exportedAt', 'collection', 'wishlist', 'username', 'avatar',
    'avatar_name', 'theme', 'pageSize', 'lowRes'
  ].includes(key)) || data.version !== '1.0' ||
      !string(data.exportedAt, 40) || !Number.isFinite(Date.parse(data.exportedAt)) ||
      !record(data.collection) || Object.keys(data.collection).length > 10000 ||
      !Object.entries(data.collection).every(([key, status]) =>
        id(key) && ['owned', 'playing', 'backlog'].includes(status)) ||
      !Array.isArray(data.wishlist) || data.wishlist.length > 10000 ||
      !data.wishlist.every(id) || !string(data.username, 100) ||
      !string(data.avatar, 500) || (data.avatar && !safeAvatarPath(data.avatar)) ||
      !string(data.avatar_name, 150) ||
      !['dark', 'light', 'ocean', 'cyberpunk', 'forest', 'amber', 'violet',
        'sunset', 'classic', 'catppuccin'].includes(data.theme) ||
      !['12', '24', '48'].includes(data.pageSize) ||
      !['true', 'false'].includes(data.lowRes)) return false;
  return true;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CatalogURLs, safeSearchHash, safeAvatarPath, validBackupFileSize, validateBackup };
}
