import { api } from '../api.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, toast } from '../utils.js';

/**
 * Repository Switcher / Opener Modal:
 * - Recent & Favorite repositories
 * - Open local repository (explicitly authorize path)
 * - Discover Git repos inside an authorized parent directory
 * - Open remote URL (separate explicit clone authorization checkbox!)
 * - Launch Demo Repository
 */
export function openRepoModal(onSelectRepo) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  let activeTab = 'recent';
  let discovered = [];
  let discoverError = '';

  const onBackdropClick = (e) => { if (e.target === root) close(); };
  const close = () => {
    root.classList.add('hidden');
    root.innerHTML = '';
    root.removeEventListener('click', onBackdropClick);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  root.addEventListener('click', onBackdropClick);

  const render = () => {
    const repos = store.state.repos || [];
    let tabBody = '';

    if (activeTab === 'recent') {
      tabBody = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <span class="card-subtitle">${repos.length} registered repositor${repos.length === 1 ? 'y' : 'ies'}</span>
          <button class="btn btn-sm btn-primary" id="rm-open-demo">${icon('sparkles', 13)} Open Demo Repository</button>
        </div>
        <div class="list-stack" style="max-height:300px;overflow-y:auto">
          ${repos.length === 0 ? `<div class="empty-state" style="padding:28px">
            <div class="empty-state-icon">${icon('repo', 22)}</div>
            <div style="font-weight:600;color:var(--text)">No repositories opened yet</div>
            <div class="card-subtitle">Open a local Git directory, discover a workspace folder, or try the built-in demonstration repository.</div>
          </div>` : repos.map(r => `
            <div class="list-row ${r.id === store.state.activeRepoId ? 'selected' : ''}" data-open-id="${escapeHtml(r.id)}" style="border:1px solid var(--border-subtle);margin-bottom:4px">
              <span style="color:${r.isDemo ? 'var(--amber)' : 'var(--accent-hover)'}">${icon(r.isDemo ? 'sparkles' : 'repo', 16)}</span>
              <div style="flex:1;min-width:0">
                <div style="font-weight:600;display:flex;align-items:center;gap:6px">
                  <span>${escapeHtml(r.name)}</span>
                  ${r.isDemo ? '<span class="badge badge-amber">Demo</span>' : ''}
                  ${r.isBare ? '<span class="badge badge-neutral">Bare</span>' : ''}
                  ${r.isShallow ? '<span class="badge badge-purple">Shallow</span>' : ''}
                  ${r.isWorktree ? '<span class="badge badge-cyan">Worktree</span>' : ''}
                </div>
                <div class="mono" style="font-size:10.5px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(r.path)}</div>
              </div>
              <button class="icon-btn" data-fav-id="${escapeHtml(r.id)}" title="${r.favorite ? 'Unfavorite' : 'Favorite'}" style="color:${r.favorite ? 'var(--amber)' : 'var(--text-muted)'}">${icon('star', 14)}</button>
              <button class="icon-btn" data-rm-id="${escapeHtml(r.id)}" title="Remove from list">${icon('trash', 13)}</button>
            </div>
          `).join('')}
        </div>
      `;
    } else if (activeTab === 'local') {
      tabBody = `
        <form id="rm-local-form" style="display:flex;flex-direction:column;gap:12px">
          <div>
            <label style="display:block;font-weight:600;margin-bottom:5px">Local Repository Directory</label>
            <input class="input" style="width:100%" id="rm-local-path" placeholder="/Users/you/Code/my-repo" required />
            <div class="card-subtitle" style="margin-top:4px">Git Analytics opens repositories strictly read-only. Worktrees, bare clones, and shallow clones are supported.</div>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-secondary)">
            <input type="checkbox" id="rm-local-auth" checked />
            Explicitly authorize Git Analytics to read this directory
          </label>
          <div style="display:flex;justify-content:flex-end">
            <button type="submit" class="btn btn-primary">Open Repository</button>
          </div>
        </form>
      `;
    } else if (activeTab === 'discover') {
      tabBody = `
        <form id="rm-discover-form" style="display:flex;gap:8px;align-items:flex-end">
          <div style="flex:1">
            <label style="display:block;font-weight:600;margin-bottom:5px">Authorized Parent Directory</label>
            <input class="input" style="width:100%" id="rm-discover-path" placeholder="/Users/you/Code" required />
          </div>
          <button type="submit" class="btn btn-primary">Scan</button>
        </form>
        ${discoverError ? `<div class="callout warn">${escapeHtml(discoverError)}</div>` : ''}
        <div class="list-stack" style="max-height:240px;overflow-y:auto">
          ${discovered.map(d => `
            <div class="list-row" data-disc-path="${escapeHtml(d.path)}" style="border:1px solid var(--border-subtle);margin-bottom:3px">
              ${icon('repo', 15)}
              <div style="flex:1;min-width:0">
                <div style="font-weight:600">${escapeHtml(d.name)} ${d.bare ? '<span class="badge badge-neutral">Bare</span>' : ''}</div>
                <div class="mono" style="font-size:10.5px;color:var(--text-muted)">${escapeHtml(d.path)}</div>
              </div>
              <button class="btn btn-sm">Open</button>
            </div>
          `).join('')}
        </div>
      `;
    } else if (activeTab === 'remote') {
      tabBody = `
        <form id="rm-remote-form" style="display:flex;flex-direction:column;gap:12px">
          <div>
            <label style="display:block;font-weight:600;margin-bottom:5px">Remote Git URL</label>
            <input class="input" style="width:100%" id="rm-remote-url" placeholder="https://github.com/owner/repository.git" required />
            <div class="card-subtitle" style="margin-top:4px">Supports https://, http://, ssh://, and git:// URLs. Cloned bare into Git Analytics' managed local cache outside your workspace.</div>
          </div>
          <div>
            <label style="display:block;font-weight:600;margin-bottom:5px">Optional Shallow Depth (leave blank for full history)</label>
            <input class="input" type="number" min="1" id="rm-remote-depth" placeholder="e.g. 500" style="width:180px" />
          </div>
          <label style="display:flex;align-items:flex-start;gap:8px;font-size:12px;color:var(--text-secondary)">
            <input type="checkbox" id="rm-remote-confirm" required style="margin-top:2px" />
            <span>I explicitly authorize Git Analytics to execute a one-time bare <code class="mono">git clone</code> of this URL into the local cache directory.</span>
          </label>
          <div style="display:flex;justify-content:flex-end">
            <button type="submit" class="btn btn-primary" id="rm-clone-btn">Clone &amp; Open</button>
          </div>
        </form>
      `;
    }

    root.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <span style="display:flex;align-items:center;gap:8px">${icon('repo', 16)} Open Repository</span>
          <button class="icon-btn" id="rm-close-btn">${icon('close', 15)}</button>
        </div>
        <div class="modal-body">
          <div class="tabs" style="margin-bottom:2px">
            <button class="tab-btn ${activeTab === 'recent' ? 'active' : ''}" data-rm-tab="recent">Recent &amp; Favorites</button>
            <button class="tab-btn ${activeTab === 'local' ? 'active' : ''}" data-rm-tab="local">Local Path</button>
            <button class="tab-btn ${activeTab === 'discover' ? 'active' : ''}" data-rm-tab="discover">Discover Folder</button>
            <button class="tab-btn ${activeTab === 'remote' ? 'active' : ''}" data-rm-tab="remote">Remote URL</button>
          </div>
          ${tabBody}
        </div>
      </div>
    `;
    root.classList.remove('hidden');

    root.querySelector('#rm-close-btn')?.addEventListener('click', close);
    root.querySelectorAll('[data-rm-tab]').forEach(b => b.addEventListener('click', () => {
      activeTab = b.dataset.rmTab;
      render();
    }));

    root.querySelector('#rm-open-demo')?.addEventListener('click', async () => {
      try {
        const res = await api.post('/api/repos/demo');
        const list = await api.get('/api/repos');
        store.set({ repos: list.repos });
        close();
        onSelectRepo(res.repo);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    root.querySelectorAll('[data-open-id]').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-fav-id]') || e.target.closest('[data-rm-id]')) return;
        const repo = store.state.repos.find(r => r.id === row.dataset.openId);
        if (repo) { close(); onSelectRepo(repo); }
      });
    });

    root.querySelectorAll('[data-fav-id]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await api.post(`/api/repos/${btn.dataset.favId}/favorite`);
        const list = await api.get('/api/repos');
        store.set({ repos: list.repos });
        render();
      });
    });

    root.querySelectorAll('[data-rm-id]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await api.del(`/api/repos/${btn.dataset.rmId}`);
        const list = await api.get('/api/repos');
        store.set({ repos: list.repos });
        if (store.state.activeRepoId === btn.dataset.rmId) {
          store.set({ activeRepoId: null, activeRepo: null, graphData: null, overviewData: null });
        }
        render();
      });
    });

    root.querySelector('#rm-local-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pathVal = root.querySelector('#rm-local-path').value.trim();
      const authorize = root.querySelector('#rm-local-auth').checked;
      try {
        const res = await api.post('/api/repos/open', { path: pathVal, authorize });
        const list = await api.get('/api/repos');
        store.set({ repos: list.repos });
        close();
        onSelectRepo(res.repo);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    root.querySelector('#rm-discover-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const parentVal = root.querySelector('#rm-discover-path').value.trim();
      discoverError = '';
      try {
        const res = await api.post('/api/repos/discover', { path: parentVal, authorize: true });
        discovered = res.repos || [];
        if (discovered.length === 0) discoverError = 'No Git repositories found inside that directory.';
      } catch (err) {
        discoverError = err.message;
        discovered = [];
      }
      render();
    });

    root.querySelectorAll('[data-disc-path]').forEach(row => {
      row.addEventListener('click', async () => {
        try {
          const res = await api.post('/api/repos/open', { path: row.dataset.discPath, authorize: true });
          const list = await api.get('/api/repos');
          store.set({ repos: list.repos });
          close();
          onSelectRepo(res.repo);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    root.querySelector('#rm-remote-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const urlVal = root.querySelector('#rm-remote-url').value.trim();
      const depthVal = root.querySelector('#rm-remote-depth').value;
      const confirmed = root.querySelector('#rm-remote-confirm').checked;
      const btn = root.querySelector('#rm-clone-btn');
      btn.disabled = true;
      btn.textContent = 'Cloning…';
      try {
        const res = await api.post('/api/repos/clone', { url: urlVal, depth: depthVal ? Number(depthVal) : null, confirmed });
        const list = await api.get('/api/repos');
        store.set({ repos: list.repos });
        close();
        onSelectRepo(res.repo);
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Clone & Open';
      }
    });
  };

  render();
}
