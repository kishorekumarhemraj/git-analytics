import { api } from '../api.js';
import { renderHorizontalBars } from '../components/charts.js';
import { buildDateQueryString, formatDateRangeLabel, hasDateFilter } from '../components/date-filter.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, formatDate, formatNumber, hashColor, initials } from '../utils.js';

export async function renderContributorsView(container) {
  const repo = store.state.activeRepo;
  if (!repo) {
    container.innerHTML = `<div class="empty-state">${icon('users', 28)}<p>Open a repository to explore contributor activity.</p></div>`;
    return;
  }

  let loadSeq = 0;

  const load = async () => {
    const reqId = ++loadSeq;
    const df = store.state.dateFilter || { since: null, until: null };
    const filtered = hasDateFilter(df);
    container.innerHTML = `<div class="view-padded"><div class="skeleton" style="height:260px"></div></div>`;
    let res;
    try {
      const qs = buildDateQueryString(df, store.state.privacyMode ? { privacy: 1 } : {});
      res = await api.get(`/api/repos/${repo.id}/contributors${qs}`);
    } catch (err) {
      if (reqId !== loadSeq) return;
      container.innerHTML = `<div class="view-padded"><div class="callout warn">${escapeHtml(err.message)}</div></div>`;
      return;
    }
    if (reqId !== loadSeq || store.state.activeView !== 'contributors' || store.state.activeRepo?.id !== repo.id) return;

    const contributors = res.contributors || [];
    const collaborations = res.collaborations || [];
    const commitSummary = filtered
      ? `${formatNumber(res.totalCommits)} / ${formatNumber(res.totalIndexedCommits)} commits (${escapeHtml(formatDateRangeLabel(df))})`
      : `${formatNumber(res.totalCommits ?? 0)} commits`;

    container.innerHTML = `
      <div class="view-padded">
        <div class="view-header">
          <div>
            <h1 class="view-title">Contributor Insights</h1>
            <p class="view-subtitle">
              ${contributors.length} contributor${contributors.length === 1 ? '' : 's'}
              · ${commitSummary}
              · ${res.mailmapUsed ? '<span style="color:var(--green)">.mailmap identity normalization active</span>' : 'No .mailmap file detected'}
            </p>
          </div>
          <button class="btn btn-sm ${store.state.privacyMode ? 'btn-primary' : ''}" id="contrib-privacy-btn">
            ${icon('eyeOff', 13)} ${store.state.privacyMode ? 'Emails Hidden' : 'Hide Emails'}
          </button>
        </div>

        <div class="callout info" style="margin-bottom:16px">
          ${icon('info', 15)}
          <span>${escapeHtml(res.disclaimer)}</span>
        </div>

        ${contributors.length === 0 ? `
          <div class="card">
            <div class="empty-state" style="padding:32px 16px">
              <div class="empty-state-icon">${icon('users', 22)}</div>
              <strong style="color:var(--text)">No contributor activity in ${escapeHtml(formatDateRangeLabel(df))}</strong>
            </div>
          </div>
        ` : `
        <div class="grid-2">
          <div class="card">
            <div class="card-header"><h2 class="card-title">${icon('users', 15)} Commit Activity Distribution</h2></div>
            ${renderHorizontalBars(contributors.slice(0, 10).map(c => ({ label: c.name, value: c.commits, color: hashColor(c.name) })), { maxItems: 10 })}
          </div>
          <div class="card">
            <div class="card-header">
              <h2 class="card-title">${icon('layers', 15)} Shared File Collaboration</h2>
              <span class="card-subtitle">${filtered ? `${res.sampledCommits} matching commit${res.sampledCommits === 1 ? '' : 's'}` : `Recent ${res.sampledCommits} commits`}</span>
            </div>
            ${collaborations.length === 0
              ? `<div class="card-subtitle">No multi-author file overlap detected in sampled window.</div>`
              : `<div class="list-stack">${collaborations.slice(0, 10).map(p => `
                <div class="list-row" style="cursor:default">
                  <span class="avatar-circle" style="width:22px;height:22px;font-size:9px;background:${hashColor(p.authorA)}">${escapeHtml(initials(p.authorA))}</span>
                  <span style="font-size:12px">${escapeHtml(p.authorA)}</span>
                  <span style="color:var(--text-muted)">↔</span>
                  <span class="avatar-circle" style="width:22px;height:22px;font-size:9px;background:${hashColor(p.authorB)}">${escapeHtml(initials(p.authorB))}</span>
                  <span style="font-size:12px;flex:1">${escapeHtml(p.authorB)}</span>
                  <span class="badge badge-cyan">${p.sharedFiles} file${p.sharedFiles === 1 ? '' : 's'}</span>
                </div>
              `).join('')}</div>`}
          </div>
        </div>

        <div class="data-table-wrap">
          <table class="data-table">
            <thead><tr><th>Contributor</th><th>Email</th><th>Commits</th><th>Merges</th><th>First Commit</th><th>Latest Commit</th><th>Top Area</th></tr></thead>
            <tbody>
              ${contributors.map((c, idx) => `
                <tr class="clickable" data-c-idx="${idx}">
                  <td>
                    <div style="display:flex;align-items:center;gap:8px">
                      <span class="avatar-circle" style="background:${hashColor(c.name)}">${escapeHtml(initials(c.name))}</span>
                      <span style="font-weight:600">${escapeHtml(c.name)}</span>
                    </div>
                  </td>
                  <td class="mono" style="font-size:11.5px;color:var(--text-secondary)">${c.email ? escapeHtml(c.email) : '<span style="color:var(--text-muted)">Hidden</span>'}</td>
                  <td class="mono" style="font-weight:600">${formatNumber(c.commits)}</td>
                  <td class="mono">${formatNumber(c.merges)}</td>
                  <td class="mono" style="font-size:11px;color:var(--text-muted)">${formatDate(c.firstDate)}</td>
                  <td class="mono" style="font-size:11px;color:var(--text-muted)">${formatDate(c.lastDate)}</td>
                  <td class="mono" style="font-size:11px;color:var(--cyan)">${escapeHtml(c.topFiles?.[0]?.path || '-')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        `}
      </div>
    `;

    container.querySelector('#contrib-privacy-btn')?.addEventListener('click', () => {
      store.set({ privacyMode: !store.state.privacyMode });
      load();
    });

    container.querySelectorAll('[data-c-idx]').forEach(row => {
      row.addEventListener('click', () => {
        const c = contributors[Number(row.dataset.cIdx)];
        if (c) store.set({ inspectorOpen: true, inspectorCollapsed: false, inspectorTarget: { type: 'contributor', data: c } });
      });
    });
  };

  callbacks.registerDateFilterHandler?.(load);
  load();
}
