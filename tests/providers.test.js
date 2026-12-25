import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { GitHubAdapter } from '../server/providers/github-adapter.js';
import { GitLabAdapter } from '../server/providers/gitlab-adapter.js';
import { parseRemoteHost } from '../server/providers/provider-manager.js';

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
});
