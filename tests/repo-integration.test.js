import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { analyzeBranches, compareRefs, computeOverview, inspectCommit } from '../server/analytics.js';
import { RepositoryCache } from '../server/cache.js';
import { generateRichRepo } from '../server/demo-generator.js';
import { exportCommitsJson, exportMetricsCsv } from '../server/exports.js';
import { RepoIndexer } from '../server/indexer.js';
import { RepoManager } from '../server/repo-manager.js';
import { executeSearch } from '../server/search-engine.js';

describe('repository integration (all Git shapes)', () => {
  it('indexes rich repo, detects octopus merges, unrelated roots, renames, unicode, tags, mailmap, and leaves working tree untouched', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'git-analytics-int-'));
    const repoDir = path.join(tmp, 'demo');
    const dataDir = path.join(tmp, 'data');

    try {
      generateRichRepo(repoDir);
      const statusBefore = execFileSync('git', ['status', '--porcelain'], { cwd: repoDir, encoding: 'utf8' });
      const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

      const cache = new RepositoryCache(path.join(dataDir, 'cache'));
      await cache.init();
      const mgr = new RepoManager(path.join(dataDir, 'state.json'));
      const indexer = new RepoIndexer(mgr, cache);

      const { repo } = await mgr.openLocalRepo(repoDir, { authorize: true });
      const idx = await indexer.ensureIndexed(repo.id);

      // Verify rich topology shapes
      const overview = computeOverview(idx);
      assert.ok(overview.totalCommits >= 20);
      assert.ok(overview.octopusMerges >= 1, 'Expected at least 1 octopus merge');
      assert.ok(overview.rootCommits >= 2, 'Expected unrelated root history');
      assert.ok(overview.annotatedTags >= 3, 'Expected annotated tags');
      assert.ok(overview.lightweightTags >= 1, 'Expected lightweight pre-release tag');
      assert.equal(overview.providerConnected, false);
      assert.equal(overview.mergeRequestsCount, null, 'Must never fabricate MR counts');
      assert.equal(overview.hasMailmap, true);

      // Mailmap normalization merges "P. Patel" into "Priya Patel"
      const authorNames = new Set(idx.commits.map(c => c.authorName));
      assert.ok(authorNames.has('Priya Patel'));
      assert.ok(!authorNames.has('P. Patel'), 'Mailmap should normalize P. Patel');

      // Unicode commit & file present
      assert.ok(idx.commits.some(c => c.subject.includes('中文')));

      // Branches & ahead/behind comparison + remote-prefix category classification
      const br = await analyzeBranches(idx, repoDir, { branchCategories: mgr.getBranchCategories() });
      assert.ok(br.branches.some(b => b.name === 'feature/streaming-grpc' && b.ahead >= 1));
      assert.ok(br.branches.some(b => b.name === 'feature/streaming-grpc' && b.category.id === 'feature'));

      // Release comparison v1.0.0 -> v2.0.0
      const cmp = await compareRefs(repoDir, 'v1.0.0', 'v2.0.0', { includePatchEquivalence: true });
      assert.ok(cmp.commitCount >= 4);
      assert.ok(cmp.configChanges.some(f => f.path === 'package.json'));

      // Commit detail inspection
      const detail = await inspectCommit(repoDir, idx.inspection.headSha, { refsBySha: idx.refsBySha, includeDiff: true });
      assert.equal(detail.sha, idx.inspection.headSha);

      // Search & filtering
      const sMerge = await executeSearch(idx, repoDir, 'type:octopus');
      assert.ok(sMerge.totalMatches >= 1);
      const sTag = await executeSearch(idx, repoDir, 'tag:v2.0.0');
      assert.equal(sTag.totalMatches, 1);
      const sFile = await executeSearch(idx, repoDir, 'file:src/auth/token.js');
      assert.ok(sFile.totalMatches >= 2);

      // Incremental cache hit on reload
      indexer.memoryCache.clear();
      const idxCached = await indexer.ensureIndexed(repo.id);
      assert.equal(idxCached.fromCache, true);

      // Exports are secret-free & reflect privacy mode
      const jsonOut = exportCommitsJson({ repo, inspection: idx.inspection, commits: idx.commits, privacyMode: true });
      assert.ok(!jsonOut.includes('elena@git-analytics.dev'));
      const csvOut = exportMetricsCsv({ repo, overview, contributors: overview.topContributors, privacyMode: true });
      assert.ok(csvOut.includes('Provider Merge Requests,Unavailable'));

      // Detached HEAD detection
      execFileSync('git', ['checkout', '--detach', 'v1.0.0'], { cwd: repoDir, stdio: 'ignore' });
      const detachedInsp = await mgr.inspectRepo(repoDir);
      assert.equal(detachedInsp.detachedHead, true);
      execFileSync('git', ['checkout', 'main'], { cwd: repoDir, stdio: 'ignore' });

      // Shallow clone detection
      const shallowDir = path.join(tmp, 'shallow');
      execFileSync('git', ['clone', '--depth', '2', `file://${repoDir}`, shallowDir], { stdio: 'ignore' });
      const shallowInsp = await mgr.inspectRepo(shallowDir);
      assert.equal(shallowInsp.isShallow, true);

      // Verify Git Analytics left original repo untouched
      const statusAfter = execFileSync('git', ['status', '--porcelain'], { cwd: repoDir, encoding: 'utf8' });
      const headAfter = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
      assert.equal(statusAfter, statusBefore);
      assert.equal(headAfter, headBefore);

      cache.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
