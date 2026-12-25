import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RepositoryCache } from '../server/cache.js';
import { RepoIndexer } from '../server/indexer.js';
import { RepoManager } from '../server/repo-manager.js';
import { executeSearch } from '../server/search-engine.js';
import { applySemanticZoom, buildDag, orderCommits } from '../public/js/graph/graph-engine.js';
import { computeGraphLayout } from '../public/js/graph/layout-engine.js';

/**
 * Generates a realistic synthetic repo using `git fast-import` (very fast even for 100k commits!)
 * and measures Git Analytics' real startup/index/cache/search/layout/memory performance.
 */
function generateFastImportRepo(dir, commitCount) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });

  const baseTime = 1700000000;
  const lines = [];
  let mark = 1;
  let mainMark = null;
  let branchMark = null;

  for (let i = 0; i < commitCount; i++) {
    const ts = baseTime + i * 300;
    const author = i % 3 === 0 ? 'Elena <elena@bench.dev>' : i % 3 === 1 ? 'Marcus <marcus@bench.dev>' : 'Priya <priya@bench.dev>';
    const isBranch = i % 7 === 1;
    const isMerge = i % 7 === 4 && branchMark !== null;
    const msg = isMerge ? `Merge feature branch batch ${i}` : `feat(core): update module ${i % 40} rev ${i}`;
    const msgBuf = Buffer.from(msg + '\n');
    const content = `export const v = ${i};\n`;
    const contentBuf = Buffer.from(content);

    const ref = isBranch ? 'refs/heads/feature-bench' : 'refs/heads/main';
    lines.push(`commit ${ref}`);
    lines.push(`mark :${mark}`);
    lines.push(`author ${author} ${ts} +0000`);
    lines.push(`committer ${author} ${ts} +0000`);
    lines.push(`data ${msgBuf.length}`);
    lines.push(msg);
    if (isMerge) {
      lines.push(`from :${mainMark}`);
      lines.push(`merge :${branchMark}`);
      branchMark = null;
    } else if (isBranch && mainMark) {
      lines.push(`from :${mainMark}`);
    } else if (mainMark) {
      lines.push(`from :${mainMark}`);
    }
    lines.push(`M 644 inline src/mod-${i % 40}.js`);
    lines.push(`data ${contentBuf.length}`);
    lines.push(content.trimEnd());
    lines.push('');

    if (isBranch) branchMark = mark;
    else mainMark = mark;
    mark++;
  }

  execFileSync('git', ['fast-import', '--quiet'], {
    cwd: dir,
    input: lines.join('\n'),
    maxBuffer: 256 * 1024 * 1024
  });
}

async function benchSize(count) {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), `git-analytics-bench-${count}-`));
  const repoDir = path.join(tmpBase, 'repo');
  const dataDir = path.join(tmpBase, 'data');

  try {
    const tGen = performance.now();
    generateFastImportRepo(repoDir, count);
    const genMs = Math.round(performance.now() - tGen);

    const cache = new RepositoryCache(path.join(dataDir, 'cache'));
    await cache.init();
    const mgr = new RepoManager(path.join(dataDir, 'state.json'));
    const indexer = new RepoIndexer(mgr, cache);

    const { repo } = await mgr.openLocalRepo(repoDir, { authorize: true });

    const memBefore = process.memoryUsage().rss;
    const tIdx = performance.now();
    const idx = await indexer.ensureIndexed(repo.id, { forceRefresh: true });
    const indexMs = Math.round(performance.now() - tIdx);
    const memAfter = process.memoryUsage().rss;

    // Warm cache load
    indexer.memoryCache.clear();
    const tCache = performance.now();
    await indexer.ensureIndexed(repo.id);
    const cacheLoadMs = Math.round(performance.now() - tCache);

    // Search latency
    const tSearch = performance.now();
    const searchRes = await executeSearch(idx, repoDir, 'author:marcus type:merge', { limit: 100 });
    const searchMs = Math.round((performance.now() - tSearch) * 100) / 100;

    // DAG + deterministic layout
    const tLayout = performance.now();
    const dag = buildDag(idx.commits, idx.inspection.allRefs, idx.inspection.headSha);
    const ordered = orderCommits(idx.commits, 'topo');
    const projected = applySemanticZoom(ordered, dag, 3, false);
    const layout = computeGraphLayout(projected, dag.refsBySha, { orientation: 'vertical', density: 'normal' });
    const layoutMs = Math.round((performance.now() - tLayout) * 100) / 100;

    cache.close();

    return {
      commits: count,
      cacheMode: cache.mode,
      genMs,
      indexMs,
      cacheLoadMs,
      searchMs,
      searchMatches: searchRes.totalMatches,
      layoutMs,
      lanes: layout.maxCol + 1,
      rssDeltaMB: Math.round(((memAfter - memBefore) / (1024 * 1024)) * 10) / 10
    };
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

const sizes = process.argv.includes('--100k') ? [1000, 10000, 50000] : [1000, 10000];
console.log('Running Git Analytics performance benchmarks on real Git repositories…\n');
for (const s of sizes) {
  const res = await benchSize(s);
  console.log(JSON.stringify(res, null, 2));
}
