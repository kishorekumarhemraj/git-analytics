import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { MAX_COMMITS_DEFAULT } from './config.js';
import { git } from './git-executor.js';
import { COMMIT_INDEX_FORMAT, parseCommitIndexStream } from './git-parser.js';

/**
 * Background repository indexer with:
 * - Streaming `git log` extraction (handles 100k+ commits without buffering giant stdout strings)
 * - Progress events (for SSE live progress bar)
 * - Cancellation via AbortController
 * - Incremental cache reuse when HEAD and refs haven't changed
 */
export class RepoIndexer extends EventEmitter {
  constructor(repoManager, cache) {
    super();
    this.repoManager = repoManager;
    this.cache = cache;
    this.activeJobs = new Map();  // repoId -> { abortController, status, progress, phase, error }
    this.memoryCache = new Map(); // repoId -> { inspection, commits, shaIndex, refsBySha, indexedAt, refsHash, stats }
  }

  getJobStatus(repoId) {
    const job = this.activeJobs.get(repoId);
    if (!job) return { active: false, phase: 'idle', progress: 1, indexed: 0, total: 0 };
    return {
      active: job.active,
      phase: job.phase,
      progress: job.progress,
      indexed: job.indexed,
      total: job.total,
      error: job.error || null
    };
  }

  cancel(repoId) {
    const job = this.activeJobs.get(repoId);
    if (job && job.active) {
      job.abortController.abort();
      job.active = false;
      job.phase = 'cancelled';
      this._emitProgress(repoId, job);
      return true;
    }
    return false;
  }

  _emitProgress(repoId, job) {
    this.emit('progress', {
      repoId,
      active: job.active,
      phase: job.phase,
      progress: job.progress,
      indexed: job.indexed,
      total: job.total,
      error: job.error || null
    });
  }

  _hashRefs(inspection) {
    const h = crypto.createHash('sha1');
    h.update(inspection.headSha || 'EMPTY');
    for (const r of inspection.allRefs) {
      h.update(`|${r.fullName}=${r.objectName}`);
    }
    return h.digest('hex');
  }

  _buildLookup(commits, inspection) {
    const shaIndex = new Map();
    for (let i = 0; i < commits.length; i++) {
      shaIndex.set(commits[i].sha, i);
    }
    const refsBySha = new Map();
    const pushRef = (sha, ref) => {
      if (!sha) return;
      if (!refsBySha.has(sha)) refsBySha.set(sha, []);
      refsBySha.get(sha).push(ref);
    };
    for (const b of inspection.localBranches) {
      pushRef(b.targetSha, { kind: 'local', name: b.name, fullName: b.fullName, isCurrent: b.name === inspection.currentBranch, isDefault: b.name === inspection.defaultBranch });
    }
    for (const b of inspection.remoteBranches) {
      pushRef(b.targetSha, { kind: 'remote', name: b.name, fullName: b.fullName });
    }
    for (const t of inspection.tags) {
      pushRef(t.targetSha, { kind: 'tag', name: t.name, fullName: t.fullName, isAnnotated: t.isAnnotatedTag, semver: t.semver });
    }
    return { shaIndex, refsBySha };
  }

