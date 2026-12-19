/**
 * Broken-link and data-report helpers.
 *
 * Builds a prefilled GitHub issue URL from the report forms. No account on
 * this site is needed: the report opens the public repository's new-issue
 * form, and GitHub asks the visitor to sign in only when they submit.
 *
 * All values are real: game title, CUSA ID, URL and the visitor's entered
 * description are taken from the game record and the form. Nothing here
 * invents metadata or verification results.
 */
const ReportIssues = {
  // Repository that receives reports. Matches the site's own origin.
  REPO: 'DimZeofficial/PKG-Atlas',

  // Report categories map 1:1 to the issue templates in .github/ISSUE_TEMPLATE/.
  // `template` is the template file name without the extension. `labels` are
  // applied to the issue so Actions can act on it: `recheck-pending` puts a
  // report in the queue that .github/workflows/recheck-queue.yml drains.
  CATEGORIES: [
    { id: 'broken-link', label: 'Unavailable link', title: 'Broken link: ', template: 'broken-link', labels: 'recheck-pending' },
    { id: 'recheck', label: 'Recheck link', title: 'Recheck link: ', template: 'broken-link', labels: 'recheck-pending' },
    { id: 'incorrect-game', label: 'Incorrect game', title: 'Incorrect game: ', template: 'incorrect-game' },
    { id: 'wrong-region', label: 'Wrong region', title: 'Wrong region: ', template: 'wrong-region' },
    { id: 'wrong-file-info', label: 'Incorrect file information', title: 'Incorrect file information: ', template: 'wrong-file-info' },
    { id: 'other', label: 'Other issue', title: 'Issue: ', template: 'other' }
  ],

  /** Return the category record for an id, or null when it is not one of ours. */
  category(id) {
    return this.CATEGORIES.find(c => c.id === id) || null;
  },

  /** Build the prefilled new-issue URL for the repository's issue form. */
  issueUrl({ category, title, body, labels, template }) {
    const params = new URLSearchParams();
    if (template) params.set('template', template);
    if (title) params.set('title', title);
    if (body) params.set('body', body);
    if (labels) params.set('labels', labels);
    const base = `https://github.com/${this.REPO}/issues/new`;
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  },

  /**
   * Build the report for one game (and optional link / extra record).
   * Returns {url, title, body}; all fields come from the record and form.
   */
  buildReport({ category: categoryId, game, url = '', extra = null, description = '', page = '' } = {}) {
    const category = this.category(categoryId) || this.CATEGORIES[this.CATEGORIES.length - 1];
    const title = (game?.title || 'Unknown title').trim();
    const gameId = game?.id || '';
    const issueTitle = `${category.title}${title}${gameId ? ` (${gameId})` : ''}`;

    const lines = [
      '### Game',
      `- **Title:** ${title}`,
      `- **CUSA ID:** ${gameId || 'Unknown'}`,
      `- **Region:** ${game?.region || 'Unknown'}`,
      `- **Developer:** ${game?.developer || 'Unknown'}`,
      ''
    ];
    if (url) lines.push('### Link', `- **URL:** ${url}`, '');
    if (extra) {
      lines.push('### Related record', `- **ID:** ${extra.id || 'Unknown'}`, `- **Type:** ${extra.kind || 'Extra'}`, '');
    }
    lines.push('### What is wrong', description ? description.trim() : '(describe the problem here)', '');
    if (page) lines.push('### Page', page, '');
    lines.push('---', `_Reported from PKG Atlas (${category.label})_`);

    const body = lines.join('\n');
    const issueUrl = this.issueUrl({
      category: category.id,
      template: category.template,
      title: issueTitle,
      body,
      labels: category.labels || ''
    });
    return { url: issueUrl, title: issueTitle, body, labels: category.labels || '' };
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ReportIssues };
}
