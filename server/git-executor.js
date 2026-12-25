import { spawn } from 'node:child_process';
import { GIT_COMMAND_TIMEOUT_MS } from './config.js';
import { redactSecrets } from './security.js';

/**
 * Read-only Git command allowlist.
 * Mutating commands (commit, push, pull, fetch, rebase, reset, checkout, branch -D, gc, etc.)
 * are explicitly blocked by design. Remote clone is only exposed through a dedicated
 * explicitly authorized method.
 */
const ALLOWED_READ_SUBCOMMANDS = new Set([
  'rev-parse',
  'symbolic-ref',
  'for-each-ref',
  'log',
  'rev-list',
  'show',
  'cat-file',
  'diff',
  'diff-tree',
  'ls-tree',
  'ls-files',
  'merge-base',
  'remote',
  'tag',
  'branch',
  'worktree',
  'config',
  'check-mailmap',
  'shortlog',
  'status',
  'count-objects',
  'patch-id',
  'cherry',
  'version',
  'show-ref',
  'name-rev',
  'describe',
  'blame',
  'grep'
]);

const FORBIDDEN_FLAGS = new Set([
  '--exec',
  '--upload-pack',
  '--receive-pack',
  '--ext-diff',
  '--textconv'
]);

export class GitCommandError extends Error {
  constructor(message, { code = null, stderr = '', args = [] } = {}) {
    super(message);
    this.name = 'GitCommandError';
    this.code = code;
    this.stderr = redactSecrets(stderr);
    this.args = args;
  }
}

function buildSafeEnv(extraEnv = {}) {
  return {
    PATH: process.env.PATH || '',
    HOME: process.env.HOME || '',
    USERPROFILE: process.env.USERPROFILE || '',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    GIT_NO_REPLACE_OBJECTS: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    ...extraEnv
  };
}

/**
 * Safety config prefixes injected before every Git invocation so hooks, fsmonitor,
 * pagers, external diff drivers, or quotePath never run or corrupt unicode names.
 */
const SAFE_GIT_CONFIG = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.quotepath=false',
  '-c', 'core.pager=cat',
  '-c', 'diff.external=',
  '-c', 'color.ui=never'
];

export class GitExecutor {
  constructor(gitBinary = process.env.GIT_ANALYTICS_GIT_BIN || 'git') {
    this.gitBinary = gitBinary;
  }

  /**
   * Executes a read-only Git command using argument-array spawning (never a shell).
   */
  exec(cwd, args, {
    signal = null,
    timeoutMs = GIT_COMMAND_TIMEOUT_MS,
    maxBuffer = 64 * 1024 * 1024,
    encoding = 'utf8',
    stdin = null,
    allowNonZero = false
  } = {}) {
    if (!Array.isArray(args) || args.length === 0) {
      return Promise.reject(new GitCommandError('Git command arguments must be a non-empty array'));
    }
    const subcommand = args[0];
    if (!ALLOWED_READ_SUBCOMMANDS.has(subcommand)) {
      return Promise.reject(new GitCommandError(`Blocked non-read-only Git subcommand: ${subcommand}`));
    }
    for (const arg of args) {
      if (typeof arg !== 'string') {
        return Promise.reject(new GitCommandError('Git arguments must be strings'));
      }
      if (arg.includes('\0')) {
        return Promise.reject(new GitCommandError('Git argument contains NUL byte'));
      }
      const flagName = arg.split('=')[0];
      if (FORBIDDEN_FLAGS.has(flagName)) {
        return Promise.reject(new GitCommandError(`Blocked unsafe Git flag: ${flagName}`));
      }
    }
    // Block `git branch` mutation flags, `git config` writes, `git remote` writes, `git tag` writes
    if (subcommand === 'branch' && args.some(a => /^(-[dDmMcC]|--delete|--move|--copy|--set-upstream|--unset-upstream|--edit-description)/.test(a))) {
      return Promise.reject(new GitCommandError('Blocked mutating git branch command'));
    }
    if (subcommand === 'tag' && args.some(a => /^(-[adfsux]|--delete|--annotate|--sign|--force|--message|--file)/.test(a))) {
      return Promise.reject(new GitCommandError('Blocked mutating git tag command'));
    }
    if (subcommand === 'remote' && args.some(a => /^(add|remove|rm|rename|set-url|set-head|set-branches|prune|update)$/.test(a))) {
      return Promise.reject(new GitCommandError('Blocked mutating git remote command'));
    }
    if (subcommand === 'config' && !args.some(a => a === '--get' || a === '--get-all' || a === '--list' || a === '-l')) {
      return Promise.reject(new GitCommandError('Blocked mutating git config command'));
    }
    if (subcommand === 'worktree' && args[1] !== 'list') {
      return Promise.reject(new GitCommandError('Blocked mutating git worktree command'));
    }

    const fullArgs = [...SAFE_GIT_CONFIG, ...args];
    return this._spawn(cwd, fullArgs, { signal, timeoutMs, maxBuffer, encoding, stdin, allowNonZero });
  }

