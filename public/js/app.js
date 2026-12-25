import { api } from './api.js';
import { openCommandPalette } from './components/command-palette.js';
import {
  buildDateQueryString,
  formatDateRangeLabel,
  hasDateFilter,
  initDateFilterBar
} from './components/date-filter.js';
import { initInspector } from './components/inspector.js';
import { openRepoModal } from './components/repo-modal.js';
import { icon } from './icons.js';
import { buildRouteUrl, parseRoute, VIEW_TITLES } from './router.js';
import { store } from './state.js';
import { debounce, escapeHtml, formatNumber, shortSha, toast } from './utils.js';
import { renderBranchesView } from './views/branches.js';
import { renderComparisonView } from './views/comparison.js';
import { renderContributorsView } from './views/contributors.js';
import { renderFileEvolutionView } from './views/file-evolution.js';
import { destroyGraphView, renderGraphView } from './views/graph-view.js';
import { renderMergeRequestsView } from './views/merge-requests.js';
import { renderOverviewView } from './views/overview.js';
import { renderReleasesView } from './views/releases.js';
import { renderSettingsView } from './views/settings.js';
import { destroyTimeMachine, renderTimeMachineView } from './views/time-machine.js';

const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', icon: 'overview', section: 'Explore' },
  { id: 'timeline', label: 'Repository Timeline', icon: 'timeline' },
  { id: 'graph', label: 'Commit Graph', icon: 'graph' },
  { id: 'merge-requests', label: 'Merge Requests', icon: 'mr', section: 'Intelligence' },
  { id: 'releases', label: 'Releases & Tags', icon: 'tag' },
  { id: 'branches', label: 'Branches', icon: 'branch' },
  { id: 'contributors', label: 'Contributors', icon: 'users' },
  { id: 'files', label: 'File Evolution', icon: 'file', section: 'Inspect' },
  { id: 'time-machine', label: 'Time Machine', icon: 'clock' },
  { id: 'compare', label: 'Comparison', icon: 'compare' },
  { id: 'settings', label: 'Settings', icon: 'settings', footer: true }
];

let graphControls = null;
let dateFilterBar = null;
let activeDateFilterHandler = null;
let lastNavOpts = {};

function applyTheme(theme, { persistRemote = false } = {}) {
  document.documentElement.setAttribute('data-theme', theme);
  store.set({ theme });
  const btn = document.getElementById('theme-toggle-btn');
  if (btn) btn.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon', 16);
  graphControls?.refreshTheme?.();
  if (persistRemote) {
    api.patch('/api/preferences', { theme }).catch(() => {});
  }
}

function renderSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;
  sidebar.classList.toggle('collapsed', store.state.sidebarCollapsed);
  const toggleBtn = document.getElementById('sidebar-toggle');
  toggleBtn?.setAttribute('aria-expanded', String(!store.state.sidebarCollapsed));

  const mainItems = NAV_ITEMS.filter(i => !i.footer);
  const footerItems = NAV_ITEMS.filter(i => i.footer);

  const renderItem = (item) => `
    ${item.section ? `<div class="nav-section-label">${escapeHtml(item.section)}</div>` : ''}
    <button class="nav-item ${store.state.activeView === item.id ? 'active' : ''}" data-nav="${item.id}" title="${escapeHtml(item.label)}" aria-current="${store.state.activeView === item.id ? 'page' : 'false'}">
      <span class="nav-icon">${icon(item.icon, 16)}</span>
      <span class="nav-label">${escapeHtml(item.label)}</span>
    </button>
  `;

  sidebar.innerHTML = `${mainItems.map(renderItem).join('')}<div class="sidebar-footer">${footerItems.map(renderItem).join('')}</div>`;
  sidebar.querySelectorAll('[data-nav]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
  });
}

