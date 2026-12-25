import {
  buildGitDateArgs,
  filterCommitsByDate,
  formatDateFilterMeta,
  getCommitTimestamp,
  getIsoTimestamp,
  isTimestampInRange
} from './date-filter.js';
import { git } from './git-executor.js';
import {
  COMMIT_LOG_FORMAT,
  compareSemverDesc,
  parseFullCommit,
  parseNameStatusZ,
  parseNumstatZ,
  parsePatchIds,
  parseUnifiedDiff,
  RS,
  US
} from './git-parser.js';
import { assertSafeGitRef, assertSafeRepoFilePath, assertSafeSingleGitRef } from './security.js';

const CONFIG_FILE_PATTERN = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|pyproject\.toml|requirements.*\.txt|Gemfile|Gemfile\.lock|composer\.json|pom\.xml|build\.gradle|\.env\.example|Dockerfile|docker-compose\.ya?ml|tsconfig\.json|\.github\/workflows\/.*|\.gitlab-ci\.yml)$/i;

export function classifyBranch(name, categories) {
  const short = name.includes('/') ? name.slice(name.indexOf('/') + 1) : name;
  const candidate = name.replace(/^origin\//, '').replace(/^upstream\//, '');
  for (const cat of categories) {
    try {
      const re = new RegExp(cat.pattern, 'i');
      if (re.test(candidate) || re.test(short)) {
        return { id: cat.id, label: cat.label, color: cat.color };
      }
    } catch {
      // Ignore malformed user regex
    }
  }
  return { id: 'other', label: 'Other', color: '#94A3B8' };
}

/**
 * Computes repository overview metrics strictly from indexed Git data + optional provider data.
 * Never fabricates missing information and strictly distinguishes merge commits from merge requests.
 */
export function computeOverview(indexEntry, { providerData = null, branchCategories = [], privacyMode = false, dateFilter = null } = {}) {
  const { commits: allCommits, inspection, truncated, indexedAt, fromCache, indexDurationMs } = indexEntry;
  const commits = filterCommitsByDate(allCommits, dateFilter);
  const totalCommits = commits.length;
  let mergeCommits = 0;
  let octopusMerges = 0;
  let rootCommits = 0;

  let firstCommit = null;
  let latestCommit = null;

  const contributorMap = new Map();
  const monthlyBuckets = new Map();
  const dailyHeatmap = new Map(); // YYYY-MM-DD -> count

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    if (c.parents.length >= 2) mergeCommits++;
    if (c.parents.length >= 3) octopusMerges++;
    if (c.parents.length === 0) rootCommits++;

    if (!latestCommit || c.commitTime > latestCommit.commitTime) latestCommit = c;
    if (!firstCommit || c.commitTime < firstCommit.commitTime) firstCommit = c;

    // Contributor key (mailmap normalized during indexing when .mailmap exists)
    const key = (c.authorEmail || c.authorName || 'unknown').toLowerCase();
    let contrib = contributorMap.get(key);
    if (!contrib) {
      contrib = {
        name: c.authorName || 'Unknown',
        email: privacyMode ? null : (c.authorEmail || ''),
        commits: 0,
        firstTime: c.commitTime,
        lastTime: c.commitTime,
        firstDate: c.commitDate,
        lastDate: c.commitDate
      };
      contributorMap.set(key, contrib);
    }
    contrib.commits++;
    if (c.commitTime < contrib.firstTime) { contrib.firstTime = c.commitTime; contrib.firstDate = c.commitDate; }
    if (c.commitTime > contrib.lastTime) { contrib.lastTime = c.commitTime; contrib.lastDate = c.commitDate; }

    // Activity timeline (YYYY-MM)
    if (c.commitDate && c.commitDate.length >= 7) {
      const month = c.commitDate.slice(0, 7);
      monthlyBuckets.set(month, (monthlyBuckets.get(month) || 0) + 1);
    }
    // Heatmap (YYYY-MM-DD in UTC, consistent with the 52-week window keys below)
    if (c.commitTime > 0) {
      const day = new Date(c.commitTime * 1000).toISOString().slice(0, 10);
      dailyHeatmap.set(day, (dailyHeatmap.get(day) || 0) + 1);
    } else if (c.commitDate && c.commitDate.length >= 10) {
      const day = c.commitDate.slice(0, 10);
      dailyHeatmap.set(day, (dailyHeatmap.get(day) || 0) + 1);
    }
  }

  const timeline = Array.from(monthlyBuckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([month, count]) => ({ month, count }));

  const topContributors = Array.from(contributorMap.values())
    .sort((a, b) => b.commits - a.commits)
    .slice(0, 12);

  // Branch summary by category
  const branchCategoryCounts = {};
  for (const b of inspection.localBranches) {
    const cat = classifyBranch(b.name, branchCategories);
    branchCategoryCounts[cat.id] = branchCategoryCounts[cat.id] || { ...cat, count: 0 };
    branchCategoryCounts[cat.id].count++;
  }

  const filteredTags = dateFilter?.active
    ? inspection.tags.filter(t => {
        const ts = getIsoTimestamp(t.taggerDate || t.creatorDate);
        if (ts !== null) return isTimestampInRange(ts, dateFilter);
        const idx = indexEntry.shaIndex.get(t.targetSha);
        return idx !== undefined ? isTimestampInRange(getCommitTimestamp(allCommits[idx]), dateFilter) : false;
      })
    : inspection.tags;

  const annotatedTags = filteredTags.filter(t => t.isAnnotatedTag).length;
  const lightweightTags = filteredTags.length - annotatedTags;

  const sortedTags = [...filteredTags].sort((a, b) => {
    const sv = compareSemverDesc(a.semver, b.semver);
    if (sv !== 0) return sv;
    return (b.creatorDate || '').localeCompare(a.creatorDate || '');
  });

  const filteredMRs = providerData
    ? (dateFilter?.active
      ? (providerData.mergeRequests || []).filter(mr => isTimestampInRange(getIsoTimestamp(mr.mergedAt || mr.createdAt), dateFilter))
      : (providerData.mergeRequests || []))
    : null;
  const filteredReleases = providerData
    ? (dateFilter?.active
      ? (providerData.releases || []).filter(r => isTimestampInRange(getIsoTimestamp(r.publishedAt || r.createdAt), dateFilter))
      : (providerData.releases || []))
    : null;

  // Heatmap window (last 52 weeks ending at latest commit or filter end / today)
  const heatmap = [];
  if (commits.length > 0) {
    const endDate = latestCommit?.commitTime > 0
      ? new Date(latestCommit.commitTime * 1000)
      : (latestCommit?.commitDate ? new Date(latestCommit.commitDate) : new Date());
    for (let d = 363; d >= 0; d--) {
      const dt = new Date(endDate.getTime() - d * 86400000);
      const key = dt.toISOString().slice(0, 10);
      heatmap.push({ date: key, count: dailyHeatmap.get(key) || 0 });
    }
  }

  // Age based strictly on available indexed history
  let ageDays = null;
  if (firstCommit && latestCommit && latestCommit.commitTime >= firstCommit.commitTime) {
    ageDays = Math.max(0, Math.round((latestCommit.commitTime - firstCommit.commitTime) / 86400));
  }

  const recentSignificant = commits
    .filter(c => c.parents.length >= 2 || (indexEntry.refsBySha.get(c.sha)?.some(r => r.kind === 'tag')))
    .slice(0, 10)
    .map(c => ({
      sha: c.sha,
      subject: c.subject,
      authorName: c.authorName,
      commitDate: c.commitDate,
      parentsCount: c.parents.length,
      refs: indexEntry.refsBySha.get(c.sha) || []
    }));

  return {
    totalCommits,
    totalIndexedCommits: allCommits.length,
    totalRepoCommits: inspection.commitCount,
    truncated,
    localBranches: inspection.localBranches.length,
    remoteBranches: inspection.remoteBranches.length,
    mergeCommits,
    octopusMerges,
    rootCommits,
    totalTags: filteredTags.length,
    totalRepoTags: inspection.tags.length,
    annotatedTags,
    lightweightTags,
    totalContributors: contributorMap.size,
    firstCommitDate: firstCommit?.commitDate || null,
    latestCommitDate: latestCommit?.commitDate || null,
    ageDays,
    currentBranch: inspection.currentBranch,
    detachedHead: inspection.detachedHead,
    defaultBranch: inspection.defaultBranch,
    defaultBranchSource: inspection.defaultBranchSource,
    isShallow: inspection.isShallow,
    isBare: inspection.isBare,
    isWorktree: inspection.isWorktree,
    objectFormat: inspection.objectFormat,
    hasMailmap: inspection.hasMailmap,
    providerConnected: Boolean(providerData),
    providerType: providerData?.providerType || null,
    mergeRequestsCount: filteredMRs ? filteredMRs.length : null,
    providerReleasesCount: filteredReleases ? filteredReleases.length : null,
    timeline,
    heatmap,
    topContributors,
    branchCategories: Object.values(branchCategoryCounts).sort((a, b) => b.count - a.count),
    recentTags: sortedTags.slice(0, 10),
    recentSignificant,
    dateFilter: formatDateFilterMeta(dateFilter),
    indexedAt,
    fromCache,
    indexDurationMs
  };
}

