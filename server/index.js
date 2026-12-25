#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_NAME,
  APP_VERSION,
  DEMO_DIR,
  HOST,
  MAX_FILE_BYTES,
  PORT,
  PUBLIC_DIR
} from './config.js';
import {
  analyzeBranches,
  compareRefs,
  computeContributorInsights,
  computeFileHotspots,
  computeOverview,
  inspectCommit
} from './analytics.js';
import { RepositoryCache } from './cache.js';
import {
  buildGitDateArgs,
  filterCommitsByDate,
  formatDateFilterMeta,
  getCommitTimestamp,
  getIsoTimestamp,
  isTimestampInRange,
  parseDateFilterParams
} from './date-filter.js';
import { ensureDemoRepo } from './demo-generator.js';
import {
  exportCommitsJson,
  exportMetricsCsv,
  exportReleaseComparisonMarkdown
} from './exports.js';
import { git } from './git-executor.js';
import {
  parseLsTreeZ,
  parseNumstatZ,
  parseUnifiedDiff,
  RS,
  US
} from './git-parser.js';
import { RepoIndexer } from './indexer.js';
import { ProviderManager } from './providers/provider-manager.js';
import { RepoManager } from './repo-manager.js';
import { executeSearch } from './search-engine.js';
import {
  assertSafeRepoFilePath,
  assertSafeSingleGitRef,
  ensureAppDataDirs,
  generateSessionToken,
  isAllowedOrigin,
  isLoopbackHostHeader,
  redactSecrets,
  SecretVault,
  SecurityError,
  timingSafeTokenEqual
} from './security.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function sendError(res, err) {
  const status = err?.statusCode || (err instanceof SecurityError ? 403 : 400);
  const message = redactSecrets(err?.message || 'Internal server error');
  sendJson(res, status, { error: message, type: err?.name || 'Error' });
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        req.destroy();
        reject(new SecurityError('Request payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (bytes === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function setSecurityHeaders(res, port) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' http://127.0.0.1:${port} http://localhost:${port}; frame-ancestors 'none';`
  );
}

