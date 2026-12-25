import { api } from '../api.js';
import { showContextMenu } from '../components/context-menu.js';
import { filterCommitsByDateRange, formatDateRangeLabel, hasDateFilter } from '../components/date-filter.js';
import { applySemanticZoom, buildDag, getAncestors, getDescendants, orderCommits } from '../graph/graph-engine.js';
import { computeGraphLayout } from '../graph/layout-engine.js';
import { GraphRenderer } from '../graph/renderer.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { copyToClipboard, escapeHtml, formatDate, formatNumber, shortSha, toast } from '../utils.js';

/**
 * Core Interactive Commit Graph & Horizontal Repository Evolution Timeline view.
 * Powered by Web Worker layout + virtualized Canvas 2D renderer + interactive minimap.
 */
let activeRenderer = null;
let activeWorker = null;
let activeResizeObs = null;
let activeListenersAbort = null;

export function destroyGraphView() {
  activeListenersAbort?.abort();
  activeListenersAbort = null;
  activeResizeObs?.disconnect();
  activeResizeObs = null;
  activeRenderer?.destroy();
  activeRenderer = null;
  activeWorker?.terminate();
  activeWorker = null;
}

export async function renderGraphView(container, callbacks, {
  initialOrientation = 'vertical',
  initialGroupByMR = false
} = {}) {
  destroyGraphView();

  const repo = store.state.activeRepo;
  if (!repo) {
    container.innerHTML = `<div class="empty-state" style="height:100%">
      <div class="empty-state-icon">${icon('graph', 24)}</div>
      <div style="font-size:15px;font-weight:600;color:var(--text)">Open a repository to explore its commit graph</div>
      <button class="btn btn-primary" id="gv-open-demo">${icon('sparkles', 14)} Open Demo Repository</button>
    </div>`;
    container.querySelector('#gv-open-demo')?.addEventListener('click', () => callbacks.onOpenDemo?.());
    return;
  }

  let orientation = initialOrientation;
  let sortMode = 'topo';
  let semanticLevel = initialOrientation === 'horizontal' ? 2 : 3;
  let groupByMR = initialGroupByMR;
  let density = store.state.density || 'normal';
  let typeFilter = 'all';
  let currentLayout = null;
  let currentDag = null;
  let lineageSet = null;
  let searchMatchSet = null;
  let workerSeq = 0;

  container.innerHTML = `
    <div class="graph-toolbar">
      <div class="graph-toolbar-group">
        <div class="segmented" role="group" aria-label="Graph orientation">
          <button data-ori="vertical" class="${orientation === 'vertical' ? 'active' : ''}" title="Vertical Commit Graph">${icon('graph', 13)} Vertical</button>
          <button data-ori="horizontal" class="${orientation === 'horizontal' ? 'active' : ''}" title="Horizontal Evolution Timeline">${icon('timeline', 13)} Timeline</button>
        </div>

        <div class="segmented" role="group" aria-label="Graph ordering">
          <button data-sort="topo" class="${sortMode === 'topo' ? 'active' : ''}" title="Topological order (grouped branches)">Topo</button>
          <button data-sort="chrono" class="${sortMode === 'chrono' ? 'active' : ''}" title="Chronological order (newest first)">Chrono</button>
        </div>

        <div class="zoom-level-bar" role="group" aria-label="Semantic zoom level">
          <button class="zoom-level-btn ${semanticLevel === 1 ? 'active' : ''}" data-sem="1" title="Level 1: Milestones, Releases &amp; Major Merges">L1</button>
          <button class="zoom-level-btn ${semanticLevel === 2 ? 'active' : ''}" data-sem="2" title="Level 2: Merge Requests &amp; Branch Merges">L2</button>
          <button class="zoom-level-btn ${semanticLevel === 3 ? 'active' : ''}" data-sem="3" title="Level 3: Every Commit">L3</button>
          <button class="zoom-level-btn ${semanticLevel === 4 ? 'active' : ''}" data-sem="4" title="Level 4: Change Inspection (opens diff inspector)">L4</button>
        </div>

        <button class="btn btn-sm ${groupByMR ? 'btn-primary' : ''}" id="gv-mr-toggle" title="Highlight &amp; group Merge Request commits">${icon('mr', 12)} MR</button>

        <select class="select select-sm" id="gv-type-filter" aria-label="Filter commits by type">
          <option value="all">All commits</option>
          <option value="merge">Merges only</option>
          <option value="octopus">Octopus merges</option>
          <option value="tag">Tagged commits</option>
        </select>

        <select class="select select-sm" id="gv-density" aria-label="Graph density">
          <option value="compact" ${density === 'compact' ? 'selected' : ''}>Compact</option>
          <option value="normal" ${density === 'normal' ? 'selected' : ''}>Normal</option>
          <option value="comfortable" ${density === 'comfortable' ? 'selected' : ''}>Comfortable</option>
        </select>
      </div>

      <div class="graph-toolbar-group">
        <button class="icon-btn" id="gv-clear-lineage" title="Clear highlight / filter" style="display:none">${icon('close', 14)}</button>
        <button class="icon-btn" id="gv-zoom-out" title="Zoom out">${icon('zoomOut', 14)}</button>
        <button class="icon-btn" id="gv-zoom-in" title="Zoom in">${icon('zoomIn', 14)}</button>
        <button class="icon-btn" id="gv-fit" title="Fit to screen">${icon('fit', 14)}</button>
        <button class="icon-btn" id="gv-head" title="Jump to HEAD">${icon('target', 14)}</button>
        <button class="icon-btn" id="gv-export-svg" title="Export SVG">${icon('download', 14)}</button>
        <button class="icon-btn" id="gv-export-png" title="Export PNG">${icon('file', 14)}</button>
        <button class="icon-btn" id="gv-fullscreen" title="Toggle full-screen (F)">${icon(store.state.fullscreenGraph ? 'minimize' : 'maximize', 14)}</button>
      </div>
    </div>

    <div class="graph-body ${orientation === 'horizontal' ? 'orientation-horizontal' : 'orientation-vertical'}" id="gv-body">
      <div class="graph-stage" id="gv-stage">
        <canvas id="gv-canvas" class="graph-canvas" aria-label="Interactive Git commit graph"></canvas>
        <div id="gv-empty-overlay" class="graph-empty-overlay hidden">
          <div class="empty-state-icon">${icon('clock', 22)}</div>
          <strong style="color:var(--text)" id="gv-empty-title">No commits match the active filters</strong>
          <span class="card-subtitle" id="gv-empty-sub">Adjust the date/time or commit-type filter to view commits.</span>
          <button class="btn btn-sm btn-primary" id="gv-empty-clear">Clear Date/Time Filter</button>
        </div>
      </div>
      <div class="graph-minimap" id="gv-minimap-wrap" title="Click or drag to jump">
        <canvas id="gv-minimap"></canvas>
      </div>
    </div>
    <div class="graph-dock" id="gv-dock">
      <div class="graph-hud" id="gv-hud">Loading graph…</div>
      <div class="graph-legend" id="gv-legend">
        <span class="legend-item"><span style="width:8px;height:8px;border-radius:50%;background:var(--accent);display:inline-block"></span> Commit</span>
        <span class="legend-item"><span style="width:9px;height:9px;border-radius:50%;border:2px solid var(--purple);display:inline-block"></span> Merge</span>
        <span class="legend-item"><span style="width:8px;height:8px;background:var(--amber);transform:rotate(45deg);display:inline-block"></span> Tag</span>
        <span class="legend-item"><span style="width:8px;height:8px;border:1.5px dashed var(--green);border-radius:50%;display:inline-block"></span> HEAD</span>
      </div>
    </div>
  `;

  const body = container.querySelector('#gv-body');
  const canvas = container.querySelector('#gv-canvas');
  const minimapCanvas = container.querySelector('#gv-minimap');
  const hud = container.querySelector('#gv-hud');
  const clearLineageBtn = container.querySelector('#gv-clear-lineage');
  const emptyOverlay = container.querySelector('#gv-empty-overlay');
  const emptyTitle = container.querySelector('#gv-empty-title');
  const emptyClearBtn = container.querySelector('#gv-empty-clear');
  const renderer = new GraphRenderer(canvas, minimapCanvas);
  activeRenderer = renderer;
  emptyClearBtn?.addEventListener('click', () => callbacks.onClearDateFilter?.());

  // Fetch graph payload if not cached for this repo
  let graphData = store.state.graphData;
  if (!graphData || graphData.repo?.id !== repo.id) {
    try {
      const priv = store.state.privacyMode ? '&privacy=1' : '';
      graphData = await api.get(`/api/repos/${repo.id}/graph?limit=15000${priv}`);
      store.set({ graphData });
    } catch (err) {
      hud.textContent = `Error: ${err.message}`;
      return;
    }
  }

  // Create Web Worker for non-blocking layout computation
  let workerAvailable = typeof Worker !== 'undefined';
  if (workerAvailable) {
    try {
      activeWorker = new Worker('/js/graph/layout-worker.js', { type: 'module' });
    } catch {
      workerAvailable = false;
    }
  }

  const getFilteredCommits = () => {
    const df = store.state.dateFilter;
    let base = hasDateFilter(df) ? filterCommitsByDateRange(graphData.commits, df) : graphData.commits;
    if (typeFilter === 'all') return base;
    const tagShas = new Set((graphData.refs || []).filter(r => r.kind === 'tag').map(r => r.targetSha));
    return base.filter(c => {
      if (typeFilter === 'merge') return c.parents.length >= 2;
      if (typeFilter === 'octopus') return c.parents.length >= 3;
      if (typeFilter === 'tag') return tagShas.has(c.sha);
      return true;
    });
  };

  const applyLayoutResult = (layout, layoutMs, displayedCount, filteredCount) => {
    currentLayout = layout;
    renderer.setLayout(layout, { headSha: graphData.headSha, resetView: false });
    renderer.setSelection({
      selectedSha: store.state.highlightSha || store.state.inspectorTarget?.data?.sha || null,
      lineageSet,
      searchMatchSet
    });
    const df = store.state.dateFilter;
    const totalAll = graphData.commits.length;
    const dateActive = hasDateFilter(df);
    const mrNote = groupByMR && (!graphData.mergeRequests || graphData.mergeRequests.length === 0)
      ? ' · No provider MRs (showing Git merges)'
      : '';
    const countLabel = dateActive || typeFilter !== 'all'
      ? `${formatNumber(displayedCount)} shown (${formatNumber(filteredCount)} / ${formatNumber(totalAll)} matching)`
      : `${formatNumber(displayedCount)} of ${formatNumber(totalAll)} commits`;
    const dateNote = dateActive ? ` · ${formatDateRangeLabel(df)}` : '';
    hud.textContent = `${countLabel} · ${layout.maxCol + 1} lanes · ${layoutMs}ms${dateNote}${mrNote}`;

    if (store.state.highlightSha) {
      renderer.focusSha(store.state.highlightSha);
    }
  };

  const computeAndRender = () => {
    const filtered = getFilteredCommits();
    const df = store.state.dateFilter;
    const dateActive = hasDateFilter(df);

    if (filtered.length === 0) {
      ++workerSeq; // Invalidate any in-flight worker layout result
      currentDag = buildDag([], graphData.refs, graphData.headSha, graphData.mergeRequests, graphData.defaultBranch);
      currentLayout = { nodes: [], edges: [], maxCol: 0, width: 0, height: 0, orientation, metrics: { rowHeight: 32 } };
      renderer.setLayout(currentLayout, { headSha: graphData.headSha, resetView: true });
      if (emptyOverlay) {
        emptyOverlay.classList.remove('hidden');
        if (emptyTitle) {
          emptyTitle.textContent = dateActive
            ? `No commits found in ${formatDateRangeLabel(df)}`
            : 'No commits match the active filter';
        }
        emptyClearBtn?.classList.toggle('hidden', !dateActive);
      }
      hud.textContent = `0 / ${formatNumber(graphData.commits.length)} commits${dateActive ? ` · ${formatDateRangeLabel(df)}` : ''}`;
      return;
    }

    emptyOverlay?.classList.add('hidden');
    currentDag = buildDag(
      filtered,
      graphData.refs,
      graphData.headSha,
      graphData.mergeRequests,
      graphData.defaultBranch
    );

    const payload = {
      commits: filtered,
      refs: graphData.refs,
      headSha: graphData.headSha,
      mergeRequests: graphData.mergeRequests,
      defaultBranch: graphData.defaultBranch,
      sortMode,
      semanticLevel,
      groupByMR,
      orientation,
      density
    };

    const reqId = ++workerSeq;
    if (workerAvailable && activeWorker && filtered.length > 150) {
      hud.textContent = `Laying out ${formatNumber(filtered.length)} commits…`;
      activeWorker.onmessage = (ev) => {
        if (ev.data.id !== reqId) return;
        if (!ev.data.ok) {
          hud.textContent = `Layout error: ${ev.data.error}`;
          return;
        }
        applyLayoutResult(ev.data.result.layout, ev.data.result.layoutMs, ev.data.result.displayedCount, ev.data.result.rawCommitCount);
      };
      activeWorker.postMessage({ id: reqId, payload });
    } else {
      const t0 = performance.now();
      const ordered = orderCommits(filtered, sortMode);
      const projected = applySemanticZoom(ordered, currentDag, semanticLevel, groupByMR);
      const layout = computeGraphLayout(projected, currentDag.refsBySha, {
        orientation,
        density,
        mrByCommit: currentDag.mrByCommit
      });
      const ms = Math.round((performance.now() - t0) * 100) / 100;
      applyLayoutResult(layout, ms, projected.length, filtered.length);
    }
  };

  // Expose lineage & focus actions for the Inspector panel
  callbacks.registerGraphControls?.({
    focusSha: (sha) => {
      renderer.setSelection({ selectedSha: sha, lineageSet, searchMatchSet });
      if (!renderer.focusSha(sha)) {
        // Commit might be aggregated under L1/L2 - step to L3 and refocus
        if (semanticLevel < 3) {
          semanticLevel = 3;
          updateToolbarActive();
          store.set({ highlightSha: sha });
          computeAndRender();
        }
      }
    },
    showLineage: (sha, direction) => {
      if (!currentDag) return;
      lineageSet = direction === 'ancestors'
        ? getAncestors(currentDag, sha)
        : getDescendants(currentDag, sha);
      clearLineageBtn.style.display = 'inline-flex';
      renderer.setSelection({ selectedSha: sha, lineageSet, searchMatchSet });
      toast(`Highlighting ${lineageSet.size} ${direction}`, 'info');
    },
    clearLineage: () => {
      lineageSet = null;
      searchMatchSet = null;
      clearLineageBtn.style.display = 'none';
      renderer.setSelection({ selectedSha: store.state.inspectorTarget?.data?.sha || null, lineageSet: null, searchMatchSet: null });
    },
    highlightSearch: (shas) => {
      searchMatchSet = shas && shas.length ? new Set(shas) : null;
      clearLineageBtn.style.display = searchMatchSet ? 'inline-flex' : 'none';
      renderer.setSelection({ selectedSha: shas?.[0] || null, lineageSet, searchMatchSet });
      if (shas?.[0]) renderer.focusSha(shas[0]);
    },
    refreshTheme: () => renderer.refreshTheme()
  });

  const updateToolbarActive = () => {
    body?.classList.toggle('orientation-horizontal', orientation === 'horizontal');
    body?.classList.toggle('orientation-vertical', orientation !== 'horizontal');
    container.querySelectorAll('[data-ori]').forEach(b => b.classList.toggle('active', b.dataset.ori === orientation));
    container.querySelectorAll('[data-sort]').forEach(b => b.classList.toggle('active', b.dataset.sort === sortMode));
    container.querySelectorAll('[data-sem]').forEach(b => b.classList.toggle('active', Number(b.dataset.sem) === semanticLevel));
    container.querySelector('#gv-mr-toggle')?.classList.toggle('btn-primary', groupByMR);
  };

  // Toolbar bindings
  container.querySelectorAll('[data-ori]').forEach(btn => {
    btn.addEventListener('click', () => {
      orientation = btn.dataset.ori;
      updateToolbarActive();
      renderer.resetZoom();
      requestAnimationFrame(() => renderer.resize());
      computeAndRender();
    });
  });

  container.querySelectorAll('[data-sort]').forEach(btn => {
    btn.addEventListener('click', () => {
      sortMode = btn.dataset.sort;
      updateToolbarActive();
      computeAndRender();
    });
  });

  container.querySelectorAll('[data-sem]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetAnchorSha = store.state.inspectorTarget?.data?.sha ||
        currentLayout?.nodes[Math.floor(renderer.scrollY / (currentLayout.metrics.rowHeight * renderer.zoom))]?.sha || null;
      semanticLevel = Number(btn.dataset.sem);
      updateToolbarActive();
      store.set({ highlightSha: targetAnchorSha });
      computeAndRender();
      if (semanticLevel === 4 && targetAnchorSha) {
        callbacks.onInspectCommit?.(targetAnchorSha);
      }
    });
  });

  container.querySelector('#gv-mr-toggle')?.addEventListener('click', () => {
    groupByMR = !groupByMR;
    if (groupByMR && semanticLevel === 3) semanticLevel = 2;
    updateToolbarActive();
    computeAndRender();
    if (groupByMR && (!graphData.mergeRequests || graphData.mergeRequests.length === 0)) {
      toast('No provider merge requests synced - displaying Git merge topology instead.', 'warn');
    }
  });

  container.querySelector('#gv-type-filter')?.addEventListener('change', (e) => {
    typeFilter = e.target.value;
    computeAndRender();
  });

  container.querySelector('#gv-density')?.addEventListener('change', (e) => {
    density = e.target.value;
    store.set({ density });
    computeAndRender();
  });

  clearLineageBtn.addEventListener('click', () => {
    lineageSet = null;
    searchMatchSet = null;
    clearLineageBtn.style.display = 'none';
    renderer.setSelection({ selectedSha: store.state.inspectorTarget?.data?.sha || null, lineageSet: null, searchMatchSet: null });
  });

  container.querySelector('#gv-zoom-in')?.addEventListener('click', () => renderer.zoomAt(1.2));
  container.querySelector('#gv-zoom-out')?.addEventListener('click', () => renderer.zoomAt(0.83));
  container.querySelector('#gv-fit')?.addEventListener('click', () => renderer.fitToScreen());
  container.querySelector('#gv-head')?.addEventListener('click', () => {
    if (graphData.headSha) {
      renderer.focusSha(graphData.headSha);
      callbacks.onInspectCommit?.(graphData.headSha);
    }
  });

  container.querySelector('#gv-export-svg')?.addEventListener('click', () => {
    const svg = renderer.exportSvg({ repoName: repo.name });
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${repo.name.replace(/[^a-zA-Z0-9._-]/g, '_')}-graph.svg`;
    a.click();
    toast('Graph exported as SVG', 'success');
  });

  container.querySelector('#gv-export-png')?.addEventListener('click', () => {
    const url = renderer.exportPng();
    const a = document.createElement('a');
    a.href = url;
    a.download = `${repo.name.replace(/[^a-zA-Z0-9._-]/g, '_')}-graph.png`;
    a.click();
    toast('Graph exported as PNG', 'success');
  });

  container.querySelector('#gv-fullscreen')?.addEventListener('click', () => {
    const next = !store.state.fullscreenGraph;
    store.set({ fullscreenGraph: next });
    setTimeout(() => renderer.resize(), 60);
  });

  // Canvas pointer interactions (pan, zoom, hover tooltip, click select, right-click context menu)
  activeListenersAbort = new AbortController();
  const winSig = { signal: activeListenersAbort.signal };
  const tooltip = document.getElementById('tooltip-root');
  let isDown = false;
  let moved = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    isDown = true;
    moved = false;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.classList.add('panning');
  });

  window.addEventListener('mouseup', () => {
    isDown = false;
    canvas.classList.remove('panning');
  }, winSig);

  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;

    if (isDown) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
      lastX = e.clientX;
      lastY = e.clientY;
      renderer.panBy(-dx, -dy);
      tooltip?.classList.add('hidden');
      return;
    }

    const idx = renderer.hitTest(lx, ly);
    if (idx !== renderer.hoverIndex) {
      renderer.hoverIndex = idx;
      canvas.classList.toggle('pointer', idx >= 0);
      renderer.scheduleRender();
    }

    if (idx >= 0 && currentLayout?.nodes[idx] && tooltip) {
      const n = currentLayout.nodes[idx];
      const refs = n.refs.map(r => r.name).join(', ');
      tooltip.innerHTML = `
        <div style="font-weight:600;margin-bottom:3px">${escapeHtml(n.commit.subject)}</div>
        <div class="mono" style="color:var(--cyan);font-size:10.5px">${shortSha(n.sha, 10)}${n.collapsedBelow > 0 ? ` · +${n.collapsedBelow} collapsed` : ''}</div>
        <div style="color:var(--text-secondary);font-size:11px">${escapeHtml(n.commit.authorName)} · ${formatDate(n.commit.commitDate, true)}</div>
        ${refs ? `<div style="color:var(--amber);font-size:10.5px;margin-top:3px">Refs: ${escapeHtml(refs)}</div>` : ''}
      `;
      tooltip.style.left = `${Math.min(window.innerWidth - 350, e.clientX + 14)}px`;
      tooltip.style.top = `${Math.min(window.innerHeight - 110, e.clientY + 14)}px`;
      tooltip.classList.remove('hidden');
    } else {
      tooltip?.classList.add('hidden');
    }
  });

  canvas.addEventListener('mouseleave', () => {
    tooltip?.classList.add('hidden');
    renderer.hoverIndex = -1;
    renderer.scheduleRender();
  });

  canvas.addEventListener('click', (e) => {
    if (moved) return;
    const rect = canvas.getBoundingClientRect();
    const idx = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (idx >= 0 && currentLayout?.nodes[idx]) {
      const n = currentLayout.nodes[idx];
      renderer.setSelection({ selectedSha: n.sha, lineageSet, searchMatchSet });
      callbacks.onInspectCommit?.(n.sha);
    }
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const idx = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (idx < 0 || !currentLayout?.nodes[idx]) return;
    const n = currentLayout.nodes[idx];
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Inspect Commit', icon: 'info', run: () => callbacks.onInspectCommit?.(n.sha) },
      { label: 'Copy Full SHA', icon: 'copy', run: async () => { await copyToClipboard(n.sha); toast('SHA copied', 'success'); } },
      { separator: true },
      { label: 'Highlight Ancestors', icon: 'arrowRight', run: () => {
        lineageSet = getAncestors(currentDag, n.sha);
        clearLineageBtn.style.display = 'inline-flex';
        renderer.setSelection({ selectedSha: n.sha, lineageSet, searchMatchSet });
      }},
      { label: 'Highlight Descendants', icon: 'arrowLeft', run: () => {
        lineageSet = getDescendants(currentDag, n.sha);
        clearLineageBtn.style.display = 'inline-flex';
        renderer.setSelection({ selectedSha: n.sha, lineageSet, searchMatchSet });
      }},
      { separator: true },
      { label: 'Open in Time Machine', icon: 'clock', run: () => callbacks.onOpenTimeMachine?.(n.sha) },
      { label: 'Bookmark Commit', icon: 'bookmark', run: () => {
        const added = store.toggleBookmark(repo.id, { type: 'commit', id: n.sha, label: shortSha(n.sha, 7), sub: n.commit.subject });
        toast(added ? 'Bookmarked' : 'Bookmark removed', 'success');
      }}
    ]);
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      renderer.zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
    } else if (orientation === 'horizontal') {
      renderer.panBy(e.deltaY + e.deltaX, 0);
    } else {
      renderer.panBy(e.deltaX, e.deltaY);
    }
  }, { passive: false });

  // Minimap jump/drag
  let miniDragging = false;
  const jumpMini = (e) => {
    const rect = minimapCanvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    renderer.jumpFromMinimap(nx, ny);
  };
  minimapCanvas.addEventListener('mousedown', (e) => { miniDragging = true; jumpMini(e); });
  window.addEventListener('mousemove', (e) => { if (miniDragging) jumpMini(e); }, winSig);
  window.addEventListener('mouseup', () => { miniDragging = false; }, winSig);

  // Responsive ResizeObserver
  activeResizeObs = new ResizeObserver(() => renderer.resize());
  activeResizeObs.observe(container.querySelector('#gv-stage'));

  callbacks.registerDateFilterHandler?.(() => {
    renderer.resetZoom();
    computeAndRender();
  });

  computeAndRender();
}