function updateTopbar() {
  const repo = store.state.activeRepo;
  const ov = store.state.overviewData;
  document.getElementById('repo-selector-name').textContent = repo ? repo.name : 'Select Repository';

  const branchPill = document.getElementById('current-branch-pill');
  if (repo && (ov || store.state.graphData)) {
    const data = ov || store.state.graphData;
    const isDetached = data.detachedHead;
    branchPill.classList.remove('hidden');
    branchPill.classList.toggle('detached', Boolean(isDetached));
    branchPill.innerHTML = isDetached
      ? `${icon('warn', 11)} HEAD (detached)`
      : `${icon('branch', 11)} ${escapeHtml(data.currentBranch || data.defaultBranch || 'HEAD')}`;
  } else {
    branchPill.classList.add('hidden');
  }

  const statusPill = document.getElementById('connection-status');
  if (store.state.indexing?.active) {
    statusPill.classList.add('indexing');
    statusPill.querySelector('.status-label').textContent = 'Indexing';
  } else if (ov?.providerConnected) {
    statusPill.classList.remove('indexing', 'offline');
    statusPill.querySelector('.status-label').textContent = ov.providerType === 'gitlab' ? 'GitLab' : 'GitHub';
  } else {
    statusPill.classList.remove('indexing', 'offline');
    statusPill.querySelector('.status-label').textContent = 'Local';
  }

  document.getElementById('nav-back-btn').disabled = store.state.navIndex <= 0;
  document.getElementById('nav-forward-btn').disabled = store.state.navIndex >= store.state.navHistory.length - 1;
}

function updateBreadcrumbs(viewId, extra = null) {
  const bar = document.getElementById('breadcrumb-bar');
  const repo = store.state.activeRepo;
  if (!repo || viewId === 'graph' || viewId === 'timeline') {
    bar.classList.add('hidden');
    return;
  }
  const nav = NAV_ITEMS.find(n => n.id === viewId);
  bar.classList.remove('hidden');
  bar.innerHTML = `
    <span>${escapeHtml(repo.name)}</span>
    <span>/</span>
    <span class="crumb-active">${escapeHtml(nav?.label || viewId)}</span>
    ${extra ? `<span>/</span><span class="mono">${escapeHtml(extra)}</span>` : ''}
  `;
}

const callbacks = {
  onNavigate: (viewId, opts) => navigate(viewId, opts),
  onOpenRepoModal: () => openRepoModal(selectRepo),
  onOpenDemo: async () => {
    try {
      toast('Preparing demonstration repository…', 'info');
      const res = await api.post('/api/repos/demo');
      const list = await api.get('/api/repos');
      store.set({ repos: list.repos });
      await selectRepo(res.repo);
    } catch (err) {
      toast(err.message, 'error');
    }
  },
  onInspectCommit: (sha) => {
    store.set({
      highlightSha: sha,
      inspectorOpen: true,
      inspectorCollapsed: false,
      inspectorTarget: { type: 'commit', data: { sha } }
    });
    graphControls?.focusSha?.(sha);
    const v = store.state.activeView;
    if (v === 'graph' || v === 'timeline' || v === 'time-machine') {
      syncUrl(v, { initialSha: sha }, 'replace');
    }
  },
  onOpenFile: (filePath) => navigate('files', { initialFile: filePath }),
  onOpenTimeMachine: (sha) => navigate('time-machine', { initialSha: sha }),
  onCompareRefs: (fromRef, toRef) => navigate('compare', { initialFrom: fromRef, initialTo: toRef }),
  onOpenMRGraph: () => navigate('graph', { initialGroupByMR: true }),
  onSelectCommit: (sha) => callbacks.onInspectCommit(sha),
  onFocusSha: (sha) => graphControls?.focusSha?.(sha),
  onShowLineage: (sha, dir) => {
    if (store.state.activeView !== 'graph' && store.state.activeView !== 'timeline') {
      store.set({ highlightSha: sha });
      navigate('graph').then(() => setTimeout(() => graphControls?.showLineage?.(sha, dir), 180));
    } else {
      graphControls?.showLineage?.(sha, dir);
    }
  },
  onClearLineage: () => graphControls?.clearLineage?.(),
  onSetTheme: (theme) => applyTheme(theme, { persistRemote: true }),
  onClearDateFilter: () => store.set({ dateFilter: { since: null, until: null } }),
  onSetDateFilterAnchor: (iso, repoId) => dateFilterBar?.setAnchor(iso, repoId),
  registerGraphControls: (ctrl) => { graphControls = ctrl; },
  registerDateFilterHandler: (fn) => { activeDateFilterHandler = fn; }
};

