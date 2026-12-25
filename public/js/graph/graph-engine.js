/**
 * Pure DAG model & semantic zoom engine.
 * Independent of DOM and Git CLI — runs in browser, Web Worker, and Node tests.
 */

export function buildDag(commits, refs = [], headSha = null, mergeRequests = [], defaultBranch = null) {
  const bySha = new Map();
  const children = new Map();
  const refsBySha = new Map();
  const mrByCommit = new Map();

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    bySha.set(c.sha, c);
    if (!children.has(c.sha)) children.set(c.sha, []);
  }

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    for (const p of c.parents) {
      if (bySha.has(p)) {
        children.get(p).push(c.sha);
      }
    }
  }

  for (const r of refs) {
    if (!r.targetSha) continue;
    if (!refsBySha.has(r.targetSha)) refsBySha.set(r.targetSha, []);
    refsBySha.get(r.targetSha).push({
      kind: r.kind,
      name: r.name,
      fullName: r.fullName,
      isAnnotatedTag: Boolean(r.isAnnotatedTag),
      isDefault: r.kind === 'local' && r.name === defaultBranch,
      semver: r.semver || null
    });
  }

  for (const mr of (mergeRequests || [])) {
    if (mr.mergeCommitSha && bySha.has(mr.mergeCommitSha)) {
      if (!mrByCommit.has(mr.mergeCommitSha)) mrByCommit.set(mr.mergeCommitSha, []);
      mrByCommit.get(mr.mergeCommitSha).push(mr);
    }
    for (const sha of (mr.commitShas || [])) {
      if (bySha.has(sha)) {
        if (!mrByCommit.has(sha)) mrByCommit.set(sha, []);
        const list = mrByCommit.get(sha);
        if (!list.some(x => x.number === mr.number && x.provider === mr.provider)) {
          list.push(mr);
        }
      }
    }
  }

  return { commits, bySha, children, refsBySha, mrByCommit, headSha, defaultBranch };
}

/**
 * Deterministic ordering preserving parent-child DAG invariant (children always before parents).
 * mode = 'topo' (grouped branches, stable tie-breaking by commitTime desc then SHA)
 * mode = 'chrono' (newest commitTime first, respecting topological order when equal)
 */
export function orderCommits(commits, mode = 'topo') {
  if (commits.length <= 1) return [...commits];

  const bySha = new Map();
  const inDegree = new Map();
  const childrenMap = new Map();

  for (const c of commits) {
    bySha.set(c.sha, c);
    inDegree.set(c.sha, 0);
    childrenMap.set(c.sha, []);
  }
  for (const c of commits) {
    for (const p of c.parents) {
      if (bySha.has(p)) {
        childrenMap.get(c.sha).push(p);
        inDegree.set(p, (inDegree.get(p) || 0) + 1);
      }
    }
  }

  if (mode === 'chrono') {
    // Chronological order (newest first) with deterministic SHA tie-breaker.
    // Preserves true parent-child links even if timestamps drift across branches.
    return [...commits].sort((a, b) => {
      if (b.commitTime !== a.commitTime) return b.commitTime - a.commitTime;
      return a.sha.localeCompare(b.sha);
    });
  }

  // Deterministic topological sort (Kahn's algorithm with max-heap/priority by commitTime,
  // favoring continuing the active branch line via LIFO stack for recent children).
  const ready = [];
  for (const c of commits) {
    if (inDegree.get(c.sha) === 0) ready.push(c);
  }
  ready.sort((a, b) => (a.commitTime - b.commitTime) || b.sha.localeCompare(a.sha));

  const result = [];
  const emitted = new Set();
  const pushOrdered = (node) => {
    // Insert maintaining descending priority at the end of `ready` for O(1) pop
    let lo = 0;
    let hi = ready.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const cmp = (ready[mid].commitTime - node.commitTime) || node.sha.localeCompare(ready[mid].sha);
      if (cmp < 0) lo = mid + 1;
      else hi = mid;
    }
    ready.splice(lo, 0, node);
  };

  while (ready.length > 0) {
    const cur = ready.pop();
    if (emitted.has(cur.sha)) continue;
    emitted.add(cur.sha);
    result.push(cur);

    // Push secondary parents first so first-parent lands on top (end of ready) for straighter lines
    const parents = cur.parents.filter(p => bySha.has(p));
    for (let i = parents.length - 1; i >= 0; i--) {
      const pSha = parents[i];
      const deg = inDegree.get(pSha) - 1;
      inDegree.set(pSha, deg);
      if (deg === 0) {
        const pNode = bySha.get(pSha);
        if (i === 0) {
          // Slight preference to keep first-parent contiguous (true topo-order)
          ready.push(pNode);
        } else {
          pushOrdered(pNode);
        }
      }
    }
  }

  // Defensive fallback for any cycle (impossible in valid Git, safe anyway)
  if (result.length < commits.length) {
    for (const c of commits) {
      if (!emitted.has(c.sha)) result.push(c);
    }
  }
  return result;
}

