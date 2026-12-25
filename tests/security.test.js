import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { GitExecutor } from '../server/git-executor.js';
import {
  assertPathAuthorized,
  assertSafeGitRef,
  assertSafeHttpUrl,
  assertSafeRemoteUrl,
  assertSafeRepoFilePath,
  assertSafeSingleGitRef,
  isAllowedOrigin,
  isLoopbackHostHeader,
  redactSecrets,
  sanitizeRemoteUrl,
  SecretVault,
  timingSafeTokenEqual
} from '../server/security.js';

describe('security & read-only enforcement', () => {
  it('blocks mutating Git subcommands and dangerous flags', async () => {
    const gx = new GitExecutor();
    for (const bad of [
      ['commit', '-m', 'nope'],
      ['push', 'origin', 'main'],
      ['pull'],
      ['fetch'],
      ['rebase', 'main'],
      ['reset', '--hard'],
      ['checkout', 'main'],
      ['gc'],
      ['branch', '-D', 'feature'],
      ['tag', '-a', 'v1'],
      ['remote', 'add', 'evil', 'https://evil'],
      ['config', 'core.pager', 'sh'],
      ['worktree', 'remove', '/tmp/x'],
      ['log', '--exec=id']
    ]) {
      await assert.rejects(() => gx.exec(process.cwd(), bad), /Blocked/);
    }
  });

  it('rejects command/flag injection in refs, paths, and remote URLs', () => {
    assert.throws(() => assertSafeGitRef('--upload-pack=sh'));
    assert.throws(() => assertSafeGitRef('main\nrm'));
    assert.equal(assertSafeGitRef('feature/my-branch_1.0'), 'feature/my-branch_1.0');
    assert.throws(() => assertSafeSingleGitRef('main..develop'));
    assert.equal(assertSafeSingleGitRef('release/v1.0'), 'release/v1.0');

    assert.throws(() => assertSafeHttpUrl('javascript:alert(1)'));
    assert.throws(() => assertSafeHttpUrl('file:///etc/passwd'));
    assert.equal(assertSafeHttpUrl('https://api.github.com/'), 'https://api.github.com');

    assert.throws(() => assertSafeRepoFilePath('../../etc/passwd'));
    assert.throws(() => assertSafeRepoFilePath('/etc/passwd'));
    assert.throws(() => assertSafeRepoFilePath('a\0b'));
    assert.equal(assertSafeRepoFilePath('src/auth/token.js'), 'src/auth/token.js');

    assert.throws(() => assertSafeRemoteUrl('ext::sh -c id'));
    assert.throws(() => assertSafeRemoteUrl('file:///etc/passwd'));
    assert.equal(assertSafeRemoteUrl('https://github.com/org/repo.git'), 'https://github.com/org/repo.git');
    assert.equal(assertSafeRemoteUrl('git@github.com:org/repo.git'), 'git@github.com:org/repo.git');
    assert.ok(!sanitizeRemoteUrl('https://user:supersecret@github.com/o/r.git').includes('supersecret'));
  });

  it('enforces canonical path authorization boundaries', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'git-analytics-sec-'));
    const allowed = path.join(tmp, 'allowed');
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(allowed);
    fs.mkdirSync(outside);
    try {
      assert.ok(assertPathAuthorized(allowed, [allowed]));
      assert.throws(() => assertPathAuthorized(outside, [allowed]), /Access denied/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('validates loopback Host, Origin, and secret redaction', () => {
    assert.equal(isLoopbackHostHeader('127.0.0.1:4377', 4377), true);
    assert.equal(isLoopbackHostHeader('localhost:4377', 4377), true);
    assert.equal(isLoopbackHostHeader('evil.com', 4377), false);

    assert.equal(isAllowedOrigin('http://127.0.0.1:4377', 4377), true);
    assert.equal(isAllowedOrigin('https://evil.example.com', 4377), false);

    assert.equal(timingSafeTokenEqual('abc123', 'abc123'), true);
    assert.equal(timingSafeTokenEqual('abc123', 'abc124'), false);

    const leaked = 'Authorization: Bearer ghp_1234567890abcdefghijklmno';
    assert.ok(!redactSecrets(leaked).includes('ghp_1234567890'));
  });

  it('encrypts and decrypts secrets inside local AES-256-GCM vault', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'git-analytics-vault-'));
    try {
      const vault = new SecretVault(path.join(tmp, 'v.json'), path.join(tmp, 'v.key'));
      vault.set('provider:github.com', 'ghp_secret_value_123456');
      assert.equal(vault.has('provider:github.com'), true);
      assert.equal(vault.get('provider:github.com'), 'ghp_secret_value_123456');
      const disk = fs.readFileSync(path.join(tmp, 'v.json'), 'utf8');
      assert.ok(!disk.includes('ghp_secret_value_123456'));
      vault.delete('provider:github.com');
      assert.equal(vault.has('provider:github.com'), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