function syncUrl(viewId, opts = {}, mode = 'push') {
  const mergedOpts = {
    ...opts,
    since: opts.since !== undefined ? opts.since : (store.state.dateFilter?.since || undefined),
    until: opts.until !== undefined ? opts.until : (store.state.dateFilter?.until || undefined)
  };
  const targetUrl = buildRouteUrl(viewId, mergedOpts, store.state.activeRepoId);
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (currentUrl !== targetUrl) {
    if (mode === 'replace') {
      window.history.replaceState({ viewId, opts: mergedOpts, repoId: store.state.activeRepoId }, '', targetUrl);
    } else if (mode === 'push') {
      window.history.pushState({ viewId, opts: mergedOpts, repoId: store.state.activeRepoId }, '', targetUrl);
    }
  }
  const viewTitle = VIEW_TITLES[viewId] || viewId;
  const repoName = store.state.activeRepo?.name;
  document.title = repoName ? `${viewTitle}: ${repoName} | Git Analytics` : `${viewTitle} | Git Analytics`;
}

async function selectRepo(repo) {
  activeDateFilterHandler = null;
  store.state.dateFilter = { since: null, until: null };
  store.state.dateFilterSummary = null;
  store.set({
    activeRepoId: repo.id,
    activeRepo: repo,
    graphData: null,
    overviewData: null,
    inspectorOpen: false,
    inspectorTarget: null,
    highlightSha: null
  });
  updateTopbar();
  await navigate(store.state.activeView === 'settings' ? 'overview' : store.state.activeView);
  dateFilterBar?.refreshCount();
  toast(`Opened ${repo.name}`, 'success');
}

async function navigate(viewId, opts = {}, { recordHistory = true, urlMode = 'push' } = {}) {
  destroyGraphView();
  destroyTimeMachine();
  graphControls = null;
  activeDateFilterHandler = null;
  lastNavOpts = { ...opts };

  store.set({ activeView: viewId });
  renderSidebar();
  updateBreadcrumbs(viewId, opts.initialFile || (opts.initialSha ? shortSha(opts.initialSha, 8) : null));
  dateFilterBar?.syncVisibility();
  if (opts.initialSha) {
    store.set({ highlightSha: opts.initialSha });
  }
  if (urlMode !== 'none') {
    syncUrl(viewId, opts, urlMode);
  }
  if (recordHistory) {
    store.pushHistory({ view: viewId, sha: opts.initialSha || null, file: opts.initialFile || null });
  }
  updateTopbar();

  const container = document.getElementById('view-container');
  const fullBleed = viewId === 'graph' || viewId === 'timeline';
  container.classList.toggle('full-bleed', fullBleed);

  switch (viewId) {
    case 'overview':
      await renderOverviewView(container, callbacks);
      break;
    case 'graph':
      await renderGraphView(container, callbacks, {
        initialOrientation: 'vertical',
        initialGroupByMR: Boolean(opts.initialGroupByMR)
      });
      break;
    case 'timeline':
      await renderGraphView(container, callbacks, {
        initialOrientation: 'horizontal',
        initialGroupByMR: Boolean(opts.initialGroupByMR)
      });
      break;
    case 'merge-requests':
      await renderMergeRequestsView(container, callbacks);
      break;
    case 'releases':
      await renderReleasesView(container, callbacks);
      break;
    case 'branches':
      await renderBranchesView(container, callbacks);
      break;
    case 'contributors':
      await renderContributorsView(container, callbacks);
      break;
    case 'files':
      await renderFileEvolutionView(container, callbacks, opts);
      break;
    case 'time-machine':
      await renderTimeMachineView(container, callbacks, opts);
      break;
    case 'compare':
      await renderComparisonView(container, callbacks, opts);
      break;
    case 'settings':
      await renderSettingsView(container, callbacks, opts);
      break;
    default:
      await renderOverviewView(container, callbacks);
  }
  updateTopbar();
}