/**
 * Computes top frequently modified files & directories over a recent commit window
 * or within a specific date/time filter when `indexEntry` and `dateFilter` are provided.
 */
export async function computeFileHotspots(repoPath, {
  limitCommits = 300,
  limitFiles = 20,
  indexEntry = null,
  dateFilter = null
} = {}) {
  let res;
  let sampledCommits = limitCommits;
  let matchedCommits = null;
  const filtered = Boolean(dateFilter?.active);

  if (filtered && indexEntry) {
    const matched = filterCommitsByDate(indexEntry.commits, dateFilter);
    matchedCommits = matched.length;
    if (matched.length === 0) {
      return { files: [], directories: [], sampledCommits: 0, matchedCommits: 0, filtered: true, dateFilter: formatDateFilterMeta(dateFilter) };
    }
    const shas = matched.slice(0, Math.max(limitCommits, 2000)).map(c => c.sha);
    sampledCommits = shas.length;
    res = await git.exec(repoPath, [
      'log', '--no-walk', '--stdin', '--name-only', '--no-renames', '--pretty=format:'
    ], { stdin: shas.join('\n') + '\n', allowNonZero: true, maxBuffer: 24 * 1024 * 1024 });
  } else {
    res = await git.exec(repoPath, [
      'log', `-n`, String(limitCommits),
      '--name-only', '--no-renames', '--pretty=format:', '--all'
    ], { allowNonZero: true, maxBuffer: 24 * 1024 * 1024 });
  }

  if (res.exitCode !== 0) {
    return { files: [], directories: [], sampledCommits, matchedCommits, filtered, dateFilter: formatDateFilterMeta(dateFilter) };
  }

  const fileCounts = new Map();
  const dirCounts = new Map();
  for (const raw of res.stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    fileCounts.set(line, (fileCounts.get(line) || 0) + 1);
    const parts = line.split('/');
    const dir = parts.length > 1 ? parts.slice(0, -1).join('/') : '.';
    dirCounts.set(dir, (dirCounts.get(dir) || 0) + 1);
  }

  const files = Array.from(fileCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limitFiles)
    .map(([path, touches]) => ({ path, touches }));

  const directories = Array.from(dirCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([path, touches]) => ({ path, touches }));

  return { files, directories, sampledCommits, matchedCommits, filtered, dateFilter: formatDateFilterMeta(dateFilter) };
}

