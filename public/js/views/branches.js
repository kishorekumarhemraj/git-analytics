import { api } from '../api.js';
import { buildDateQueryString, formatDateRangeLabel, hasDateFilter } from '../components/date-filter.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, formatDate, formatNumber, relativeTime, shortSha } from '../utils.js';

export async function renderBranchesView(container, callbacks) {
  const repo = store.state.activeRepo;
  if (!repo) {
    container.innerHTML = `<div class="empty-state">${icon('branch', 28)}<p>Open a repository to explore branches.</p></div>`;
    return;
  }

  let baseRef = '';
  let catFilter = 'all';
  let activeOnly = false;
  let loadSeq = 0;

  const load = async () => {
    const reqId = ++loadSeq;
    const df = store.state.dateFilter || { since: null, until: null };
    const dateFiltered = hasDateFilter(df);
    container.innerHTML = `<div class="view-padded"><div class="skeleton" style="height:260px"></div></div>`;
    let res;
    try {
      const qs = buildDateQueryString(df, baseRef ? { base: baseRef } : {});
      res = await api.get(`/api/repos/${repo.id}/branches${qs}`);
    } catch (err) {
      if (reqId !== loadSeq) return;
      container.innerHTML = `<div class="view-padded"><div class="callout warn">${escapeHtml(err.message)}</div></div>`;
      return;
    }
    if (reqId !== loadSeq || store.state.activeView !== 'branches' || store.state.activeRepo?.id !== repo.id) return;

    const branches = res.branches || [];
    const categories = Array.from(new Set(branches.map(b => b.category?.id))).filter(Boolean);
    let filtered = catFilter === 'all' ? branches : branches.filter(b => b.category?.id === catFilter);
    if (dateFiltered && activeOnly) {
      filtered = filtered.filter(b => (b.commitsInRange ?? 0) > 0);
    }

    container.innerHTML = `
      <div class="view-padded">
        <div class="view-header">
          <div>
            <h1 class="view-title">Branches</h1>
            <p class="view-subtitle">
              Comparing against <code class="mono" style="color:var(--green)">${escapeHtml(res.baseRef || '-')}</code>
              ${res.defaultBranchSource ? `· Default detected via ${escapeHtml(res.defaultBranchSource)}` : ''}
              ${dateFiltered ? `· <strong style="color:var(--accent-hover)">${formatNumber(res.totalCommitsInRange ?? 0)} commits</strong> in ${escapeHtml(formatDateRangeLabel(df))}` : ''}
            </p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            ${dateFiltered ? `
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--text-secondary);cursor:pointer">
                <input type="checkbox" id="br-active-only" ${activeOnly ? 'checked' : ''} />
                With commits in range
              </label>
            ` : ''}
            <label style="font-size:12px;color:var(--text-secondary)">Base ref:</label>
            <select class="select select-sm" id="br-base-select">
              ${branches.filter(b => b.kind === 'local').map(b => `<option value="${escapeHtml(b.name)}" ${b.name === res.baseRef ? 'selected' : ''}>${escapeHtml(b.name)}</option>`).join('')}
            </select>
            <select class="select select-sm" id="br-cat-filter">
              <option value="all">All categories</option>
              ${categories.map(c => `<option value="${escapeHtml(c)}" ${catFilter === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="callout info" style="margin-bottom:14px">
          ${icon('info', 15)}
          <span>Branch categories are visual aids, not assumptions about your workflow. Git references do not record creation dates or historical branch names - deleted branches are never fabricated.</span>
        </div>

        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Branch</th>
                <th>Category</th>
                <th>Scope</th>
                ${dateFiltered ? '<th>Commits in Range</th>' : ''}
                <th>Ahead / Behind</th>
                <th>Merged?</th>
                <th>Tip</th>
                <th>Last Commit</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `<tr><td colspan="${dateFiltered ? 9 : 8}" style="text-align:center;color:var(--text-muted);padding:24px">No branches match the active filters.</td></tr>` : filtered.map((b, idx) => `
                <tr class="clickable" data-br-idx="${idx}">
                  <td>
                    <span class="mono" style="font-weight:600;color:${b.isCurrent ? 'var(--green)' : 'var(--text)'}">${escapeHtml(b.name)}</span>
                    ${b.isCurrent ? '<span class="badge badge-green">HEAD</span>' : ''}
                    ${b.isDefault ? '<span class="badge badge-accent">Default</span>' : ''}
                  </td>
                  <td><span class="badge" style="background:${b.category.color}22;color:${b.category.color};border-color:${b.category.color}55">${escapeHtml(b.category.label)}</span></td>
                  <td><span class="badge badge-neutral">${escapeHtml(b.kind)}</span></td>
                  ${dateFiltered ? `<td class="mono" style="font-size:11.5px;font-weight:600"><span class="badge ${(b.commitsInRange ?? 0) > 0 ? 'badge-accent' : 'badge-neutral'}">${formatNumber(b.commitsInRange ?? 0)}</span></td>` : ''}
                  <td class="mono" style="font-size:11.5px">
                    ${b.ahead !== null ? `<span style="color:var(--green)">+${b.ahead}</span> / <span style="color:var(--red)">-${b.behind}</span>` : '-'}
                  </td>
                  <td>${b.mergedIntoBase ? '<span class="badge badge-purple">Reachable</span>' : '<span class="badge badge-neutral">Diverged</span>'}</td>
                  <td><span class="sha-chip">${shortSha(b.tipSha, 7)}</span></td>
                  <td style="max-width:260px">
                    <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${escapeHtml(b.lastCommit?.subject || '-')}</div>
                    <div class="card-subtitle">${formatDate(b.lastCommit?.commitDate)} · ${relativeTime(b.lastCommit?.commitDate)}</div>
                  </td>
                  <td><button class="btn btn-sm" data-br-compare="${escapeHtml(b.name)}" title="Compare with base">${icon('compare', 12)}</button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelector('#br-base-select')?.addEventListener('change', (e) => { baseRef = e.target.value; load(); });
    container.querySelector('#br-cat-filter')?.addEventListener('change', (e) => { catFilter = e.target.value; load(); });
    container.querySelector('#br-active-only')?.addEventListener('change', (e) => { activeOnly = e.target.checked; load(); });
    container.querySelectorAll('[data-br-compare]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        callbacks.onCompareRefs?.(res.baseRef, btn.dataset.brCompare);
      });
    });
    container.querySelectorAll('[data-br-idx]').forEach(row => {
      row.addEventListener('click', () => {
        const b = filtered[Number(row.dataset.brIdx)];
        if (b) store.set({ inspectorOpen: true, inspectorCollapsed: false, inspectorTarget: { type: 'branch', data: b } });
      });
    });
  };

  callbacks.registerDateFilterHandler?.(load);
  load();
}