function initGlobalSearch() {
  const input = document.getElementById('global-search-input');
  const dropdown = document.getElementById('global-search-results');

  const hide = () => dropdown.classList.add('hidden');

  const runSearch = debounce(async () => {
    const q = input.value.trim();
    const repo = store.state.activeRepo;
    if (!q || !repo) { hide(); return; }
    dropdown.classList.remove('hidden');
    dropdown.innerHTML = `<div style="padding:12px;color:var(--text-muted)">Searching…</div>`;
    try {
      const df = store.state.dateFilter;
      const qs = buildDateQueryString(df, { q, limit: 30 });
      const res = await api.get(`/api/repos/${repo.id}/search${qs}`);
      const sections = [];

      if (hasDateFilter(df)) {
        sections.push(`<div class="search-group-title" style="color:var(--accent-hover)">Date/Time filter active: ${escapeHtml(formatDateRangeLabel(df))}</div>`);
      }

      if (res.refs?.length) {
        sections.push(`<div class="search-group-title">Branches &amp; Tags (${res.refs.length})</div>` +
          res.refs.slice(0, 8).map(r => `
            <div class="search-item" data-s-sha="${escapeHtml(r.targetSha)}">
              <span class="badge ${r.kind === 'tag' ? 'badge-amber' : 'badge-green'}">${escapeHtml(r.kind)}</span>
              <div class="search-item-main"><div class="search-item-title mono">${escapeHtml(r.name)}</div></div>
            </div>
          `).join(''));
      }
      if (res.mergeRequests?.length) {
        sections.push(`<div class="search-group-title">Merge Requests (${res.mergeRequests.length})</div>` +
          res.mergeRequests.slice(0, 6).map((mr, i) => `
            <div class="search-item" data-s-mr-idx="${i}">
              <span class="badge badge-purple">${mr.provider === 'gitlab' ? '!' : '#'}${mr.number}</span>
              <div class="search-item-main"><div class="search-item-title">${escapeHtml(mr.title)}</div></div>
            </div>
          `).join(''));
      }
      if (res.commits?.length) {
        sections.push(`<div class="search-group-title">Commits (${formatNumber(res.totalMatches)} matches · ${res.durationMs}ms)</div>` +
          res.commits.slice(0, 14).map(c => `
            <div class="search-item" data-s-sha="${escapeHtml(c.sha)}">
              <span class="sha-chip">${shortSha(c.sha, 7)}</span>
              <div class="search-item-main">
                <div class="search-item-title">${escapeHtml(c.subject)}</div>
                <div class="search-item-sub">${escapeHtml(c.authorName)} · ${(c.commitDate || '').slice(0, 10)}</div>
              </div>
            </div>
          `).join(''));
      }

      if (sections.length === 0) {
        dropdown.innerHTML = `<div style="padding:14px;color:var(--text-muted);text-align:center">No matches for "${escapeHtml(q)}"</div>`;
      } else {
        dropdown.innerHTML = sections.join('') +
          (store.state.activeView === 'graph' || store.state.activeView === 'timeline'
            ? `<button class="btn btn-sm" id="s-highlight-graph" style="width:100%;margin-top:6px">Highlight ${res.commits.length} match(es) on graph</button>`
            : '');
      }

      dropdown.querySelectorAll('[data-s-sha]').forEach(el => el.addEventListener('click', () => {
        hide();
        callbacks.onInspectCommit(el.dataset.sSha);
        if (store.state.activeView !== 'graph' && store.state.activeView !== 'timeline') {
          navigate('graph');
        }
      }));
      dropdown.querySelectorAll('[data-s-mr-idx]').forEach(el => el.addEventListener('click', () => {
        hide();
        const mr = res.mergeRequests?.[Number(el.dataset.sMrIdx)];
        if (mr) {
          store.set({ inspectorOpen: true, inspectorCollapsed: false, inspectorTarget: { type: 'mr', data: mr } });
        }
      }));
      dropdown.querySelector('#s-highlight-graph')?.addEventListener('click', () => {
        hide();
        graphControls?.highlightSearch?.(res.commits.map(c => c.sha));
      });
    } catch (err) {
      dropdown.innerHTML = `<div style="padding:12px;color:var(--red)">${escapeHtml(err.message)}</div>`;
    }
  }, 200);

  input.addEventListener('input', runSearch);
  input.addEventListener('focus', () => { if (input.value.trim()) dropdown.classList.remove('hidden'); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#global-search-wrap')) hide();
  });
}

function buildPaletteActions() {
  return [
    ...NAV_ITEMS.map(n => ({ label: `Go to ${n.label}`, icon: n.icon, hint: 'Navigation', run: () => navigate(n.id) })),
    { label: 'Open / Switch Repository', icon: 'repo', hint: 'Repository', run: () => openRepoModal(selectRepo) },
    { label: 'Open Demo Repository', icon: 'sparkles', hint: 'Explore sample Git history', run: () => callbacks.onOpenDemo() },
    { label: 'Toggle Dark / Light Theme', icon: 'sun', shortcut: 'T', run: () => applyTheme((document.documentElement.getAttribute('data-theme') || store.state.theme) === 'dark' ? 'light' : 'dark', { persistRemote: true }) },
    { label: 'Filter Commits by Date/Time', icon: 'clock', hint: 'Jump to Date/Time filter bar', run: () => dateFilterBar?.focusSince() },
    ...(hasDateFilter(store.state.dateFilter)
      ? [{ label: 'Clear Date/Time Filter', icon: 'close', hint: formatDateRangeLabel(store.state.dateFilter), run: () => callbacks.onClearDateFilter() }]
      : []),
    { label: 'Toggle Full-screen Graph', icon: 'maximize', shortcut: 'F', run: () => store.set({ fullscreenGraph: !store.state.fullscreenGraph }) },
    { label: 'Toggle Sidebar', icon: 'sidebar', shortcut: '[', run: () => { store.set({ sidebarCollapsed: !store.state.sidebarCollapsed }); renderSidebar(); } },
    { label: 'Refresh Repository Index', icon: 'refresh', shortcut: 'R', run: () => refreshActiveRepo() }
  ];
}

