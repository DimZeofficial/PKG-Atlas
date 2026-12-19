/**
 * Firebase web config.
 *
 * The committed values are intentionally empty. The real config is written over
 * this file at deploy time by .github/workflows/deploy-pages.yml, from the
 * FIREBASE_WEB_CONFIG repository secret, so the project values never enter git
 * history. Rotation is a secret update, not a history rewrite.
 *
 * With these empty values auth.js reports that sign-in is unconfigured and the
 * account panel says so plainly, rather than firing requests at a placeholder
 * project.
 *
 * Note on the key itself: the Firebase web API key is a project identifier, not
 * a credential. It is designed to ship in client code and anyone can read it
 * from the page. Keeping it out of commits protects your history; it does not
 * protect your data. Access is enforced by firestore.rules.
 */
window.PKG_FIREBASE = {
  apiKey: '',
  projectId: '',
  // Optional. A Google OAuth client ID (Web application type) enables the
  // Google sign-in button. Leave empty to hide it. Supplied via the
  // FIREBASE_WEB_CONFIG secret at deploy time, never committed here.
  googleClientId: ''
};