export async function createGitAnalyticsServer({ port = PORT, host = HOST } = {}) {
  ensureAppDataDirs();

  const cache = new RepositoryCache();
  await cache.init();
  const vault = new SecretVault();
  const repoManager = new RepoManager();
  const indexer = new RepoIndexer(repoManager, cache);
  const providerManager = new ProviderManager(repoManager, vault, cache);
  const csrfToken = generateSessionToken();

  // SSE clients for live indexing progress
  const sseClients = new Set();
  indexer.on('progress', (event) => {
    const msg = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) {
      try { res.write(msg); } catch { sseClients.delete(res); }
    }
  });

  // Helper to resolve repo + ensure indexed
  async function requireRepoAndIndex(repoId, opts = {}) {
    const repo = repoManager.getRepo(repoId);
    if (!repo) {
      const err = new Error('Repository not found');
      err.statusCode = 404;
      throw err;
    }
    const indexEntry = await indexer.ensureIndexed(repoId, opts);
    return { repo, indexEntry };
  }

  // Also serve a helpful bootstrap token via GET /api/session (same-origin only)
  const server = http.createServer(async (req, res) => {
    const actualPort = server.address()?.port || port;
    setSecurityHeaders(res, actualPort);

    // 1. Strict loopback Host & Origin validation
    if (!isLoopbackHostHeader(req.headers.host, actualPort)) {
      return sendJson(res, 403, { error: 'Rejected non-loopback Host header' });
    }
    if (!isAllowedOrigin(req.headers.origin, actualPort)) {
      return sendJson(res, 403, { error: 'Rejected unauthorized cross-origin request' });
    }

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${actualPort}`}`);
    } catch {
      return sendJson(res, 400, { error: 'Malformed URL' });
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { error: 'Malformed URL encoding' });
    }
    const method = req.method || 'GET';

    // Handle CORS preflight strictly for loopback
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': req.headers.origin || `http://127.0.0.1:${actualPort}`,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Git-Analytics-CSRF',
        'Access-Control-Max-Age': '600'
      });
      return res.end();
    }

    // 2. API Routes
    if (pathname.startsWith('/api/')) {
      // Mutating API routes require CSRF header token
      if (method !== 'GET' && method !== 'HEAD') {
        const provided = req.headers['x-git-analytics-csrf'];
        if (!timingSafeTokenEqual(String(provided || ''), csrfToken)) {
          return sendJson(res, 403, { error: 'Invalid or missing CSRF token' });
        }
      }

      try {
        // Session bootstrap
        if (method === 'GET' && pathname === '/api/session') {
          let gitVersion = 'unknown';
          try {
            const v = await git.exec(process.cwd(), ['version']);
            gitVersion = v.stdout.trim();
          } catch { /* ignore */ }
          return sendJson(res, 200, {
            app: APP_NAME,
            version: APP_VERSION,
            csrfToken,
            gitVersion,
            cacheStats: cache.stats(),
            preferences: repoManager.getPreferences(),
            branchCategories: repoManager.getBranchCategories(),
            authorizedDirs: repoManager.getUserAuthorizedDirs(),
            providers: providerManager.listConfiguredProviders()
          });
        }

        // Live progress SSE stream
        if (method === 'GET' && pathname === '/api/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Content-Type-Options': 'nosniff'
          });
          res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
          sseClients.add(res);
          const ping = setInterval(() => {
            try { res.write(': ping\n\n'); } catch { clearInterval(ping); sseClients.delete(res); }
          }, 20000);
          req.on('close', () => {
            clearInterval(ping);
            sseClients.delete(res);
          });
          return;
        }

        // Settings & preferences
        if (method === 'PATCH' && pathname === '/api/preferences') {
          const body = await readJsonBody(req);
          const prefs = repoManager.updatePreferences(body);
          return sendJson(res, 200, { preferences: prefs });
        }

        if (method === 'PUT' && pathname === '/api/branch-categories') {
          const body = await readJsonBody(req);
          const categories = repoManager.setBranchCategories(body.categories);
          return sendJson(res, 200, { branchCategories: categories });
        }

        if (method === 'POST' && pathname === '/api/authorized-dirs') {
          const body = await readJsonBody(req);
          const added = repoManager.addAuthorizedDir(body.path);
          return sendJson(res, 200, { added, authorizedDirs: repoManager.getUserAuthorizedDirs() });
        }

        if (method === 'DELETE' && pathname === '/api/authorized-dirs') {
          const body = await readJsonBody(req);
          const dirs = repoManager.removeAuthorizedDir(body.path);
          return sendJson(res, 200, { authorizedDirs: dirs });
        }

        // Cache management
        if (method === 'GET' && pathname === '/api/cache/stats') {
          return sendJson(res, 200, cache.stats());
        }
        if (method === 'POST' && pathname === '/api/cache/clear') {
          cache.clearAll();
          indexer.memoryCache.clear();
          return sendJson(res, 200, { ok: true, stats: cache.stats() });
        }

        // Provider configuration
        if (method === 'GET' && pathname === '/api/providers') {
          return sendJson(res, 200, { providers: providerManager.listConfiguredProviders() });
        }
        if (method === 'POST' && pathname === '/api/providers') {
          const body = await readJsonBody(req);
          const providers = providerManager.saveProvider(body);
          return sendJson(res, 200, { providers });
        }
        if (method === 'POST' && pathname === '/api/providers/test') {
          const body = await readJsonBody(req);
          const result = await providerManager.testProvider(body);
          return sendJson(res, 200, result);
        }
        if (method === 'DELETE' && pathname === '/api/providers') {
          const body = await readJsonBody(req);
          const providers = providerManager.deleteProvider(body.host);
          return sendJson(res, 200, { providers });
        }

        // Repository management
        if (method === 'GET' && pathname === '/api/repos') {
          return sendJson(res, 200, { repos: repoManager.listRepos() });
        }

        if (method === 'POST' && pathname === '/api/repos/open') {
          const body = await readJsonBody(req);
          const result = await repoManager.openLocalRepo(body.path, { authorize: Boolean(body.authorize) });
          return sendJson(res, 200, { repo: result.repo, inspection: { ...result.inspection, allRefs: undefined } });
        }

        if (method === 'POST' && pathname === '/api/repos/demo') {
          const demoPath = ensureDemoRepo(DEMO_DIR);
          const result = await repoManager.openLocalRepo(demoPath, { authorize: true, isDemo: true });
          return sendJson(res, 200, { repo: result.repo, inspection: { ...result.inspection, allRefs: undefined } });
        }

        if (method === 'POST' && pathname === '/api/repos/discover') {
          const body = await readJsonBody(req);
          const discovered = await repoManager.discoverRepos(body.path, {
            maxDepth: Number(body.maxDepth) || 3,
            authorize: Boolean(body.authorize)
          });
          return sendJson(res, 200, discovered);
        }

        if (method === 'POST' && pathname === '/api/repos/clone') {
          const body = await readJsonBody(req);
          const result = await repoManager.cloneRemoteRepo(body.url, {
            depth: body.depth ? Number(body.depth) : null,
            confirmed: Boolean(body.confirmed)
          });
          return sendJson(res, 200, { repo: result.repo });
        }

        // Cross-repository comparison (two local clones)
        if (method === 'POST' && pathname === '/api/repos/compare-two') {
          const body = await readJsonBody(req);
          const repoA = repoManager.getRepo(body.repoAId);
          const repoB = repoManager.getRepo(body.repoBId);
          if (!repoA || !repoB) return sendJson(res, 404, { error: 'One or both repositories not found' });
          const [idxA, idxB] = await Promise.all([
            indexer.ensureIndexed(repoA.id),
            indexer.ensureIndexed(repoB.id)
          ]);
          const dateFilter = parseDateFilterParams(body);
          const commitsA = filterCommitsByDate(idxA.commits, dateFilter);
          const commitsB = filterCommitsByDate(idxB.commits, dateFilter);
          const setA = new Set(commitsA.map(c => c.sha));
          const setB = new Set(commitsB.map(c => c.sha));
          const shared = commitsA.filter(c => setB.has(c.sha));
          const onlyA = commitsA.filter(c => !setB.has(c.sha));
          const onlyB = commitsB.filter(c => !setA.has(c.sha));
          return sendJson(res, 200, {
            repoA: { id: repoA.id, name: repoA.name, commitCount: commitsA.length, totalCommitCount: idxA.commits.length, branch: idxA.inspection.currentBranch },
            repoB: { id: repoB.id, name: repoB.name, commitCount: commitsB.length, totalCommitCount: idxB.commits.length, branch: idxB.inspection.currentBranch },
            sharedCount: shared.length,
            exclusiveA: onlyA.slice(0, 200),
            exclusiveB: onlyB.slice(0, 200),
            exclusiveACount: onlyA.length,
            exclusiveBCount: onlyB.length,
            dateFilter: formatDateFilterMeta(dateFilter),
            note: 'Comparison uses exact commit object ID identity.'
          });
        }

        // Repository-scoped routes: /api/repos/:repoId/...
        const repoMatch = pathname.match(/^\/api\/repos\/([a-f0-9]+)(?:\/(.*))?$/);
        if (repoMatch) {
          const repoId = repoMatch[1];
          const sub = repoMatch[2] || '';

          if (method === 'DELETE' && sub === '') {
            indexer.invalidate(repoId);
            repoManager.removeRepo(repoId);
            return sendJson(res, 200, { ok: true });
          }

          if (method === 'POST' && sub === 'favorite') {
            const repo = repoManager.toggleFavorite(repoId);
            if (!repo) return sendJson(res, 404, { error: 'Repository not found' });
            return sendJson(res, 200, { repo });
          }

          if (method === 'POST' && sub === 'cancel') {
            const ok = indexer.cancel(repoId);
            return sendJson(res, 200, { cancelled: ok });
          }

          if (method === 'POST' && sub === 'refresh') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId, { forceRefresh: true });
            return sendJson(res, 200, {
              repo,
              commitCount: indexEntry.commits.length,
              indexDurationMs: indexEntry.indexDurationMs
            });
          }

          if (method === 'GET' && sub === 'status') {
            return sendJson(res, 200, indexer.getJobStatus(repoId));
          }

          // Fast commit count for any date/time window (works on 100k+ indexed repos)
          if (method === 'GET' && sub === 'commit-count') {
            const { indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const filtered = filterCommitsByDate(indexEntry.commits, dateFilter);
            let mergeCommits = 0;
            let firstCommit = null;
            let latestCommit = null;
            const authors = new Set();
            for (let i = 0; i < filtered.length; i++) {
              const c = filtered[i];
              if (c.parents.length >= 2) mergeCommits++;
              authors.add((c.authorEmail || c.authorName || 'unknown').toLowerCase());
              if (!firstCommit || c.commitTime < firstCommit.commitTime) firstCommit = c;
              if (!latestCommit || c.commitTime > latestCommit.commitTime) latestCommit = c;
            }
            let overallLatestDate = null;
            let overallFirstDate = null;
            for (let i = 0; i < indexEntry.commits.length; i++) {
              const c = indexEntry.commits[i];
              if (!overallLatestDate || c.commitTime > overallLatestDate.commitTime) overallLatestDate = c;
              if (!overallFirstDate || c.commitTime < overallFirstDate.commitTime) overallFirstDate = c;
            }
            return sendJson(res, 200, {
              count: filtered.length,
              totalIndexed: indexEntry.commits.length,
              totalRepoCommits: indexEntry.inspection.commitCount,
              mergeCommits,
              contributors: authors.size,
              firstCommitDate: firstCommit?.commitDate || null,
              latestCommitDate: latestCommit?.commitDate || null,
              repoFirstCommitDate: overallFirstDate?.commitDate || null,
              repoLatestCommitDate: overallLatestDate?.commitDate || null,
              truncated: indexEntry.truncated,
              dateFilter: formatDateFilterMeta(dateFilter)
            });
          }

          // Overview
          if (method === 'GET' && sub === 'overview') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const providerData = providerManager.getCachedData(repoId);
            const privacyMode = url.searchParams.get('privacy') === '1' || repoManager.getPreferences().privacyMode;
            const overview = computeOverview(indexEntry, {
              providerData,
              branchCategories: repoManager.getBranchCategories(),
              privacyMode,
              dateFilter
            });
            const detectedProvider = providerManager.detectForRepo(indexEntry.inspection);
            return sendJson(res, 200, { repo, overview, detectedProvider });
          }

          // File hotspots for overview
          if (method === 'GET' && sub === 'hotspots') {
            const dateFilter = parseDateFilterParams(url.searchParams);
            let repo;
            let indexEntry = null;
            if (dateFilter.active) {
              const loaded = await requireRepoAndIndex(repoId);
              repo = loaded.repo;
              indexEntry = loaded.indexEntry;
            } else {
              repo = repoManager.getRepo(repoId);
              if (!repo) return sendJson(res, 404, { error: 'Repository not found' });
            }
            const limit = Math.min(Number(url.searchParams.get('limit') || 300), 2000);
            const hotspots = await computeFileHotspots(repo.path, { limitCommits: limit, indexEntry, dateFilter });
            return sendJson(res, 200, hotspots);
          }

          // Graph commits & refs (supports pagination/progressive loading for 100k+ repos)
          if (method === 'GET' && sub === 'graph') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const filteredCommits = filterCommitsByDate(indexEntry.commits, dateFilter);
            const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
            const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 15000)), 100000);
            const slice = filteredCommits.slice(offset, offset + limit);
            const providerData = providerManager.getCachedData(repoId);
            const privacyMode = url.searchParams.get('privacy') === '1' || repoManager.getPreferences().privacyMode;

            // Attach refs only for included commits + full refs summary
            const refsList = indexEntry.inspection.allRefs.filter(r => r.kind !== 'stash' && !r.symref);
            const sanitizedCommits = privacyMode
              ? slice.map(c => ({ ...c, authorEmail: '', committerEmail: '' }))
              : slice;

            return sendJson(res, 200, {
              repo,
              totalCommits: filteredCommits.length,
              totalUnfilteredCommits: indexEntry.commits.length,
              totalRepoCommits: indexEntry.inspection.commitCount,
              offset,
              limit,
              hasMore: offset + limit < filteredCommits.length,
              truncated: indexEntry.truncated,
              dateFilter: formatDateFilterMeta(dateFilter),
              headSha: indexEntry.inspection.headSha,
              currentBranch: indexEntry.inspection.currentBranch,
              detachedHead: indexEntry.inspection.detachedHead,
              defaultBranch: indexEntry.inspection.defaultBranch,
              defaultBranchSource: indexEntry.inspection.defaultBranchSource,
              isShallow: indexEntry.inspection.isShallow,
              isBare: indexEntry.inspection.isBare,
              isWorktree: indexEntry.inspection.isWorktree,
              objectFormat: indexEntry.inspection.objectFormat,
              fromCache: indexEntry.fromCache,
              indexDurationMs: indexEntry.indexDurationMs,
              commits: sanitizedCommits,
              refs: refsList,
              mergeRequests: providerData?.mergeRequests || [],
              providerReleases: providerData?.releases || [],
              providerType: providerData?.providerType || null
            });
          }

          // Commit detail inspection
          const commitMatch = sub.match(/^commits\/([0-9a-fA-F]{7,64})$/);
          if (method === 'GET' && commitMatch) {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const includeDiff = url.searchParams.get('diff') === '1';
            const filePath = url.searchParams.get('file') || null;
            const providerData = providerManager.getCachedData(repoId);
            const detail = await inspectCommit(repo.path, commitMatch[1], {
              refsBySha: indexEntry.refsBySha,
              providerData,
              includeDiff,
              filePath
            });
            const privacyMode = url.searchParams.get('privacy') === '1' || repoManager.getPreferences().privacyMode;
            if (privacyMode) {
              detail.authorEmail = '';
              detail.authorRawEmail = '';
              detail.committerEmail = '';
            }
            return sendJson(res, 200, detail);
          }

          // Tags & Releases
          if (method === 'GET' && sub === 'tags') {
            const { indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const providerData = providerManager.getCachedData(repoId);
            const tags = dateFilter.active
              ? indexEntry.inspection.tags.filter(t => {
                  const ts = getIsoTimestamp(t.taggerDate || t.creatorDate);
                  if (ts !== null) return isTimestampInRange(ts, dateFilter);
                  const idx = indexEntry.shaIndex.get(t.targetSha);
                  return idx !== undefined ? isTimestampInRange(getCommitTimestamp(indexEntry.commits[idx]), dateFilter) : false;
                })
              : indexEntry.inspection.tags;
            const providerReleases = dateFilter.active
              ? (providerData?.releases || []).filter(r => isTimestampInRange(getIsoTimestamp(r.publishedAt || r.createdAt), dateFilter))
              : (providerData?.releases || []);
            const commitsInRange = dateFilter.active ? filterCommitsByDate(indexEntry.commits, dateFilter).length : indexEntry.commits.length;
            return sendJson(res, 200, {
              tags,
              totalTagsUnfiltered: indexEntry.inspection.tags.length,
              providerReleases,
              commitsInRange,
              dateFilter: formatDateFilterMeta(dateFilter),
              providerConnected: Boolean(providerData),
              providerType: providerData?.providerType || null
            });
          }

          // Branches exploration
          if (method === 'GET' && sub === 'branches') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const baseRef = url.searchParams.get('base') || null;
            const providerData = providerManager.getCachedData(repoId);
            const result = await analyzeBranches(indexEntry, repo.path, {
              baseRef,
              branchCategories: repoManager.getBranchCategories(),
              providerData,
              dateFilter
            });
            return sendJson(res, 200, result);
          }

          // Contributors insights
          if (method === 'GET' && sub === 'contributors') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const providerData = providerManager.getCachedData(repoId);
            const privacyMode = url.searchParams.get('privacy') === '1' || repoManager.getPreferences().privacyMode;
            const result = await computeContributorInsights(indexEntry, repo.path, { providerData, privacyMode, dateFilter });
            return sendJson(res, 200, result);
          }

          // Compare two refs/commits/tags
          if (method === 'GET' && sub === 'compare') {
            const { repo } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const fromRef = url.searchParams.get('from');
            const toRef = url.searchParams.get('to');
            if (!fromRef || !toRef) return sendJson(res, 400, { error: 'Both "from" and "to" references are required' });
            const providerData = providerManager.getCachedData(repoId);
            const includePatch = url.searchParams.get('patchEquivalence') === '1';
            const includeDiff = url.searchParams.get('diff') === '1';
            const result = await compareRefs(repo.path, fromRef, toRef, {
              providerData,
              includePatchEquivalence: includePatch,
              includeDiff,
              dateFilter
            });
            return sendJson(res, 200, result);
          }

          // Global search
          if (method === 'GET' && sub === 'search') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const q = url.searchParams.get('q') || '';
            const limit = Math.min(Number(url.searchParams.get('limit') || 100), 500);
            const providerData = providerManager.getCachedData(repoId);
            const result = await executeSearch(indexEntry, repo.path, q, { providerData, limit, dateFilter });
            return sendJson(res, 200, result);
          }

          // File tree inspection (for Time Machine & File Evolution)
          if (method === 'GET' && sub === 'tree') {
            const repo = repoManager.getRepo(repoId);
            if (!repo) return sendJson(res, 404, { error: 'Repository not found' });
            const ref = assertSafeSingleGitRef(url.searchParams.get('ref') || 'HEAD', 'ref');
            const dirPath = url.searchParams.get('path') ? assertSafeRepoFilePath(url.searchParams.get('path')) : '';
            const target = dirPath ? `${ref}:${dirPath}` : ref;
            const resTree = await git.exec(repo.path, ['ls-tree', '-l', '-z', target], { allowNonZero: true });
            if (resTree.exitCode !== 0) {
              return sendJson(res, 404, { error: `Tree not found at ${target}` });
            }
            const entries = parseLsTreeZ(resTree.stdout).map(e => ({
              ...e,
              fullPath: dirPath ? `${dirPath}/${e.path}` : e.path
            }));
            return sendJson(res, 200, { ref, path: dirPath, entries });
          }

          // All file paths at a ref (for quick file search autocomplete)
          if (method === 'GET' && sub === 'files') {
            const repo = repoManager.getRepo(repoId);
            if (!repo) return sendJson(res, 404, { error: 'Repository not found' });
            const ref = assertSafeSingleGitRef(url.searchParams.get('ref') || 'HEAD', 'ref');
            const resFiles = await git.exec(repo.path, ['ls-tree', '-r', '--name-only', '-z', ref], { allowNonZero: true, maxBuffer: 16 * 1024 * 1024 });
            const files = resFiles.exitCode === 0 ? resFiles.stdout.split('\0').filter(Boolean) : [];
            return sendJson(res, 200, { ref, count: files.length, files: files.slice(0, 5000) });
          }

          // Read-only file content at any commit/ref
          if (method === 'GET' && sub === 'file-content') {
            const repo = repoManager.getRepo(repoId);
            if (!repo) return sendJson(res, 404, { error: 'Repository not found' });
            const ref = assertSafeSingleGitRef(url.searchParams.get('ref') || 'HEAD', 'ref');
            const filePath = assertSafeRepoFilePath(url.searchParams.get('path') || '');
            if (!filePath) return sendJson(res, 400, { error: 'File path required' });
            const sizeRes = await git.exec(repo.path, ['cat-file', '-s', `${ref}:${filePath}`], { allowNonZero: true });
            if (sizeRes.exitCode !== 0) return sendJson(res, 404, { error: 'File not found at this commit' });
            const size = Number(sizeRes.stdout.trim()) || 0;
            if (size > MAX_FILE_BYTES) {
              return sendJson(res, 200, { ref, path: filePath, size, truncated: true, binary: false, content: '' });
            }
            const blob = await git.exec(repo.path, ['show', `${ref}:${filePath}`], { encoding: 'buffer', maxBuffer: MAX_FILE_BYTES + 1024 });
            const isBinary = blob.stdout.subarray(0, 8192).includes(0);
            return sendJson(res, 200, {
              ref,
              path: filePath,
              size,
              truncated: false,
              binary: isBinary,
              content: isBinary ? '' : blob.stdout.toString('utf8')
            });
          }

          // File evolution history (with heuristic rename tracking `--follow`)
          if (method === 'GET' && sub === 'file-history') {
            const repo = repoManager.getRepo(repoId);
            if (!repo) return sendJson(res, 404, { error: 'Repository not found' });
            const dateFilter = parseDateFilterParams(url.searchParams);
            const filePath = assertSafeRepoFilePath(url.searchParams.get('path') || '');
            if (!filePath) return sendJson(res, 400, { error: 'File path required' });
            const ref = assertSafeSingleGitRef(url.searchParams.get('ref') || 'HEAD', 'ref');
            const historyLimit = dateFilter.active ? '5000' : '150';

            const metaRes = await git.exec(repo.path, [
              'log', '--follow', '-n', historyLimit, '--use-mailmap', '--name-status', '-M',
              `--format=${RS}%H${US}%aN${US}%aE${US}%aI${US}%ct${US}%cI${US}%s`,
              ref, '--', filePath
            ], { allowNonZero: true, maxBuffer: 16 * 1024 * 1024 });

            if (metaRes.exitCode !== 0) {
              return sendJson(res, 200, {
                path: filePath,
                ref,
                commits: [],
                totalCommitsUnfiltered: 0,
                churn: [],
                renamesDetected: false,
                renameNote: 'Git rename detection (git log --follow -M) is heuristic based on content similarity.',
                contributors: [],
                dateFilter: formatDateFilterMeta(dateFilter)
              });
            }

            const allCommits = [];
            let renamesDetected = false;
            const privacyMode = url.searchParams.get('privacy') === '1' || repoManager.getPreferences().privacyMode;

            for (const block of metaRes.stdout.split(RS)) {
              const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
              if (lines.length === 0) continue;
              const f = lines[0].split(US);
              if (f.length < 7) continue;
              const sha = f[0];
              const statusLine = lines[1] || '';
              const isRename = /^R\d*/.test(statusLine);
              if (isRename) renamesDetected = true;
              let oldPath = null;
              let curPath = filePath;
              if (isRename) {
                const parts = statusLine.split('\t');
                oldPath = parts[1] || null;
                curPath = parts[2] || filePath;
              }
              allCommits.push({
                sha,
                authorName: f[1],
                authorEmail: privacyMode ? '' : f[2],
                authorDate: f[3],
                commitTime: Number(f[4]) || 0,
                commitDate: f[5],
                subject: f[6],
                status: isRename ? 'renamed' : (statusLine.startsWith('A') ? 'added' : statusLine.startsWith('D') ? 'deleted' : 'modified'),
                oldPath,
                filePathAtCommit: curPath
              });
            }

            const commits = filterCommitsByDate(allCommits, dateFilter).slice(0, 500);

            // Fetch line churn stats per file reliably using NUL-delimited numstat (-z)
            let runningChurn = [];
            if (commits.length > 0) {
              const churnArgs = [
                'log', '--follow', '-n', '60', '--numstat', '-z', '-M',
                ...buildGitDateArgs(dateFilter),
                `--format=${RS}%H%x00`,
                ref, '--', filePath
              ];
              const churnRes = await git.exec(repo.path, churnArgs, { allowNonZero: true, maxBuffer: 16 * 1024 * 1024 });
              const statBySha = new Map();
              if (churnRes.exitCode === 0) {
                for (const b of churnRes.stdout.split(RS)) {
                  if (!b) continue;
                  const nulIdx = b.indexOf('\0');
                  if (nulIdx === -1) continue;
                  const sha = b.slice(0, nulIdx).trim();
                  const parsed = parseNumstatZ(b.slice(nulIdx + 1).replace(/^[\r\n]+/, ''));
                  if (sha && parsed.length > 0) {
                    const addSum = parsed.reduce((s, x) => s + x.additions, 0);
                    const delSum = parsed.reduce((s, x) => s + x.deletions, 0);
                    statBySha.set(sha, {
                      additions: addSum,
                      deletions: delSum,
                      binary: parsed.every(x => x.binary)
                    });
                  }
                }
              }
              for (const c of commits) {
                const st = statBySha.get(c.sha);
                c.additions = st?.additions ?? 0;
                c.deletions = st?.deletions ?? 0;
                c.binary = Boolean(st?.binary);
              }
              runningChurn = commits.slice(0, 40).reverse().map(c => ({
                sha: c.sha.slice(0, 7),
                date: (c.commitDate || c.authorDate).slice(0, 10),
                additions: c.additions,
                deletions: c.deletions
              }));
            }

            // Contributors summary
            const contribMap = new Map();
            for (const c of commits) {
              const k = c.authorName;
              contribMap.set(k, (contribMap.get(k) || 0) + 1);
            }

            return sendJson(res, 200, {
              path: filePath,
              ref,
              commits,
              totalCommitsUnfiltered: allCommits.length,
              churn: runningChurn,
              renamesDetected,
              renameNote: 'Git rename detection (git log --follow -M) is heuristic based on content similarity.',
              contributors: Array.from(contribMap.entries()).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
              dateFilter: formatDateFilterMeta(dateFilter)
            });
          }

          // File diff between any two commits/refs
          if (method === 'GET' && sub === 'file-diff') {
            const repo = repoManager.getRepo(repoId);
            if (!repo) return sendJson(res, 404, { error: 'Repository not found' });
            const fromRef = assertSafeSingleGitRef(url.searchParams.get('from') || 'HEAD~1', 'from ref');
            const toRef = assertSafeSingleGitRef(url.searchParams.get('to') || 'HEAD', 'to ref');
            const filePath = assertSafeRepoFilePath(url.searchParams.get('path') || '');
            const args = ['diff', '-M', '--unified=4', fromRef, toRef];
            if (filePath) args.push('--', filePath);
            const diffRes = await git.exec(repo.path, args, { allowNonZero: true, maxBuffer: 4 * 1024 * 1024 });
            const files = diffRes.exitCode === 0 ? parseUnifiedDiff(diffRes.stdout) : [];
            return sendJson(res, 200, { fromRef, toRef, path: filePath, files });
          }

          // Time Machine snapshot at a commit
          if (method === 'GET' && sub === 'time-machine') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const sha = assertSafeSingleGitRef(url.searchParams.get('sha') || indexEntry.inspection.headSha || 'HEAD', 'commit');
            const [treeRes, reachableRes] = await Promise.all([
              git.exec(repo.path, ['ls-tree', '-l', '-z', sha], { allowNonZero: true }),
              git.exec(repo.path, ['rev-list', '-n', '500', sha], { allowNonZero: true })
            ]);
            const tree = treeRes.exitCode === 0 ? parseLsTreeZ(treeRes.stdout) : [];
            const reachableShas = reachableRes.exitCode === 0 ? reachableRes.stdout.split(/\r?\n/).filter(Boolean) : [];
            const reachableSet = new Set(reachableShas);
            const contribSet = new Map();
            let totalReachableInIndex = 0;
            let totalReachableInRange = 0;
            for (const c of indexEntry.commits) {
              if (!reachableSet.has(c.sha)) continue;
              totalReachableInIndex++;
              if (dateFilter.active && !isTimestampInRange(getCommitTimestamp(c), dateFilter)) continue;
              totalReachableInRange++;
              contribSet.set(c.authorName, (contribSet.get(c.authorName) || 0) + 1);
            }
            const commit = indexEntry.commits[indexEntry.shaIndex.get(sha)] || null;
            return sendJson(res, 200, {
              sha,
              commit,
              tree,
              reachableCount: reachableShas.length,
              totalReachableInIndex,
              totalReachableInRange: dateFilter.active ? totalReachableInRange : totalReachableInIndex,
              dateFilter: formatDateFilterMeta(dateFilter),
              contributors: Array.from(contribSet.entries()).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([name, count]) => ({ name, count })),
              note: 'Read-only Git object inspection (working tree untouched). Historical positions of branch references cannot always be reconstructed from present-day Git data.'
            });
          }

          // Provider integration for repo
          if (method === 'GET' && sub === 'provider') {
            const { indexEntry } = await requireRepoAndIndex(repoId);
            const detected = providerManager.detectForRepo(indexEntry.inspection);
            const cached = providerManager.getCachedData(repoId);
            return sendJson(res, 200, {
              detected,
              connected: Boolean(cached),
              data: cached
            });
          }

          if (method === 'POST' && sub === 'provider/sync') {
            const { indexEntry } = await requireRepoAndIndex(repoId);
            const payload = await providerManager.syncRepo(repoId, indexEntry.inspection);
            return sendJson(res, 200, { ok: true, data: payload });
          }

          // Exports (secret-free)
          if (method === 'GET' && sub === 'export/commits.json') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const privacyMode = url.searchParams.get('privacy') === '1' || repoManager.getPreferences().privacyMode;
            const filter = url.searchParams.get('q') || '';
            const commits = filterCommitsByDate(indexEntry.commits, dateFilter);
            const json = exportCommitsJson({
              repo,
              inspection: indexEntry.inspection,
              commits,
              filterQuery: filter,
              dateFilter,
              refsBySha: indexEntry.refsBySha,
              privacyMode
            });
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Disposition': `attachment; filename="${repo.name.replace(/[^a-zA-Z0-9._-]/g, '_')}-commits.json"`,
              'Cache-Control': 'no-store'
            });
            return res.end(json);
          }

          if (method === 'GET' && sub === 'export/metrics.csv') {
            const { repo, indexEntry } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const providerData = providerManager.getCachedData(repoId);
            const privacyMode = url.searchParams.get('privacy') === '1' || repoManager.getPreferences().privacyMode;
            const overview = computeOverview(indexEntry, {
              providerData,
              branchCategories: repoManager.getBranchCategories(),
              privacyMode,
              dateFilter
            });
            const contrib = await computeContributorInsights(indexEntry, repo.path, { providerData, privacyMode, dateFilter });
            const csv = exportMetricsCsv({ repo, overview, contributors: contrib.contributors, privacyMode, dateFilter });
            res.writeHead(200, {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': `attachment; filename="${repo.name.replace(/[^a-zA-Z0-9._-]/g, '_')}-metrics.csv"`,
              'Cache-Control': 'no-store'
            });
            return res.end(csv);
          }

          if (method === 'GET' && sub === 'export/release-report.md') {
            const { repo } = await requireRepoAndIndex(repoId);
            const dateFilter = parseDateFilterParams(url.searchParams);
            const fromRef = url.searchParams.get('from');
            const toRef = url.searchParams.get('to');
            if (!fromRef || !toRef) return sendJson(res, 400, { error: 'from and to required' });
            const providerData = providerManager.getCachedData(repoId);
            const comparison = await compareRefs(repo.path, fromRef, toRef, { providerData, dateFilter });
            const md = exportReleaseComparisonMarkdown({ repo, comparison });
            const safeFilename = (s) => String(s || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
            res.writeHead(200, {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Content-Disposition': `attachment; filename="${safeFilename(repo.name)}-${safeFilename(fromRef)}-to-${safeFilename(toRef)}.md"`,
              'Cache-Control': 'no-store'
            });
            return res.end(md);
          }
        }

        return sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
      } catch (err) {
        return sendError(res, err);
      }
    }

    // 3. Static Asset Serving (strict path traversal guard)
    if (method !== 'GET' && method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method not allowed' });
    }
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolved = path.resolve(PUBLIC_DIR, rel);
    if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }
    let filePath = resolved;
    const exists = fs.existsSync(filePath) && !fs.statSync(filePath).isDirectory();
    if (!exists) {
      if (path.extname(rel)) {
        return sendJson(res, 404, { error: 'Asset not found' });
      }
      // SPA fallback only for extension-less routes
      filePath = path.join(PUBLIC_DIR, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': (ext === '.html' || ext === '.css' || ext === '.js' || ext === '.mjs')
        ? 'no-store'
        : 'public, max-age=300'
    });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) sendJson(res, 500, { error: 'Failed to read static asset' });
      else res.destroy();
    });
    stream.pipe(res);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  return {
    server,
    port: server.address().port,
    host,
    cache,
    repoManager,
    indexer,
    providerManager,
    csrfToken,
    close: () => new Promise((resolve) => {
      cache.close();
      server.close(() => resolve());
    })
  };
}

// Direct CLI entrypoint (cross-platform including Windows paths)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  createGitAnalyticsServer().then(({ host, port, cache }) => {
    console.log(`\n  ${APP_NAME} v${APP_VERSION} - Git Repository Evolution Explorer`);
    console.log(`  Local URL:   http://${host}:${port}`);
    console.log(`  Cache mode:  ${cache.mode}`);
    console.log(`  Mode:        Read-only (no mutating Git commands)\n`);
  }).catch((err) => {
    console.error('Failed to start Git Analytics:', err.message);
    process.exit(1);
  });
}