async function refreshActiveRepo() {
  const repo = store.state.activeRepo;
  if (!repo) return;
  toast('Refreshing repository index…', 'info');
  try {
    const res = await api.post(`/api/repos/${repo.id}/refresh`);
    store.set({ graphData: null, overviewData: null });
    dateFilterBar?.refreshCount();
    toast(`Refreshed ${formatNumber(res.commitCount)} commits in ${res.indexDurationMs}ms`, 'success');
    await navigate(store.state.activeView, {}, { recordHistory: false });
  } catch (err) {
    toast(err.message, 'error');
  }
}

function initKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette(buildPaletteActions());
      return;
    }
    if (e.key === 'Escape') {
      if (store.state.fullscreenGraph) store.set({ fullscreenGraph: false });
      else if (store.state.inspectorOpen) store.set({ inspectorOpen: false, inspectorTarget: null });
      return;
    }
    if (inInput) return;

    if (e.key === '/') { e.preventDefault(); document.getElementById('global-search-input')?.focus(); }
    else if (e.key === '[') { store.set({ sidebarCollapsed: !store.state.sidebarCollapsed }); renderSidebar(); }
    else if (e.key.toLowerCase() === 't') applyTheme((document.documentElement.getAttribute('data-theme') || store.state.theme) === 'dark' ? 'light' : 'dark', { persistRemote: true });
    else if (e.key.toLowerCase() === 'f') store.set({ fullscreenGraph: !store.state.fullscreenGraph });
    else if (e.key.toLowerCase() === 'r') refreshActiveRepo();
    else if (e.altKey && e.key === 'ArrowLeft') document.getElementById('nav-back-btn')?.click();
    else if (e.altKey && e.key === 'ArrowRight') document.getElementById('nav-forward-btn')?.click();
  });
}

function mountChromeIcons() {
  document.querySelector('.brand-mark').innerHTML = icon('logo', 24);
  document.getElementById('sidebar-toggle').innerHTML = icon('sidebar', 16);
  document.getElementById('repo-selector-icon').innerHTML = icon('repo', 15);
  document.getElementById('repo-selector-chevron').innerHTML = icon('chevronDown', 14);
  document.getElementById('global-search-icon').innerHTML = icon('search', 14);
  document.getElementById('nav-back-btn').innerHTML = icon('chevronLeft', 15);
  document.getElementById('nav-forward-btn').innerHTML = icon('chevronRight', 15);
  document.getElementById('refresh-btn').innerHTML = icon('refresh', 15);
  document.getElementById('settings-top-btn').innerHTML = icon('settings', 15);
}

