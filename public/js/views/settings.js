import { api } from '../api.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, formatBytes, toast } from '../utils.js';

export async function renderSettingsView(container, callbacks, opts = {}) {
  let session = store.state.session;
  try {
    session = await api.bootstrap();
    store.set({ session });
  } catch { /* use cached */ }

  let formState = {
    host: opts.providerHost || '',
    type: opts.providerType === 'gitlab' ? 'gitlab' : (opts.providerType === 'github' ? 'github' : 'github'),
    baseUrl: opts.providerBaseUrl || ''
  };
  let testStatus = null; // { ok: boolean, message: string }

  const placeholdersForType = (type) => type === 'gitlab'
    ? {
        host: 'gitlab.company.com',
        base: 'https://gitlab.company.com (/api/v4 optional)',
        token: 'glpat-... (read_api scope)',
        hint: 'Supports GitLab.com and self-hosted GitLab (including custom ports and subpaths like https://git.company.com/gitlab). Create a personal access token with the read_api scope. For internal/self-signed CAs, set NODE_EXTRA_CA_CERTS before starting Git Analytics.'
      }
    : {
        host: 'github.com',
        base: 'https://api.github.com',
        token: 'ghp_... / github_pat_...',
        hint: 'Supports GitHub.com and GitHub Enterprise Server (default API base: https://<host>/api/v3).'
      };

  const render = () => {
    const dirs = session?.authorizedDirs || [];
    const providers = session?.providers || [];
    const categories = session?.branchCategories || [];
    const cache = session?.cacheStats || {};
    const ph = placeholdersForType(formState.type);

    container.innerHTML = `
      <div class="view-padded">
        <div class="view-header">
          <div>
            <h1 class="view-title">Settings</h1>
            <p class="view-subtitle">Security boundaries, provider credentials, visual preferences, and local cache management.</p>
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header"><h2 class="card-title">${icon('settings', 15)} Appearance &amp; Privacy</h2></div>
            <div style="display:flex;flex-direction:column;gap:12px">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <span>Color Theme</span>
                <div class="segmented">
                  <button data-set-theme="dark" class="${store.state.theme === 'dark' ? 'active' : ''}">Dark</button>
                  <button data-set-theme="light" class="${store.state.theme === 'light' ? 'active' : ''}">Light</button>
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center">
                <span>Graph Density</span>
                <select class="select select-sm" id="set-density">
                  <option value="compact" ${store.state.density === 'compact' ? 'selected' : ''}>Compact</option>
                  <option value="normal" ${store.state.density === 'normal' ? 'selected' : ''}>Normal</option>
                  <option value="comfortable" ${store.state.density === 'comfortable' ? 'selected' : ''}>Comfortable</option>
                </select>
              </div>
              <label style="display:flex;justify-content:space-between;align-items:center;cursor:pointer">
                <span>Privacy Mode (hide contributor emails)</span>
                <input type="checkbox" id="set-privacy" ${store.state.privacyMode ? 'checked' : ''} />
              </label>
            </div>
          </div>

          <div class="card">
            <div class="card-header"><h2 class="card-title">${icon('shield', 15)} Local Cache &amp; Runtime</h2></div>
            <div class="inspector-kv" style="margin-bottom:12px">
              <span class="inspector-k">Git Version</span><span class="inspector-v mono">${escapeHtml(session?.gitVersion || 'unknown')}</span>
              <span class="inspector-k">Cache Engine</span><span class="inspector-v mono">${escapeHtml(cache.mode || '-')}</span>
              <span class="inspector-k">Cached Repos</span><span class="inspector-v mono">${cache.cachedRepos ?? 0}</span>
              <span class="inspector-k">Cache Size</span><span class="inspector-v mono">${formatBytes(cache.totalSizeBytes || 0)}</span>
            </div>
            <button class="btn btn-sm btn-danger" id="set-clear-cache">${icon('trash', 13)} Clear Local Index Cache</button>
          </div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-header"><h2 class="card-title">${icon('folder', 15)} Explicitly Authorized Directories</h2></div>
          <p class="card-subtitle" style="margin:0 0 10px">Git Analytics can only inspect repositories inside directories listed here.</p>
          <form id="set-dir-form" style="display:flex;gap:8px;margin-bottom:10px">
            <input class="input" id="set-dir-input" placeholder="/Users/you/Code" style="flex:1" required />
            <button type="submit" class="btn btn-primary btn-sm">Authorize</button>
          </form>
          <div class="list-stack">
            ${dirs.length === 0 ? '<div class="card-subtitle">No user-authorized directories yet.</div>' : dirs.map(d => `
              <div class="list-row" style="cursor:default;border:1px solid var(--border-subtle);margin-bottom:3px">
                <span class="mono" style="flex:1;font-size:12px">${escapeHtml(d)}</span>
                <button class="icon-btn" data-rm-dir="${escapeHtml(d)}" title="Revoke authorization">${icon('trash', 13)}</button>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-header"><h2 class="card-title">${icon('mr', 15)} Provider Integrations (GitHub / GitLab)</h2></div>
          <p class="card-subtitle" style="margin:0 0 12px">Tokens are encrypted locally with AES-256-GCM inside your OS app data directory and never returned to the browser. Azure DevOps and Bitbucket are supported via future adapter extensions.</p>
          <form id="set-prov-form" style="display:grid;grid-template-columns:1fr 165px 1.2fr 1fr auto auto;gap:8px;align-items:end;margin-bottom:8px">
            <div><label class="card-subtitle">Host (or URL)</label><input class="input input-sm" style="width:100%" id="sp-host" placeholder="${escapeHtml(ph.host)}" value="${escapeHtml(formState.host)}" required /></div>
            <div><label class="card-subtitle">Type</label><select class="select select-sm" style="width:100%" id="sp-type"><option value="github" ${formState.type === 'github' ? 'selected' : ''}>GitHub / GHES</option><option value="gitlab" ${formState.type === 'gitlab' ? 'selected' : ''}>GitLab / Self-hosted</option></select></div>
            <div><label class="card-subtitle">API Base URL (optional)</label><input class="input input-sm" style="width:100%" id="sp-base" placeholder="${escapeHtml(ph.base)}" value="${escapeHtml(formState.baseUrl)}" /></div>
            <div><label class="card-subtitle">Read-only Token</label><input class="input input-sm" type="password" style="width:100%" id="sp-token" placeholder="${escapeHtml(ph.token)}" /></div>
            <button type="button" class="btn btn-sm" id="sp-test-btn">Test</button>
            <button type="submit" class="btn btn-primary btn-sm">Save</button>
          </form>
          <div class="card-subtitle" id="sp-hint" style="margin:0 0 10px;font-size:11.5px">${escapeHtml(ph.hint)}</div>
          ${testStatus ? `<div class="callout ${testStatus.ok ? 'info' : 'warn'}" style="margin-bottom:10px">${icon(testStatus.ok ? 'check' : 'warn', 14)}<span>${escapeHtml(testStatus.message)}</span></div>` : ''}
          <div class="list-stack">
            ${providers.length === 0 ? '<div class="card-subtitle">No external providers configured. Git Analytics works fully offline.</div>' : providers.map(p => `
              <div class="list-row" style="cursor:default;border:1px solid var(--border-subtle);margin-bottom:3px">
                <span class="badge badge-accent">${escapeHtml(p.type)}</span>
                <span class="mono" style="font-weight:600">${escapeHtml(p.host)}</span>
                <span class="card-subtitle" style="flex:1">${escapeHtml(p.baseUrl)} · ${p.hasToken ? '<span style="color:var(--green)">Token stored securely</span>' : 'No token (public repos only)'}</span>
                <button class="btn btn-sm" type="button" data-test-prov="${escapeHtml(p.host)}" title="Test connection">Test</button>
                <button class="btn btn-sm" type="button" data-edit-prov="${escapeHtml(p.host)}" title="Edit provider">Edit</button>
                <button class="icon-btn" data-rm-prov="${escapeHtml(p.host)}" title="Remove provider">${icon('trash', 13)}</button>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-header"><h2 class="card-title">${icon('branch', 15)} Branch Category Rules</h2></div>
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            ${categories.map(c => `<span class="badge" style="background:${c.color}22;color:${c.color};border-color:${c.color}55;padding:4px 10px">${escapeHtml(c.label)} <code class="mono" style="opacity:0.75;margin-left:4px">${escapeHtml(c.pattern)}</code></span>`).join('')}
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h2 class="card-title">${icon('info', 15)} Keyboard Shortcuts</h2></div>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px;font-size:12px">
            <div><kbd class="kbd-hint">⌘K / Ctrl+K</kbd> Command palette</div>
            <div><kbd class="kbd-hint">/</kbd> Focus global search</div>
            <div><kbd class="kbd-hint">[</kbd> Toggle sidebar</div>
            <div><kbd class="kbd-hint">T</kbd> Toggle dark / light theme</div>
            <div><kbd class="kbd-hint">F</kbd> Toggle fullscreen graph</div>
            <div><kbd class="kbd-hint">R</kbd> Refresh repository index</div>
            <div><kbd class="kbd-hint">Alt+← / Alt+→</kbd> Back / Forward</div>
            <div><kbd class="kbd-hint">Esc</kbd> Close inspector / modal</div>
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-set-theme]').forEach(b => b.addEventListener('click', () => {
      callbacks.onSetTheme?.(b.dataset.setTheme);
      render();
    }));
    container.querySelector('#set-density')?.addEventListener('change', (e) => {
      store.set({ density: e.target.value });
      toast('Graph density updated', 'success');
    });
    container.querySelector('#set-privacy')?.addEventListener('change', async (e) => {
      store.set({ privacyMode: e.target.checked, graphData: null });
      await api.patch('/api/preferences', { privacyMode: e.target.checked }).catch(() => {});
      toast(e.target.checked ? 'Privacy mode enabled (emails hidden)' : 'Privacy mode disabled', 'success');
    });
    container.querySelector('#set-clear-cache')?.addEventListener('click', async () => {
      const res = await api.post('/api/cache/clear');
      session.cacheStats = res.stats;
      store.set({ graphData: null, overviewData: null });
      toast('Local cache cleared', 'success');
      render();
    });
    container.querySelector('#set-dir-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api.post('/api/authorized-dirs', { path: container.querySelector('#set-dir-input').value.trim() });
        session.authorizedDirs = res.authorizedDirs;
        toast('Directory authorized', 'success');
        render();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    container.querySelectorAll('[data-rm-dir]').forEach(btn => btn.addEventListener('click', async () => {
      const res = await api.del('/api/authorized-dirs', { path: btn.dataset.rmDir });
      session.authorizedDirs = res.authorizedDirs;
      render();
    }));
    const formatTestResult = (res) => {
      const label = res.type === 'gitlab' ? 'GitLab' : 'GitHub';
      const who = res.username ? ` as ${res.username}` : ' (public access)';
      const ver = res.version ? ` · v${res.version}` : '';
      return `Connected to ${label} at ${res.baseUrl}${who}${ver}`;
    };

    container.querySelector('#sp-type')?.addEventListener('change', (e) => {
      const nextType = e.target.value;
      const nextPh = placeholdersForType(nextType);
      formState = {
        host: container.querySelector('#sp-host').value,
        type: nextType,
        baseUrl: container.querySelector('#sp-base').value
      };
      container.querySelector('#sp-host').placeholder = nextPh.host;
      container.querySelector('#sp-base').placeholder = nextPh.base;
      container.querySelector('#sp-token').placeholder = nextPh.token;
      const hintEl = container.querySelector('#sp-hint');
      if (hintEl) hintEl.textContent = nextPh.hint;
    });

    container.querySelector('#sp-test-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const host = container.querySelector('#sp-host').value.trim();
      const type = container.querySelector('#sp-type').value;
      const baseUrl = container.querySelector('#sp-base').value.trim();
      const token = container.querySelector('#sp-token').value.trim();
      if (!host) {
        toast('Enter a host or URL first', 'warn');
        return;
      }
      formState = { host, type, baseUrl };
      btn.disabled = true;
      btn.textContent = 'Testing…';
      try {
        const res = await api.post('/api/providers/test', {
          host,
          type,
          baseUrl: baseUrl || undefined,
          token: token || undefined
        });
        testStatus = { ok: true, message: formatTestResult(res) };
        toast('Connection succeeded', 'success');
      } catch (err) {
        testStatus = { ok: false, message: err.message };
        toast(err.message, 'error');
      }
      render();
    });

    container.querySelector('#set-prov-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const host = container.querySelector('#sp-host').value.trim();
        const type = container.querySelector('#sp-type').value;
        const baseUrl = container.querySelector('#sp-base').value.trim();
        const token = container.querySelector('#sp-token').value.trim();
        const res = await api.post('/api/providers', {
          host,
          type,
          baseUrl: baseUrl || undefined,
          token: token || undefined
        });
        session.providers = res.providers;
        formState = { host: '', type, baseUrl: '' };
        testStatus = null;
        toast('Provider saved securely', 'success');
        render();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    container.querySelectorAll('[data-edit-prov]').forEach(btn => btn.addEventListener('click', () => {
      const p = providers.find(x => x.host === btn.dataset.editProv);
      if (!p) return;
      formState = { host: p.host, type: p.type, baseUrl: p.baseUrl || '' };
      testStatus = null;
      render();
      container.querySelector('#sp-token')?.focus();
    }));

    container.querySelectorAll('[data-test-prov]').forEach(btn => btn.addEventListener('click', async () => {
      const host = btn.dataset.testProv;
      btn.disabled = true;
      btn.textContent = 'Testing…';
      try {
        const res = await api.post('/api/providers/test', { host });
        testStatus = { ok: true, message: formatTestResult(res) };
        toast('Connection succeeded', 'success');
      } catch (err) {
        testStatus = { ok: false, message: err.message };
        toast(err.message, 'error');
      }
      render();
    }));

    container.querySelectorAll('[data-rm-prov]').forEach(btn => btn.addEventListener('click', async () => {
      const res = await api.del('/api/providers', { host: btn.dataset.rmProv });
      session.providers = res.providers;
      testStatus = null;
      toast('Provider removed', 'info');
      render();
    }));
  };

  render();
}
