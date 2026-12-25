import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLONES_DIR,
  DATA_DIR,
  DEFAULT_BRANCH_CATEGORIES,
  DEMO_DIR,
  STATE_FILE
} from './config.js';
import { git } from './git-executor.js';
import { parseRefs, parseRemotes, parseWorktrees, REF_FORMAT } from './git-parser.js';
import {
  assertPathAuthorized,
  assertSafeRemoteUrl,
  canonicalizePath,
  ensureDir,
  isPathWithin,
  sanitizeRemoteUrl,
  SecurityError
} from './security.js';

function makeRepoId(canonicalRoot) {
  return crypto.createHash('sha256').update(canonicalRoot).digest('hex').slice(0, 16);
}

/**
 * Manages registered repositories, authorized parent directories, discovery,
 * worktree/bare/shallow/detached-HEAD inspection, favorites, recents, and
 * explicitly authorized remote cloning into the managed local cache.
 */
export class RepoManager {
  constructor(stateFile = STATE_FILE) {
    this.stateFile = stateFile;
    this.state = {
      authorizedDirs: [],
      repos: {},       // repoId -> { id, name, path, isDemo, isClone, remoteUrl, favorite, lastOpenedAt, addedAt }
      recentIds: [],
      branchCategories: DEFAULT_BRANCH_CATEGORIES,
      preferences: {
        theme: 'dark',
        density: 'normal',
        privacyMode: false
      },
      providers: {
        // host -> { type: 'github'|'gitlab', baseUrl, label }
      }
    };
    this._load();
  }

  _load() {
    ensureDir(DATA_DIR, 0o700);
    ensureDir(CLONES_DIR, 0o700);
    if (fs.existsSync(this.stateFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        this.state = {
          ...this.state,
          ...parsed,
          preferences: { ...this.state.preferences, ...(parsed.preferences || {}) },
          providers: { ...(parsed.providers || {}) }
        };
      } catch {
        // Preserve defaults if state file is corrupted
      }
    }
    if (!Array.isArray(this.state.branchCategories) || this.state.branchCategories.length === 0) {
      this.state.branchCategories = DEFAULT_BRANCH_CATEGORIES;
    }
  }

