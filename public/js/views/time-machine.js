import { api } from '../api.js';
import { buildDateQueryString, filterCommitsByDateRange, formatDateRangeLabel, hasDateFilter } from '../components/date-filter.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { escapeHtml, formatBytes, formatDate, highlightCode, shortSha } from '../utils.js';

let tmTimer = null;

export function destroyTimeMachine() {
  if (tmTimer) {
    clearInterval(tmTimer);
    tmTimer = null;
  }
}

export async function renderTimeMachineView(container, callbacks, { initialSha = null } = {}) {
  destroyTimeMachine();
  const repo = store.state.activeRepo;
  if (!repo) {
    container.innerHTML = `<div class="empty-state">${icon('clock', 28)}<p>Open a repository to travel through its history.</p></div>`;
    return;
  }

  let graphData = store.state.graphData;
  if (!graphData || graphData.repo?.id !== repo.id) {
    graphData = await api.get(`/api/repos/${repo.id}/graph?limit=15000`);
    store.set({ graphData });
  }

  // Chronological oldest -> newest for the slider
  const allCommits = [...(graphData.commits || [])].sort((a, b) => a.commitTime - b.commitTime);
  if (allCommits.length === 0) {
    container.innerHTML = `<div class="empty-state"><p>This repository has no commits yet.</p></div>`;
    return;
  }

  let commits = hasDateFilter(store.state.dateFilter)
    ? filterCommitsByDateRange(allCommits, store.state.dateFilter)
    : allCommits;

  const renderEmptyRange = () => {
    stopPlay();
    container.innerHTML = `
      <div class="view-padded">
        <div class="view-header">
          <div>
            <h1 class="view-title">Repository Time Machine</h1>
            <p class="view-subtitle">Inspect the exact repository tree and files at any historical commit - 100% read-only.</p>
          </div>
        </div>
        <div class="card">
          <div class="empty-state" style="padding:36px 16px">
            <div class="empty-state-icon">${icon('clock', 22)}</div>
            <strong style="color:var(--text)">No commits found in ${escapeHtml(formatDateRangeLabel(store.state.dateFilter))}</strong>
            <span class="card-subtitle">Adjust the date/time filter to scrub historical snapshots.</span>
            <button class="btn btn-sm btn-primary" id="tm-clear-df">Clear Date/Time Filter</button>
          </div>
        </div>
      </div>
    `;
    container.querySelector('#tm-clear-df')?.addEventListener('click', () => callbacks.onClearDateFilter?.());
  };

  let playing = false;
  const stopPlay = () => {
    playing = false;
    clearInterval(tmTimer);
    tmTimer = null;
    const pb = container.querySelector('#tm-play');
    if (pb) pb.innerHTML = `${icon('play', 12)} Play`;
  };

  if (commits.length === 0) {
    renderEmptyRange();
    callbacks.registerDateFilterHandler?.(() => renderTimeMachineView(container, callbacks, { initialSha }));
    return;
  }

  const tagShas = new Set((graphData.refs || []).filter(r => r.kind === 'tag').map(r => r.targetSha));
  let idx = commits.length - 1;
  if (initialSha) {
    const found = commits.findIndex(c => c.sha === initialSha);
    if (found >= 0) idx = found;
  }
  let speedMs = 1400;
  let currentPath = '';
  let selectedFile = null;

  container.innerHTML = `
    <div class="view-padded">
      <div class="view-header">
        <div>
          <h1 class="view-title">Repository Time Machine</h1>
          <p class="view-subtitle">Inspect the exact repository tree and files at any historical commit - 100% read-only.</p>
        </div>
      </div>

      <div class="callout info" style="margin-bottom:14px">
        ${icon('shield', 15)}
        <span>Read-only Git object inspection. Your working tree is never checked out or modified. Exact historical positions of branch references cannot always be reconstructed from present-day Git data.</span>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px">
          <div>
            <span class="sha-chip" id="tm-sha"></span>
            <strong id="tm-subject" style="margin-left:8px;font-size:13.5px"></strong>
          </div>
          <span class="card-subtitle mono" id="tm-date"></span>
        </div>

        <input type="range" class="tm-slider" id="tm-slider" min="0" max="${commits.length - 1}" value="${idx}" aria-label="Historical commit slider" />

        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;flex-wrap:wrap;gap:8px">
          <div style="display:flex;align-items:center;gap:6px">
            <button class="btn btn-sm" id="tm-prev-sig" title="Previous milestone (tag/merge)">${icon('chevronLeft', 13)} Prev Event</button>
            <button class="btn btn-sm btn-primary" id="tm-play">${icon('play', 12)} Play</button>
            <button class="btn btn-sm" id="tm-next-sig" title="Next milestone (tag/merge)">Next Event ${icon('chevronRight', 13)}</button>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="card-subtitle" id="tm-step-label">Step ${idx + 1} / ${commits.length}</span>
            <select class="select select-sm" id="tm-speed" aria-label="Playback speed">
              <option value="2200">0.5× speed</option>
              <option value="1400" selected>1× speed</option>
              <option value="700">2× speed</option>
            </select>
          </div>
        </div>
      </div>

      <div class="grid-3">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">${icon('folder', 15)} File Tree Snapshot</h2>
            <button class="btn-link" id="tm-up-btn" style="display:none">↑ Up</button>
          </div>
          <div class="mono card-subtitle" id="tm-crumb" style="margin-bottom:8px">/</div>
          <div id="tm-tree" class="list-stack" style="max-height:360px;overflow-y:auto"></div>
        </div>
        <div class="card grid-span-2">
          <div class="card-header">
            <h2 class="card-title mono" id="tm-file-title" style="font-size:12.5px">Select a file to preview</h2>
            <span class="card-subtitle" id="tm-file-meta"></span>
          </div>
          <div id="tm-file-body" style="max-height:380px;overflow:auto;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:12px;font-family:var(--font-mono);font-size:12px;white-space:pre"></div>
        </div>
      </div>

      <div class="card" style="margin-top:14px">
        <div class="card-header"><h2 class="card-title">${icon('users', 15)} Reachable History &amp; Contributors at this Point</h2></div>
        <div id="tm-contrib-slot" style="display:flex;flex-wrap:wrap;gap:6px"></div>
      </div>
    </div>
  `;

  const slider = container.querySelector('#tm-slider');
  const playBtn = container.querySelector('#tm-play');
  const upBtn = container.querySelector('#tm-up-btn');

  const loadFile = async (sha, filePath) => {
    selectedFile = filePath;
    const title = container.querySelector('#tm-file-title');
    const meta = container.querySelector('#tm-file-meta');
    const body = container.querySelector('#tm-file-body');
    title.textContent = filePath;
    body.textContent = 'Loading…';
    try {
      const f = await api.get(`/api/repos/${repo.id}/file-content?ref=${encodeURIComponent(sha)}&path=${encodeURIComponent(filePath)}`);
      meta.textContent = formatBytes(f.size);
      if (f.binary) {
        body.textContent = 'Binary file (preview unavailable)';
      } else if (f.truncated) {
        body.textContent = 'File exceeds 1 MB preview limit.';
      } else {
        body.innerHTML = f.content.split(/\r?\n/).map((line, i) =>
          `<div style="display:flex;gap:12px"><span style="color:var(--text-muted);width:34px;text-align:right;user-select:none;flex-shrink:0">${i + 1}</span><span>${highlightCode(line, filePath)}</span></div>`
        ).join('');
      }
    } catch {
      body.textContent = 'File does not exist at this commit.';
      meta.textContent = '';
    }
  };

  const loadSnapshot = async () => {
    const c = commits[idx];
    if (!c) return;
    const df = store.state.dateFilter || { since: null, until: null };
    const dateFiltered = hasDateFilter(df);
    slider.value = String(idx);
    container.querySelector('#tm-sha').textContent = shortSha(c.sha, 8);
    container.querySelector('#tm-subject').textContent = c.subject;
    container.querySelector('#tm-date').textContent = `${c.authorName} · ${formatDate(c.commitDate, true)}`;
    const stepEl = container.querySelector('#tm-step-label');
    if (stepEl) {
      stepEl.textContent = dateFiltered
        ? `Step ${idx + 1} / ${commits.length} (filtered from ${allCommits.length})`
        : `Step ${idx + 1} / ${commits.length}`;
    }
    container.querySelector('#tm-crumb').textContent = currentPath ? `/${currentPath}` : '/';
    upBtn.style.display = currentPath ? 'inline-flex' : 'none';

    try {
      const tmQs = buildDateQueryString(df, { sha: c.sha });
      const [tm, treeData] = await Promise.all([
        api.get(`/api/repos/${repo.id}/time-machine${tmQs}`),
        currentPath
          ? api.get(`/api/repos/${repo.id}/tree?ref=${encodeURIComponent(c.sha)}&path=${encodeURIComponent(currentPath)}`)
          : Promise.resolve(null)
      ]);
      const entries = treeData ? treeData.entries : tm.tree.map(e => ({ ...e, fullPath: e.path }));
      const treeEl = container.querySelector('#tm-tree');
      treeEl.innerHTML = entries.map(e => `
        <div class="list-row" data-tm-type="${e.type}" data-tm-path="${escapeHtml(e.fullPath)}" style="padding:5px 8px">
          <span style="color:${e.type === 'tree' ? 'var(--amber)' : 'var(--cyan)'}">${icon(e.type === 'tree' ? 'folder' : 'file', 14)}</span>
          <span class="mono" style="font-size:12px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(e.path)}</span>
          ${e.size ? `<span class="card-subtitle mono">${formatBytes(e.size)}</span>` : ''}
        </div>
      `).join('');

      treeEl.querySelectorAll('[data-tm-path]').forEach(row => {
        row.addEventListener('click', () => {
          if (row.dataset.tmType === 'tree') {
            currentPath = row.dataset.tmPath;
            loadSnapshot();
          } else {
            loadFile(c.sha, row.dataset.tmPath);
          }
        });
      });

      container.querySelector('#tm-contrib-slot').innerHTML =
        `<span class="badge badge-accent">${dateFiltered ? `${tm.totalReachableInRange ?? 0} in range / ${tm.totalReachableInIndex} reachable` : `${tm.totalReachableInIndex} reachable commits`}</span>` +
        (tm.contributors || []).map(x => `<span class="badge badge-neutral">${escapeHtml(x.name)} (${x.count})</span>`).join('');

      if (selectedFile) {
        loadFile(c.sha, selectedFile);
      } else {
        const readme = entries.find(e => e.type === 'blob' && /^readme/i.test(e.path)) || entries.find(e => e.type === 'blob');
        if (readme) loadFile(c.sha, readme.fullPath);
      }
    } catch { /* ignore */ }
  };

  slider.addEventListener('input', () => {
    idx = Number(slider.value);
    loadSnapshot();
  });
  upBtn.addEventListener('click', () => {
    const parts = currentPath.split('/');
    parts.pop();
    currentPath = parts.join('/');
    loadSnapshot();
  });

  const isSig = (c) => c.parents.length >= 2 || tagShas.has(c.sha);
  container.querySelector('#tm-prev-sig')?.addEventListener('click', () => {
    for (let i = idx - 1; i >= 0; i--) { if (isSig(commits[i])) { idx = i; loadSnapshot(); return; } }
    idx = 0; loadSnapshot();
  });
  container.querySelector('#tm-next-sig')?.addEventListener('click', () => {
    for (let i = idx + 1; i < commits.length; i++) { if (isSig(commits[i])) { idx = i; loadSnapshot(); return; } }
    idx = commits.length - 1; loadSnapshot();
  });

  playBtn.addEventListener('click', () => {
    if (playing) { stopPlay(); return; }
    playing = true;
    playBtn.innerHTML = `${icon('pause', 12)} Pause`;
    tmTimer = setInterval(() => {
      if (idx >= commits.length - 1) { stopPlay(); return; }
      idx++;
      loadSnapshot();
    }, speedMs);
  });
  container.querySelector('#tm-speed')?.addEventListener('change', (e) => {
    speedMs = Number(e.target.value);
    if (playing) { stopPlay(); playBtn.click(); }
  });

  callbacks.registerDateFilterHandler?.(() => {
    stopPlay();
    const nextCommits = hasDateFilter(store.state.dateFilter)
      ? filterCommitsByDateRange(allCommits, store.state.dateFilter)
      : allCommits;
    if (nextCommits.length === 0) {
      renderEmptyRange();
      return;
    }
    commits = nextCommits;
    slider.max = String(commits.length - 1);
    idx = commits.length - 1;
    loadSnapshot();
  });

  loadSnapshot();
}
