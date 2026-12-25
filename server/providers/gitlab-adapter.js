import { BaseProviderAdapter } from './base-adapter.js';
import { redactSecrets } from '../security.js';

/**
 * GitLab & Self-managed GitLab REST API v4 adapter.
 * Read-only GET requests only; credentials stay inside the local encrypted vault.
 */
export class GitLabAdapter extends BaseProviderAdapter {
  constructor({ baseUrl = 'https://gitlab.com', repoSlug, token = null }) {
    super({ type: 'gitlab', baseUrl, repoSlug, token });
  }

  _headers() {
    const headers = {
      'Accept': 'application/json',
      'User-Agent': 'Meridian-Git-Explorer/1.0'
    };
    if (this.token) {
      headers['PRIVATE-TOKEN'] = this.token;
    }
    return headers;
  }

  _encodedProject() {
    return encodeURIComponent(this.repoSlug);
  }

  async _getJson(endpoint, { signal = null } = {}) {
    const url = `${this.baseUrl}/api/v4${endpoint}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: this._headers(),
      signal
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const hint = res.status === 401 ? 'Check your GitLab personal access token.'
        : res.status === 403 ? 'Insufficient scope or access forbidden.'
          : res.status === 404 ? 'Project not found (verify path and token scopes).'
            : '';
      throw new Error(redactSecrets(`GitLab API ${res.status}: ${hint} ${body.slice(0, 200)}`, [this.token]));
    }
    return res.json();
  }

  async testConnection({ signal = null } = {}) {
    const data = await this._getJson(`/projects/${this._encodedProject()}`, { signal });
    return {
      ok: true,
      fullName: data.path_with_namespace,
      defaultBranch: data.default_branch,
      private: data.visibility === 'private',
      htmlUrl: data.web_url
    };
  }

  async fetchMergeRequests({ perPage = 50, maxPages = 2, signal = null } = {}) {
    const mrs = [];
    for (let page = 1; page <= maxPages; page++) {
      const list = await this._getJson(
        `/projects/${this._encodedProject()}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=${perPage}&page=${page}`,
        { signal }
      );
      if (!Array.isArray(list) || list.length === 0) break;
      for (const mr of list) {
        const state = mr.state === 'merged' ? 'merged' : mr.state === 'opened' ? 'open' : 'closed';
        const pipelineRaw = mr.head_pipeline?.status || null;
        let pipelineStatus = null;
        if (pipelineRaw === 'success') pipelineStatus = 'success';
        else if (pipelineRaw === 'failed' || pipelineRaw === 'canceled') pipelineStatus = 'failed';
        else if (pipelineRaw === 'running') pipelineStatus = 'running';
        else if (pipelineRaw === 'pending') pipelineStatus = 'pending';

        mrs.push(BaseProviderAdapter.normalizeMR({
          provider: 'gitlab',
          number: mr.iid,
          title: mr.title,
          description: mr.description || '',
          state,
          draft: Boolean(mr.draft || mr.work_in_progress),
          author: mr.author ? { name: mr.author.name, username: mr.author.username, avatarUrl: mr.author.avatar_url } : null,
          reviewers: (mr.reviewers || []).map(r => ({ name: r.name, username: r.username })),
          approvalStatus: mr.approved_by?.length ? 'approved' : null,
          sourceBranch: mr.source_branch || null,
          targetBranch: mr.target_branch || null,
          createdAt: mr.created_at,
          mergedAt: mr.merged_at,
          closedAt: mr.closed_at,
          url: mr.web_url,
          mergeCommitSha: mr.merge_commit_sha || mr.squash_commit_sha || null,
          commitShas: mr.squash_commit_sha ? [mr.squash_commit_sha] : [],
          mergeMethod: mr.squash_commit_sha ? 'squash' : (mr.merge_commit_sha ? 'merge' : null),
          pipelineStatus,
          labels: mr.labels || []
        }));
      }
      if (list.length < perPage) break;
    }
    return mrs;
  }

  async fetchReleases({ perPage = 40, signal = null } = {}) {
    const list = await this._getJson(`/projects/${this._encodedProject()}/releases?per_page=${perPage}`, { signal });
    if (!Array.isArray(list)) return [];
    return list.map(r => ({
      provider: 'gitlab',
      id: r.tag_name,
      tagName: r.tag_name,
      name: r.name || r.tag_name,
      body: r.description || '',
      prerelease: Boolean(r.upcoming_release),
      draft: false,
      publishedAt: r.released_at || r.created_at,
      author: r.author?.username || null,
      url: r._links?.self || null
    }));
  }
}