  _save() {
    ensureDir(path.dirname(this.stateFile), 0o700);
    const tmp = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.stateFile);
  }

  getAuthorizedDirs() {
    // Managed clones and demo dir are always implicitly accessible inside the app data dir
    const list = [...this.state.authorizedDirs];
    if (fs.existsSync(CLONES_DIR) && !list.includes(CLONES_DIR)) list.push(CLONES_DIR);
    if (fs.existsSync(DEMO_DIR) && !list.includes(DEMO_DIR)) list.push(DEMO_DIR);
    return list;
  }

  getUserAuthorizedDirs() {
    return [...this.state.authorizedDirs];
  }

  addAuthorizedDir(dirPath) {
    const canonical = canonicalizePath(dirPath);
    const stat = fs.statSync(canonical);
    if (!stat.isDirectory()) {
      throw new SecurityError('Authorized path must be a directory');
    }
    if (!this.state.authorizedDirs.includes(canonical)) {
      this.state.authorizedDirs.push(canonical);
      this._save();
    }
    return canonical;
  }

  removeAuthorizedDir(dirPath) {
    const target = path.resolve(dirPath);
    this.state.authorizedDirs = this.state.authorizedDirs.filter(d => path.resolve(d) !== target);
    this._save();
    return this.getUserAuthorizedDirs();
  }

  /**
   * Lists repositories with favorite & recent ordering.
   */
  listRepos() {
    const entries = Object.values(this.state.repos);
    return entries.sort((a, b) => {
      if (Boolean(a.favorite) !== Boolean(b.favorite)) return a.favorite ? -1 : 1;
      return (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0);
    });
  }

  getRepo(repoId) {
    const entry = this.state.repos[repoId];
    if (!entry) return null;
    return entry;
  }

  /**
   * Opens and registers a local Git repository.
   * Requires `authorize=true` explicitly from the user action if the path is not yet
   * within an authorized directory.
   */
  async openLocalRepo(inputPath, { authorize = false, isDemo = false, isClone = false, remoteUrl = null } = {}) {
    const canonical = authorize
      ? canonicalizePath(inputPath)
      : assertPathAuthorized(inputPath, this.getAuthorizedDirs());

    const stat = fs.statSync(canonical);
    if (!stat.isDirectory()) {
      throw new SecurityError('Repository path must be a directory');
    }

    const inspection = await this.inspectRepo(canonical);
    const repoRoot = inspection.workTree || inspection.gitDir;
    const canonicalRoot = canonicalizePath(repoRoot);

    if (authorize && !isDemo && !isClone) {
      if (!this.state.authorizedDirs.some(d => isPathWithin(canonicalRoot, d))) {
        this.state.authorizedDirs.push(canonicalRoot);
      }
    }

    const id = makeRepoId(canonicalRoot);
    const existing = this.state.repos[id];
    const now = Date.now();
    const entry = {
      id,
      name: isDemo ? 'Git Analytics Demo Repository' : path.basename(canonicalRoot),
      path: canonicalRoot,
      isDemo: Boolean(isDemo || existing?.isDemo),
      isClone: Boolean(isClone || existing?.isClone),
      remoteUrl: remoteUrl ? sanitizeRemoteUrl(remoteUrl) : (existing?.remoteUrl || inspection.remotes[0]?.fetchUrl || null),
      favorite: Boolean(existing?.favorite),
      addedAt: existing?.addedAt || now,
      lastOpenedAt: now,
      isBare: inspection.isBare,
      isShallow: inspection.isShallow,
      isWorktree: inspection.isWorktree,
      objectFormat: inspection.objectFormat
    };

    this.state.repos[id] = entry;
    this.state.recentIds = [id, ...this.state.recentIds.filter(r => r !== id)].slice(0, 30);
    this._save();

    return { repo: entry, inspection };
  }

  toggleFavorite(repoId) {
    const repo = this.state.repos[repoId];
    if (!repo) return null;
    repo.favorite = !repo.favorite;
    this._save();
    return repo;
  }

  removeRepo(repoId) {
    if (!this.state.repos[repoId]) return false;
    delete this.state.repos[repoId];
    this.state.recentIds = this.state.recentIds.filter(id => id !== repoId);
    this._save();
    return true;
  }

  /**
   * Discovers Git repositories within an explicitly authorized parent directory.
   */
  async discoverRepos(parentDir, { maxDepth = 3, authorize = false } = {}) {
    const canonicalParent = authorize ? this.addAuthorizedDir(parentDir) : assertPathAuthorized(parentDir, this.getAuthorizedDirs());
    const found = [];
    const seen = new Set();

    const walk = (dir, depth) => {
      if (depth > maxDepth || found.length >= 200) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      const names = new Set(entries.map(e => e.name));
      // Standard or worktree git repo (.git dir or .git file)
      if (names.has('.git')) {
        if (!seen.has(dir)) {
          seen.add(dir);
          found.push({ path: dir, name: path.basename(dir), bare: false });
        }
        return;
      }
      // Bare repository heuristic
      if (names.has('HEAD') && names.has('objects') && names.has('refs')) {
        if (!seen.has(dir)) {
          seen.add(dir);
          found.push({ path: dir, name: path.basename(dir), bare: true });
        }
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build') continue;
        walk(path.join(dir, entry.name), depth + 1);
      }
    };

    walk(canonicalParent, 0);
    return { parentDir: canonicalParent, repos: found.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /**
   * Explicitly authorized remote repository clone into managed local cache.
   */
  async cloneRemoteRepo(remoteUrl, { depth = null, confirmed = false, signal = null } = {}) {
    if (!confirmed) {
      throw new SecurityError('Explicit user authorization is required before cloning a remote repository');
    }
    const safeUrl = assertSafeRemoteUrl(remoteUrl);
    ensureDir(CLONES_DIR, 0o700);
    const slug = crypto.createHash('sha256').update(safeUrl).digest('hex').slice(0, 12);
    const baseName = safeUrl.split('/').pop().replace(/\.git$/i, '').replace(/[^A-Za-z0-9._-]/g, '_') || 'repo';
    const targetDir = path.join(CLONES_DIR, `${baseName}-${slug}.git`);

    if (!fs.existsSync(targetDir)) {
      await git.cloneAuthorized(safeUrl, targetDir, { bare: true, depth, signal });
    }
    return this.openLocalRepo(targetDir, { authorize: true, isClone: true, remoteUrl: safeUrl });
  }

  /**
   * Deeply inspects repository metadata using read-only Git commands.
   * Never assumes a branch is named main or master.
   */
  async inspectRepo(repoPath) {
    const revParse = await git.exec(repoPath, [
      'rev-parse',
      '--git-dir',
      '--git-common-dir',
      '--is-bare-repository',
      '--is-shallow-repository',
      '--is-inside-work-tree'
    ]);
    const lines = revParse.stdout.split(/\r?\n/).filter(Boolean);
    const rawGitDir = lines[0] || '.git';
    const rawCommonDir = lines[1] || rawGitDir;
    const isBare = lines[2] === 'true';
    const isShallow = lines[3] === 'true';
    const isInsideWorkTree = lines[4] === 'true';

    const gitDir = path.resolve(repoPath, rawGitDir);
    const commonDir = path.resolve(repoPath, rawCommonDir);
    const isWorktree = gitDir !== commonDir;

    let workTree = null;
    if (!isBare && isInsideWorkTree) {
      try {
        const wtRes = await git.exec(repoPath, ['rev-parse', '--show-toplevel']);
        workTree = wtRes.stdout.trim() || repoPath;
      } catch {
        workTree = repoPath;
      }
    }

    // Object format (SHA-1 vs SHA-256)
    let objectFormat = 'sha1';
    try {
      const fmtRes = await git.exec(repoPath, ['rev-parse', '--show-object-format'], { allowNonZero: true });
      if (fmtRes.exitCode === 0 && fmtRes.stdout.trim()) {
        objectFormat = fmtRes.stdout.trim();
      }
    } catch { /* fallback sha1 */ }

    // HEAD inspection (handles empty repos and detached HEAD)
    let headSha = null;
    let currentBranch = null;
    let detachedHead = false;
    try {
      const headRes = await git.exec(repoPath, ['rev-parse', '--verify', 'HEAD'], { allowNonZero: true });
      if (headRes.exitCode === 0) {
        headSha = headRes.stdout.trim();
        const symRes = await git.exec(repoPath, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowNonZero: true });
        if (symRes.exitCode === 0 && symRes.stdout.trim()) {
          currentBranch = symRes.stdout.trim();
        } else {
          detachedHead = true;
        }
      }
    } catch { /* unborn repo */ }

    // Refs
    const refsRes = await git.exec(repoPath, ['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags', 'refs/stash']);
    const refs = parseRefs(refsRes.stdout);
    const localBranches = refs.filter(r => r.kind === 'local');
    const remoteBranches = refs.filter(r => r.kind === 'remote' && !r.symref);
    const remoteSymrefs = refs.filter(r => r.kind === 'remote' && r.symref);
    const tags = refs.filter(r => r.kind === 'tag');

    // Remotes (sanitized URLs)
    const remoteRes = await git.exec(repoPath, ['remote', '-v'], { allowNonZero: true });
    const remotes = parseRemotes(remoteRes.stdout).map(r => ({
      name: r.name,
      fetchUrl: sanitizeRemoteUrl(r.fetchUrl),
      pushUrl: sanitizeRemoteUrl(r.pushUrl)
    }));

    // Default branch detection (reliable evidence only; never blindly assumes main/master)
    let defaultBranch = null;
    let defaultBranchSource = null;

    // 1. Check remote symbolic HEAD (e.g., refs/remotes/origin/HEAD -> origin/trunk)
    const originSym = remoteSymrefs.find(r => r.name === 'origin/HEAD') || remoteSymrefs[0];
    if (originSym && originSym.symref) {
      const shortTarget = originSym.symref.replace(/^refs\/remotes\/[^/]+\//, '');
      if (localBranches.some(b => b.name === shortTarget)) {
        defaultBranch = shortTarget;
        defaultBranchSource = `remote symref (${originSym.name})`;
      } else {
        const remoteMatch = remoteBranches.find(b => b.fullName === originSym.symref);
        if (remoteMatch) {
          defaultBranch = remoteMatch.name;
          defaultBranchSource = `remote symref (${originSym.name})`;
        }
      }
    }

    // 2. Git config init.defaultBranch if it actually exists as a local branch
    if (!defaultBranch) {
      const cfg = await git.exec(repoPath, ['config', '--get', 'init.defaultBranch'], { allowNonZero: true });
      const candidate = cfg.exitCode === 0 ? cfg.stdout.trim() : '';
      if (candidate && localBranches.some(b => b.name === candidate)) {
        defaultBranch = candidate;
        defaultBranchSource = 'git config init.defaultBranch';
      }
    }

    // 3. Fallback: current branch if only 1 local branch, otherwise leave labeled transparently
    if (!defaultBranch && currentBranch && localBranches.length === 1) {
      defaultBranch = currentBranch;
      defaultBranchSource = 'sole local branch';
    } else if (!defaultBranch && localBranches.length > 0) {
      const common = ['main', 'master', 'trunk', 'develop'].find(n => localBranches.some(b => b.name === n));
      if (common) {
        defaultBranch = common;
        defaultBranchSource = 'conventional branch name (inferred)';
      } else {
        defaultBranch = currentBranch || localBranches[0].name;
        defaultBranchSource = currentBranch ? 'current HEAD branch (inferred)' : 'first local branch (inferred)';
      }
    }

    // Worktrees
    let worktrees = [];
    try {
      const wtList = await git.exec(repoPath, ['worktree', 'list', '--porcelain', '-z'], { allowNonZero: true });
      if (wtList.exitCode === 0) worktrees = parseWorktrees(wtList.stdout);
    } catch { /* ignore */ }

    // Available commit count (quick)
    let commitCount = 0;
    try {
      const cntRes = await git.exec(repoPath, ['rev-list', '--count', '--all'], { allowNonZero: true });
      if (cntRes.exitCode === 0) commitCount = Number(cntRes.stdout.trim()) || 0;
    } catch { /* ignore */ }

    // Mailmap presence
    const hasMailmap = !isBare && workTree ? fs.existsSync(path.join(workTree, '.mailmap')) : false;

    return {
      repoPath,
      workTree,
      gitDir,
      commonDir,
      isBare,
      isShallow,
      isWorktree,
      objectFormat,
      headSha,
      currentBranch,
      detachedHead,
      defaultBranch,
      defaultBranchSource,
      localBranches,
      remoteBranches,
      tags,
      remotes,
      worktrees,
      commitCount,
      hasMailmap,
      allRefs: refs
    };
  }

  getBranchCategories() {
    return this.state.branchCategories;
  }

  setBranchCategories(categories) {
    if (!Array.isArray(categories)) return this.state.branchCategories;
    this.state.branchCategories = categories.map(c => ({
      id: String(c.id || 'other').slice(0, 32),
      label: String(c.label || 'Other').slice(0, 48),
      color: /^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : '#94A3B8',
      pattern: String(c.pattern || '.*').slice(0, 200)
    }));
    this._save();
    return this.state.branchCategories;
  }

  getPreferences() {
    return this.state.preferences;
  }

  updatePreferences(patch) {
    this.state.preferences = { ...this.state.preferences, ...patch };
    this._save();
    return this.state.preferences;
  }

  getProvidersConfig() {
    return this.state.providers || {};
  }

  setProviderConfig(host, cfg) {
    if (!this.state.providers) this.state.providers = {};
    const cleanHost = String(host || '').trim().toLowerCase();
    if (!cleanHost) return this.state.providers;
    if (!cfg) {
      delete this.state.providers[cleanHost];
    } else {
      this.state.providers[cleanHost] = {
        type: cfg.type === 'gitlab' ? 'gitlab' : 'github',
        baseUrl: String(cfg.baseUrl || '').replace(/\/+$/, ''),
        label: String(cfg.label || cleanHost).slice(0, 64),
        repoSlug: cfg.repoSlug ? String(cfg.repoSlug).trim() : null
      };
    }
    this._save();
    return this.state.providers;
  }
}
