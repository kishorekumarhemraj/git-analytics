import {
  formatDateFilterMeta,
  getCommitTimestamp,
  getIsoTimestamp,
  isTimestampInRange,
  mergeDateBounds,
  parseDateTimeBound
} from './date-filter.js';
import { git } from './git-executor.js';
import { assertSafeGitRef, assertSafeRepoFilePath } from './security.js';

/**
 * Parses structured global search queries like:
 *   author:john branch:main after:2026-01-01 before:2026-12-31 tag:v2.0 type:merge file:src/auth/ mr:124 refactor
 */
export function parseSearchQuery(rawQuery) {
  const filters = {
    text: [],
    authors: [],
    branches: [],
    tags: [],
    releases: [],
    types: [],
    files: [],
    mrs: [],
    after: null,
    before: null
  };
  if (!rawQuery || typeof rawQuery !== 'string') return filters;

  const tokenRegex = /([a-z]+):(?:"([^"]+)"|'([^']+)'|(\S+))|(?:"([^"]+)"|'([^']+)'|(\S+))/gi;
  let match;
  while ((match = tokenRegex.exec(rawQuery)) !== null) {
    const key = match[1]?.toLowerCase();
    const val = match[2] ?? match[3] ?? match[4];
    const bare = match[5] ?? match[6] ?? match[7];

    if (key && val !== undefined) {
      switch (key) {
        case 'author':
        case 'committer':
          filters.authors.push(val.toLowerCase());
          break;
        case 'branch':
        case 'ref':
          filters.branches.push(val);
          break;
        case 'tag':
          filters.tags.push(val.toLowerCase());
          break;
        case 'release':
          filters.releases.push(val.toLowerCase());
          break;
        case 'type':
          filters.types.push(val.toLowerCase());
          break;
        case 'file':
        case 'path':
          filters.files.push(val);
          break;
        case 'mr':
        case 'pr':
          filters.mrs.push(val.replace(/^#/, ''));
          break;
        case 'after':
        case 'since': {
          const ts = parseDateTimeBound(val, 'since', { allowLoose: true });
          if (ts !== null && !Number.isNaN(ts)) filters.after = ts;
          break;
        }
        case 'before':
        case 'until': {
          const ts = parseDateTimeBound(val, 'until', { allowLoose: true });
          if (ts !== null && !Number.isNaN(ts)) filters.before = ts;
          break;
        }
        default:
          filters.text.push(`${key}:${val}`.toLowerCase());
      }
    } else if (bare) {
      filters.text.push(bare.toLowerCase());
    }
  }
  return filters;
}

/**
 * Searches indexed commits, refs, tags, releases, and merge requests.
 * Supports git-backed `branch:` reachability and `file:` path filters.
 */
export async function executeSearch(indexEntry, repoPath, rawQuery, {
  providerData = null,
  limit = 100,
  dateFilter = null
} = {}) {
  const started = performance.now();
  const filters = parseSearchQuery(rawQuery);
  const { commits, refsBySha, inspection, shaIndex } = indexEntry;

  const effectiveDate = mergeDateBounds(
    { since: filters.after, until: filters.before },
    dateFilter
  );

  const hasFilters =
    filters.text.length > 0 ||
    filters.authors.length > 0 ||
    filters.branches.length > 0 ||
    filters.tags.length > 0 ||
    filters.releases.length > 0 ||
    filters.types.length > 0 ||
    filters.files.length > 0 ||
    filters.mrs.length > 0 ||
    effectiveDate.active;

  if (!hasFilters) {
    return {
      query: rawQuery,
      filters,
      dateFilter: formatDateFilterMeta(effectiveDate),
      durationMs: 0,
      totalMatches: 0,
      commits: [],
      refs: [],
      mergeRequests: [],
      releases: []
    };
  }

  // Optional branch reachability filter via git rev-list
  let branchShaSet = null;
  if (filters.branches.length > 0) {
    branchShaSet = new Set();
    for (const br of filters.branches) {
      try {
        const safeBr = assertSafeGitRef(br, 'branch');
        const res = await git.exec(repoPath, ['rev-list', safeBr], { allowNonZero: true });
        if (res.exitCode === 0) {
          for (const line of res.stdout.split(/\r?\n/)) {
            if (line) branchShaSet.add(line);
          }
        }
      } catch { /* ignore unknown ref */ }
    }
  }

  // Optional file path filter via git log -- <path>
  let fileShaSet = null;
  if (filters.files.length > 0) {
    fileShaSet = new Set();
    for (const fp of filters.files) {
      try {
        const safeFp = assertSafeRepoFilePath(fp);
        if (!safeFp) continue;
        const res = await git.exec(repoPath, ['log', '--all', '--format=%H', '--', safeFp], { allowNonZero: true });
        if (res.exitCode === 0) {
          for (const line of res.stdout.split(/\r?\n/)) {
            if (line) fileShaSet.add(line);
          }
        }
      } catch { /* ignore unsafe path */ }
    }
  }

  // Tag target SHAs
  let tagShaSet = null;
  if (filters.tags.length > 0) {
    tagShaSet = new Set();
    for (const t of inspection.tags) {
      if (filters.tags.some(q => t.name.toLowerCase().includes(q))) {
        tagShaSet.add(t.targetSha);
      }
    }
  }

  // Release target SHAs
  let releaseShaSet = null;
  const providerReleases = providerData?.releases || [];
  if (filters.releases.length > 0) {
    releaseShaSet = new Set();
    for (const rel of providerReleases) {
      if (filters.releases.some(q =>
        (rel.tagName || '').toLowerCase().includes(q) ||
        (rel.name || '').toLowerCase().includes(q)
      )) {
        const tag = inspection.tags.find(t => t.name === rel.tagName);
        if (tag) releaseShaSet.add(tag.targetSha);
      }
    }
  }

  // MR commit SHAs
  const providerMRs = providerData?.mergeRequests || [];
  let mrShaSet = null;
  const matchingMRs = [];
  for (const mr of providerMRs) {
    const matchesNumber = filters.mrs.length === 0 || filters.mrs.some(n => String(mr.number) === n || String(mr.number).includes(n));
    const matchesAuthor = filters.authors.length === 0 || filters.authors.some(a =>
      (mr.author?.name || '').toLowerCase().includes(a) || (mr.author?.username || '').toLowerCase().includes(a)
    );
    const matchesText = filters.text.length === 0 || filters.text.every(t =>
      (mr.title || '').toLowerCase().includes(t) ||
      (mr.description || '').toLowerCase().includes(t) ||
      String(mr.number).includes(t) ||
      (mr.sourceBranch || '').toLowerCase().includes(t)
    );
    const matchesDate = !effectiveDate.active || isTimestampInRange(getIsoTimestamp(mr.mergedAt || mr.createdAt), effectiveDate);
    if (matchesNumber && matchesAuthor && matchesText && matchesDate) {
      matchingMRs.push(mr);
    }
  }
  if (filters.mrs.length > 0) {
    mrShaSet = new Set();
    for (const mr of matchingMRs) {
      if (mr.mergeCommitSha) mrShaSet.add(mr.mergeCommitSha);
      for (const sha of (mr.commitShas || [])) mrShaSet.add(sha);
    }
  }

  // Filter commits
  const matchedCommits = [];
  let totalMatches = 0;

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    if (branchShaSet && !branchShaSet.has(c.sha)) continue;
    if (fileShaSet && !fileShaSet.has(c.sha)) continue;
    if (tagShaSet && !tagShaSet.has(c.sha)) continue;
    if (releaseShaSet && !releaseShaSet.has(c.sha)) continue;
    if (mrShaSet && !mrShaSet.has(c.sha)) continue;

    if (effectiveDate.active && !isTimestampInRange(getCommitTimestamp(c), effectiveDate)) continue;

    if (filters.authors.length > 0) {
      const aName = c.authorName.toLowerCase();
      const aEmail = c.authorEmail.toLowerCase();
      if (!filters.authors.some(q => aName.includes(q) || aEmail.includes(q))) continue;
    }

    if (filters.types.length > 0) {
      const isMerge = c.parents.length > 1;
      const isOctopus = c.parents.length > 2;
      const isRoot = c.parents.length === 0;
      const isRegular = c.parents.length === 1;
      const ok = filters.types.some(t =>
        (t === 'merge' && isMerge) ||
        (t === 'octopus' && isOctopus) ||
        (t === 'root' && isRoot) ||
        (t === 'commit' && isRegular)
      );
      if (!ok) continue;
    }

    if (filters.text.length > 0) {
      const subj = c.subject.toLowerCase();
      const shaLow = c.sha.toLowerCase();
      const aName = c.authorName.toLowerCase();
      const refs = (refsBySha.get(c.sha) || []).map(r => r.name.toLowerCase()).join(' ');
      const ok = filters.text.every(q =>
        shaLow.startsWith(q) ||
        subj.includes(q) ||
        aName.includes(q) ||
        refs.includes(q)
      );
      if (!ok) continue;
    }

    totalMatches++;
    if (matchedCommits.length < limit) {
      matchedCommits.push({
        ...c,
        refs: refsBySha.get(c.sha) || []
      });
    }
  }

  // Matching refs (branches + tags)
  const matchingRefs = [];
  if (filters.text.length > 0 || filters.tags.length > 0) {
    for (const r of inspection.allRefs) {
      if (r.kind === 'stash' || r.symref) continue;
      if (effectiveDate.active) {
        const refTs = r.kind === 'tag'
          ? getIsoTimestamp(r.taggerDate || r.creatorDate)
          : null;
        if (refTs !== null) {
          if (!isTimestampInRange(refTs, effectiveDate)) continue;
        } else {
          const idx = shaIndex.get(r.targetSha);
          if (idx === undefined || !isTimestampInRange(getCommitTimestamp(commits[idx]), effectiveDate)) continue;
        }
      }
      const nameLow = r.name.toLowerCase();
      const hit = filters.text.some(q => nameLow.includes(q)) || filters.tags.some(q => r.kind === 'tag' && nameLow.includes(q));
      if (hit && matchingRefs.length < 30) {
        matchingRefs.push({
          kind: r.kind,
          name: r.name,
          fullName: r.fullName,
          targetSha: r.targetSha,
          isAnnotatedTag: r.isAnnotatedTag
        });
      }
    }
  }

  // Matching releases
  const matchingReleases = providerReleases.filter(rel => {
    if (effectiveDate.active && !isTimestampInRange(getIsoTimestamp(rel.publishedAt || rel.createdAt), effectiveDate)) {
      return false;
    }
    return filters.releases.length > 0
      ? filters.releases.some(q => (rel.tagName || '').toLowerCase().includes(q) || (rel.name || '').toLowerCase().includes(q))
      : filters.text.length > 0 && filters.text.some(q => (rel.tagName || '').toLowerCase().includes(q) || (rel.name || '').toLowerCase().includes(q));
  }).slice(0, 20);

  return {
    query: rawQuery,
    filters,
    dateFilter: formatDateFilterMeta(effectiveDate),
    durationMs: Math.round((performance.now() - started) * 100) / 100,
    totalMatches,
    commits: matchedCommits,
    refs: matchingRefs,
    mergeRequests: matchingMRs.slice(0, 30),
    releases: matchingReleases
  };
}