/**
 * Full commit detail inspection including changed files, stats, and optional file diff.
 */
export async function inspectCommit(repoPath, sha, { refsBySha = new Map(), providerData = null, includeDiff = false, filePath = null } = {}) {
  const safeSha = assertSafeGitRef(sha, 'commit SHA');
  const showMeta = await git.exec(repoPath, [
    'show', '--no-patch', '--use-mailmap',
    `--format=${COMMIT_LOG_FORMAT}`,
    safeSha
  ]);
  const commit = parseFullCommit(showMeta.stdout);
  if (!commit) throw new Error(`Commit not found: ${safeSha}`);

  // Parent-relative file stats (`-m --first-parent` for merge commits gives clear summary)
  const statArgs = commit.parents.length === 0
    ? ['diff-tree', '--root', '--numstat', '-z', '-M', '--no-commit-id', safeSha]
    : commit.parents.length > 1
      ? ['diff-tree', '-m', '--first-parent', '--numstat', '-z', '-M', '--no-commit-id', safeSha]
      : ['diff-tree', '--numstat', '-z', '-M', '--no-commit-id', safeSha];

  const statusArgs = commit.parents.length === 0
    ? ['diff-tree', '--root', '--name-status', '-z', '-M', '--no-commit-id', safeSha]
    : commit.parents.length > 1
      ? ['diff-tree', '-m', '--first-parent', '--name-status', '-z', '-M', '--no-commit-id', safeSha]
      : ['diff-tree', '--name-status', '-z', '-M', '--no-commit-id', safeSha];

  const [numRes, statusRes] = await Promise.all([
    git.exec(repoPath, statArgs, { allowNonZero: true }),
    git.exec(repoPath, statusArgs, { allowNonZero: true })
  ]);

  const numstats = numRes.exitCode === 0 ? parseNumstatZ(numRes.stdout) : [];
  const statuses = statusRes.exitCode === 0 ? parseNameStatusZ(statusRes.stdout) : [];
  const statusMap = new Map(statuses.map(s => [s.path, s]));

  let additions = 0;
  let deletions = 0;
  const files = numstats.map(f => {
    additions += f.additions;
    deletions += f.deletions;
    const st = statusMap.get(f.path);
    return {
      ...f,
      status: st?.status || (f.renamed ? 'renamed' : 'modified'),
      similarity: st?.similarity || null,
      oldPath: f.oldPath || st?.oldPath || null
    };
  });

  // Associated merge requests from provider metadata (strict evidence only)
  const mergeRequests = (providerData?.mergeRequests || []).filter(mr =>
    mr.mergeCommitSha === commit.sha ||
    (mr.commitShas || []).includes(commit.sha)
  );

  let diff = null;
  if (includeDiff) {
    const diffArgs = commit.parents.length === 0
      ? ['show', '--format=', '-M', '--patch', '--unified=3', safeSha]
      : ['diff', '-M', '--unified=3', `${commit.parents[0]}`, safeSha];
    if (filePath) {
      diffArgs.push('--', assertSafeRepoFilePath(filePath));
    }
    const diffRes = await git.exec(repoPath, diffArgs, { allowNonZero: true, maxBuffer: 4 * 1024 * 1024 });
    if (diffRes.exitCode === 0) {
      diff = parseUnifiedDiff(diffRes.stdout);
    }
  }

  return {
    ...commit,
    refs: refsBySha.get(commit.sha) || [],
    stats: { filesChanged: files.length, additions, deletions },
    files,
    mergeRequests,
    diff
  };
}

