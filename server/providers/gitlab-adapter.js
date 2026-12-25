import { BaseProviderAdapter } from './base-adapter.js';
import { redactSecrets } from '../security.js';

/**
 * Strips trailing slashes and an optional trailing `/api/v4` so users can pass
 * either `https://gitlab.example.com` or `https://gitlab.example.com/api/v4`
 * (including relative URL subpaths like `https://example.com/gitlab`).
 */
export function normalizeGitLabBaseUrl(rawBaseUrl = 'https://gitlab.com') {
  return String(rawBaseUrl || 'https://gitlab.com')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/v4$/i, '')
    .replace(/\/+$/, '');
}

/**
 * Formats network / TLS / JSON errors with actionable hints for self-hosted GitLab.
 */
function formatGitLabFetchError(err, baseUrl, token) {
  const code = err?.cause?.code || err?.code || '';
  if (
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'CERT_HAS_EXPIRED' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID'
  ) {
    return new Error(redactSecrets(
      `TLS certificate verification failed for ${baseUrl} (${code}). If this self-hosted GitLab uses an internal or self-signed CA, set NODE_EXTRA_CA_CERTS=/path/to/ca.pem before starting Git Analytics.`,
      [token]
    ));
  }
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ETIMEDOUT') {
    return new Error(redactSecrets(
      `Could not reach GitLab at ${baseUrl} (${code}). Verify the host, port, VPN/network access, and URL scheme.`,
      [token]
    ));
  }
  return new Error(redactSecrets(err?.message || `GitLab request failed for ${baseUrl}`, [token]));
}

/**
 * GitLab & Self-managed GitLab REST API v4 adapter.
 * Read-only GET requests only; credentials stay inside the local encrypted vault.
 */
export class GitLabAdapter extends BaseProviderAdapter {
  constructor({ baseUrl = 'https://gitlab.com', repoSlug, token = null }) {
    super({ type: 'gitlab', baseUrl: normalizeGitLabBaseUrl(baseUrl), repoSlug, token });
  }

  _headers() {
    const headers = {
      'Accept': 'application/json',
      'User-Agent': 'Git-Analytics/1.0'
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
    let res;
    try {
      res = await fetch(url, {
        method: 'GET',
        headers: this._headers(),
        signal
      });
    } catch (err) {
      throw formatGitLabFetchError(err, this.baseUrl, this.token);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const hint = res.status === 401 ? 'Check your GitLab personal access token (read_api scope).'
        : res.status === 403 ? 'Insufficient scope or access forbidden (ensure read_api scope).'
          : res.status === 404 ? 'Project or endpoint not found (verify base URL, project path, and token scopes).'
            : '';
      throw new Error(redactSecrets(`GitLab API ${res.status}: ${hint} ${body.slice(0, 200)}`.trim(), [this.token]));
    }
    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      const looksHtml = contentType.includes('text/html') || /^\s*<!doctype|^\s*<html/i.test(text);
      const hint = looksHtml
        ? 'Received an HTML page instead of JSON (check the base URL or whether an SSO/login proxy intercepted the request).'
        : `Expected JSON response from GitLab API (${contentType || 'unknown content-type'}).`;
      throw new Error(redactSecrets(`GitLab API error at ${this.baseUrl}/api/v4${endpoint}: ${hint}`, [this.token]));
    }
  }

  async testInstance({ signal = null } = {}) {
    if (this.token) {
      const user = await this._getJson('/user', { signal });
      let version = null;
      try {
        const ver = await this._getJson('/version', { signal });
        if (ver?.version) version = ver.version;
      } catch { /* /version may be restricted on some instances */ }
      return {
        ok: true,
        type: 'gitlab',
        baseUrl: this.baseUrl,
        authenticated: true,
        username: user.username || null,
        name: user.name || null,
        version
      };
    }
    const projects = await this._getJson('/projects?per_page=1', { signal });
    if (!Array.isArray(projects)) {
      throw new Error(redactSecrets(`Unexpected response from GitLab API at ${this.baseUrl}/api/v4/projects`, [this.token]));
    }
    return {
      ok: true,
      type: 'gitlab',
      baseUrl: this.baseUrl,
      authenticated: false,
      username: null,
      name: null,
      version: null
    };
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
