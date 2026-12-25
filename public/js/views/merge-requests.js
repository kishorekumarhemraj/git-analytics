import { api } from '../api.js';
import { buildDateQueryString, formatDateRangeLabel, hasDateFilter, isIsoInDateRange } from '../components/date-filter.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, formatDate, shortSha, toast } from '../utils.js';

export async function renderMergeRequestsView(container, callbacks) {
  const repo = store.state.activeRepo;
  if (!repo) {
    container.innerHTML = `<div class="empty-state">${icon('mr', 28)}<p>Open a repository to explore merge requests and Git merge history.</p></div>`;
    return;
  }

  container.innerHTML = `<div class="view-padded"><div class="skeleton" style="height:260px"></div></div>`;

  let res;
  try {
    res = await api.get(`/api/repos/${repo.id}/provider`);
  } catch (err) {
    container.innerHTML = `<div class="view-padded"><div class="callout warn">${escapeHtml(err.message)}</div></div>`;
    return;
  }

  const { detected, data } = res;
  const mrs = data?.mergeRequests || [];
  let stateFilter = 'all';

  const render = () => {
    const df = store.state.dateFilter || { since: null, until: null };
    const dateFiltered = hasDateFilter(df);
    const dateScopedMRs = dateFiltered
      ? mrs.filter(m => isIsoInDateRange(m.mergedAt || m.createdAt, df))
      : mrs;
    const filtered = stateFilter === 'all' ? dateScopedMRs : dateScopedMRs.filter(m => m.state === stateFilter);

    container.innerHTML = `
      <div class="view-padded">
        <div class="view-header">
          <div>
            <h1 class="view-title">Merge Requests &amp; Pull Requests</h1>
            <p class="view-subtitle">
              ${data
                ? `Synced from <strong>${escapeHtml(data.providerType)}</strong> (${escapeHtml(data.repoSlug)}) · ${dateScopedMRs.length}${dateFiltered ? ` of ${mrs.length}` : ''} request${dateScopedMRs.length === 1 ? '' : 's'}${dateFiltered ? ` (${escapeHtml(formatDateRangeLabel(df))})` : ''}`
                : 'Provider integration optional - never assumes every Git merge corresponds to a merge request.'}
            </p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${detected && (detected.type === 'github' || detected.type === 'gitlab')
              ? `<button class="btn btn-sm btn-primary" id="mr-sync-btn">${icon('refresh', 13)} Sync from ${escapeHtml(detected.type)}</button>`
              : ''}
            <button class="btn btn-sm" id="mr-settings-btn">${icon('settings', 13)} Configure Provider</button>
            <button class="btn btn-sm" id="mr-graph-btn">${icon('graph', 13)} MR Graph Mode</button>
          </div>
        </div>

        ${!data ? `
          <div class="card" style="margin-bottom:16px">
            <div class="callout info" style="margin-bottom:12px">
              ${icon('info', 16)}
              <div>
                <strong>Merge-request metadata is unavailable</strong>
                <div style="margin-top:3px">
                  ${detected?.type
                    ? `Detected remote <code class="mono">${escapeHtml(detected.host)}/${escapeHtml(detected.slug)}</code> (${escapeHtml(detected.type)}). Configure an optional read-only token in Settings and click Sync to enrich history.`
                    : (detected?.host
                      ? `Detected remote <code class="mono">${escapeHtml(detected.host)}/${escapeHtml(detected.slug)}</code>. If this is a self-hosted GitLab or GitHub Enterprise instance, configure it in Settings to sync merge requests and releases.`
                      : 'No GitHub or GitLab remote is configured for this repository. Git Analytics strictly distinguishes Git merge commits from provider pull/merge requests and does not fabricate PR boundaries.')}
                </div>
              </div>
            </div>
            <div style="font-weight:600;margin-bottom:8px">Recent Git Merge Commits (verified local topology)</div>
            <div id="mr-fallback-merges"><div class="skeleton" style="height:120px"></div></div>
          </div>
        ` : `
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;gap:10px;flex-wrap:wrap">
            <div class="segmented">
              <button data-mr-state="all" class="${stateFilter === 'all' ? 'active' : ''}">All (${dateScopedMRs.length})</button>
              <button data-mr-state="open" class="${stateFilter === 'open' ? 'active' : ''}">Open (${dateScopedMRs.filter(m => m.state === 'open').length})</button>
              <button data-mr-state="merged" class="${stateFilter === 'merged' ? 'active' : ''}">Merged (${dateScopedMRs.filter(m => m.state === 'merged').length})</button>
              <button data-mr-state="closed" class="${stateFilter === 'closed' ? 'active' : ''}">Closed (${dateScopedMRs.filter(m => m.state === 'closed').length})</button>
            </div>
          </div>
          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Title</th>
                  <th>State</th>
                  <th>Branches</th>
                  <th>Author</th>
                  <th>Pipeline</th>
                  <th>Commit</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.length === 0 ? `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:24px">No merge requests match this filter.</td></tr>` : filtered.map((m, idx) => `
                  <tr class="clickable" data-mr-idx="${idx}">
                    <td class="mono" style="color:var(--purple);font-weight:600">${m.provider === 'gitlab' ? '!' : '#'}${m.number}</td>
                    <td style="font-weight:500">${escapeHtml(m.title)} ${m.draft ? '<span class="badge badge-neutral">Draft</span>' : ''}</td>
                    <td><span class="badge ${m.state === 'merged' ? 'badge-purple' : m.state === 'open' ? 'badge-green' : 'badge-red'}">${escapeHtml(m.state)}</span></td>
                    <td class="mono" style="font-size:11px;color:var(--text-secondary)">${escapeHtml(m.sourceBranch || '?')} → ${escapeHtml(m.targetBranch || '?')}</td>
                    <td>${escapeHtml(m.author?.name || m.author?.username || '-')}</td>
                    <td>${m.pipelineStatus ? `<span class="badge ${m.pipelineStatus === 'success' ? 'badge-green' : m.pipelineStatus === 'failed' ? 'badge-red' : 'badge-amber'}">${escapeHtml(m.pipelineStatus)}</span>` : '-'}</td>
                    <td>${m.mergeCommitSha ? `<span class="sha-chip">${shortSha(m.mergeCommitSha, 7)}</span>` : '-'}</td>
                    <td class="mono" style="font-size:11px;color:var(--text-muted)">${formatDate(m.mergedAt || m.createdAt)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;

    container.querySelector('#mr-settings-btn')?.addEventListener('click', () => {
      const opts = detected?.host
        ? {
            providerHost: detected.host,
            providerType: detected.type === 'gitlab' ? 'gitlab' : (detected.type === 'github' ? 'github' : 'gitlab'),
            providerBaseUrl: detected.baseUrl || ''
          }
        : {};
      callbacks.onNavigate?.('settings', opts);
    });
    container.querySelector('#mr-graph-btn')?.addEventListener('click', () => callbacks.onOpenMRGraph?.());
    container.querySelector('#mr-sync-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Syncing…';
      try {
        await api.post(`/api/repos/${repo.id}/provider/sync`);
        toast('Provider metadata synced & cached locally', 'success');
        store.set({ graphData: null });
        renderMergeRequestsView(container, callbacks);
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.innerHTML = `${icon('refresh', 13)} Sync from ${escapeHtml(detected.type)}`;
      }
    });

    container.querySelectorAll('[data-mr-state]').forEach(b => b.addEventListener('click', () => {
      stateFilter = b.dataset.mrState;
      render();
    }));

    container.querySelectorAll('[data-mr-idx]').forEach(row => {
      row.addEventListener('click', () => {
        const mr = filtered[Number(row.dataset.mrIdx)];
        if (mr) store.set({ inspectorOpen: true, inspectorCollapsed: false, inspectorTarget: { type: 'mr', data: mr } });
      });
    });

    if (!data) {
      const qs = buildDateQueryString(df, { limit: dateFiltered ? 5000 : 1500 });
      api.get(`/api/repos/${repo.id}/graph${qs}`).then(g => {
        const slot = container.querySelector('#mr-fallback-merges');
        if (!slot) return;
        const merges = (g.commits || []).filter(c => c.parents.length >= 2);
        if (merges.length === 0) {
          slot.innerHTML = `<div class="card-subtitle">${dateFiltered ? `No merge commits found in ${escapeHtml(formatDateRangeLabel(df))}.` : 'No merge commits found in indexed history.'}</div>`;
          return;
        }
        slot.innerHTML = `<div class="card-subtitle" style="margin-bottom:8px">${merges.length} merge commit${merges.length === 1 ? '' : 's'}${dateFiltered ? ` in ${escapeHtml(formatDateRangeLabel(df))}` : ''}${merges.length > 20 ? ' (showing latest 20)' : ''}</div>` +
          `<div class="list-stack">${merges.slice(0, 20).map(c => `
          <div class="list-row" data-m-sha="${escapeHtml(c.sha)}">
            <span class="sha-chip">${shortSha(c.sha, 7)}</span>
            <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(c.subject)}</span>
            <span class="badge ${c.parents.length >= 3 ? 'badge-pink' : 'badge-purple'}">${c.parents.length} parents</span>
            <span class="card-subtitle mono">${formatDate(c.commitDate)}</span>
          </div>
        `).join('')}</div>`;
        slot.querySelectorAll('[data-m-sha]').forEach(r => r.addEventListener('click', () => callbacks.onInspectCommit?.(r.dataset.mSha)));
      }).catch(() => {});
    }
  };

  callbacks.registerDateFilterHandler?.(render);
  render();
}