/**
 * Computes ahead/behind, merge-base, and reachability for all branches relative to a base ref.
 */
export async function analyzeBranches(indexEntry, repoPath, { baseRef = null, branchCategories = [], providerData = null, dateFilter = null } = {}) {
  const { inspection, shaIndex } = indexEntry;
  const resolvedBase = baseRef || inspection.defaultBranch || inspection.currentBranch || inspection.localBranches[0]?.name || null;
  const gitDateArgs = buildGitDateArgs(dateFilter);
  const totalCommitsInRange = dateFilter?.active ? filterCommitsByDate(indexEntry.commits, dateFilter).length : indexEntry.commits.length;

  const branches = [...inspection.localBranches, ...inspection.remoteBranches.filter(r => !r.symref)];
  const results = [];

  for (const br of branches.slice(0, 120)) {
    const tipCommit = shaIndex.has(br.targetSha) ? indexEntry.commits[shaIndex.get(br.targetSha)] : null;
    let ahead = null;
    let behind = null;
    let mergeBase = null;
    let mergedIntoBase = false;
    let commitsInRange = null;

    if (resolvedBase && br.name !== resolvedBase) {
      try {
        const safeBase = assertSafeSingleGitRef(resolvedBase, 'base ref');
        const safeTarget = assertSafeSingleGitRef(br.fullName, 'branch');
        const tasks = [
          git.exec(repoPath, ['rev-list', '--left-right', '--count', `${safeBase}...${safeTarget}`], { allowNonZero: true }),
          git.exec(repoPath, ['merge-base', safeBase, safeTarget], { allowNonZero: true })
        ];
        if (dateFilter?.active) {
          tasks.push(git.exec(repoPath, ['rev-list', '--count', ...gitDateArgs, safeTarget], { allowNonZero: true }));
        }
        const [abRes, mbRes, rangeRes] = await Promise.all(tasks);
        if (abRes.exitCode === 0) {
          const [bStr, aStr] = abRes.stdout.trim().split(/\s+/);
          behind = Number(bStr) || 0;
          ahead = Number(aStr) || 0;
          mergedIntoBase = ahead === 0;
        }
        if (mbRes.exitCode === 0) {
          mergeBase = mbRes.stdout.trim() || null;
        }
        if (rangeRes && rangeRes.exitCode === 0) {
          commitsInRange = Number(rangeRes.stdout.trim()) || 0;
        }
      } catch { /* ignore */ }
    } else if (resolvedBase && br.name === resolvedBase) {
      ahead = 0;
      behind = 0;
      mergeBase = br.targetSha;
      mergedIntoBase = true;
      if (dateFilter?.active) {
        try {
          const safeTarget = assertSafeSingleGitRef(br.fullName, 'branch');
          const rangeRes = await git.exec(repoPath, ['rev-list', '--count', ...gitDateArgs, safeTarget], { allowNonZero: true });
          if (rangeRes.exitCode === 0) commitsInRange = Number(rangeRes.stdout.trim()) || 0;
        } catch { /* ignore */ }
      }
    }

    const associatedMRs = (providerData?.mergeRequests || []).filter(mr =>
      (mr.sourceBranch === br.name || mr.targetBranch === br.name) &&
      (!dateFilter?.active || isTimestampInRange(getIsoTimestamp(mr.mergedAt || mr.createdAt), dateFilter))
    );

    results.push({
      name: br.name,
      fullName: br.fullName,
      kind: br.kind,
      tipSha: br.targetSha,
      upstream: br.upstreamShort,
      isCurrent: br.name === inspection.currentBranch,
      isDefault: br.name === inspection.defaultBranch,
      category: classifyBranch(br.name, branchCategories),
      lastCommit: tipCommit ? {
        sha: tipCommit.sha,
        subject: tipCommit.subject,
        authorName: tipCommit.authorName,
        commitDate: tipCommit.commitDate,
        commitTime: tipCommit.commitTime
      } : null,
      ahead,
      behind,
      mergeBase,
      mergedIntoBase,
      commitsInRange,
      mergeRequestsCount: associatedMRs.length,
      metadataNote: 'Tip and commit date are verified Git facts. Branch creation date is not stored by Git.'
    });
  }

  return {
    baseRef: resolvedBase,
    defaultBranch: inspection.defaultBranch,
    defaultBranchSource: inspection.defaultBranchSource,
    totalCommitsInRange,
    dateFilter: formatDateFilterMeta(dateFilter),
    branches: results.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.kind !== b.kind) return a.kind === 'local' ? -1 : 1;
      return (b.lastCommit?.commitTime || 0) - (a.lastCommit?.commitTime || 0);
    })
  };
}

