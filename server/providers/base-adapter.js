/**
 * Common adapter interface for Git hosting providers.
 * Implementations:
 *   - GitHubAdapter (GitHub.com & GitHub Enterprise Server)
 *   - GitLabAdapter (GitLab.com & Self-managed GitLab)
 *
 * Future adapter extension points (not yet implemented):
 *   - Azure DevOps Adapter (dev.azure.com / Azure DevOps Server)
 *   - Bitbucket Adapter (bitbucket.org / Bitbucket Data Center)
 */
export class BaseProviderAdapter {
  constructor({ type, baseUrl, repoSlug, token = null }) {
    this.type = type;
    this.baseUrl = (baseUrl || '').replace(/\/+$/, '');
    this.repoSlug = repoSlug;
    this.token = token;
  }

  async testConnection() {
    throw new Error('Not implemented');
  }

  async fetchMergeRequests(_options = {}) {
    throw new Error('Not implemented');
  }

  async fetchReleases(_options = {}) {
    throw new Error('Not implemented');
  }

  /**
   * Normalizes a merge request record into Git Analytics' canonical shape.
   */
  static normalizeMR(raw) {
    return {
      provider: raw.provider,
      number: raw.number,
      title: raw.title || '',
      description: raw.description || '',
      state: raw.state || 'unknown', // 'open' | 'merged' | 'closed'
      draft: Boolean(raw.draft),
      author: raw.author || null,
      reviewers: raw.reviewers || [],
      approvalStatus: raw.approvalStatus || null,
      sourceBranch: raw.sourceBranch || null,
      targetBranch: raw.targetBranch || null,
      createdAt: raw.createdAt || null,
      mergedAt: raw.mergedAt || null,
      closedAt: raw.closedAt || null,
      url: raw.url || null,
      mergeCommitSha: raw.mergeCommitSha || null,
      commitShas: raw.commitShas || [],
      mergeMethod: raw.mergeMethod || null, // 'merge' | 'squash' | 'rebase' | 'fast-forward' | null
      pipelineStatus: raw.pipelineStatus || null, // 'success' | 'failed' | 'running' | 'pending' | null
      labels: raw.labels || []
    };
  }
}
