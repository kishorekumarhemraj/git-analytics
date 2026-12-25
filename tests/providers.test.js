import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { GitHubAdapter } from '../server/providers/github-adapter.js';
import { GitLabAdapter, normalizeGitLabBaseUrl } from '../server/providers/gitlab-adapter.js';
import { normalizeProviderInput, parseRemoteHost, ProviderManager } from '../server/providers/provider-manager.js';
import { RepoManager } from '../server/repo-manager.js';
import { SecretVault } from '../server/security.js';

describe('provider adapters (mocked local HTTP)', () => {
  it('parses remote host URLs accurately across GitHub, GitLab, Enterprise, Azure, Bitbucket', () => {
    assert.deepEqual(parseRemoteHost('https://github.com/org/repo.git'), { host: 'github.com', slug: 'org/repo', inferredType: 'github' });
    assert.deepEqual(parseRemoteHost('git@gitlab.com:group/sub/proj.git'), { host: 'gitlab.com', slug: 'group/sub/proj', inferredType: 'gitlab' });
    assert.equal(parseRemoteHost('https://dev.azure.com/org/proj/_git/repo').inferredType, 'azure-devops');
    assert.equal(parseRemoteHost('https://bitbucket.org/team/repo.git').inferredType, 'bitbucket');
  });

  it('fetches and normalizes GitHub PRs and Releases', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/repos/o/r') {
        res.end(JSON.stringify({ full_name: 'o/r', default_branch: 'main', private: false, html_url: 'https://github.com/o/r' }));
      } else if (req.url.startsWith('/repos/o/r/pulls')) {
        res.end(JSON.stringify([{
          number: 42, title: 'Add caching', body: 'Details', state: 'closed', merged_at: '2026-01-02T00:00:00Z',
          user: { login: 'alice' }, requested_reviewers: [{ login: 'bob' }],
          head: { ref: 'feat/cache', sha: '1'.repeat(40) }, base: { ref: 'main' },
          merge_commit_sha: '2'.repeat(40), html_url: 'https://github.com/o/r/pull/42', labels: [{ name: 'perf' }]
        }]));
      } else if (req.url.includes('/status')) {
        res.end(JSON.stringify({ state: 'success' }));
      } else if (req.url.startsWith('/repos/o/r/releases')) {
        res.end(JSON.stringify([{ id: 1, tag_name: 'v1.0.0', name: 'v1.0', body: 'notes', prerelease: false, published_at: '2026-01-03T00:00:00Z' }]));
      }
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const adapter = new GitHubAdapter({ baseUrl: `http://127.0.0.1:${server.address().port}`, repoSlug: 'o/r', token: 'ghp_testtoken_12345' });
      const info = await adapter.testConnection();
      assert.equal(info.fullName, 'o/r');
      const mrs = await adapter.fetchMergeRequests({ maxPages: 1, includeStatus: true });
      assert.equal(mrs.length, 1);
      assert.equal(mrs[0].state, 'merged');
      assert.equal(mrs[0].pipelineStatus, 'success');
      // Default fetch skips N+1 status calls
      const mrsFast = await adapter.fetchMergeRequests({ maxPages: 1 });
      assert.equal(mrsFast[0].pipelineStatus, null);
      // Reject malformed owner/repo slug
      const badAdapter = new GitHubAdapter({ baseUrl: `http://127.0.0.1:${server.address().port}`, repoSlug: 'o/r/extra' });
      await assert.rejects(() => badAdapter.testConnection(), /Invalid GitHub repository slug/);
      const rels = await adapter.fetchReleases();
      assert.equal(rels[0].tagName, 'v1.0.0');
    } finally {
      server.close();
    }
  });

  it('fetches and normalizes GitLab MRs and Releases', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/v4/projects/g%2Fp') {
        res.end(JSON.stringify({ path_with_namespace: 'g/p', default_branch: 'trunk', visibility: 'private', web_url: 'https://gitlab.example/g/p' }));
      } else if (req.url.includes('/merge_requests')) {
        res.end(JSON.stringify([{
          iid: 7, title: 'Fix parser', description: 'desc', state: 'merged',
          author: { name: 'Bob', username: 'bob' }, reviewers: [], source_branch: 'fix/p', target_branch: 'trunk',
          merged_at: '2026-02-01T00:00:00Z', squash_commit_sha: '3'.repeat(40),
          head_pipeline: { status: 'success' }, web_url: 'https://gitlab.example/g/p/-/merge_requests/7'
        }]));
      } else if (req.url.includes('/releases')) {
        res.end(JSON.stringify([{ tag_name: 'v2.0', name: 'Release 2', description: 'big', released_at: '2026-02-02T00:00:00Z' }]));
      }
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const adapter = new GitLabAdapter({ baseUrl: `http://127.0.0.1:${server.address().port}`, repoSlug: 'g/p', token: 'glpat-test_12345' });
      const mrs = await adapter.fetchMergeRequests({ maxPages: 1 });
      assert.equal(mrs.length, 1);
      assert.equal(mrs[0].mergeMethod, 'squash');
      assert.equal(mrs[0].number, 7);
      const rels = await adapter.fetchReleases();
      assert.equal(rels[0].tagName, 'v2.0');
    } finally {
      server.close();
    }
  });

  it('normalizes self-hosted GitLab hosts, ports, subpaths, and trailing /api/v4', () => {
    assert.equal(normalizeGitLabBaseUrl('https://git.company.com/api/v4/'), 'https://git.company.com');
    assert.equal(normalizeGitLabBaseUrl('https://git.company.com/gitlab/api/v4'), 'https://git.company.com/gitlab');

    assert.deepEqual(
      normalizeProviderInput({ host: 'https://git.acme.internal:8443/gitlab/api/v4/', type: 'gitlab' }),
      { host: 'git.acme.internal', type: 'gitlab', baseUrl: 'https://git.acme.internal:8443/gitlab' }
    );
    assert.deepEqual(
      normalizeProviderInput({ host: 'git.acme.internal:8443', type: 'gitlab' }),
      { host: 'git.acme.internal', type: 'gitlab', baseUrl: 'https://git.acme.internal:8443' }
    );
    assert.deepEqual(
      normalizeProviderInput({ host: 'git.acme.internal', type: 'gitlab', baseUrl: 'http://git.acme.internal:8080/api/v4' }),
      { host: 'git.acme.internal', type: 'gitlab', baseUrl: 'http://git.acme.internal:8080' }
    );
  });

  it('connects to self-hosted GitLab under custom hostname and subpath via ProviderManager', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/gitlab/api/v4/user') {
        assert.equal(req.headers['private-token'], 'glpat-selfhosted-secret');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ username: 'dev', name: 'Dev User' }));
      } else if (req.url === '/gitlab/api/v4/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '17.5.1' }));
      } else if (req.url === '/gitlab/api/v4/projects?per_page=1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
      } else if (req.url === '/gitlab/api/v4/projects/group%2Fsub%2Frepo') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ path_with_namespace: 'group/sub/repo', default_branch: 'main', visibility: 'internal', web_url: 'http://127.0.0.1/gitlab/group/sub/repo' }));
      } else if (req.url.startsWith('/gitlab/api/v4/projects/group%2Fsub%2Frepo/merge_requests')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([{
          iid: 12, title: 'Subpath MR', description: '', state: 'opened',
          author: { name: 'Dev', username: 'dev' }, source_branch: 'feat/x', target_branch: 'main',
          created_at: '2026-03-01T00:00:00Z', web_url: 'http://127.0.0.1/gitlab/group/sub/repo/-/merge_requests/12'
        }]));
      } else if (req.url.startsWith('/gitlab/api/v4/projects/group%2Fsub%2Frepo/releases')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: `Unexpected URL: ${req.url}` }));
      }
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'git-analytics-prov-'));
    try {
      const repoManager = new RepoManager(path.join(tmp, 'state.json'));
      const vault = new SecretVault(path.join(tmp, 'vault.enc.json'), path.join(tmp, 'vault.key'));
      const saved = new Map();
      const cache = {
        loadProviderData: (id, key) => saved.get(`${id}:${key}`) || null,
        saveProviderData: (id, key, payload) => saved.set(`${id}:${key}`, { payload })
      };
      const pm = new ProviderManager(repoManager, vault, cache);

      // Paste full self-hosted URL including /gitlab subpath and trailing /api/v4
      const providers = pm.saveProvider({
        host: `http://127.0.0.1:${port}/gitlab/api/v4/`,
        type: 'gitlab',
        token: 'glpat-selfhosted-secret'
      });
      assert.equal(providers.length, 1);
      assert.equal(providers[0].host, '127.0.0.1');
      assert.equal(providers[0].baseUrl, `http://127.0.0.1:${port}/gitlab`);
      assert.equal(providers[0].hasToken, true);

      // Instance test reuses stored vault token
      const check = await pm.testProvider({ host: '127.0.0.1' });
      assert.equal(check.ok, true);
      assert.equal(check.authenticated, true);
      assert.equal(check.username, 'dev');
      assert.equal(check.version, '17.5.1');

      // Public unauthenticated instance check
      const pubAdapter = new GitLabAdapter({ baseUrl: `http://127.0.0.1:${port}/gitlab/api/v4`, repoSlug: '' });
      const pubCheck = await pubAdapter.testInstance();
      assert.equal(pubCheck.ok, true);
      assert.equal(pubCheck.authenticated, false);

      // Sync strips /gitlab prefix from remote slug and fetches nested subgroup project
      const inspection = {
        remotes: [{ name: 'origin', fetchUrl: `http://127.0.0.1:${port}/gitlab/group/sub/repo.git` }]
      };
      const synced = await pm.syncRepo('repo1', inspection);
      assert.equal(synced.providerType, 'gitlab');
      assert.equal(synced.repoSlug, 'group/sub/repo');
      assert.equal(synced.mergeRequests.length, 1);
      assert.equal(synced.mergeRequests[0].number, 12);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      server.close();
    }
  });

  it('gives a clear error when self-hosted GitLab returns an HTML SSO page instead of JSON', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html><body>Sign in</body></html>');
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const adapter = new GitLabAdapter({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        repoSlug: 'g/p',
        token: 'custom-secret-token-xyz'
      });
      await assert.rejects(() => adapter.testConnection(), /HTML page instead of JSON/);
    } finally {
      server.close();
    }
  });
});
