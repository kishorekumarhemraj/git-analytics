import { api } from '../api.js';
import { renderChurnChart } from '../components/charts.js';
import { buildDateQueryString, formatDateRangeLabel, hasDateFilter } from '../components/date-filter.js';
import { mountDiffViewer } from '../components/diff-viewer.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, formatDate, shortSha, toast } from '../utils.js';

export async function renderFileEvolutionView(container, callbacks, { initialFile = null } = {}) {
  const repo = store.state.activeRepo;
  if (!repo) {
    container.innerHTML = `<div class="empty-state">${icon('file', 28)}<p>Open a repository to explore file evolution.</p></div>`;
    return;
  }

  container.innerHTML = `
    <div class="view-padded">
      <div class="view-header">
        <div>
          <h1 class="view-title">File Evolution</h1>
          <p class="view-subtitle">Trace history, churn, heuristic renames, and side-by-side diffs for any file.</p>
        </div>
      </div>
      <div class="card" style="margin-bottom:14px">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <div style="flex:1;min-width:260px;position:relative">
            <input class="input" id="fe-file-input" style="width:100%" placeholder="Search or pick a file path (e.g. src/metrics/collector.js)…" list="fe-files-list" value="${escapeHtml(initialFile || '')}" />
            <datalist id="fe-files-list"></datalist>
          </div>
          <button class="btn btn-primary" id="fe-load-btn">${icon('search', 14)} Inspect File</button>
        </div>
      </div>
      <div id="fe-content"></div>
    </div>
  `;

  const input = container.querySelector('#fe-file-input');
  const content = container.querySelector('#fe-content');

  // Populate file autocomplete
  let allFiles = [];
  try {
    const fRes = await api.get(`/api/repos/${repo.id}/files?ref=HEAD`);
    allFiles = fRes.files || [];
    const dl = container.querySelector('#fe-files-list');
    if (dl) dl.innerHTML = allFiles.slice(0, 600).map(f => `<option value="${escapeHtml(f)}"></option>`).join('');
  } catch { /* ignore */ }

  let loadSeq = 0;

  const loadFile = async (filePath) => {
    const cleaned = (filePath || '').trim();
    if (!cleaned) return;
    const reqId = ++loadSeq;
    const df = store.state.dateFilter || { since: null, until: null };
    const dateFiltered = hasDateFilter(df);
    content.innerHTML = `<div class="skeleton" style="height:240px"></div>`;
    try {
      const qs = buildDateQueryString(df, {
        path: cleaned,
        ...(store.state.privacyMode ? { privacy: 1 } : {})
      });
      const hist = await api.get(`/api/repos/${repo.id}/file-history${qs}`);
      if (reqId !== loadSeq) return;
      const commits = hist.commits || [];
      let fromSha = commits.length >= 2 ? commits[1].sha : (commits[0]?.sha || '');
      let toSha = commits[0]?.sha || '';

      content.innerHTML = `
        <div class="callout info" style="margin-bottom:14px">
          ${icon('info', 14)}
          <span>${escapeHtml(hist.renameNote)}${hist.renamesDetected ? ' <strong>Renames were detected in this file\'s history.</strong>' : ''}</span>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header">
              <h2 class="card-title mono" style="font-size:12.5px">${escapeHtml(cleaned)}</h2>
              <span class="badge badge-accent">${commits.length}${dateFiltered ? ` / ${hist.totalCommitsUnfiltered ?? commits.length}` : ''} commit${commits.length === 1 ? '' : 's'}</span>
            </div>
            <div style="margin-bottom:10px">
              <div class="inspector-section-title">Line Additions / Deletions Trend</div>
              ${hist.churn?.length ? renderChurnChart(hist.churn) : `<div class="card-subtitle">No churn data in selected range.</div>`}
            </div>
            <div class="inspector-section-title">Contributors</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px">
              ${(hist.contributors || []).length === 0 ? `<span class="card-subtitle">None in selected range.</span>` : (hist.contributors || []).map(c => `<span class="badge badge-neutral">${escapeHtml(c.name)} (${c.count})</span>`).join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-header"><h2 class="card-title">${icon('clock', 15)} Revision History</h2></div>
            <div class="list-stack" style="max-height:240px;overflow-y:auto">
              ${commits.length === 0 ? `<div class="card-subtitle">${dateFiltered ? `No revisions found in ${escapeHtml(formatDateRangeLabel(df))}.` : 'No history found for this path.'}</div>` : commits.map(c => `
                <div class="list-row" data-fe-sha="${escapeHtml(c.sha)}" style="padding:6px 8px">
                  <span class="sha-chip">${shortSha(c.sha, 7)}</span>
                  <div style="flex:1;min-width:0">
                    <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${escapeHtml(c.subject)}</div>
                    <div class="card-subtitle">${escapeHtml(c.authorName)} · ${formatDate(c.commitDate || c.authorDate, dateFiltered)} ${c.oldPath ? `· <span style="color:var(--amber)">renamed from ${escapeHtml(c.oldPath)}</span>` : ''}</div>
                  </div>
                  <span class="mono" style="font-size:10.5px;color:var(--green)">+${c.additions}</span>
                  <span class="mono" style="font-size:10.5px;color:var(--red)">-${c.deletions}</span>
                </div>
              `).join('')}
            </div>
          </div>
        </div>

        ${commits.length >= 2 ? `
          <div class="card" style="margin-bottom:14px">
            <div class="card-header"><h2 class="card-title">${icon('compare', 15)} Compare File Between Commits</h2></div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <select class="select select-sm mono" id="fe-from" style="max-width:260px">${commits.map(c => `<option value="${escapeHtml(c.sha)}" ${c.sha === fromSha ? 'selected' : ''}>${shortSha(c.sha, 7)} - ${escapeHtml(c.subject.slice(0, 32))}</option>`).join('')}</select>
              <span>→</span>
              <select class="select select-sm mono" id="fe-to" style="max-width:260px">${commits.map(c => `<option value="${escapeHtml(c.sha)}" ${c.sha === toSha ? 'selected' : ''}>${shortSha(c.sha, 7)} - ${escapeHtml(c.subject.slice(0, 32))}</option>`).join('')}</select>
              <button class="btn btn-sm btn-primary" id="fe-diff-btn">Show Diff</button>
            </div>
          </div>
          <div id="fe-diff-slot"></div>
        ` : ''}
      `;

      const showDiff = async () => {
        const slot = content.querySelector('#fe-diff-slot');
        if (!slot) return;
        const f = content.querySelector('#fe-from')?.value || fromSha;
        const t = content.querySelector('#fe-to')?.value || toSha;
        slot.innerHTML = `<div class="skeleton" style="height:180px"></div>`;
        try {
          const d = await api.get(`/api/repos/${repo.id}/file-diff?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}&path=${encodeURIComponent(cleaned)}`);
          mountDiffViewer(slot, d.files || [], { initialMode: 'split', title: `${shortSha(f, 7)} → ${shortSha(t, 7)}` });
        } catch (err) {
          toast(err.message, 'error');
        }
      };

      content.querySelector('#fe-diff-btn')?.addEventListener('click', showDiff);
      content.querySelectorAll('[data-fe-sha]').forEach(r => r.addEventListener('click', () => callbacks.onInspectCommit?.(r.dataset.feSha)));
      if (commits.length >= 2) showDiff();
    } catch (err) {
      content.innerHTML = `<div class="callout warn">${escapeHtml(err.message)}</div>`;
    }
  };

  container.querySelector('#fe-load-btn')?.addEventListener('click', () => loadFile(input.value));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadFile(input.value); });
  callbacks.registerDateFilterHandler?.(() => {
    if (input.value.trim()) loadFile(input.value);
  });

  if (initialFile) {
    loadFile(initialFile);
  } else if (allFiles.length > 0) {
    const pick = allFiles.find(f => f.startsWith('src/')) || allFiles[0];
    input.value = pick;
    loadFile(pick);
  }
}
