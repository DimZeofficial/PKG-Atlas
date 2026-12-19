/**
 * Firebase Auth + Firestore over plain REST. No SDK, so nothing extra is
 * downloaded unless a visitor opens the account panel.
 *
 * Security model, stated plainly because it is easy to get wrong:
 *
 *   - The web API key is a project identifier, not a credential. It is public
 *     by design. Access is enforced entirely by Firestore security rules, so
 *     the rules are the thing worth reviewing.
 *   - The refresh token IS a credential. It is held in localStorage, which is
 *     readable by any script running on this origin. That is acceptable here
 *     only because the CSP is `script-src 'self'` with no third-party scripts;
 *     if that ever changes, move the session to an httpOnly cookie behind a
 *     proxy.
 *
 * Endpoints used (all three must be added to the CSP connect-src):
 *   identitytoolkit.googleapis.com  sign up / sign in
 *   securetoken.googleapis.com      refresh an expired idToken
 *   firestore.googleapis.com        read / write the user document
 */

const Auth = (() => {
  const CFG = window.PKG_FIREBASE || {};

  const IDT = 'https://identitytoolkit.googleapis.com/v1';
  const STS = 'https://securetoken.googleapis.com/v1';
  const FS_ROOT = CFG.projectId
    ? `https://firestore.googleapis.com/v1/projects/${CFG.projectId}/databases/(default)/documents`
    : '';

  const SESSION_KEY = 'ps4_session';
  // Refresh well before expiry so a request never fails on a dead token.
  const REFRESH_SKEW_MS = 60 * 1000;

  /** True when the config file was deployed. Everything else fails closed. */
  function isConfigured() {
    return Boolean(CFG.apiKey && CFG.projectId);
  }

  /** Identity Toolkit error codes mapped to something a person can act on. */
  const AUTH_ERRORS = {
    EMAIL_EXISTS: 'That email already has an account. Try signing in.',
    INVALID_EMAIL: 'That email address is not valid.',
    WEAK_PASSWORD: 'Passwords must be at least 6 characters.',
    MISSING_PASSWORD: 'Passwords must be at least 6 characters.',
    EMAIL_NOT_FOUND: 'Email or password is incorrect.',
    INVALID_PASSWORD: 'Email or password is incorrect.',
    // Firebase collapses these two into one code on purpose, so the message
    // cannot be more specific than "those do not match".
    INVALID_LOGIN_CREDENTIALS: 'Email or password is incorrect.',
    USER_DISABLED: 'That account has been disabled.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Try again later.',
    OPERATION_NOT_ALLOWED: 'Email sign-in is not enabled on this project.',
    INVALID_ID_TOKEN: 'Your session expired. Sign in again.',
    EXPIRED_ID_TOKEN: 'Your session expired. Sign in again.',
    INVALID_REFRESH_TOKEN: 'Your session expired. Sign in again.'
  };

  class AuthError extends Error {
    constructor(message, code) {
      super(message);
      this.name = 'AuthError';
      this.code = code || '';
    }
  }

  async function idtCall(path, body) {
    const url = `${IDT}/${path}?key=${encodeURIComponent(CFG.apiKey || '')}`;
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    } catch {
      throw new AuthError('Could not reach the sign-in service. Check your connection.');
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = data?.error?.message || '';
      throw new AuthError(AUTH_ERRORS[code] || 'Sign-in failed. Try again.', code);
    }
    return data;
  }

  function readSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw);
      return session && session.refreshToken ? session : null;
    } catch {
      return null;
    }
  }

  function writeSession(session) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearSession() {
    localStorage.removeItem(SESSION_KEY);
  }

  /**
   * Exchange a refresh token for a fresh idToken. Refresh tokens are long
   * lived and do not expire on their own, so one exchange keeps a visitor
   * signed in across sessions without re-prompting.
   */
  async function refreshIdToken(refreshToken) {
    const url = `${STS}/token?key=${encodeURIComponent(CFG.apiKey || '')}`;
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken
        })
      });
    } catch {
      throw new AuthError('Could not reach the sign-in service. Check your connection.');
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      clearSession();
      const code = data?.error?.message || '';
      throw new AuthError(AUTH_ERRORS[code] || 'Your session expired. Sign in again.', code);
    }

    const session = {
      idToken: data.id_token,
      refreshToken: data.refresh_token || refreshToken,
      uid: data.user_id,
      email: data.email || '',
      // expires_in arrives in seconds as a string.
      expiresAt: Date.now() + (parseInt(data.expires_in, 10) || 3600) * 1000
    };
    writeSession(session);
    return session;
  }

  /** Current session, refreshing the idToken when it is close to expiry. */
  async function getSession() {
    const session = readSession();
    if (!session) return null;
    if (session.expiresAt - Date.now() > REFRESH_SKEW_MS) return session;
    try {
      return await refreshIdToken(session.refreshToken);
    } catch {
      return null;
    }
  }

  async function signUp(email, password) {
    const data = await idtCall('accounts:signUp', {
      email,
      password,
      returnSecureToken: true
    });
    const session = {
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      uid: data.localId,
      email: data.email,
      expiresAt: Date.now() + (parseInt(data.expiresIn, 10) || 3600) * 1000
    };
    writeSession(session);
    return session;
  }

  async function signIn(email, password) {
    const data = await idtCall('accounts:signInWithPassword', {
      email,
      password,
      returnSecureToken: true
    });
    const session = {
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      uid: data.localId,
      email: data.email,
      expiresAt: Date.now() + (parseInt(data.expiresIn, 10) || 3600) * 1000
    };
    writeSession(session);
    return session;
  }

  function signOut() {
    clearSession();
  }

  // --- Firestore -------------------------------------------------------
  // The four sync targets are stored as JSON strings rather than native
  // Firestore types: the payloads are small, nothing queries inside them, and
  // one uniform encoding keeps the reader and writer trivially symmetric.

  const TARGETS = ['wishlist', 'collection', 'profile', 'settings'];

  function docUrl(uid) {
    return `${FS_ROOT}/users/${encodeURIComponent(uid)}`;
  }

  async function fsRequest(url, init = {}) {
    const session = await getSession();
    if (!session) throw new AuthError('Sign in to sync.');

    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${session.idToken}`,
        'Content-Type': 'application/json',
        ...(init.headers || {})
      }
    });

    // A 401 mid-session means the refresh path failed; drop the session so the
    // next action asks to sign in again instead of looping on a dead token.
    if (res.status === 401 || res.status === 403) {
      clearSession();
      throw new AuthError('Your session expired. Sign in again.');
    }
    return res;
  }

  async function pull(uid) {
    const res = await fsRequest(docUrl(uid));
    if (res.status === 404) return null;
    if (!res.ok) throw new AuthError(`Could not load your saved data (${res.status}).`);

    const doc = await res.json();
    const out = {};
    for (const target of TARGETS) {
      const field = doc.fields?.[target];
      if (field?.stringValue == null) continue;
      try {
        out[target] = JSON.parse(field.stringValue);
      } catch {
        // A corrupt field is skipped rather than crashing the whole pull, so
        // the other three still load.
      }
    }
    return out;
  }

  async function pushTarget(uid, target, value) {
    if (!TARGETS.includes(target)) throw new Error(`Unknown sync target: ${target}`);
    const url = `${docUrl(uid)}?updateMask.fieldPaths=${encodeURIComponent(target)}`;
    const res = await fsRequest(url, {
      method: 'PATCH',
      body: JSON.stringify({
        fields: { [target]: { stringValue: JSON.stringify(value) } }
      })
    });
    if (!res.ok) throw new AuthError(`Could not save ${target} (${res.status}).`);
    return true;
  }

  // --- Local readers ---------------------------------------------------
  // Each reader returns the plain value the rest of the site already uses, so
  // the sync layer never has to know how a list is shaped on disk.

  const LOCAL_READERS = {
    wishlist: () => {
      try {
        const v = JSON.parse(localStorage.getItem('ps4_wishlist') || '[]');
        return Array.isArray(v) ? v : [];
      } catch { return []; }
    },
    collection: () => {
      try {
        const v = JSON.parse(localStorage.getItem('ps4_collection') || '{}');
        return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
      } catch { return {}; }
    },
    profile: () => ({
      username: localStorage.getItem('ps4_username') || '',
      avatar: localStorage.getItem('ps4_avatar') || ''
    }),
    settings: () => {
      try {
        const v = JSON.parse(localStorage.getItem('ps4_settings') || '{}');
        return v && typeof v === 'object' ? v : {};
      } catch { return {}; }
    }
  };

  function readLocal(target) {
    const reader = LOCAL_READERS[target];
    return reader ? reader() : null;
  }

  function writeLocal(target, value) {
    if (target === 'profile') {
      if (value.username != null) localStorage.setItem('ps4_username', String(value.username));
      if (value.avatar != null) localStorage.setItem('ps4_avatar', String(value.avatar));
      return;
    }
    if (target === 'settings') {
      localStorage.setItem('ps4_settings', JSON.stringify(value || {}));
      return;
    }
    const key = target === 'wishlist' ? 'ps4_wishlist' : 'ps4_collection';
    localStorage.setItem(key, JSON.stringify(value));
  }

  // --- Merge -----------------------------------------------------------
  // There are no per-item timestamps, so a genuine conflict cannot be
  // resolved honestly. The rules below are loss-biased rather than smart:
  // nothing is ever dropped silently.

  function mergeWishlist(local, remote) {
    const l = Array.isArray(local) ? local : [];
    const r = Array.isArray(remote) ? remote : [];
    // Union, remote order first. A wishlist is a set of ids, so adding is
    // never destructive and the union can only ever gain games.
    const seen = new Set();
    const out = [];
    for (const id of [...r, ...l]) {
      if (typeof id !== 'string' || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  function mergeCollection(local, remote) {
    const l = local && typeof local === 'object' ? local : {};
    const r = remote && typeof remote === 'object' ? remote : {};
    // Remote wins where both have the game; local fills the gaps.
    return { ...l, ...r };
  }

  function mergePlain(local, remote) {
    // Profile and settings: the account copy wins, so preferences follow a
    // visitor between devices. An empty remote keeps the local copy.
    const hasRemote = remote && Object.values(remote).some(v => v !== '' && v != null);
    return hasRemote ? { ...(local || {}), ...remote } : (local || {});
  }

  const MERGERS = {
    wishlist: mergeWishlist,
    collection: mergeCollection,
    profile: mergePlain,
    settings: mergePlain
  };

  /**
   * Full sync: pull the account document, merge each target with what is on
   * this device, write the result back. Returns the merged state.
   */
  async function syncAll(uid, targets) {
    const wanted = (targets && targets.length ? targets : TARGETS).filter(t => TARGETS.includes(t));
    const remote = await pull(uid);

    const merged = {};
    for (const target of wanted) {
      const local = readLocal(target);
      if (local == null) continue;
      merged[target] = remote
        ? MERGERS[target](local, remote[target])
        : local;
    }

    for (const [target, value] of Object.entries(merged)) {
      writeLocal(target, value);
      await pushTarget(uid, target, value);
    }

    return merged;
  }

  /** Push a single target. Used after a local change while signed in. */
  async function pushOne(uid, target) {
    // Validated here as well as in pushTarget: readLocal returns null for an
    // unrecognised target, which would otherwise make a typo look like a
    // successful no-op instead of an error.
    if (!TARGETS.includes(target)) throw new Error(`Unknown sync target: ${target}`);
    const value = readLocal(target);
    if (value == null) return false;
    return pushTarget(uid, target, value);
  }

  return {
    isConfigured,
    signUp,
    signIn,
    signOut,
    getSession,
    syncAll,
    pushOne,
    TARGETS,
    AuthError
  };
})();