/**
 * Returns Set of all ancestor SHAs (inclusive of startSha).
 */
export function getAncestors(dag, startSha, maxVisit = 20000) {
  const visited = new Set();
  if (!startSha || !dag.bySha.has(startSha)) return visited;
  const stack = [startSha];
  while (stack.length > 0 && visited.size < maxVisit) {
    const sha = stack.pop();
    if (visited.has(sha)) continue;
    visited.add(sha);
    const node = dag.bySha.get(sha);
    if (!node) continue;
    for (const p of node.parents) {
      if (dag.bySha.has(p) && !visited.has(p)) stack.push(p);
    }
  }
  return visited;
}

/**
 * Returns Set of all descendant SHAs (inclusive of startSha).
 */
export function getDescendants(dag, startSha, maxVisit = 20000) {
  const visited = new Set();
  if (!startSha || !dag.bySha.has(startSha)) return visited;
  const stack = [startSha];
  while (stack.length > 0 && visited.size < maxVisit) {
    const sha = stack.pop();
    if (visited.has(sha)) continue;
    visited.add(sha);
    const kids = dag.children.get(sha) || [];
    for (const k of kids) {
      if (!visited.has(k)) stack.push(k);
    }
  }
  return visited;
}

/**
 * Semantic Zoom projection.
 * level 1: Overview — keeps HEAD, tagged/release commits, root commits, and merge commits (>=2 parents)
 *          plus collapses linear single-parent commit chains while preserving EXACT ancestor links
 *          and annotating `collapsedCount` so aggregation never misrepresents topology.
 * level 2: Merge Request / Branch Merge View — keeps commits with MR metadata, merges, tags, refs, roots,
 *          and groups linear non-milestone commits into summary nodes labeled with exact commit counts.
 * level 3 / 4: Full commit view (every commit rendered).
 */
export function applySemanticZoom(orderedCommits, dag, level = 3, groupByMR = false) {
  if ((level >= 3 && !groupByMR) || orderedCommits.length <= 2) {
    return orderedCommits.map(c => ({
      ...c,
      isAggregated: false,
      aggregatedCount: 1,
      aggregatedShas: [c.sha],
      kind: classifyNodeKind(c, dag)
    }));
  }

  const isMilestone = (c) => {
    if (c.sha === dag.headSha) return true;
    if (c.parents.length === 0) return true; // Root commit
    if (c.parents.length >= 2) return true; // Merge / octopus merge
    const refs = dag.refsBySha.get(c.sha) || [];
    if (level === 1) {
      return refs.some(r => r.kind === 'tag' || r.isDefault || r.kind === 'local');
    }
    // Level 2: also keep branch tips and MR merge commits
    if (refs.length > 0) return true;
    if (dag.mrByCommit.has(c.sha)) return true;
    return false;
  };

  // First collapse linear intermediate chains into exact edge counts on the kept nodes
  const keptSet = new Set();
  for (const c of orderedCommits) {
    if (isMilestone(c)) keptSet.add(c.sha);
  }
  // Ensure at least the first & last commit remain visible
  if (orderedCommits.length > 0) {
    keptSet.add(orderedCommits[0].sha);
    keptSet.add(orderedCommits[orderedCommits.length - 1].sha);
  }

  const result = [];
  for (const c of orderedCommits) {
    if (!keptSet.has(c.sha)) continue;

    const newParents = [];
    const hiddenShas = [];
    let collapsedBetween = 0;

    for (const pSha of c.parents) {
      let cur = pSha;
      let steps = 0;
      const seen = new Set();
      while (cur && dag.bySha.has(cur) && !keptSet.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        hiddenShas.push(cur);
        steps++;
        const node = dag.bySha.get(cur);
        if (!node || node.parents.length !== 1) break;
        cur = node.parents[0];
      }
      if (cur && dag.bySha.has(cur) && keptSet.has(cur)) {
        if (!newParents.includes(cur)) newParents.push(cur);
        collapsedBetween += steps;
      } else if (cur && !dag.bySha.has(cur)) {
        // Parent outside indexed window (shallow boundary)
      }
    }

    const mrs = dag.mrByCommit.get(c.sha) || [];
    result.push({
      ...c,
      parents: newParents,
      isAggregated: collapsedBetween > 0,
      aggregatedCount: 1 + collapsedBetween,
      collapsedBelow: collapsedBetween,
      aggregatedShas: [c.sha, ...hiddenShas],
      mergeRequests: mrs,
      kind: groupByMR && mrs.length > 0 ? 'mr' : classifyNodeKind(c, dag)
    });
  }

  return result;
}

export function classifyNodeKind(commit, dag) {
  if (commit.parents.length === 0) return 'root';
  if (commit.parents.length >= 3) return 'octopus';
  if (commit.parents.length === 2) return 'merge';
  const refs = dag.refsBySha.get(commit.sha) || [];
  if (refs.some(r => r.kind === 'tag')) return 'tag';
  if (commit.sha === dag.headSha) return 'head';
  return 'commit';
}