/**
 * Compares any two refs/commits/tags within the same repository.
 * Distinguishes exact commit identity from optional patch-equivalence analysis (`git patch-id`).
 */
export async function compareRefs(repoPath, refA, refB, {
  providerData = null,
  includePatchEquivalence = false,
  includeDiff = false,
  maxCommits = 500,
  dateFilter = null
} = {}) {
  const safeA = assertSafeSingleGitRef(refA, 'from ref');
  const safeB = assertSafeSingleGitRef(refB, 'to ref');
  const fetchLimit = dateFilter?.active ? Math.max(maxCommits, 5000) : maxCommits;

  const [shaARes, shaBRes, mbRes] = await Promise.all([
    git.exec(repoPath, ['rev-parse', '--verify', `${safeA}^{commit}`]),
    git.exec(repoPath, ['rev-parse', '--verify', `${safeB}^{commit}`]),
    git.exec(repoPath, ['merge-base', safeA, safeB], { allowNonZero: true })
  ]);

  const shaA = shaARes.stdout.trim();
  const shaB = shaBRes.stdout.trim();
  const mergeBase = mbRes.exitCode === 0 ? mbRes.stdout.trim() : null;

  const [onlyARes, onlyBRes, numRes, statusRes] = await Promise.all([
    git.exec(repoPath, ['log', `-n`, String(fetchLimit), '--use-mailmap', `--format=${COMMIT_LOG_FORMAT}`, `${safeB}..${safeA}`]),
    git.exec(repoPath, ['log', `-n`, String(fetchLimit), '--use-mailmap', `--format=${COMMIT_LOG_FORMAT}`, `${safeA}..${safeB}`]),
    git.exec(repoPath, ['diff', '--numstat', '-z', '-M', safeA, safeB], { allowNonZero: true }),
    git.exec(repoPath, ['diff', '--name-status', '-z', '-M', safeA, safeB], { allowNonZero: true })
  ]);

  const parseCommitList = (raw) => raw.split(RS)
    .map(r => r.replace(/^\n+/, ''))
    .filter(Boolean)
    .map(r => {
      const f = r.split(US);
      if (f.length < 14) return null;
      return {
        sha: f[0].trim(),
        parents: f[1] ? f[1].trim().split(/\s+/).filter(Boolean) : [],
        authorName: f[2],
        authorEmail: f[3],
        authorDate: f[6],
        commitDate: f[10],
        commitTime: Number(f[11]) || 0,
        subject: f[12].trim()
      };
    }).filter(Boolean);

  const rawExclusiveA = parseCommitList(onlyARes.stdout);
  const rawExclusiveB = parseCommitList(onlyBRes.stdout);
  const exclusiveA = filterCommitsByDate(rawExclusiveA, dateFilter).slice(0, maxCommits);
  const exclusiveB = filterCommitsByDate(rawExclusiveB, dateFilter).slice(0, maxCommits);

  // Shared count relative to merge base
  let sharedCount = 0;
  if (mergeBase) {
    const cnt = await git.exec(repoPath, ['rev-list', '--count', mergeBase], { allowNonZero: true });
    if (cnt.exitCode === 0) sharedCount = Number(cnt.stdout.trim()) || 0;
  }

  const numstats = numRes.exitCode === 0 ? parseNumstatZ(numRes.stdout) : [];
  const statuses = statusRes.exitCode === 0 ? parseNameStatusZ(statusRes.stdout) : [];
  const statusMap = new Map(statuses.map(s => [s.path, s]));

  let additions = 0;
  let deletions = 0;
  const dirMap = new Map();
  const files = numstats.map(f => {
    additions += f.additions;
    deletions += f.deletions;
    const st = statusMap.get(f.path);
    const dir = f.path.includes('/') ? f.path.split('/').slice(0, -1).join('/') : '.';
    dirMap.set(dir, (dirMap.get(dir) || 0) + f.additions + f.deletions);
    return {
      ...f,
      status: st?.status || (f.renamed ? 'renamed' : 'modified'),
      similarity: st?.similarity || null
    };
  });

  const configChanges = files.filter(f => CONFIG_FILE_PATTERN.test(f.path));

  // Contributors in B (introduced since A, honoring dateFilter)
  const contribMap = new Map();
  let mergeCommitCount = 0;
  for (const c of exclusiveB) {
    if (c.parents.length >= 2) mergeCommitCount++;
    const key = (c.authorEmail || c.authorName).toLowerCase();
    const cur = contribMap.get(key) || { name: c.authorName, email: c.authorEmail, commits: 0 };
    cur.commits++;
    contribMap.set(key, cur);
  }

  // Associated merge requests introduced in A..B
  const introducedSet = new Set(exclusiveB.map(c => c.sha));
  const mergeRequests = (providerData?.mergeRequests || []).filter(mr =>
    (mr.mergeCommitSha && introducedSet.has(mr.mergeCommitSha)) ||
    (mr.commitShas || []).some(s => introducedSet.has(s))
  );

  // Optional heuristic patch-equivalence analysis (`git patch-id --stable`)
  let patchEquivalence = null;
  if (includePatchEquivalence && exclusiveA.length > 0 && exclusiveB.length > 0) {
    try {
      const [patchesA, patchesB] = await Promise.all([
        git.exec(repoPath, ['log', '-p', '-n', '100', '--no-merges', '--format=commit %H', `${safeB}..${safeA}`], { maxBuffer: 16 * 1024 * 1024 }),
        git.exec(repoPath, ['log', '-p', '-n', '100', '--no-merges', '--format=commit %H', `${safeA}..${safeB}`], { maxBuffer: 16 * 1024 * 1024 })
      ]);
      const [idsA, idsB] = await Promise.all([
        git.computePatchIds(repoPath, patchesA.stdout),
        git.computePatchIds(repoPath, patchesB.stdout)
      ]);
      const mapA = parsePatchIds(idsA.stdout);
      const mapB = parsePatchIds(idsB.stdout);
      const equivalentPairs = [];
      for (const [pid, shasA] of mapA.entries()) {
        if (mapB.has(pid)) {
          equivalentPairs.push({ patchId: pid, fromShas: shasA, toShas: mapB.get(pid) });
        }
      }
      patchEquivalence = {
        method: 'git patch-id --stable (heuristic diff equivalence, not proof of identical history)',
        equivalentCount: equivalentPairs.length,
        pairs: equivalentPairs.slice(0, 50)
      };
    } catch {
      patchEquivalence = { error: 'Patch-equivalence analysis exceeded limit or failed', equivalentCount: 0, pairs: [] };
    }
  }

  let diff = null;
  if (includeDiff) {
    const diffRes = await git.exec(repoPath, ['diff', '-M', '--unified=3', safeA, safeB], { allowNonZero: true, maxBuffer: 4 * 1024 * 1024 });
    if (diffRes.exitCode === 0) diff = parseUnifiedDiff(diffRes.stdout).slice(0, 60);
  }

  return {
    fromRef: refA,
    toRef: refB,
    fromSha: shaA,
    toSha: shaB,
    mergeBase,
    sharedCommitCount: sharedCount,
    exclusiveFrom: exclusiveA,
    exclusiveTo: exclusiveB,
    unfilteredExclusiveFromCount: rawExclusiveA.length,
    unfilteredCommitCount: rawExclusiveB.length,
    commits: exclusiveB, // Alias for release comparison view
    commitCount: exclusiveB.length,
    mergeCommitCount,
    contributors: Array.from(contribMap.values()).sort((a, b) => b.commits - a.commits),
    mergeRequests,
    stats: { filesChanged: files.length, additions, deletions },
    files,
    directories: Array.from(dirMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([dir, churn]) => ({ dir, churn })),
    configChanges,
    patchEquivalence,
    diff,
    dateFilter: formatDateFilterMeta(dateFilter)
  };
}

