import { api } from '../api.js';
import { renderActivityChart, renderHeatmap, renderHorizontalBars } from '../components/charts.js';
import { buildDateQueryParams, buildDateQueryString, formatDateRangeLabel, hasDateFilter } from '../components/date-filter.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import {
  escapeHtml,
  formatAge,
  formatDate,
  formatNumber,
  hashColor,
  initials,
  relativeTime,
  shortSha
} from '../utils.js';

export async function renderOverviewView(container, callbacks) {
  const repo = store.state.activeRepo;
  if (!repo) {
    container.innerHTML = `
      <div class="welcome-hero">
        <div class="welcome-hero-card">
          <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
            ${icon('logo', 32)}
            <span class="badge badge-accent">Read-Only Local Explorer</span>
          </div>
          <h1 style="margin:0 0 10px;font-size:30px;letter-spacing:-0.03em;line-height:1.15">Explore the complete evolution of any Git repository</h1>
          <p style="margin:0 0 22px;max-width:600px;color:var(--text-secondary);font-size:14.5px;line-height:1.6">
            Inspect commit graphs, compare releases, trace file history, browse past snapshots, and export clean reports without touching your working tree.
          </p>
          <div style="display:flex;flex-wrap:wrap;gap:10px">
            <button class="btn btn-primary" id="hero-open-repo">${icon('repo', 15)} Open Local Repository</button>
            <button class="btn" id="hero-open-demo">${icon('sparkles', 15)} Explore Demo Repository</button>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:28px;padding-top:22px;border-top:1px solid var(--border-subtle)">
            <div><strong style="display:block;font-size:12.5px">Zero Mutation</strong><span class="card-subtitle">Never runs commit, push, checkout, rebase, or gc.</span></div>
            <div><strong style="display:block;font-size:12.5px">100k+ Commit Ready</strong><span class="card-subtitle">Streaming index, virtualized canvas &amp; Web Worker layout.</span></div>
            <div><strong style="display:block;font-size:12.5px">Offline First</strong><span class="card-subtitle">Persistent local cache outside your repository.</span></div>
          </div>
        </div>
      </div>
    `;
    container.querySelector('#hero-open-repo')?.addEventListener('click', () => callbacks.onOpenRepoModal?.());
    container.querySelector('#hero-open-demo')?.addEventListener('click', () => callbacks.onOpenDemo?.());
    return;
  }

  let loadSeq = 0;

  const load = async () => {
    const reqId = ++loadSeq;
    const df = store.state.dateFilter || { since: null, until: null };
    const filtered = hasDateFilter(df);
    container.innerHTML = `<div class="view-padded"><div class="kpi-grid">${'<div class="skeleton" style="height:86px"></div>'.repeat(6)}</div><div class="skeleton" style="height:220px"></div></div>`;

    let res;
    try {
      const qs = buildDateQueryString(df, store.state.privacyMode ? { privacy: 1 } : {});
      res = await api.get(`/api/repos/${repo.id}/overview${qs}`);
    } catch (err) {
      if (reqId !== loadSeq) return;
      container.innerHTML = `<div class="view-padded"><div class="callout warn">${icon('warn', 16)}<span>${escapeHtml(err.message)}</span></div></div>`;
      return;
    }
    if (reqId !== loadSeq || store.state.activeView !== 'overview' || store.state.activeRepo?.id !== repo.id) return;

    const { overview: ov, detectedProvider } = res;
    store.set({ overviewData: ov });
    if (!filtered && ov.latestCommitDate) {
      callbacks.onSetDateFilterAnchor?.(ov.latestCommitDate, repo.id);
    }

    const badges = [];
    if (filtered) badges.push(`<span class="badge badge-accent">${icon('filter', 10)} ${escapeHtml(formatDateRangeLabel(df))}</span>`);
    if (ov.detachedHead) badges.push(`<span class="badge badge-amber">Detached HEAD</span>`);
    if (ov.isShallow) badges.push(`<span class="badge badge-purple">Shallow Clone</span>`);
    if (ov.isBare) badges.push(`<span class="badge badge-neutral">Bare Repo</span>`);
    if (ov.isWorktree) badges.push(`<span class="badge badge-cyan">Git Worktree</span>`);
    if (ov.objectFormat && ov.objectFormat !== 'sha1') badges.push(`<span class="badge badge-pink">${escapeHtml(ov.objectFormat.toUpperCase())}</span>`);
    if (repo.isDemo) badges.push(`<span class="badge badge-amber">Demo Repository</span>`);

    const mrValue = ov.providerConnected ? formatNumber(ov.mergeRequestsCount) : 'Unavailable';
    const mrMeta = ov.providerConnected
      ? `From ${escapeHtml(ov.providerType || 'provider')} API`
      : (detectedProvider?.type
        ? `Connect ${detectedProvider.type} to enrich`
        : (detectedProvider?.host ? `Configure ${detectedProvider.host} to enrich` : 'No provider connected'));

    const exportExtra = Object.fromEntries(buildDateQueryParams(df, store.state.privacyMode ? { privacy: 1 } : {}).entries());
    const historySpanText = ov.firstCommitDate && ov.latestCommitDate
      ? `${formatDate(ov.firstCommitDate)} → ${formatDate(ov.latestCommitDate)} (${formatAge(ov.ageDays)})`
      : 'No commits in selected range';

    container.innerHTML = `
      <div class="view-padded">
        <div class="view-header">
          <div>
            <h1 class="view-title" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <span>${escapeHtml(repo.name)}</span>
              ${badges.join('')}
            </h1>
            <p class="view-subtitle">
              Default branch: <code class="mono" style="color:var(--green)">${escapeHtml(ov.defaultBranch || 'Unknown')}</code>
              ${ov.defaultBranchSource ? `<span style="color:var(--text-muted)">(${escapeHtml(ov.defaultBranchSource)})</span>` : ''}
              · History span: ${historySpanText}
              ${ov.fromCache ? '· <span style="color:var(--cyan)">Cached</span>' : (ov.indexDurationMs ? `· Indexed in ${ov.indexDurationMs}ms` : '')}
            </p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-sm" id="ov-open-graph">${icon('graph', 13)} Open Commit Graph</button>
            <a class="btn btn-sm" href="${api.exportUrl(repo.id, 'metrics.csv', exportExtra)}" download>${icon('download', 13)} CSV Metrics</a>
            <a class="btn btn-sm" href="${api.exportUrl(repo.id, 'commits.json', exportExtra)}" download>${icon('download', 13)} JSON Commits</a>
          </div>
        </div>

        ${ov.truncated ? `<div class="callout warn" style="margin-bottom:14px">${icon('warn', 15)}<span>Index capped at ${formatNumber(ov.totalIndexedCommits ?? ov.totalCommits)} of ${formatNumber(ov.totalRepoCommits)} commits for responsiveness.</span></div>` : ''}
        ${ov.isShallow ? `<div class="callout info" style="margin-bottom:14px">${icon('info', 15)}<span>This is a shallow clone. Metrics reflect only the locally available commit history.</span></div>` : ''}
        ${filtered && ov.totalCommits === 0 ? `
          <div class="card" style="margin-bottom:14px">
            <div class="empty-state" style="padding:30px 16px">
              <div class="empty-state-icon">${icon('clock', 22)}</div>
              <strong style="color:var(--text)">No commits found in ${escapeHtml(formatDateRangeLabel(df))}</strong>
              <span class="card-subtitle">Try choosing an earlier date/time or clearing the filter.</span>
              <button class="btn btn-sm btn-primary" id="ov-clear-df">Clear Date/Time Filter</button>
            </div>
          </div>
        ` : ''}

        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-accent-bar" style="background:var(--accent)"></div>
            <div class="kpi-label"><span>${filtered ? 'Matching Commits' : 'Indexed Commits'}</span>${icon('graph', 14)}</div>
            <div class="kpi-value">${formatNumber(ov.totalCommits)}${filtered ? ` <span style="font-size:13px;font-weight:500;color:var(--text-muted)">/ ${formatNumber(ov.totalIndexedCommits)}</span>` : ''}</div>
            <div class="kpi-meta">${ov.rootCommits} root histor${ov.rootCommits === 1 ? 'y' : 'ies'}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-accent-bar" style="background:var(--cyan)"></div>
            <div class="kpi-label"><span>Branches</span>${icon('branch', 14)}</div>
            <div class="kpi-value">${formatNumber(ov.localBranches)} <span style="font-size:14px;font-weight:500;color:var(--text-muted)">/ ${formatNumber(ov.remoteBranches)}</span></div>
            <div class="kpi-meta">Local / remote-tracking</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-accent-bar" style="background:var(--purple)"></div>
            <div class="kpi-label"><span>Git Merge Commits</span>${icon('layers', 14)}</div>
            <div class="kpi-value">${formatNumber(ov.mergeCommits)}</div>
            <div class="kpi-meta">${ov.octopusMerges} octopus (3+ parents)</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-accent-bar" style="background:var(--pink)"></div>
            <div class="kpi-label"><span>Merge Requests</span>${icon('mr', 14)}</div>
            <div class="kpi-value" style="font-size:${ov.providerConnected ? '24px' : '18px'}">${mrValue}</div>
            <div class="kpi-meta">${mrMeta}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-accent-bar" style="background:var(--amber)"></div>
            <div class="kpi-label"><span>Tags &amp; Releases</span>${icon('tag', 14)}</div>
            <div class="kpi-value">${formatNumber(ov.totalTags)}${filtered && ov.totalRepoTags !== undefined ? ` <span style="font-size:13px;font-weight:500;color:var(--text-muted)">/ ${formatNumber(ov.totalRepoTags)}</span>` : ''}</div>
            <div class="kpi-meta">${ov.annotatedTags} annotated · ${ov.lightweightTags} light${ov.providerConnected ? ` · ${ov.providerReleasesCount} releases` : ''}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-accent-bar" style="background:var(--green)"></div>
            <div class="kpi-label"><span>Contributors</span>${icon('users', 14)}</div>
            <div class="kpi-value">${formatNumber(ov.totalContributors)}</div>
            <div class="kpi-meta">${ov.hasMailmap ? '.mailmap normalized' : (filtered ? 'Active in range' : 'Active in history')}</div>
          </div>
        </div>

        <div class="grid-3">
          <div class="card grid-span-2">
            <div class="card-header">
              <h2 class="card-title">${icon('timeline', 15)} Commit Activity Over Time</h2>
              <span class="card-subtitle">${ov.latestCommitDate ? `Monthly indexed commits · latest ${relativeTime(ov.latestCommitDate)}` : 'No commits in range'}</span>
            </div>
            ${renderActivityChart(ov.timeline)}
          </div>
          <div class="card">
            <div class="card-header">
              <h2 class="card-title">${icon('branch', 15)} Branch Categories</h2>
              <span class="card-subtitle">Visual grouping</span>
            </div>
            ${renderHorizontalBars(ov.branchCategories.map(c => ({ label: c.label, value: c.count, color: c.color })), { maxItems: 7 })}
          </div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-header">
            <h2 class="card-title">${icon('sparkles', 15)} Activity Heatmap</h2>
            <span class="card-subtitle">${ov.latestCommitDate ? `52 weeks ending ${formatDate(ov.latestCommitDate)}` : 'No activity in range'}</span>
          </div>
          ${ov.heatmap.length > 0 ? renderHeatmap(ov.heatmap) : `<div class="card-subtitle" style="padding:12px 0">No commits in selected date/time range.</div>`}
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header">
              <h2 class="card-title">${icon('users', 15)} Active Contributors</h2>
              <button class="btn-link" id="ov-all-contrib">View insights →</button>
            </div>
            <div class="list-stack">
              ${ov.topContributors.length === 0 ? `<div class="card-subtitle" style="padding:12px 0">No contributor activity in selected range.</div>` : ov.topContributors.slice(0, 7).map(c => `
                <div class="list-row" style="padding:6px 8px">
                  <span class="avatar-circle" style="background:${hashColor(c.name)}">${escapeHtml(initials(c.name))}</span>
                  <div style="flex:1;min-width:0">
                    <div style="font-weight:500">${escapeHtml(c.name)}</div>
                    <div class="card-subtitle">${c.email ? escapeHtml(c.email) : (store.state.privacyMode ? 'Email hidden' : '')}</div>
                  </div>
                  <span class="badge badge-neutral mono">${formatNumber(c.commits)}</span>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h2 class="card-title">${icon('tag', 15)} Release &amp; Tag Milestones</h2>
              <button class="btn-link" id="ov-all-tags">Compare versions →</button>
            </div>
            <div class="list-stack">
              ${ov.recentTags.length === 0 ? `<div class="card-subtitle" style="padding:12px 0">${filtered ? 'No tags found in selected date/time range.' : 'No tags found in this repository.'}</div>` : ov.recentTags.slice(0, 7).map(t => `
                <div class="list-row" data-tag-sha="${escapeHtml(t.targetSha)}" style="padding:6px 8px">
                  <span class="badge ${t.isAnnotatedTag ? 'badge-amber' : 'badge-neutral'} mono">◆ ${escapeHtml(t.name)}</span>
                  <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--text-secondary)">${escapeHtml(t.subject || (t.isAnnotatedTag ? 'Annotated tag' : 'Lightweight tag'))}</span>
                  <span class="card-subtitle mono">${formatDate(t.creatorDate)}</span>
                </div>
              `).join('')}
            </div>
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header">
              <h2 class="card-title">${icon('layers', 15)} Recent Significant Changes</h2>
              <span class="card-subtitle">Merges &amp; tagged commits</span>
            </div>
            <div class="list-stack">
              ${ov.recentSignificant.length === 0 ? `<div class="card-subtitle" style="padding:12px 0">No merges or tagged commits in selected range.</div>` : ov.recentSignificant.map(c => `
                <div class="list-row" data-commit-sha="${escapeHtml(c.sha)}" style="padding:6px 8px">
                  <span class="sha-chip">${shortSha(c.sha, 7)}</span>
                  <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(c.subject)}</span>
                  <span class="badge ${c.parentsCount >= 3 ? 'badge-pink' : c.parentsCount === 2 ? 'badge-purple' : 'badge-amber'}">${c.parentsCount >= 3 ? 'Octopus' : c.parentsCount === 2 ? 'Merge' : 'Tag'}</span>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h2 class="card-title">${icon('file', 15)} Frequently Modified Files</h2>
              <span class="card-subtitle" id="ov-hotspots-subtitle">${filtered ? 'Selected date/time range' : 'Recent 300 commits'}</span>
            </div>
            <div id="ov-hotspots-slot"><div class="skeleton" style="height:160px"></div></div>
          </div>
        </div>

        ${(store.state.bookmarks[repo.id] || []).length > 0 ? `
          <div class="card">
            <div class="card-header"><h2 class="card-title">${icon('bookmark', 15)} Bookmarked Commits</h2></div>
            <div class="list-stack">
              ${store.state.bookmarks[repo.id].map(b => `
                <div class="list-row" data-commit-sha="${escapeHtml(b.id)}">
                  <span class="sha-chip">${escapeHtml(b.label)}</span>
                  <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(b.sub)}</span>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;

    container.querySelector('#ov-open-graph')?.addEventListener('click', () => callbacks.onNavigate?.('graph'));
    container.querySelector('#ov-all-contrib')?.addEventListener('click', () => callbacks.onNavigate?.('contributors'));
    container.querySelector('#ov-all-tags')?.addEventListener('click', () => callbacks.onNavigate?.('releases'));
    container.querySelector('#ov-clear-df')?.addEventListener('click', () => callbacks.onClearDateFilter?.());
    container.querySelectorAll('[data-commit-sha]').forEach(r => r.addEventListener('click', () => callbacks.onInspectCommit?.(r.dataset.commitSha)));
    container.querySelectorAll('[data-tag-sha]').forEach(r => r.addEventListener('click', () => callbacks.onInspectCommit?.(r.dataset.tagSha)));

    // Lazy load hotspots so overview KPIs paint instantly
    const hsQs = buildDateQueryString(df, { limit: 300 });
    api.get(`/api/repos/${repo.id}/hotspots${hsQs}`).then(hs => {
      if (reqId !== loadSeq) return;
      const slot = container.querySelector('#ov-hotspots-slot');
      const sub = container.querySelector('#ov-hotspots-subtitle');
      if (sub && hs.filtered) {
        sub.textContent = `${formatNumber(hs.sampledCommits)} sampled of ${formatNumber(hs.matchedCommits ?? 0)} matching commits`;
      }
      if (!slot) return;
      if (!hs.files?.length) {
        slot.innerHTML = `<span class="card-subtitle">No file changes in selected date/time range.</span>`;
        return;
      }
      slot.innerHTML = renderHorizontalBars(
        (hs.files || []).map(f => ({ label: f.path, value: f.touches })),
        { color: 'var(--cyan)', maxItems: 8, onClickAttr: 'open-file' }
      );
      slot.querySelectorAll('[data-open-file]').forEach(el => {
        el.addEventListener('click', () => callbacks.onOpenFile?.(el.dataset.openFile));
      });
    }).catch(() => {
      if (reqId !== loadSeq) return;
      const slot = container.querySelector('#ov-hotspots-slot');
      if (slot) slot.innerHTML = `<span class="card-subtitle">Could not compute file hotspots.</span>`;
    });
  };

  callbacks.registerDateFilterHandler?.(load);
  await load();
}
