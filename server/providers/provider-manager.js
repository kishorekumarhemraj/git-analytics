import { GitHubAdapter } from './github-adapter.js';
import { GitLabAdapter, normalizeGitLabBaseUrl } from './gitlab-adapter.js';
import { assertSafeHttpUrl } from '../security.js';

/**
 * Normalizes user-supplied provider host / base URL inputs.
 * Handles bare hostnames (`git.company.com`), `host:port`, or full URLs pasted into the Host field
 * (`https://git.company.com:8443/gitlab/`), and strips trailing `/api/v4` for GitLab base URLs.
 */
export function normalizeProviderInput({ host, type = 'github', baseUrl = '' }) {
  const cleanType = type === 'gitlab' ? 'gitlab' : 'github';
  let rawHost = String(host || '').trim();
  if (!rawHost) throw new Error('Provider host is required');

  let derivedBase = null;
  let cleanHost = rawHost;

  if (/^https?:\/\//i.test(rawHost)) {
    const parsed = new URL(assertSafeHttpUrl(rawHost, 'provider host URL'));
    cleanHost = parsed.hostname.toLowerCase();
    const pathPart = parsed.pathname.replace(/\/+$/, '');
    derivedBase = `${parsed.origin}${pathPart}`;
  } else {
    // Handle `host:port` (excluding IPv6 bracketed literals without handling)
    const stripped = rawHost.replace(/\/+$/, '').toLowerCase();
    const hostPortMatch = stripped.match(/^([^/:]+):(\d+)$/);
    if (hostPortMatch) {
      cleanHost = hostPortMatch[1];
      derivedBase = `https://${stripped}`;
    } else {
      cleanHost = stripped.split('/')[0];
    }
  }

  if (!cleanHost) throw new Error('Provider host is required');

  const defaultBase = derivedBase || (cleanType === 'gitlab'
    ? (cleanHost === 'gitlab.com' ? 'https://gitlab.com' : `https://${cleanHost}`)
    : (cleanHost === 'github.com' ? 'https://api.github.com' : `https://${cleanHost}/api/v3`));

  let safeBase = assertSafeHttpUrl(String(baseUrl || '').trim() || defaultBase, 'provider base URL');
  if (cleanType === 'gitlab') {
    safeBase = normalizeGitLabBaseUrl(safeBase);
  }
  return { host: cleanHost, type: cleanType, baseUrl: safeBase };
}

/**
 * Strips a provider's relative URL subpath prefix (e.g. `/gitlab`) from a parsed repo slug
 * so self-hosted GitLab mounted under a subpath calls `/gitlab/api/v4/projects/group%2Frepo`.
 */
function stripBasePathFromSlug(slug, baseUrl) {
  if (!slug || !baseUrl) return slug;
  try {
    const prefix = new URL(baseUrl).pathname.replace(/^\/+|\/+$/g, '');
    if (prefix && slug.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)) {
      return slug.slice(prefix.length + 1);
    }
  } catch { /* ignore */ }
  return slug;
}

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
    const normalized = normalizeProviderInput({ host, type, baseUrl });
    this.repoManager.setProviderConfig(normalized.host, {
      type: normalized.type,
      baseUrl: normalized.baseUrl,
      label: label || normalized.host
    });
    if (token !== undefined) {
      if (token) this.vault.set(this._vaultKeyForHost(normalized.host), token);
      else this.vault.delete(this._vaultKeyForHost(normalized.host));
    }
    return this.listConfiguredProviders();
  }

  async testProvider({ host, type, baseUrl, token } = {}, { signal = null } = {}) {
    const rawHost = String(host || '').trim();
    if (!rawHost) throw new Error('Provider host is required');
    const cfgs = this.repoManager.getProvidersConfig();
    const preview = normalizeProviderInput({ host: rawHost, type: type || cfgs[rawHost.toLowerCase()]?.type, baseUrl: baseUrl || cfgs[rawHost.toLowerCase()]?.baseUrl });
    const stored = cfgs[preview.host];
    const effectiveType = type ? preview.type : (stored?.type || preview.type);
    const effectiveBase = String(baseUrl || '').trim()
      ? preview.baseUrl
      : (stored?.baseUrl || preview.baseUrl);
    const effectiveToken = token ? String(token).trim() : this.vault.get(this._vaultKeyForHost(preview.host));

    const adapter = effectiveType === 'gitlab'
      ? new GitLabAdapter({ baseUrl: effectiveBase, repoSlug: '', token: effectiveToken })
      : new GitHubAdapter({ baseUrl: effectiveBase, repoSlug: '', token: effectiveToken });

    const result = await adapter.testInstance({ signal });
    return { ...result, host: preview.host };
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
    const cleanSlug = stripBasePathFromSlug(slug, baseUrl);
    return new GitLabAdapter({ baseUrl, repoSlug: cleanSlug, token });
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
