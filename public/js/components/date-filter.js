import { api } from '../api.js';
import {
  buildDateQueryParams,
  buildDateQueryString,
  filterCommitsByDateRange,
  hasDateFilter,
  isoToLocalInput,
  isIsoInDateRange,
  localInputToIso,
  parseDateFilterRange
} from '../date-filter-utils.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { debounce, escapeHtml, formatDate, formatNumber } from '../utils.js';

export {
  buildDateQueryParams,
  buildDateQueryString,
  filterCommitsByDateRange,
  hasDateFilter,
  isoToLocalInput,
  isIsoInDateRange,
  localInputToIso,
  parseDateFilterRange
};

export function formatDateRangeLabel(df) {
  if (!hasDateFilter(df)) return 'All time';
  const sinceStr = df.since ? formatDate(df.since, true) : null;
  const untilStr = df.until ? formatDate(df.until, true) : null;
  if (sinceStr && untilStr) return `${sinceStr} → ${untilStr}`;
  if (sinceStr) return `From ${sinceStr}`;
  return `Until ${untilStr}`;
}

const PRESETS = [
  { id: 'all', label: 'All', ms: null, title: 'Show all commits' },
  { id: '24h', label: '24h', ms: 24 * 3600 * 1000, title: 'Last 24 hours from latest commit' },
  { id: '7d', label: '7d', ms: 7 * 86400 * 1000, title: 'Last 7 days from latest commit' },
  { id: '30d', label: '30d', ms: 30 * 86400 * 1000, title: 'Last 30 days from latest commit' },
  { id: '90d', label: '90d', ms: 90 * 86400 * 1000, title: 'Last 90 days from latest commit' },
  { id: '1y', label: '1y', ms: 365 * 86400 * 1000, title: 'Last 1 year from latest commit' }
];

/**
 * Mounts and manages the persistent workspace Date/Time filter bar.
 * Keeps input focus intact by updating badges/states in place rather than re-rendering inputs.
 */
