import { formatDateFilterMeta } from './date-filter.js';

/**
 * Secret-free export formatters (CSV, JSON, Markdown release reports).
 * Every export explicitly records repository scope, references, and generation time.
 */

function csvCell(val) {
  const s = val === null || val === undefined ? '' : String(val);
  // Neutralize spreadsheet formula injection
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportCommitsJson({ repo, inspection, commits, filterQuery = '', dateFilter = null, refsBySha = new Map(), privacyMode = false }) {
  const dfMeta = formatDateFilterMeta(dateFilter);
  return JSON.stringify({
    exportedBy: 'Git Analytics - Repository Evolution Explorer',
    exportedAt: new Date().toISOString(),
    repository: {
      name: repo.name,
      currentBranch: inspection.currentBranch,
      defaultBranch: inspection.defaultBranch,
      detachedHead: inspection.detachedHead,
      isShallow: inspection.isShallow,
      objectFormat: inspection.objectFormat
    },
    scope: {
      filter: filterQuery || null,
      dateFilter: dfMeta.active ? { since: dfMeta.since, until: dfMeta.until } : null,
      commitCount: commits.length,
      privacyMode
    },
    commits: commits.map(c => ({
      sha: c.sha,
      parents: c.parents,
      authorName: c.authorName,
      authorEmail: privacyMode ? undefined : c.authorEmail,
      authorDate: c.authorDate,
      committerName: c.committerName,
      commitDate: c.commitDate,
      subject: c.subject,
      refs: (refsBySha.get(c.sha) || []).map(r => r.name)
    }))
  }, null, 2);
}

export function exportMetricsCsv({ repo, overview, contributors, privacyMode = false, dateFilter = null }) {
  const dfMeta = formatDateFilterMeta(dateFilter || (overview.dateFilter?.active ? { active: true, since: overview.dateFilter.sinceTs, until: overview.dateFilter.untilTs } : null));
  const rows = [
    ['Section', 'Metric', 'Value', 'Notes']
  ];
  rows.push(['Repository', 'Name', repo.name, '']);
  rows.push(['Repository', 'Default Branch', overview.defaultBranch || 'Unknown', overview.defaultBranchSource || '']);
  if (dfMeta.active) {
    rows.push(['Scope', 'Date/Time Filter', `${dfMeta.since || 'beginning'} .. ${dfMeta.until || 'latest'}`, 'Filtered by committer timestamp (UTC ISO 8601)']);
  }
  rows.push(['Repository', 'Indexed Commits', overview.totalCommits, dfMeta.active ? `Filtered from ${overview.totalIndexedCommits ?? overview.totalCommits} indexed commits` : (overview.truncated ? 'Truncated index' : 'Complete available history')]);
  rows.push(['Repository', 'Local Branches', overview.localBranches, '']);
  rows.push(['Repository', 'Remote-Tracking Branches', overview.remoteBranches, '']);
  rows.push(['Repository', 'Git Merge Commits', overview.mergeCommits, 'Commits with >=2 parents']);
  rows.push(['Repository', 'Provider Merge Requests', overview.mergeRequestsCount ?? 'Unavailable', overview.providerConnected ? 'From provider API' : 'No provider connected']);
  rows.push(['Repository', 'Git Tags', overview.totalTags, `${overview.annotatedTags} annotated, ${overview.lightweightTags} lightweight`]);
  rows.push(['Repository', 'Provider Releases', overview.providerReleasesCount ?? 'Unavailable', '']);
  rows.push(['Repository', 'Contributors', overview.totalContributors, 'Mailmap normalized when available']);
  rows.push(['Repository', 'First Indexed Commit', overview.firstCommitDate || '', '']);
  rows.push(['Repository', 'Latest Indexed Commit', overview.latestCommitDate || '', '']);
  rows.push([]);
  rows.push(['Contributor', 'Email', 'Commits', 'First / Latest Commit']);
  for (const c of (contributors || [])) {
    rows.push([
      c.name,
      privacyMode ? '[hidden]' : (c.email || ''),
      c.commits,
      `${c.firstDate || ''} .. ${c.lastDate || ''}`
    ]);
  }
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}

export function exportReleaseComparisonMarkdown({ repo, comparison }) {
  const lines = [
    `# Release Comparison: ${comparison.fromRef} → ${comparison.toRef}`,
    '',
    `- **Repository:** ${repo.name}`,
    `- **Generated:** ${new Date().toISOString()}`,
    ...(comparison.dateFilter?.active
      ? [`- **Date/Time filter:** ${comparison.dateFilter.since || 'beginning'} .. ${comparison.dateFilter.until || 'latest'} (filtered from ${comparison.unfilteredCommitCount ?? comparison.commitCount} commits)`]
      : []),
    `- **Commits introduced:** ${comparison.commitCount}`,
    `- **Merge commits:** ${comparison.mergeCommitCount}`,
    `- **Merge requests:** ${comparison.mergeRequests?.length ? comparison.mergeRequests.length : 'Unavailable (no provider metadata)'}`,
    `- **Contributors:** ${comparison.contributors.length}`,
    `- **Files changed:** ${comparison.stats.filesChanged} (+${comparison.stats.additions} / -${comparison.stats.deletions})`,
    '',
    '> Note: A Git tag does not necessarily represent a production deployment event.',
    '',
    '## Commits',
    ''
  ];
  for (const c of comparison.commits.slice(0, 200)) {
    lines.push(`- \`${c.sha.slice(0, 8)}\` ${c.subject} - *${c.authorName}* (${(c.commitDate || '').slice(0, 10)})`);
  }
  if (comparison.commits.length > 200) {
    lines.push(`- *… and ${comparison.commits.length - 200} more commits*`);
  }
  if (comparison.configChanges?.length) {
    lines.push('', '## Configuration & Dependency Changes', '');
    for (const f of comparison.configChanges) {
      lines.push(`- \`${f.path}\` (+${f.additions} / -${f.deletions})`);
    }
  }
  return lines.join('\n');
}
