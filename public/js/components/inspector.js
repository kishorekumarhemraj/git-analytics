import { api } from '../api.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import {
  copyToClipboard,
  escapeHtml,
  formatDate,
  hashColor,
  initials,
  isSafeExternalUrl,
  relativeTime,
  shortSha,
  toast
} from '../utils.js';
import { mountDiffViewer } from './diff-viewer.js';

/**
 * Right-side contextual inspection panel supporting Commit, Merge Request,
 * Branch, Release, Tag, Contributor, and File contexts without leaving the graph.
 */
export function initInspector(callbacks) {
  const panel = document.getElementById('inspector-panel');
  const inner = document.getElementById('inspector-inner');
  const resizer = document.getElementById('inspector-resizer');

  // Resizable drag handler
  let dragging = false;
  resizer.addEventListener('mousedown', (e) => {
    dragging = true;
    resizer.classList.add('dragging');
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const width = Math.max(300, Math.min(680, window.innerWidth - e.clientX));
    panel.style.width = `${width}px`;
    store.state.inspectorWidth = width;
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('dragging');
    store._persist();
  });

  const renderHeader = (typeLabel, iconName, actionsHtml = '') => `
    <div class="inspector-header">
      <div class="inspector-title">${icon(iconName, 14)} ${escapeHtml(typeLabel)}</div>
      <div style="display:flex;align-items:center;gap:4px">
        ${actionsHtml}
        <button class="icon-btn" id="insp-collapse-btn" title="Collapse panel" style="width:26px;height:26px">${icon('chevronRight', 14)}</button>
        <button class="icon-btn" id="insp-close-btn" title="Close inspector (Esc)" style="width:26px;height:26px">${icon('close', 14)}</button>
      </div>
    </div>
  `;

  const bindChrome = () => {
    inner.querySelector('#insp-close-btn')?.addEventListener('click', () => {
      store.set({ inspectorOpen: false, inspectorTarget: null });
      callbacks.onClearLineage?.();
    });
    inner.querySelector('#insp-collapse-btn')?.addEventListener('click', () => {
      const next = !store.state.inspectorCollapsed;
      store.set({ inspectorCollapsed: next });
    });
  };

  const renderCommitInspector = async (target) => {
    const repoId = store.state.activeRepoId;
    const sha = target.data.sha;
    const bookmarked = store.isBookmarked(repoId, 'commit', sha);

    inner.innerHTML = `
      ${renderHeader('Commit', 'graph', `
        <button class="icon-btn ${bookmarked ? 'active' : ''}" id="insp-bm-btn" title="${bookmarked ? 'Remove bookmark' : 'Bookmark commit'}" style="width:26px;height:26px">${icon('bookmark', 14)}</button>
      `)}
      <div class="inspector-body">
        <div class="skeleton" style="height:22px;width:82%"></div>
        <div class="skeleton" style="height:14px;width:55%"></div>
        <div class="skeleton" style="height:110px;width:100%"></div>
      </div>
    `;
    bindChrome();

    let detail;
    try {
      const priv = store.state.privacyMode ? '&privacy=1' : '';
      detail = await api.get(`/api/repos/${repoId}/commits/${sha}?diff=0${priv}`);
    } catch (err) {
      inner.querySelector('.inspector-body').innerHTML = `<div class="callout warn">${escapeHtml(err.message)}</div>`;
      return;
    }

    // Stale selection guard
    if (store.state.inspectorTarget?.data?.sha !== sha) return;

    store.recordRecentCommit(repoId, detail);

    const refsHtml = (detail.refs || []).map(r => {
      const cls = r.kind === 'tag' ? 'badge-amber' : r.isDefault ? 'badge-green' : r.kind === 'remote' ? 'badge-cyan' : 'badge-accent';
      return `<span class="badge ${cls}">${r.kind === 'tag' ? '◆' : '●'} ${escapeHtml(r.name)}</span>`;
    }).join(' ');

    const parentsHtml = detail.parents.length === 0
      ? `<span class="badge badge-neutral">Root commit (no parents)</span>`
      : detail.parents.map(p => `<button class="sha-chip" data-jump-sha="${escapeHtml(p)}" title="Inspect parent commit">${shortSha(p, 8)}</button>`).join(' ');

    const mrsHtml = (detail.mergeRequests || []).map(mr => `
      <div class="callout info" style="padding:8px 10px">
        <div>
          <strong>${mr.provider === 'gitlab' ? '!' : '#'}${mr.number} ${escapeHtml(mr.title)}</strong>
          <div class="card-subtitle">${escapeHtml(mr.state)} · ${escapeHtml(mr.sourceBranch || '')} → ${escapeHtml(mr.targetBranch || '')}</div>
        </div>
      </div>
    `).join('');

    const filesHtml = (detail.files || []).map(f => {
      const badge = f.status === 'added' ? 'A' : f.status === 'deleted' ? 'D' : f.status === 'renamed' ? 'R' : 'M';
      const badgeColor = f.status === 'added' ? 'var(--green)' : f.status === 'deleted' ? 'var(--red)' : f.status === 'renamed' ? 'var(--amber)' : 'var(--cyan)';
      return `
        <div class="list-row" data-diff-file="${escapeHtml(f.path)}" style="padding:6px 8px;gap:8px">
          <span class="mono" style="font-size:10.5px;font-weight:700;color:${badgeColor};width:14px">${badge}</span>
          <span class="mono" style="font-size:11.5px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(f.path)}">${escapeHtml(f.oldPath ? `${f.oldPath} → ${f.path}` : f.path)}</span>
          <span class="mono" style="font-size:10.5px;color:var(--green)">+${f.additions}</span>
          <span class="mono" style="font-size:10.5px;color:var(--red)">-${f.deletions}</span>
        </div>
      `;
    }).join('');

    const body = inner.querySelector('.inspector-body');
    body.innerHTML = `
      <div>
        <div style="font-size:14.5px;font-weight:600;line-height:1.4;color:var(--text);margin-bottom:6px">${escapeHtml(detail.subject)}</div>
        ${detail.body ? `<pre style="margin:6px 0 0;font-family:var(--font-sans);font-size:12px;color:var(--text-secondary);white-space:pre-wrap;background:var(--bg-elevated);padding:9px;border-radius:6px;border:1px solid var(--border-subtle)">${escapeHtml(detail.body)}</pre>` : ''}
        ${refsHtml ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:8px">${refsHtml}</div>` : ''}
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:6px">
        <button class="btn btn-sm" id="insp-ancestors-btn">${icon('arrowRight', 12)} Ancestors</button>
        <button class="btn btn-sm" id="insp-descendants-btn">${icon('arrowLeft', 12)} Descendants</button>
        <button class="btn btn-sm" id="insp-focus-btn">${icon('target', 12)} Focus</button>
        <button class="btn btn-sm" id="insp-tm-btn">${icon('clock', 12)} Time Machine</button>
        <button class="btn btn-sm" id="insp-from-date-btn" title="Filter commits starting from this commit's date/time">${icon('filter', 12)} From this date</button>
      </div>

      <div>
        <div class="inspector-section-title">Metadata</div>
        <div class="inspector-kv">
          <span class="inspector-k">SHA</span>
          <span class="inspector-v" style="display:flex;align-items:center;gap:6px">
            <code class="mono" style="font-size:11px;color:var(--cyan)">${escapeHtml(shortSha(detail.sha, 14))}</code>
            <button class="icon-btn" id="insp-copy-sha" title="Copy full SHA" style="width:22px;height:22px">${icon('copy', 12)}</button>
          </span>
          <span class="inspector-k">Author</span>
          <span class="inspector-v" style="display:flex;align-items:center;gap:6px">
            <span class="avatar-circle" style="width:20px;height:20px;font-size:9px;background:${hashColor(detail.authorName)}">${escapeHtml(initials(detail.authorName))}</span>
            <span>${escapeHtml(detail.authorName)}${detail.authorEmail ? ` <span style="color:var(--text-muted)">&lt;${escapeHtml(detail.authorEmail)}&gt;</span>` : ''}</span>
          </span>
          <span class="inspector-k">Authored</span>
          <span class="inspector-v">${escapeHtml(formatDate(detail.authorDate, true))} <span style="color:var(--text-muted)">(${relativeTime(detail.authorDate)})</span></span>
          ${detail.committerName !== detail.authorName || detail.commitDate !== detail.authorDate ? `
            <span class="inspector-k">Committer</span>
            <span class="inspector-v">${escapeHtml(detail.committerName)} · ${escapeHtml(formatDate(detail.commitDate, true))}</span>
          ` : ''}
          <span class="inspector-k">Parents (${detail.parents.length})</span>
          <span class="inspector-v" style="display:flex;flex-wrap:wrap;gap:4px">${parentsHtml}</span>
        </div>
      </div>

      ${mrsHtml ? `<div><div class="inspector-section-title">Associated Merge Requests</div>${mrsHtml}</div>` : ''}

      <div>
        <div class="inspector-section-title" style="display:flex;justify-content:space-between;align-items:center">
          <span>Changed Files (${detail.stats.filesChanged})</span>
          <span class="mono" style="font-size:11px"><span style="color:var(--green)">+${detail.stats.additions}</span> / <span style="color:var(--red)">-${detail.stats.deletions}</span></span>
        </div>
        <div class="list-stack" style="border:1px solid var(--border);border-radius:8px;padding:4px;background:var(--bg)">${filesHtml || '<div style="padding:10px;color:var(--text-muted);font-size:12px">No file changes detected.</div>'}</div>
        <button class="btn btn-sm" id="insp-load-all-diff" style="margin-top:8px;width:100%">Load Full Commit Diff</button>
        <div id="insp-diff-slot" style="margin-top:10px"></div>
      </div>
    `;

    inner.querySelector('#insp-bm-btn')?.addEventListener('click', () => {
      const added = store.toggleBookmark(repoId, { type: 'commit', id: detail.sha, label: shortSha(detail.sha, 7), sub: detail.subject });
      toast(added ? 'Commit bookmarked' : 'Bookmark removed', 'success');
      renderCommitInspector(target);
    });
    inner.querySelector('#insp-copy-sha')?.addEventListener('click', async () => {
      await copyToClipboard(detail.sha);
      toast('Full SHA copied', 'success');
    });
    inner.querySelector('#insp-ancestors-btn')?.addEventListener('click', () => callbacks.onShowLineage?.(detail.sha, 'ancestors'));
    inner.querySelector('#insp-descendants-btn')?.addEventListener('click', () => callbacks.onShowLineage?.(detail.sha, 'descendants'));
    inner.querySelector('#insp-focus-btn')?.addEventListener('click', () => callbacks.onFocusSha?.(detail.sha));
    inner.querySelector('#insp-tm-btn')?.addEventListener('click', () => callbacks.onOpenTimeMachine?.(detail.sha));
    inner.querySelector('#insp-from-date-btn')?.addEventListener('click', () => {
      const iso = detail.commitDate || detail.authorDate;
      if (!iso) return;
      const ms = Date.parse(iso);
      const normalized = Number.isNaN(ms) ? iso : new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
      store.set({ dateFilter: { since: normalized, until: null } });
      toast(`Filtering commits from ${formatDate(normalized, true)}`, 'info');
    });

    inner.querySelectorAll('[data-jump-sha]').forEach(btn => {
      btn.addEventListener('click', () => callbacks.onSelectCommit?.(btn.dataset.jumpSha));
    });

    const loadDiff = async (filePath = null) => {
      const slot = inner.querySelector('#insp-diff-slot');
      if (!slot) return;
      slot.innerHTML = `<div class="skeleton" style="height:100px"></div>`;
      try {
        const qp = filePath ? `&file=${encodeURIComponent(filePath)}` : '';
        const res = await api.get(`/api/repos/${repoId}/commits/${detail.sha}?diff=1${qp}`);
        mountDiffViewer(slot, res.diff || [], { initialMode: 'unified', title: filePath || 'Full Diff' });
      } catch (err) {
        slot.innerHTML = `<div class="callout warn">${escapeHtml(err.message)}</div>`;
      }
    };

    inner.querySelector('#insp-load-all-diff')?.addEventListener('click', () => loadDiff(null));
    inner.querySelectorAll('[data-diff-file]').forEach(row => {
      row.addEventListener('click', () => loadDiff(row.dataset.diffFile));
    });
  };

  const renderGeneric = (title, iconName, html, bindFn) => {
    inner.innerHTML = `${renderHeader(title, iconName)}<div class="inspector-body">${html}</div>`;
    bindChrome();
    bindFn?.(inner);
  };

  const update = () => {
    const { inspectorOpen, inspectorCollapsed, inspectorTarget, inspectorWidth } = store.state;
    if (!inspectorOpen || !inspectorTarget) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');
    panel.classList.toggle('collapsed', inspectorCollapsed);
    if (inspectorCollapsed) {
      inner.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;padding:8px 0;gap:8px">
        <button class="icon-btn" id="insp-expand-btn" title="Expand inspector">${icon('chevronLeft', 14)}</button>
      </div>`;
      inner.querySelector('#insp-expand-btn')?.addEventListener('click', () => store.set({ inspectorCollapsed: false }));
      return;
    }
    panel.style.width = `${inspectorWidth}px`;

    const d = inspectorTarget.data || {};
    switch (inspectorTarget.type) {
      case 'commit':
        renderCommitInspector(inspectorTarget);
        break;
      case 'branch':
        renderGeneric('Branch', 'branch', `
          <div><div style="font-size:15px;font-weight:700" class="mono">${escapeHtml(d.name)}</div>
          <div style="margin-top:6px;display:flex;gap:5px;flex-wrap:wrap">
            <span class="badge badge-accent">${escapeHtml(d.category?.label || 'Other')}</span>
            <span class="badge badge-neutral">${escapeHtml(d.kind || 'local')}</span>
            ${d.isDefault ? '<span class="badge badge-green">Default</span>' : ''}
          </div></div>
          <div class="inspector-kv">
            <span class="inspector-k">Tip SHA</span><span class="inspector-v"><button class="sha-chip" data-jump-sha="${escapeHtml(d.tipSha)}">${shortSha(d.tipSha, 10)}</button></span>
            ${d.upstream ? `<span class="inspector-k">Upstream</span><span class="inspector-v mono">${escapeHtml(d.upstream)}</span>` : ''}
            <span class="inspector-k">Ahead / Behind</span><span class="inspector-v mono">+${d.ahead ?? '-'} / -${d.behind ?? '-'}</span>
            ${d.mergeBase ? `<span class="inspector-k">Merge Base</span><span class="inspector-v"><button class="sha-chip" data-jump-sha="${escapeHtml(d.mergeBase)}">${shortSha(d.mergeBase, 8)}</button></span>` : ''}
          </div>
          <div class="callout info">${icon('info', 14)}<span>Tip SHA and last commit date are verified Git facts. Git does not store original branch creation dates.</span></div>
        `, (el) => el.querySelectorAll('[data-jump-sha]').forEach(b => b.addEventListener('click', () => callbacks.onSelectCommit?.(b.dataset.jumpSha))));
        break;
      case 'tag':
      case 'release':
        renderGeneric(inspectorTarget.type === 'release' ? 'Release' : 'Tag', 'tag', `
          <div><div style="font-size:16px;font-weight:700" class="mono">${escapeHtml(d.name || d.tagName)}</div>
          <div style="margin-top:6px;display:flex;gap:5px;flex-wrap:wrap">
            <span class="badge badge-amber">${d.isAnnotatedTag ? 'Annotated Git Tag' : (d.provider ? `${d.provider} Release` : 'Lightweight Tag')}</span>
            ${d.semver?.isPrerelease || d.prerelease ? '<span class="badge badge-purple">Pre-release</span>' : ''}
          </div></div>
          <div class="inspector-kv">
            ${d.targetSha ? `<span class="inspector-k">Target</span><span class="inspector-v"><button class="sha-chip" data-jump-sha="${escapeHtml(d.targetSha)}">${shortSha(d.targetSha, 10)}</button></span>` : ''}
            ${d.taggerName ? `<span class="inspector-k">Tagger</span><span class="inspector-v">${escapeHtml(d.taggerName)}</span>` : ''}
            <span class="inspector-k">Date</span><span class="inspector-v">${escapeHtml(formatDate(d.taggerDate || d.publishedAt || d.creatorDate, true))}</span>
          </div>
          ${(d.subject || d.body) ? `<div style="font-size:12.5px;white-space:pre-wrap;background:var(--bg-elevated);padding:10px;border-radius:6px">${escapeHtml((d.subject ? d.subject + '\n\n' : '') + (d.body || ''))}</div>` : ''}
          <div class="callout">${icon('info', 14)}<span>A Git tag marks a commit reference and does not necessarily indicate a production deployment.</span></div>
        `, (el) => el.querySelectorAll('[data-jump-sha]').forEach(b => b.addEventListener('click', () => callbacks.onSelectCommit?.(b.dataset.jumpSha))));
        break;
      case 'mr':
        renderGeneric('Merge Request', 'mr', `
          <div><div style="font-size:15px;font-weight:700">${d.provider === 'gitlab' ? '!' : '#'}${d.number} ${escapeHtml(d.title)}</div>
          <div style="margin-top:6px;display:flex;gap:5px;flex-wrap:wrap">
            <span class="badge ${d.state === 'merged' ? 'badge-purple' : d.state === 'open' ? 'badge-green' : 'badge-red'}">${escapeHtml(d.state)}</span>
            ${d.mergeMethod ? `<span class="badge badge-neutral">${escapeHtml(d.mergeMethod)}</span>` : ''}
            ${d.pipelineStatus ? `<span class="badge ${d.pipelineStatus === 'success' ? 'badge-green' : d.pipelineStatus === 'failed' ? 'badge-red' : 'badge-amber'}">CI: ${escapeHtml(d.pipelineStatus)}</span>` : ''}
          </div></div>
          <div class="inspector-kv">
            <span class="inspector-k">Author</span><span class="inspector-v">${escapeHtml(d.author?.name || d.author?.username || '-')}</span>
            <span class="inspector-k">Branches</span><span class="inspector-v mono">${escapeHtml(d.sourceBranch || '?')} → ${escapeHtml(d.targetBranch || '?')}</span>
            <span class="inspector-k">Created</span><span class="inspector-v">${escapeHtml(formatDate(d.createdAt, true))}</span>
            ${d.mergedAt ? `<span class="inspector-k">Merged</span><span class="inspector-v">${escapeHtml(formatDate(d.mergedAt, true))}</span>` : ''}
            ${d.mergeCommitSha ? `<span class="inspector-k">Merge Commit</span><span class="inspector-v"><button class="sha-chip" data-jump-sha="${escapeHtml(d.mergeCommitSha)}">${shortSha(d.mergeCommitSha, 10)}</button></span>` : ''}
          </div>
          ${d.description ? `<pre style="margin:0;white-space:pre-wrap;font-family:var(--font-sans);font-size:12px;background:var(--bg-elevated);padding:10px;border-radius:6px">${escapeHtml(d.description.slice(0, 1200))}</pre>` : ''}
          ${isSafeExternalUrl(d.url) ? `<a class="btn btn-sm" href="${escapeHtml(d.url)}" target="_blank" rel="noopener noreferrer">${icon('external', 12)} Open on ${escapeHtml(d.provider)}</a>` : ''}
        `, (el) => el.querySelectorAll('[data-jump-sha]').forEach(b => b.addEventListener('click', () => callbacks.onSelectCommit?.(b.dataset.jumpSha))));
        break;
      case 'contributor':
        renderGeneric('Contributor', 'users', `
          <div style="display:flex;align-items:center;gap:12px">
            <span class="avatar-circle" style="width:40px;height:40px;font-size:14px;background:${hashColor(d.name)}">${escapeHtml(initials(d.name))}</span>
            <div>
              <div style="font-size:15px;font-weight:700">${escapeHtml(d.name)}</div>
              <div class="card-subtitle">${d.email ? escapeHtml(d.email) : 'Email hidden (privacy mode)'}</div>
            </div>
          </div>
          <div class="inspector-kv">
            <span class="inspector-k">Commits</span><span class="inspector-v mono">${d.commits}</span>
            <span class="inspector-k">Merges</span><span class="inspector-v mono">${d.merges ?? 0}</span>
            <span class="inspector-k">First Seen</span><span class="inspector-v">${escapeHtml(formatDate(d.firstDate))}</span>
            <span class="inspector-k">Most Recent</span><span class="inspector-v">${escapeHtml(formatDate(d.lastDate))}</span>
          </div>
          ${(d.topFiles || []).length ? `<div><div class="inspector-section-title">Frequently Modified Files</div><div class="list-stack">${d.topFiles.map(f => `<div class="list-row" data-open-file="${escapeHtml(f.path)}"><span class="mono" style="font-size:11.5px;flex:1;overflow:hidden;text-overflow:ellipsis">${escapeHtml(f.path)}</span><span class="badge badge-neutral">${f.touches}</span></div>`).join('')}</div></div>` : ''}
        `, (el) => el.querySelectorAll('[data-open-file]').forEach(r => r.addEventListener('click', () => callbacks.onOpenFile?.(r.dataset.openFile))));
        break;
      default:
        renderGeneric('Details', 'info', `<pre class="mono" style="font-size:11px;white-space:pre-wrap">${escapeHtml(JSON.stringify(d, null, 2))}</pre>`);
    }
  };

  store.on('inspectorOpen', update);
  store.on('inspectorCollapsed', update);
  store.on('inspectorTarget', update);
}