/**
 * Rich contributor insights including collaboration matrix on shared top files.
 */
export async function computeContributorInsights(indexEntry, repoPath, {
  providerData = null,
  privacyMode = false,
  sampleCommits = 250,
  dateFilter = null
} = {}) {
  const allCommits = indexEntry.commits;
  const commits = filterCommitsByDate(allCommits, dateFilter);
  const map = new Map();

  for (const c of commits) {
    const key = (c.authorEmail || c.authorName || 'unknown').toLowerCase();
    let entry = map.get(key);
    if (!entry) {
      entry = {
        key,
        name: c.authorName || 'Unknown',
        email: privacyMode ? null : (c.authorEmail || ''),
        commits: 0,
        merges: 0,
        firstTime: c.commitTime,
        lastTime: c.commitTime,
        firstDate: c.commitDate,
        lastDate: c.commitDate,
        monthly: {},
        topFiles: {},
        mergeRequests: 0
      };
      map.set(key, entry);
    }
    entry.commits++;
    if (c.parents.length >= 2) entry.merges++;
    if (c.commitTime < entry.firstTime) { entry.firstTime = c.commitTime; entry.firstDate = c.commitDate; }
    if (c.commitTime > entry.lastTime) { entry.lastTime = c.commitTime; entry.lastDate = c.commitDate; }
    if (c.commitDate?.length >= 7) {
      const m = c.commitDate.slice(0, 7);
      entry.monthly[m] = (entry.monthly[m] || 0) + 1;
    }
  }

  // Attach provider MR counts if available
  for (const mr of (providerData?.mergeRequests || [])) {
    if (dateFilter?.active && !isTimestampInRange(getIsoTimestamp(mr.mergedAt || mr.createdAt), dateFilter)) continue;
    const mrEmail = (mr.author?.email || '').toLowerCase();
    const mrName = (mr.author?.name || mr.author?.username || '').toLowerCase();
    for (const entry of map.values()) {
      if ((mrEmail && entry.key === mrEmail) || (mrName && entry.name.toLowerCase() === mrName)) {
        entry.mergeRequests++;
        break;
      }
    }
  }

  // Sample recent commits (or matching non-merge commits when dateFilter is active)
  // to compute file ownership hints & collaboration pairs
  const fileAuthors = new Map(); // file -> Map<authorKey, count>
  let actualSampled = sampleCommits;
  try {
    let logRes = null;
    if (dateFilter?.active) {
      const nonMergeShas = commits.filter(c => c.parents.length < 2).slice(0, sampleCommits).map(c => c.sha);
      actualSampled = nonMergeShas.length;
      if (nonMergeShas.length > 0) {
        logRes = await git.exec(repoPath, [
          'log', '--no-walk', '--stdin', '--use-mailmap', '--name-only',
          `--format=${RS}%aE${US}%aN`
        ], { stdin: nonMergeShas.join('\n') + '\n', allowNonZero: true, maxBuffer: 16 * 1024 * 1024 });
      }
    } else {
      logRes = await git.exec(repoPath, [
        'log', `-n`, String(sampleCommits), '--use-mailmap', '--no-merges', '--name-only',
        `--format=${RS}%aE${US}%aN`
      ], { allowNonZero: true, maxBuffer: 16 * 1024 * 1024 });
    }
    if (logRes && logRes.exitCode === 0) {
      for (const block of logRes.stdout.split(RS)) {
        const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (lines.length < 2) continue;
        const [rawEmail, rawName] = lines[0].split(US);
        const key = (rawEmail || rawName || 'unknown').toLowerCase();
        const entry = map.get(key);
        for (let i = 1; i < lines.length; i++) {
          const fp = lines[i];
          if (entry) entry.topFiles[fp] = (entry.topFiles[fp] || 0) + 1;
          if (!fileAuthors.has(fp)) fileAuthors.set(fp, new Map());
          const fm = fileAuthors.get(fp);
          fm.set(key, (fm.get(key) || 0) + 1);
        }
      }
    }
  } catch { /* non-fatal */ }

  // Collaboration pairs (authors modifying the same files)
  const pairCounts = new Map();
  for (const [, authors] of fileAuthors.entries()) {
    const keys = Array.from(authors.keys());
    if (keys.length < 2 || keys.length > 20) continue;
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const a = keys[i] < keys[j] ? keys[i] : keys[j];
        const b = keys[i] < keys[j] ? keys[j] : keys[i];
        const pk = `${a}||${b}`;
        pairCounts.set(pk, (pairCounts.get(pk) || 0) + 1);
      }
    }
  }

  const contributors = Array.from(map.values())
    .sort((a, b) => b.commits - a.commits)
    .map(c => ({
      ...c,
      topFiles: Object.entries(c.topFiles).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([path, touches]) => ({ path, touches }))
    }));

  const collaborations = Array.from(pairCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([pk, sharedFiles]) => {
      const [a, b] = pk.split('||');
      return {
        authorA: map.get(a)?.name || a,
        authorB: map.get(b)?.name || b,
        sharedFiles
      };
    });

  return {
    contributors,
    collaborations,
    totalCommits: commits.length,
    totalIndexedCommits: allCommits.length,
    mailmapUsed: indexEntry.inspection.hasMailmap,
    privacyMode,
    sampledCommits: actualSampled,
    dateFilter: formatDateFilterMeta(dateFilter),
    disclaimer: 'Commit counts and lines changed reflect repository activity only, not individual engineering productivity or impact.'
  };
}
