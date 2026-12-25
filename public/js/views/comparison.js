import { api } from '../api.js';
import { renderDivergenceDiagram } from '../components/charts.js';
import { buildDateQueryString, formatDateRangeLabel, hasDateFilter } from '../components/date-filter.js';
import { mountDiffViewer } from '../components/diff-viewer.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, formatNumber, shortSha, toast } from '../utils.js';

export async function renderComparisonView(container, callbacks, { initialFrom = '', initialTo = '' } = {}) {
  const repo = store.state.activeRepo;
  const repos = store.state.repos || [];
  if (!repo) {
    container.innerHTML = `<div class="empty-state">${icon('compare', 28)}<p>Open a repository to compare refs or clones.</p></div>`;
    return;
  }

  let mode = 'refs';
  let graphData = store.state.graphData;
  if (!graphData || graphData.repo?.id !== repo.id) {
    graphData = await api.get(`/api/repos/${repo.id}/graph?limit=500`);
  }
  const refNames = Array.from(new Set([
    ...(graphData.refs || []).filter(r => r.kind === 'local' || r.kind === 'tag').map(r => r.name)
  ]));

  let fromRef = initialFrom || refNames[0] || 'HEAD~1';
  let toRef = initialTo || refNames[1] || 'HEAD';

  const render = () => {
    container.innerHTML = `
      <div class="view-padded">
        <div class="view-header">
          <div>
            <h1 class="view-title">Repository Comparison</h1>
            <p class="view-subtitle">Compare branches, tags, commits, or two cloned local repositories.</p>
          </div>
          <div class="segmented">
            <button data-cmp-mode="refs" class="${mode === 'refs' ? 'active' : ''}">Branches / Tags / Commits</button>
            <button data-cmp-mode="repos" class="${mode === 'repos' ? 'active' : ''}">Two Repositories</button>
          </div>
        </div>

        ${mode === 'refs' ? `
          <div class="card" style="margin-bottom:16px">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <input class="input mono" id="cmp-from" list="cmp-ref-list" value="${escapeHtml(fromRef)}" placeholder="Base ref / SHA" style="min-width:200px" />
              <span style="color:var(--text-muted)">vs</span>
              <input class="input mono" id="cmp-to" list="cmp-ref-list" value="${escapeHtml(toRef)}" placeholder="Target ref / SHA" style="min-width:200px" />
              <datalist id="cmp-ref-list">${refNames.map(r => `<option value="${escapeHtml(r)}"></option>`).join('')}</datalist>
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-secondary)">
                <input type="checkbox" id="cmp-patch-id" />
                Heuristic patch-equivalence (<code class="mono">patch-id</code>)
              </label>
              <button class="btn btn-primary" id="cmp-run-btn">${icon('compare', 14)} Compare</button>
            </div>
          </div>
        ` : `
          <div class="card" style="margin-bottom:16px">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <select class="select" id="cmp-repo-a">${repos.map(r => `<option value="${escapeHtml(r.id)}" ${r.id === repo.id ? 'selected' : ''}>${escapeHtml(r.name)}</option>`).join('')}</select>
              <span>vs</span>
              <select class="select" id="cmp-repo-b">${repos.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}</option>`).join('')}</select>
              <button class="btn btn-primary" id="cmp-run-repos-btn">Compare Clones</button>
            </div>
          </div>
        `}

        <div id="cmp-results"></div>
      </div>
    `;

    container.querySelectorAll('[data-cmp-mode]').forEach(b => b.addEventListener('click', () => {
      mode = b.dataset.cmpMode;
      render();
    }));

    const runRefCompare = async () => {
      const df = store.state.dateFilter || { since: null, until: null };
      const dateFiltered = hasDateFilter(df);
      fromRef = container.querySelector('#cmp-from')?.value.trim() || '';
      toRef = container.querySelector('#cmp-to')?.value.trim() || '';
      if (!fromRef || !toRef) return;
      const patchEq = container.querySelector('#cmp-patch-id').checked;
      const slot = container.querySelector('#cmp-results');
      slot.innerHTML = `<div class="skeleton" style="height:220px"></div>`;
      try {
        const qs = buildDateQueryString(df, {
          from: fromRef,
          to: toRef,
          diff: 1,
          ...(patchEq ? { patchEquivalence: 1 } : {})
        });
        const res = await api.get(`/api/repos/${repo.id}/compare${qs}`);
        slot.innerHTML = `
          ${dateFiltered ? `
            <div class="callout info" style="margin-bottom:14px">
              ${icon('filter', 15)}
              <span>Commit lists and counts filtered to <strong>${escapeHtml(formatDateRangeLabel(df))}</strong> (${res.exclusiveFrom.length} / ${res.unfilteredExclusiveFromCount ?? res.exclusiveFrom.length} exclusive to ${escapeHtml(res.fromRef)}, ${res.exclusiveTo.length} / ${res.unfilteredCommitCount ?? res.exclusiveTo.length} exclusive to ${escapeHtml(res.toRef)}). Tree diff stats reflect the full endpoint difference.</span>
            </div>
          ` : ''}
          <div class="card" style="margin-bottom:14px">
            ${renderDivergenceDiagram({
              fromRef: res.fromRef,
              toRef: res.toRef,
              exclusiveFromCount: res.exclusiveFrom.length,
              exclusiveToCount: res.exclusiveTo.length,
              sharedCount: res.sharedCommitCount
            })}
            <div style="text-align:center;margin-top:8px" class="card-subtitle">
              Common ancestor (merge-base): ${res.mergeBase ? `<button class="sha-chip" data-cmp-sha="${escapeHtml(res.mergeBase)}">${shortSha(res.mergeBase, 10)}</button>` : 'None (unrelated histories)'}
              · Files changed: <strong>${res.stats.filesChanged}</strong> (<span style="color:var(--green)">+${res.stats.additions}</span> / <span style="color:var(--red)">-${res.stats.deletions}</span>)
            </div>
          </div>

          ${res.patchEquivalence ? `
            <div class="callout info" style="margin-bottom:14px">
              ${icon('info', 15)}
              <span><strong>Patch-equivalence analysis:</strong> ${res.patchEquivalence.equivalentCount} potentially equivalent patch(es) detected. ${escapeHtml(res.patchEquivalence.method || '')}</span>
            </div>
          ` : ''}

          <div class="grid-2">
            <div class="card">
              <div class="card-header"><h3 class="card-title">Exclusive to <code class="mono">${escapeHtml(res.fromRef)}</code> (${res.exclusiveFrom.length}${dateFiltered ? ` / ${res.unfilteredExclusiveFromCount ?? res.exclusiveFrom.length}` : ''})</h3></div>
              <div class="list-stack" style="max-height:240px;overflow-y:auto">
                ${res.exclusiveFrom.length === 0 ? '<div class="card-subtitle">None.</div>' : res.exclusiveFrom.map(c => `<div class="list-row" data-cmp-sha="${escapeHtml(c.sha)}"><span class="sha-chip">${shortSha(c.sha, 7)}</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(c.subject)}</span></div>`).join('')}
              </div>
            </div>
            <div class="card">
              <div class="card-header"><h3 class="card-title">Exclusive to <code class="mono">${escapeHtml(res.toRef)}</code> (${res.exclusiveTo.length}${dateFiltered ? ` / ${res.unfilteredCommitCount ?? res.exclusiveTo.length}` : ''})</h3></div>
              <div class="list-stack" style="max-height:240px;overflow-y:auto">
                ${res.exclusiveTo.length === 0 ? '<div class="card-subtitle">None.</div>' : res.exclusiveTo.map(c => `<div class="list-row" data-cmp-sha="${escapeHtml(c.sha)}"><span class="sha-chip">${shortSha(c.sha, 7)}</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(c.subject)}</span></div>`).join('')}
              </div>
            </div>
          </div>

          <div id="cmp-diff-slot"></div>
        `;
        slot.querySelectorAll('[data-cmp-sha]').forEach(el => el.addEventListener('click', () => callbacks.onInspectCommit?.(el.dataset.cmpSha)));
        mountDiffViewer(slot.querySelector('#cmp-diff-slot'), res.diff || [], { initialMode: 'unified', title: `${res.fromRef} → ${res.toRef}` });
      } catch (err) {
        slot.innerHTML = `<div class="callout warn">${escapeHtml(err.message)}</div>`;
      }
    };

    const runRepoCompare = async () => {
      const df = store.state.dateFilter || { since: null, until: null };
      const dateFiltered = hasDateFilter(df);
      const a = container.querySelector('#cmp-repo-a').value;
      const b = container.querySelector('#cmp-repo-b').value;
      const slot = container.querySelector('#cmp-results');
      slot.innerHTML = `<div class="skeleton" style="height:180px"></div>`;
      try {
        const res = await api.post('/api/repos/compare-two', {
          repoAId: a,
          repoBId: b,
          since: df.since || undefined,
          until: df.until || undefined
        });
        slot.innerHTML = `
          <div class="callout info" style="margin-bottom:14px">${icon('info', 14)}<span>${escapeHtml(res.note)}${dateFiltered ? ` Filtered to <strong>${escapeHtml(formatDateRangeLabel(df))}</strong>.` : ''}</span></div>
          <div class="kpi-grid">
            <div class="kpi-card"><div class="kpi-label">Shared Commits</div><div class="kpi-value">${formatNumber(res.sharedCount)}</div></div>
            <div class="kpi-card"><div class="kpi-label">Only in ${escapeHtml(res.repoA.name)}</div><div class="kpi-value">${formatNumber(res.exclusiveACount)}</div>${dateFiltered ? `<div class="kpi-meta">${formatNumber(res.repoA.commitCount)} / ${formatNumber(res.repoA.totalCommitCount)} commits in range</div>` : ''}</div>
            <div class="kpi-card"><div class="kpi-label">Only in ${escapeHtml(res.repoB.name)}</div><div class="kpi-value">${formatNumber(res.exclusiveBCount)}</div>${dateFiltered ? `<div class="kpi-meta">${formatNumber(res.repoB.commitCount)} / ${formatNumber(res.repoB.totalCommitCount)} commits in range</div>` : ''}</div>
          </div>
        `;
      } catch (err) {
        toast(err.message, 'error');
      }
    };

    container.querySelector('#cmp-run-btn')?.addEventListener('click', runRefCompare);
    container.querySelector('#cmp-run-repos-btn')?.addEventListener('click', runRepoCompare);

    callbacks.registerDateFilterHandler?.(() => {
      if (mode === 'refs') runRefCompare();
      else runRepoCompare();
    });
  };

  render();
  if (initialFrom && initialTo) {
    container.querySelector('#cmp-run-btn')?.click();
  }
}