export function initDateFilterBar({ onChange } = {}) {
  const bar = document.getElementById('date-filter-bar');
  if (!bar) {
    return {
      syncVisibility() {},
      refreshCount() {},
      setAnchor() {},
      focusSince() {},
      destroy() {}
    };
  }

  let activePreset = 'all';
  let anchorIso = null;
  let anchorRepoId = null;
  let countSeq = 0;
  let lastCountRepoId = null;
  let ignoringStoreEvent = false;

  bar.innerHTML = `
    <div class="df-controls">
      <span class="df-label" title="Filter commits and counts by committer date and time">
        ${icon('clock', 13)}
        <span>Date/Time</span>
      </span>
      <label class="df-field">
        <span class="df-field-lbl">From</span>
        <input type="datetime-local" step="1" id="df-since" class="df-input mono" aria-label="Filter commits from date and time" title="Include commits on or after this local date and time" />
      </label>
      <label class="df-field">
        <span class="df-field-lbl">To</span>
        <input type="datetime-local" step="1" id="df-until" class="df-input mono" aria-label="Filter commits until date and time" title="Optional upper bound (local date and time)" />
      </label>
      <div class="segmented df-presets" role="group" aria-label="Quick date range presets">
        ${PRESETS.map(p => `<button type="button" data-df-preset="${p.id}" title="${escapeHtml(p.title)}">${p.label}</button>`).join('')}
      </div>
    </div>
    <div class="df-status">
      <span id="df-count-badge" class="badge badge-neutral mono df-count-badge" title="Matching commits (based on committer timestamp)"></span>
      <button type="button" id="df-clear-btn" class="btn btn-sm hidden" title="Clear date/time filter">${icon('close', 11)} Clear</button>
    </div>
  `;

  const sinceInput = bar.querySelector('#df-since');
  const untilInput = bar.querySelector('#df-until');
  const countBadge = bar.querySelector('#df-count-badge');
  const clearBtn = bar.querySelector('#df-clear-btn');
  const presetBtns = Array.from(bar.querySelectorAll('[data-df-preset]'));

  const updatePresetUi = () => {
    presetBtns.forEach(btn => btn.classList.toggle('active', btn.dataset.dfPreset === activePreset));
    const df = store.state.dateFilter;
    clearBtn.classList.toggle('hidden', !hasDateFilter(df));
  };

  const updatePresetTitles = () => {
    const anchorDateStr = anchorIso ? formatDate(anchorIso, true) : null;
    presetBtns.forEach(btn => {
      const p = PRESETS.find(x => x.id === btn.dataset.dfPreset);
      if (!p) return;
      btn.title = p.ms && anchorDateStr
        ? `Commits in the last ${p.label} up to latest commit (${anchorDateStr})`
        : p.title;
    });
  };

  const renderCountBadge = (summary, rangeInfo) => {
    if (rangeInfo && !rangeInfo.valid) {
      countBadge.className = 'badge badge-red mono df-count-badge';
      countBadge.textContent = rangeInfo.error;
      countBadge.title = rangeInfo.error;
      return;
    }
    if (!summary) {
      countBadge.className = 'badge badge-neutral mono df-count-badge';
      countBadge.textContent = '…';
      countBadge.title = 'Counting matching commits…';
      return;
    }
    if (summary.dateFilter?.active) {
      countBadge.className = 'badge badge-accent mono df-count-badge';
      const mergesPart = summary.mergeCommits ? ` · ${formatNumber(summary.mergeCommits)} merge${summary.mergeCommits === 1 ? '' : 's'}` : '';
      const authorsPart = ` · ${formatNumber(summary.contributors)} author${summary.contributors === 1 ? '' : 's'}`;
      countBadge.textContent = `${formatNumber(summary.count)} / ${formatNumber(summary.totalIndexed)} commits${mergesPart}${authorsPart}`;
      countBadge.title = `Filtered range: ${formatDateRangeLabel(store.state.dateFilter)}${summary.truncated ? ' (from indexed subset)' : ''}`;
    } else {
      countBadge.className = 'badge badge-neutral mono df-count-badge';
      countBadge.textContent = `${formatNumber(summary.totalIndexed)} commits`;
      countBadge.title = summary.repoFirstCommitDate && summary.repoLatestCommitDate
        ? `All indexed commits (${formatDate(summary.repoFirstCommitDate, true)} → ${formatDate(summary.repoLatestCommitDate, true)})`
        : 'All indexed commits';
    }
  };

  const refreshCount = async () => {
    const repo = store.state.activeRepo;
    if (!repo || store.state.activeView === 'settings') return;

    const df = store.state.dateFilter || { since: null, until: null };
    const rangeInfo = parseDateFilterRange(df);
    if (!rangeInfo.valid) {
      store.set({ dateFilterSummary: null });
      renderCountBadge(null, rangeInfo);
      return;
    }

    const reqId = ++countSeq;
    countBadge.textContent = 'Counting…';
    try {
      const qs = buildDateQueryString(df);
      const summary = await api.get(`/api/repos/${repo.id}/commit-count${qs}`);
      if (reqId !== countSeq || store.state.activeRepo?.id !== repo.id) return;
      if (summary.repoLatestCommitDate) {
        anchorIso = summary.repoLatestCommitDate;
        anchorRepoId = repo.id;
        updatePresetTitles();
      }
      lastCountRepoId = repo.id;
      store.set({ dateFilterSummary: summary });
      renderCountBadge(summary, rangeInfo);
    } catch (err) {
      if (reqId !== countSeq) return;
      countBadge.className = 'badge badge-amber mono df-count-badge';
      countBadge.textContent = 'Count unavailable';
      countBadge.title = err.message;
    }
  };

  const syncInputsFromState = () => {
    const df = store.state.dateFilter || { since: null, until: null };
    const nextSince = isoToLocalInput(df.since);
    const nextUntil = isoToLocalInput(df.until);
    if (sinceInput.value !== nextSince) sinceInput.value = nextSince;
    if (untilInput.value !== nextUntil) untilInput.value = nextUntil;
    if (!hasDateFilter(df)) activePreset = 'all';
    updatePresetUi();
  };

  const applyFilter = (nextDf, { preset = 'custom', syncInputs = false } = {}) => {
    const normalized = {
      since: nextDf?.since || null,
      until: nextDf?.until || null
    };
    activePreset = hasDateFilter(normalized) ? preset : 'all';
    ignoringStoreEvent = true;
    store.set({ dateFilter: normalized });
    ignoringStoreEvent = false;
    if (syncInputs) syncInputsFromState();
    else updatePresetUi();

    const rangeInfo = parseDateFilterRange(normalized);
    if (!rangeInfo.valid) {
      renderCountBadge(null, rangeInfo);
      return;
    }
    refreshCount();
    onChange?.(normalized);
  };

  const commitFromInputs = () => {
    const rawSince = sinceInput.value;
    const rawUntil = untilInput.value;
    const since = rawSince ? localInputToIso(rawSince, 'since') : null;
    const until = rawUntil ? localInputToIso(rawUntil, 'until') : null;
    // Don't fire while user is partway through typing an invalid year
    if ((rawSince && !since) || (rawUntil && !until)) return;
    const cur = store.state.dateFilter || { since: null, until: null };
    if (cur.since === since && cur.until === until) return;
    applyFilter({ since, until }, { preset: hasDateFilter({ since, until }) ? 'custom' : 'all' });
  };

  const debouncedCommit = debounce(commitFromInputs, 320);

  sinceInput.addEventListener('change', commitFromInputs);
  untilInput.addEventListener('change', commitFromInputs);
  sinceInput.addEventListener('input', debouncedCommit);
  untilInput.addEventListener('input', debouncedCommit);

  clearBtn.addEventListener('click', () => {
    applyFilter({ since: null, until: null }, { preset: 'all', syncInputs: true });
  });

  presetBtns.forEach(btn => {
    btn.addEventListener('click', async () => {
      const preset = PRESETS.find(p => p.id === btn.dataset.dfPreset);
      if (!preset) return;
      if (!preset.ms) {
        applyFilter({ since: null, until: null }, { preset: 'all', syncInputs: true });
        return;
      }
      const repo = store.state.activeRepo;
      if (!repo) return;
      // Use repo's latest commit date as anchor so presets work on historical & demo repos too
      let baseIso = anchorRepoId === repo.id ? anchorIso : (store.state.overviewData?.latestCommitDate || null);
      if (!baseIso) {
        try {
          const summary = await api.get(`/api/repos/${repo.id}/commit-count`);
          baseIso = summary.repoLatestCommitDate;
          anchorIso = baseIso;
          anchorRepoId = repo.id;
          updatePresetTitles();
        } catch {
          baseIso = null;
        }
      }
      const anchorMs = baseIso ? Date.parse(baseIso) : Date.now();
      const sinceIso = new Date(anchorMs - preset.ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
      applyFilter({ since: sinceIso, until: null }, { preset: preset.id, syncInputs: true });
    });
  });

  const unsubDateFilter = store.on('dateFilter', (df) => {
    if (ignoringStoreEvent) return;
    if (!hasDateFilter(df)) activePreset = 'all';
    else if (activePreset === 'all') activePreset = 'custom';
    syncInputsFromState();
    const rangeInfo = parseDateFilterRange(df);
    if (!rangeInfo.valid) {
      renderCountBadge(null, rangeInfo);
      return;
    }
    refreshCount();
    onChange?.(df);
  });

  const syncVisibility = () => {
    const repo = store.state.activeRepo;
    const show = Boolean(repo) && store.state.activeView !== 'settings';
    bar.classList.toggle('hidden', !show);
    if (show && lastCountRepoId !== repo.id) {
      anchorIso = null;
      anchorRepoId = null;
      syncInputsFromState();
      refreshCount();
    } else if (show) {
      syncInputsFromState();
    }
  };

  return {
    syncVisibility,
    refreshCount,
    setAnchor(iso, repoId = null) {
      if (!iso) return;
      if (repoId && store.state.activeRepo?.id && repoId !== store.state.activeRepo.id) return;
      anchorIso = iso;
      anchorRepoId = repoId || store.state.activeRepo?.id || null;
      updatePresetTitles();
    },
    focusSince() {
      if (!bar.classList.contains('hidden')) sinceInput.focus();
    },
    destroy() {
      unsubDateFilter();
    }
  };
}
