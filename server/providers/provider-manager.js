import { GitHubAdapter } from './github-adapter.js';
import { GitLabAdapter } from './gitlab-adapter.js';
import { assertSafeHttpUrl } from '../security.js';

/**
 * Parses a Git remote URL (HTTPS, SSH, SCP-style) into { host, slug, inferredType }.
 */
export function parseRemoteHost(remoteUrl) {
  if (!remoteUrl || typeof remoteUrl !== 'string') return null;
  let host = null;
  let repoPath = null;

  const scp = remoteUrl.match(/^[A-Za-z0-9._-]+@([^:]+):(.+)$/);
  if (scp) {
    host = scp[1].toLowerCase();
    repoPath = scp[2];
  } else {
    try {
      const parsed = new URL(remoteUrl);
      host = parsed.hostname.toLowerCase();
      repoPath = parsed.pathname.replace(/^\/+/, '');
    } catch {
      return null;
    }
  }
  const slug = repoPath.replace(/\.git$/i, '').replace(/\/+$/, '');
  let inferredType = null;
  if (host === 'github.com' || host.includes('github')) inferredType = 'github';
  else if (host === 'gitlab.com' || host.includes('gitlab')) inferredType = 'gitlab';
  else if (host.includes('dev.azure.com') || host.includes('visualstudio.com')) inferredType = 'azure-devops';
  else if (host.includes('bitbucket')) inferredType = 'bitbucket';

  return { host, slug, inferredType };
}

/**
 * Coordinates provider detection, encrypted credential lookup, API sync,
 * and offline-friendly caching outside the repository.
 */
export class ProviderManager {
  constructor(repoManager, vault, cache) {
    this.repoManager = repoManager;
    this.vault = vault;
    this.cache = cache;
  }

  _vaultKeyForHost(host) {
    return `provider:${host.toLowerCase()}`;
  }

  listConfiguredProviders() {
    const cfgs = this.repoManager.getProvidersConfig();
    const out = [];
    for (const [host, cfg] of Object.entries(cfgs)) {
      out.push({
        host,
        type: cfg.type,
        baseUrl: cfg.baseUrl,
        label: cfg.label,
        hasToken: this.vault.has(this._vaultKeyForHost(host))
      });
    }
    return out;
  }

  saveProvider({ host, type, baseUrl, label, token }) {
    const cleanHost = String(host || '').trim().toLowerCase();
    if (!cleanHost) throw new Error('Provider host is required');
    const defaultBase = type === 'gitlab'
      ? (cleanHost === 'gitlab.com' ? 'https://gitlab.com' : `https://${cleanHost}`)
      : (cleanHost === 'github.com' ? 'https://api.github.com' : `https://${cleanHost}/api/v3`);
    const safeBase = assertSafeHttpUrl(baseUrl || defaultBase, 'provider base URL');
    this.repoManager.setProviderConfig(cleanHost, {
      type: type === 'gitlab' ? 'gitlab' : 'github',
      baseUrl: safeBase,
      label: label || cleanHost
    });
    if (token !== undefined) {
      if (token) this.vault.set(this._vaultKeyForHost(cleanHost), token);
      else this.vault.delete(this._vaultKeyForHost(cleanHost));
    }
    return this.listConfiguredProviders();
  }

  deleteProvider(host) {
    const cleanHost = String(host || '').trim().toLowerCase();
    this.repoManager.setProviderConfig(cleanHost, null);
    this.vault.delete(this._vaultKeyForHost(cleanHost));
    return this.listConfiguredProviders();
  }

  detectForRepo(inspection) {
    const remote = inspection.remotes?.find(r => r.name === 'origin') || inspection.remotes?.[0];
    if (!remote?.fetchUrl) return null;
    const parsed = parseRemoteHost(remote.fetchUrl);
    if (!parsed) return null;
    const cfgs = this.repoManager.getProvidersConfig();
    const cfg = cfgs[parsed.host];
    return {
      ...parsed,
      remoteName: remote.name,
      configured: Boolean(cfg),
      type: cfg?.type || parsed.inferredType,
      baseUrl: cfg?.baseUrl || null,
      hasToken: this.vault.has(this._vaultKeyForHost(parsed.host))
    };
  }

  _buildAdapter(detected, overrideSlug = null) {
    if (!detected) throw new Error('No supported remote detected for this repository');
    const type = detected.type;
    if (type !== 'github' && type !== 'gitlab') {
      throw new Error(`Provider "${type || detected.host}" is not yet supported. GitHub, GitHub Enterprise, GitLab, and self-managed GitLab are supported.`);
    }
    const token = this.vault.get(this._vaultKeyForHost(detected.host));
    const slug = overrideSlug || detected.slug;
    if (type === 'github') {
      const baseUrl = detected.baseUrl || (detected.host === 'github.com' ? 'https://api.github.com' : `https://${detected.host}/api/v3`);
      return new GitHubAdapter({ baseUrl, repoSlug: slug, token });
    }
    const baseUrl = detected.baseUrl || `https://${detected.host}`;
    return new GitLabAdapter({ baseUrl, repoSlug: slug, token });
  }

  getCachedData(repoId) {
    const cached = this.cache.loadProviderData(repoId, 'default');
    return cached?.payload || null;
  }

  async syncRepo(repoId, inspection, { signal = null } = {}) {
    const detected = this.detectForRepo(inspection);
    if (!detected) {
      throw new Error('This repository has no remote URL pointing to a GitHub or GitLab host.');
    }
    const adapter = this._buildAdapter(detected);
    const info = await adapter.testConnection({ signal });
    const [mergeRequests, releases] = await Promise.all([
      adapter.fetchMergeRequests({ signal, includeStatus: Boolean(this.vault.get(this._vaultKeyForHost(detected.host))) }),
      adapter.fetchReleases({ signal })
    ]);
    const payload = {
      providerType: detected.type,
      host: detected.host,
      repoSlug: info.fullName || detected.slug,
      htmlUrl: info.htmlUrl,
      syncedAt: Date.now(),
      mergeRequests,
      releases
    };
    this.cache.saveProviderData(repoId, 'default', payload);
    return payload;
  }
}