async function boot() {
  mountChromeIcons();
  applyTheme(store.state.theme);
  renderSidebar();
  initInspector(callbacks);
  dateFilterBar = initDateFilterBar({
    onChange: (df) => {
      syncUrl(store.state.activeView, lastNavOpts, 'replace');
      if (activeDateFilterHandler) {
        activeDateFilterHandler(df);
      } else if (store.state.activeRepo && store.state.activeView !== 'settings') {
        navigate(store.state.activeView, lastNavOpts, { recordHistory: false, urlMode: 'replace' });
      }
      const searchInput = document.getElementById('global-search-input');
      const dropdown = document.getElementById('global-search-results');
      if (searchInput?.value.trim() && dropdown && !dropdown.classList.contains('hidden')) {
        searchInput.dispatchEvent(new Event('input'));
      }
    }
  });
  initGlobalSearch();
  initKeyboardShortcuts();

  store.on('fullscreenGraph', (val) => {
    document.getElementById('app').classList.toggle('fullscreen-graph', Boolean(val));
  });

  // Topbar button bindings
  document.getElementById('sidebar-toggle').addEventListener('click', () => {
    store.set({ sidebarCollapsed: !store.state.sidebarCollapsed });
    renderSidebar();
  });
  document.getElementById('brand-link').addEventListener('click', (e) => {
    e.preventDefault();
    navigate('overview');
  });
  document.getElementById('repo-selector-btn').addEventListener('click', () => openRepoModal(selectRepo));
  document.getElementById('refresh-btn').addEventListener('click', refreshActiveRepo);
  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') || store.state.theme;
    applyTheme(current === 'dark' ? 'light' : 'dark', { persistRemote: true });
  });
  document.getElementById('settings-top-btn').addEventListener('click', () => navigate('settings'));

  document.getElementById('nav-back-btn').addEventListener('click', () => {
    if (store.state.navIndex > 0) {
      store.state.navIndex--;
      const e = store.state.navHistory[store.state.navIndex];
      navigate(e.view, { initialSha: e.sha, initialFile: e.file }, { recordHistory: false });
    }
  });
  document.getElementById('nav-forward-btn').addEventListener('click', () => {
    if (store.state.navIndex < store.state.navHistory.length - 1) {
      store.state.navIndex++;
      const e = store.state.navHistory[store.state.navIndex];
      navigate(e.view, { initialSha: e.sha, initialFile: e.file }, { recordHistory: false });
    }
  });

  document.getElementById('index-cancel-btn').addEventListener('click', () => {
    if (store.state.activeRepoId) api.post(`/api/repos/${store.state.activeRepoId}/cancel`).catch(() => {});
  });

  // Browser Back / Forward support via History API
  window.addEventListener('popstate', async () => {
    const route = parseRoute(window.location.pathname, window.location.search);
    if (route.repoId && route.repoId !== store.state.activeRepoId) {
      const targetRepo = (store.state.repos || []).find(r => r.id === route.repoId);
      if (targetRepo) {
        store.set({
          activeRepoId: targetRepo.id,
          activeRepo: targetRepo,
          graphData: null,
          overviewData: null,
          inspectorOpen: false,
          inspectorTarget: null
        });
      }
    }
    store.state.dateFilter = {
      since: route.opts.since || null,
      until: route.opts.until || null
    };
    dateFilterBar?.syncVisibility();
    dateFilterBar?.refreshCount();
    await navigate(route.viewId, route.opts, { recordHistory: false, urlMode: 'none' });
  });

  // Bootstrap session + repos + live SSE indexing progress
  try {
    const session = await api.bootstrap();
    const list = await api.get('/api/repos');
    store.set({ session, repos: list.repos || [] });

    api.subscribeEvents((ev) => {
      store.set({ indexing: ev });
      const bar = document.getElementById('index-progress-bar');
      const fill = document.getElementById('index-progress-fill');
      const text = document.getElementById('index-progress-text');
      if (ev.active) {
        bar.classList.remove('hidden');
        fill.style.width = `${Math.round((ev.progress || 0.1) * 100)}%`;
        text.textContent = `Indexing… ${formatNumber(ev.indexed)}${ev.total ? ` / ${formatNumber(ev.total)}` : ''} commits`;
      } else {
        bar.classList.add('hidden');
      }
      updateTopbar();
    });

    // Resolve initial URL route & repository (?repo= takes priority over localStorage)
    const initialRoute = parseRoute(window.location.pathname, window.location.search);
    store.state.dateFilter = {
      since: initialRoute.opts.since || null,
      until: initialRoute.opts.until || null
    };
    const repoCandidateId = initialRoute.repoId || store.state.activeRepoId;
    const initialRepo = (list.repos || []).find(r => r.id === repoCandidateId) || null;
    if (initialRepo) {
      store.set({ activeRepoId: initialRepo.id, activeRepo: initialRepo });
    }
    await navigate(initialRoute.viewId, initialRoute.opts, { recordHistory: true, urlMode: 'replace' });
    if (initialRoute.opts.initialSha && (initialRoute.viewId === 'graph' || initialRoute.viewId === 'timeline')) {
      store.set({
        inspectorOpen: true,
        inspectorCollapsed: false,
        inspectorTarget: { type: 'commit', data: { sha: initialRoute.opts.initialSha } }
      });
    }
  } catch (err) {
    toast(`Failed to connect to local backend: ${err.message}`, 'error', 8000);
  }
}

boot();
