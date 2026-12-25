import { api } from '../api.js';
import { renderHorizontalBars } from '../components/charts.js';
import { buildDateQueryParams, buildDateQueryString, formatDateRangeLabel, hasDateFilter } from '../components/date-filter.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, formatDate, formatNumber, shortSha, toast } from '../utils.js';

export async function renderReleasesView(container, callbacks) {
  const repo = store.state.activeRepo;
  if (!repo) {
    container.innerHTML = `<div class="empty-state">${icon('tag', 28)}<p>Open a repository to explore releases and tags.</p></div>`;
    return;
  }

  let loadSeq = 0;

  const load = async () => {
    const reqId = ++loadSeq;
    const df = store.state.dateFilter || { since: null, until: null };
    const dateFiltered = hasDateFilter(df);
    container.innerHTML = `<div class="view-padded"><div class="skeleton" style="height:260px"></div></div>`;

    let res;
    try {
      const qs = buildDateQueryString(df);
      res = await api.get(`/api/repos/${repo.id}/tags${qs}`);
    } catch (err) {
      if (reqId !== loadSeq) return;
      container.innerHTML = `<div class="view-padded"><div class="callout warn">${escapeHtml(err.message)}</div></div>`;
      return;
    }
    if (reqId !== loadSeq || store.state.activeView !== 'releases' || store.state.activeRepo?.id !== repo.id) return;

    const tags = res.tags || [];
    const providerReleases = res.providerReleases || [];
    const releaseByTag = new Map(providerReleases.map(r => [r.tagName, r]));

    let fromTag = tags.length >= 2 ? tags[1].name : (tags[0]?.name || '');
    let toTag = tags[0]?.name || '';
    let comparison = null;
    let compareSeq = 0;

    const runCompare = async () => {
      if (!fromTag || !toTag || fromTag === toTag) return;
      const cmpReqId = ++compareSeq;
      const slot = container.querySelector('#rel-compare-slot');
      if (slot) slot.innerHTML = `<div class="skeleton" style="height:180px"></div>`;
      try {
        const cmpQs = buildDateQueryString(df, { from: fromTag, to: toTag });
        const next = await api.get(`/api/repos/${repo.id}/compare${cmpQs}`);
        if (cmpReqId !== compareSeq || reqId !== loadSeq) return; // Stale response guard
        comparison = next;
        renderComparison();
      } catch (err) {
        if (cmpReqId !== compareSeq || reqId !== loadSeq) return;
        toast(err.message, 'error');
      }
    };

    const renderComparison = () => {
      const slot = container.querySelector('#rel-compare-slot');
      if (!slot || !comparison) return;
      const reportParams = Object.fromEntries(buildDateQueryParams(df, { from: comparison.fromRef, to: comparison.toRef }).entries());
      slot.innerHTML = `
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">${icon('compare', 15)} <code class="mono">${escapeHtml(comparison.fromRef)}</code> → <code class="mono">${escapeHtml(comparison.toRef)}</code></h3>
            <a class="btn btn-sm" href="${api.exportUrl(repo.id, 'release-report.md', reportParams)}" download>${icon('download', 12)} Export Report (.md)</a>
          </div>
          <div class="kpi-grid">
            <div class="kpi-card"><div class="kpi-label">${dateFiltered ? 'Commits in Range' : 'Commits'}</div><div class="kpi-value">${formatNumber(comparison.commitCount)}${dateFiltered && comparison.unfilteredCommitCount !== undefined ? ` <span style="font-size:13px;font-weight:500;color:var(--text-muted)">/ ${formatNumber(comparison.unfilteredCommitCount)}</span>` : ''}</div></div>
            <div class="kpi-card"><div class="kpi-label">Merge Commits</div><div class="kpi-value">${formatNumber(comparison.mergeCommitCount)}</div></div>
            <div class="kpi-card"><div class="kpi-label">Contributors</div><div class="kpi-value">${formatNumber(comparison.contributors.length)}</div></div>
            <div class="kpi-card"><div class="kpi-label">Files Changed</div><div class="kpi-value">${formatNumber(comparison.stats.filesChanged)}</div><div class="kpi-meta"><span style="color:var(--green)">+${comparison.stats.additions}</span> / <span style="color:var(--red)">-${comparison.stats.deletions}</span>${dateFiltered ? ' (full diff)' : ''}</div></div>
          </div>
          <div class="grid-2">
            <div>
              <div class="inspector-section-title">Commits Introduced (${comparison.commits.length})</div>
              <div class="list-stack" style="max-height:260px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;padding:4px">
                ${comparison.commits.length === 0 ? `<div class="card-subtitle" style="padding:10px">No commits match the selected date/time range.</div>` : comparison.commits.slice(0, 60).map(c => `
                  <div class="list-row" data-rel-sha="${escapeHtml(c.sha)}" style="padding:5px 8px">
                    <span class="sha-chip">${shortSha(c.sha, 7)}</span>
                    <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${escapeHtml(c.subject)}</span>
                    <span class="card-subtitle">${escapeHtml(c.authorName)}</span>
                  </div>
                `).join('')}
              </div>
            </div>
            <div>
              <div class="inspector-section-title">Directory Churn (lines)</div>
              ${renderHorizontalBars(comparison.directories.map(d => ({ label: d.dir, value: d.churn })), { color: 'var(--purple)', maxItems: 8 })}
              ${comparison.configChanges?.length ? `
                <div class="inspector-section-title" style="margin-top:14px">Config &amp; Dependency Changes</div>
                <div class="list-stack">${comparison.configChanges.map(f => `<div class="list-row" style="padding:4px 6px"><span class="mono" style="font-size:11.5px;flex:1">${escapeHtml(f.path)}</span><span class="mono" style="font-size:11px;color:var(--green)">+${f.additions}</span><span class="mono" style="font-size:11px;color:var(--red)">-${f.deletions}</span></div>`).join('')}</div>
              ` : ''}
            </div>
          </div>
        </div>
      `;
      slot.querySelectorAll('[data-rel-sha]').forEach(r => r.addEventListener('click', () => callbacks.onInspectCommit?.(r.dataset.relSha)));
    };

    container.innerHTML = `
      <div class="view-padded">
        <div class="view-header">
          <div>
            <h1 class="view-title">Releases &amp; Tags</h1>
            <p class="view-subtitle">
              ${tags.length}${dateFiltered ? ` of ${res.totalTagsUnfiltered ?? tags.length}` : ''} Git tag${tags.length === 1 ? '' : 's'}
              · ${providerReleases.length} provider release${providerReleases.length === 1 ? '' : 's'}
              ${dateFiltered ? `· <strong style="color:var(--accent-hover)">${formatNumber(res.commitsInRange ?? 0)} commits</strong> in ${escapeHtml(formatDateRangeLabel(df))}` : ''}
            </p>
          </div>
        </div>

        <div class="callout info" style="margin-bottom:16px">
          ${icon('info', 15)}
          <span>Git tags (annotated or lightweight) are repository references, distinct from provider-hosted releases and production deployment events.</span>
        </div>

        ${tags.length === 0 ? `<div class="card"><div class="empty-state">${icon('tag', 24)}<strong>${dateFiltered ? `No tags found in ${escapeHtml(formatDateRangeLabel(df))}` : 'No tags in this repository yet'}</strong></div></div>` : `
          <div class="card" style="margin-bottom:16px">
            <div class="card-header"><h2 class="card-title">${icon('compare', 15)} Compare Versions</h2></div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <select class="select" id="rel-from">${tags.map(t => `<option value="${escapeHtml(t.name)}" ${t.name === fromTag ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('')}</select>
              <span style="color:var(--text-muted)">→</span>
              <select class="select" id="rel-to">${tags.map(t => `<option value="${escapeHtml(t.name)}" ${t.name === toTag ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('')}</select>
              <button class="btn btn-primary" id="rel-compare-btn">Compare Releases</button>
            </div>
          </div>
          <div id="rel-compare-slot" style="margin-bottom:16px"></div>

          <div class="card">
            <div class="card-header"><h2 class="card-title">${icon('timeline', 15)} Release &amp; Tag Timeline</h2></div>
            <div class="data-table-wrap" style="border:none">
              <table class="data-table">
                <thead><tr><th>Tag</th><th>Type</th><th>Provider Release</th><th>Message</th><th>Target</th><th>Date</th></tr></thead>
                <tbody>
                  ${tags.map((t, idx) => {
                    const pr = releaseByTag.get(t.name);
                    return `<tr class="clickable" data-tag-idx="${idx}">
                      <td><span class="badge ${t.isAnnotatedTag ? 'badge-amber' : 'badge-neutral'} mono">◆ ${escapeHtml(t.name)}</span> ${t.semver?.isPrerelease ? '<span class="badge badge-purple">Pre-release</span>' : ''}</td>
                      <td>${t.isAnnotatedTag ? 'Annotated tag' : 'Lightweight tag'}</td>
                      <td>${pr ? `<span class="badge badge-green">${escapeHtml(pr.provider)} Release</span>` : '<span style="color:var(--text-muted)">-</span>'}</td>
                      <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(t.subject || pr?.name || '-')}</td>
                      <td><span class="sha-chip">${shortSha(t.targetSha, 7)}</span></td>
                      <td class="mono" style="font-size:11px;color:var(--text-muted)">${formatDate(t.taggerDate || t.creatorDate)}</td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `}
      </div>
    `;

    container.querySelector('#rel-from')?.addEventListener('change', (e) => { fromTag = e.target.value; });
    container.querySelector('#rel-to')?.addEventListener('change', (e) => { toTag = e.target.value; });
    container.querySelector('#rel-compare-btn')?.addEventListener('click', runCompare);
    container.querySelectorAll('[data-tag-idx]').forEach(row => {
      row.addEventListener('click', () => {
        const t = tags[Number(row.dataset.tagIdx)];
        if (t) store.set({ inspectorOpen: true, inspectorCollapsed: false, inspectorTarget: { type: 'tag', data: t } });
      });
    });

    if (tags.length >= 2) runCompare();
  };

  callbacks.registerDateFilterHandler?.(load);
  load();
}
