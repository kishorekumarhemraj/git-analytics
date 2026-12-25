/**
 * History API client-side router for Git Analytics.
 * Pure functions (`parseRoute`, `buildRouteUrl`) are DOM-free and unit-testable.
 */

export const VALID_VIEWS = new Set([
  'overview',
  'timeline',
  'graph',
  'merge-requests',
  'releases',
  'branches',
  'contributors',
  'files',
  'time-machine',
  'compare',
  'settings'
]);

const ALIASES = {
  '': 'overview',
  'home': 'overview',
  'commit-graph': 'graph',
  'repository-timeline': 'timeline',
  'prs': 'merge-requests',
  'pull-requests': 'merge-requests',
  'tags': 'releases',
  'file-evolution': 'files',
  'comparison': 'compare'
};

export const VIEW_TITLES = {
  'overview': 'Overview',
  'timeline': 'Repository Timeline',
  'graph': 'Commit Graph',
  'merge-requests': 'Merge Requests',
  'releases': 'Releases & Tags',
  'branches': 'Branches',
  'contributors': 'Contributors',
  'files': 'File Evolution',
  'time-machine': 'Time Machine',
  'compare': 'Comparison',
  'settings': 'Settings'
};

/**
 * Parses a URL pathname + query string into a canonical Git Analytics route.
 */
export function parseRoute(pathname = '/', search = '') {
  const seg = String(pathname || '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')[0]
    .toLowerCase();

  let viewId = VALID_VIEWS.has(seg) ? seg : (ALIASES[seg] || 'overview');
  const params = new URLSearchParams(search || '');

  const repoId = params.get('repo') || null;
  const opts = {};
  const sha = params.get('sha');
  const file = params.get('path') || params.get('file');
  const from = params.get('from');
  const to = params.get('to');
  const mr = params.get('mr');
  const since = params.get('since');
  const until = params.get('until');

  if (sha) opts.initialSha = sha;
  if (file) opts.initialFile = file;
  if (from) opts.initialFrom = from;
  if (to) opts.initialTo = to;
  if (mr === '1' || mr === 'true') opts.initialGroupByMR = true;
  if (since) opts.since = since;
  if (until) opts.until = until;

  return {
    viewId,
    repoId,
    opts,
    isFallback: seg !== '' && !VALID_VIEWS.has(seg) && !(seg in ALIASES)
  };
}

/**
 * Builds a clean, bookmarkable URL for the given view, options, and active repo ID.
 */
export function buildRouteUrl(viewId, opts = {}, repoId = null) {
  const safeView = VALID_VIEWS.has(viewId) ? viewId : 'overview';
  const params = new URLSearchParams();
  if (repoId && safeView !== 'settings') {
    params.set('repo', repoId);
  }
  if (opts.initialSha && (safeView === 'graph' || safeView === 'timeline' || safeView === 'time-machine')) {
    params.set('sha', opts.initialSha);
  }
  if (opts.initialFile && safeView === 'files') {
    params.set('path', opts.initialFile);
  }
  if (opts.initialFrom && (safeView === 'compare' || safeView === 'releases')) {
    params.set('from', opts.initialFrom);
  }
  if (opts.initialTo && (safeView === 'compare' || safeView === 'releases')) {
    params.set('to', opts.initialTo);
  }
  if (opts.initialGroupByMR && (safeView === 'graph' || safeView === 'timeline')) {
    params.set('mr', '1');
  }
  if (safeView !== 'settings') {
    if (opts.since) params.set('since', opts.since);
    if (opts.until) params.set('until', opts.until);
  }
  const qs = params.toString();
  return `/${safeView}${qs ? '?' + qs : ''}`;
}