  /**
   * Streams stdout of a read-only Git command line/chunk-by-chunk (for 100k+ commit repos).
   */
  spawnStream(cwd, args, { signal = null } = {}) {
    if (!Array.isArray(args) || !ALLOWED_READ_SUBCOMMANDS.has(args[0])) {
      throw new GitCommandError(`Blocked non-read-only Git subcommand: ${args?.[0]}`);
    }
    for (const arg of args) {
      if (typeof arg !== 'string' || arg.includes('\0')) {
        throw new GitCommandError('Invalid Git stream argument');
      }
      if (FORBIDDEN_FLAGS.has(arg.split('=')[0])) {
        throw new GitCommandError(`Blocked unsafe Git flag: ${arg}`);
      }
    }
    const child = spawn(this.gitBinary, [...SAFE_GIT_CONFIG, ...args], {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildSafeEnv(),
      windowsHide: true
    });
    if (signal) {
      const onAbort = () => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
        child.once('close', () => signal.removeEventListener('abort', onAbort));
      }
    }
    return child;
  }

  /**
   * Explicitly authorized remote clone into the managed local cache only.
   * Never executed automatically.
   */
  cloneAuthorized(remoteUrl, targetDir, { bare = true, depth = null, signal = null, timeoutMs = 600000 } = {}) {
    const args = ['clone', '--no-hardlinks'];
    if (bare) args.push('--bare');
    if (depth && Number.isInteger(depth) && depth > 0) {
      args.push('--depth', String(depth));
    }
    args.push('--', remoteUrl, targetDir);
    return this._spawn(process.cwd(), [...SAFE_GIT_CONFIG, ...args], {
      signal,
      timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      encoding: 'utf8',
      allowNonZero: false
    });
  }

  /**
   * Executes a pipe-free stdin-to-stdout patch-id calculation.
   */
  computePatchIds(cwd, diffText, { signal = null } = {}) {
    return this.exec(cwd, ['patch-id', '--stable'], {
      stdin: diffText,
      signal,
      maxBuffer: 32 * 1024 * 1024
    });
  }

  _spawn(cwd, args, { signal, timeoutMs, maxBuffer, encoding, stdin, allowNonZero }) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        return reject(new GitCommandError('Git operation cancelled', { code: 'ABORT_ERR', args }));
      }

      const child = spawn(this.gitBinary, args, {
        cwd,
        shell: false,
        stdio: [stdin !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        env: buildSafeEnv(),
        windowsHide: true
      });

      const stdoutChunks = [];
      const stderrChunks = [];
      let stdoutBytes = 0;
      let settled = false;
      let truncated = false;

      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(result);
      };

      const onAbort = () => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        finish(new GitCommandError('Git operation cancelled', { code: 'ABORT_ERR', args }));
      };

      const timer = timeoutMs > 0 ? setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        finish(new GitCommandError(`Git command timed out after ${timeoutMs}ms`, { code: 'ETIMEDOUT', args }));
      }, timeoutMs) : null;

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout.on('data', (chunk) => {
        if (stdoutBytes + chunk.length > maxBuffer) {
          truncated = true;
          try { child.kill('SIGTERM'); } catch { /* ignore */ }
          return;
        }
        stdoutBytes += chunk.length;
        stdoutChunks.push(chunk);
      });

      child.stderr.on('data', (chunk) => {
        if (stderrChunks.reduce((s, c) => s + c.length, 0) < 1024 * 1024) {
          stderrChunks.push(chunk);
        }
      });

      child.on('error', (err) => {
        finish(new GitCommandError(`Failed to spawn git: ${err.message}`, { code: err.code, args }));
      });

      child.on('close', (code) => {
        const stderr = Buffer.concat(stderrChunks).toString('utf8');
        if (truncated) {
          return finish(new GitCommandError(`Git output exceeded maximum buffer (${maxBuffer} bytes)`, {
            code: 'EMAXBUFFER',
            stderr,
            args
          }));
        }
        const rawBuf = Buffer.concat(stdoutChunks);
        const stdout = encoding === 'buffer' ? rawBuf : rawBuf.toString(encoding);
        if (code !== 0 && !allowNonZero) {
          return finish(new GitCommandError(
            redactSecrets(stderr.trim()) || `Git command exited with code ${code}`,
            { code, stderr, args }
          ));
        }
        finish(null, { stdout, stderr, exitCode: code ?? 0 });
      });

      if (stdin !== null && child.stdin) {
        child.stdin.on('error', () => { /* child may exit early */ });
        child.stdin.end(stdin);
      }
    });
  }
}

export const git = new GitExecutor();
