import { BaseProviderAdapter } from './base-adapter.js';
import { redactSecrets } from '../security.js';

/**
 * GitHub & GitHub Enterprise REST API adapter.
 * Read-only GET requests only; credentials are never logged or sent to the frontend.
 */
export class GitHubAdapter extends BaseProviderAdapter {
  constructor({ baseUrl = 'https://api.github.com', repoSlug, token = null }) {
    super({ type: 'github', baseUrl, repoSlug, token });
  }

  _headers() {
    const headers = {
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'Git-Analytics/1.0',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    return headers;
  }

  async _getJson(endpoint, { signal = null } = {}) {
    const url = `${this.baseUrl}${endpoint}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: this._headers(),
      signal
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const hint = res.status === 401 ? 'Check your personal access token.'
        : res.status === 403 ? 'Access forbidden or rate limit exceeded.'
          : res.status === 404 ? 'Repository or endpoint not found (verify slug and token scopes).'
            : '';
      throw new Error(redactSecrets(`GitHub API ${res.status}: ${hint} ${body.slice(0, 200)}`, [this.token]));
    }
    return res.json();
  }

  _encodedRepoPath() {
    const parts = String(this.repoSlug || '').split('/').filter(Boolean);
    if (parts.length !== 2) {
      throw new Error(`Invalid GitHub repository slug "${this.repoSlug}" (expected owner/repo)`);
    }
    return `${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`;
  }

  async testInstance({ signal = null } = {}) {
    if (this.token) {
      const user = await this._getJson('/user', { signal });
      return {
        ok: true,
        type: 'github',
        baseUrl: this.baseUrl,
        authenticated: true,
        username: user.login || null,
        name: user.name || null,
        version: null
      };
    }
    await this._getJson('/rate_limit', { signal });
    return {
      ok: true,
      type: 'github',
      baseUrl: this.baseUrl,
      authenticated: false,
      username: null,
      name: null,
      version: null
    };
  }

  async testConnection({ signal = null } = {}) {
    const data = await this._getJson(`/repos/${this._encodedRepoPath()}`, { signal });
    return {
      ok: true,
      fullName: data.full_name,
      defaultBranch: data.default_branch,
      private: Boolean(data.private),
      htmlUrl: data.html_url
    };
  }

  async fetchMergeRequests({ perPage = 50, maxPages = 2, includeStatus = false, statusLimit = 10, signal = null } = {}) {
    const prs = [];
    const repoPath = this._encodedRepoPath();
    let statusFetched = 0;
    for (let page = 1; page <= maxPages; page++) {
      const list = await this._getJson(
        `/repos/${repoPath}/pulls?state=all&sort=updated&direction=desc&per_page=${perPage}&page=${page}`,
        { signal }
      );
      if (!Array.isArray(list) || list.length === 0) break;
      for (const pr of list) {
        const state = pr.merged_at ? 'merged' : pr.state === 'open' ? 'open' : 'closed';
        let pipelineStatus = null;
        if (includeStatus && statusFetched < statusLimit && pr.head?.sha) {
          statusFetched++;
          try {
            const status = await this._getJson(`/repos/${repoPath}/commits/${encodeURIComponent(pr.head.sha)}/status`, { signal });
            if (status?.state === 'success') pipelineStatus = 'success';
            else if (status?.state === 'failure' || status?.state === 'error') pipelineStatus = 'failed';
            else if (status?.state === 'pending') pipelineStatus = 'pending';
          } catch { /* ignore optional check errors / rate limits */ }
        }
        prs.push(BaseProviderAdapter.normalizeMR({
          provider: 'github',
          number: pr.number,
          title: pr.title,
          description: pr.body || '',
          state,
          draft: Boolean(pr.draft),
          author: pr.user ? { name: pr.user.login, username: pr.user.login, avatarUrl: pr.user.avatar_url } : null,
          reviewers: (pr.requested_reviewers || []).map(r => ({ name: r.login, username: r.login })),
          approvalStatus: null,
          sourceBranch: pr.head?.ref || null,
          targetBranch: pr.base?.ref || null,
          createdAt: pr.created_at,
          mergedAt: pr.merged_at,
          closedAt: pr.closed_at,
          url: pr.html_url,
          mergeCommitSha: pr.merge_commit_sha || null,
          commitShas: [],
          mergeMethod: pr.merged_at ? (pr.merge_commit_sha ? 'merge' : null) : null,
          pipelineStatus,
          labels: (pr.labels || []).map(l => l.name)
        }));
      }
      if (list.length < perPage) break;
    }
    return prs;
  }

  async fetchReleases({ perPage = 40, signal = null } = {}) {
    const list = await this._getJson(`/repos/${this._encodedRepoPath()}/releases?per_page=${perPage}`, { signal });
    if (!Array.isArray(list)) return [];
    return list.map(r => ({
      provider: 'github',
      id: r.id,
      tagName: r.tag_name,
      name: r.name || r.tag_name,
      body: r.body || '',
      prerelease: Boolean(r.prerelease),
      draft: Boolean(r.draft),
      publishedAt: r.published_at || r.created_at,
      author: r.author?.login || null,
      url: r.html_url
    }));
  }
}