  /**
   * Returns cached index if up-to-date, otherwise runs background/awaited indexing.
   */
  async ensureIndexed(repoId, { forceRefresh = false, maxCommits = MAX_COMMITS_DEFAULT, useMailmap = true } = {}) {
    const repo = this.repoManager.getRepo(repoId);
    if (!repo) throw new Error(`Unknown repository id: ${repoId}`);

    // Cancel any existing job on forceRefresh
    if (forceRefresh && this.activeJobs.has(repoId)) {
      this.cancel(repoId);
    }

    const inspection = await this.repoManager.inspectRepo(repo.path);
    const refsHash = this._hashRefs(inspection);

    // Check in-memory cache first
    const mem = this.memoryCache.get(repoId);
    if (!forceRefresh && mem && mem.refsHash === refsHash) {
      mem.inspection = inspection;
      const { shaIndex, refsBySha } = this._buildLookup(mem.commits, inspection);
      mem.shaIndex = shaIndex;
      mem.refsBySha = refsBySha;
      return mem;
    }

    // Check persistent SQLite/JSON cache
    if (!forceRefresh) {
      const cached = this.cache.loadIndex(repoId);
      if (cached && cached.refsHash === refsHash && Array.isArray(cached.commits)) {
        const { shaIndex, refsBySha } = this._buildLookup(cached.commits, inspection);
        const entry = {
          repoId,
          inspection,
          commits: cached.commits,
          shaIndex,
          refsBySha,
          refsHash,
          indexedAt: cached.updatedAt || Date.now(),
          fromCache: true,
          truncated: cached.meta?.truncated || false,
          indexDurationMs: 0
        };
        this.memoryCache.set(repoId, entry);
        return entry;
      }
    }

    // Handle empty repositories (no commits yet)
    if (!inspection.headSha && inspection.allRefs.length === 0) {
      const entry = {
        repoId,
        inspection,
        commits: [],
        shaIndex: new Map(),
        refsBySha: new Map(),
        refsHash,
        indexedAt: Date.now(),
        fromCache: false,
        truncated: false,
        indexDurationMs: 0
      };
      this.memoryCache.set(repoId, entry);
      return entry;
    }

    // Perform streaming Git index
    const started = performance.now();
    const abortController = new AbortController();
    const total = Math.min(inspection.commitCount || 0, maxCommits);
    const job = {
      active: true,
      abortController,
      phase: 'indexing',
      progress: 0.05,
      indexed: 0,
      total,
      error: null
    };
    this.activeJobs.set(repoId, job);
    this._emitProgress(repoId, job);

    // Incremental update optimization: if cached commits exist and refs changed, try fetching only new commits first
    let commits = [];
    let incrementalUsed = false;
    const prevCached = !forceRefresh ? this.cache.loadIndex(repoId) : null;
    if (prevCached && Array.isArray(prevCached.commits) && prevCached.commits.length > 0 && prevCached.headSha) {
      try {
        // Only apply fast incremental prepend when previous index covers full history and current repo isn't shrunk/rewritten
        const exists = await git.exec(repo.path, ['cat-file', '-e', `${prevCached.headSha}^{commit}`], { allowNonZero: true });
        if (exists.exitCode === 0 && inspection.commitCount >= prevCached.commits.length) {
          const prevSet = new Set(prevCached.commits.map(c => c.sha));
          const newOnes = [];
          const args = [
            'log', '--all', '--topo-order',
            useMailmap ? '--use-mailmap' : '--no-use-mailmap',
            `--format=${COMMIT_INDEX_FORMAT}`,
            `--not`
          ];
          // Limit --not to a single known tip if single-branch, or stream with stop condition
          const deltaArgs = [
            'log', '--all', '--date-order',
            useMailmap ? '--use-mailmap' : '--no-use-mailmap',
            `--format=${COMMIT_INDEX_FORMAT}`,
            `${prevCached.headSha}..HEAD`
          ];
          // Only safe if only HEAD moved forward; check total delta count vs expected
          if (inspection.commitCount - prevCached.commits.length < 5000) {
            const deltaRes = await git.exec(repo.path, deltaArgs, { allowNonZero: true, signal: abortController.signal });
            if (deltaRes.exitCode === 0) {
              let leftover = '';
              leftover = parseCommitIndexStream(deltaRes.stdout, leftover, (rec) => {
                if (!prevSet.has(rec.sha)) newOnes.push(rec);
              });
              if (newOnes.length === inspection.commitCount - prevCached.commits.length) {
                commits = [...newOnes, ...prevCached.commits];
                incrementalUsed = true;
              }
            }
          }
          void args;
        }
      } catch {
        incrementalUsed = false;
      }
    }

    if (!incrementalUsed) {
      commits = [];
      const args = [
        'log', '--all', '--date-order',
        useMailmap ? '--use-mailmap' : '--no-use-mailmap',
        `-n`, String(maxCommits),
        `--format=${COMMIT_INDEX_FORMAT}`
      ];

      await new Promise((resolve, reject) => {
        const child = git.spawnStream(repo.path, args, { signal: abortController.signal });
        let leftover = '';
        let stderr = '';
        let lastEmit = 0;

        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          leftover = parseCommitIndexStream(chunk, leftover, (rec) => {
            commits.push(rec);
          });
          job.indexed = commits.length;
          const now = Date.now();
          if (now - lastEmit > 120) {
            lastEmit = now;
            job.progress = total > 0 ? Math.min(0.95, commits.length / total) : 0.5;
            this._emitProgress(repoId, job);
          }
        });

        child.stderr.on('data', (d) => {
          if (stderr.length < 65536) stderr += d.toString('utf8');
        });

        child.on('error', reject);
        child.on('close', (code) => {
          if (abortController.signal.aborted) {
            return reject(new Error('Indexing cancelled'));
          }
          if (leftover) {
            parseCommitIndexStream('\x1e', leftover, (rec) => commits.push(rec));
          }
          if (code !== 0) {
            return reject(new Error(stderr.trim() || `git log exited with code ${code}`));
          }
          resolve();
        });
      }).catch((err) => {
        job.active = false;
        job.phase = abortController.signal.aborted ? 'cancelled' : 'error';
        job.error = err.message;
        this._emitProgress(repoId, job);
        throw err;
      });
    }

    const truncated = inspection.commitCount > maxCommits;
    const { shaIndex, refsBySha } = this._buildLookup(commits, inspection);
    const indexDurationMs = Math.round(performance.now() - started);

    job.phase = 'caching';
    job.progress = 0.97;
    this._emitProgress(repoId, job);

    // Save cache outside repo (best-effort for very large repos)
    try {
      this.cache.saveIndex(repoId, {
        headSha: inspection.headSha,
        refsHash,
        meta: { truncated, totalRepoCommits: inspection.commitCount, indexDurationMs, incrementalUsed },
        commits
      });
    } catch {
      // Cache persistence failure should never block exploration
    }

    const entry = {
      repoId,
      inspection,
      commits,
      shaIndex,
      refsBySha,
      refsHash,
      indexedAt: Date.now(),
      fromCache: false,
      incrementalUsed,
      truncated,
      indexDurationMs
    };
    this.memoryCache.set(repoId, entry);

    job.active = false;
    job.phase = 'complete';
    job.progress = 1;
    job.indexed = commits.length;
    this._emitProgress(repoId, job);

    return entry;
  }

  getCachedEntry(repoId) {
    return this.memoryCache.get(repoId) || null;
  }

  invalidate(repoId) {
    this.memoryCache.delete(repoId);
    this.cache.deleteRepoCache(repoId);
  }
}
