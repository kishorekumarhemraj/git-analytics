/**
 * Centralized reactive application state manager with localStorage persistence
 * for preferences, bookmarks, recently viewed commits, and undoable navigation history.
 */

const STORAGE_KEY = 'git-analytics.ui.state.v1';

function loadPersisted() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function savePersisted(slice) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(slice));
  } catch { /* ignore quota errors */ }
}

const persisted = loadPersisted();

export const store = {
  state: {
    session: null,
    repos: [],
    activeRepoId: persisted.activeRepoId || null,
    activeRepo: null,
    activeView: 'overview',
    theme: persisted.theme || (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'),
    sidebarCollapsed: Boolean(persisted.sidebarCollapsed),
    inspectorOpen: false,
    inspectorCollapsed: false,
    inspectorWidth: persisted.inspectorWidth || 410,
    inspectorTarget: null, // { type: 'commit'|'branch'|'tag'|'mr'|'release'|'contributor'|'file', data: ... }
    density: persisted.density || 'normal', // 'compact'|'normal'|'comfortable'
    privacyMode: Boolean(persisted.privacyMode),
    fullscreenGraph: false,
    globalFilter: '',
    dateFilter: { since: null, until: null },
    dateFilterSummary: null,
    graphData: null,
    overviewData: null,
    highlightSha: null,
    bookmarks: persisted.bookmarks || {},      // repoId -> [{ type, id, label, sub, savedAt }]
    recentCommits: persisted.recentCommits || {}, // repoId -> [{ sha, subject, authorName, commitDate }]
    navHistory: [],
    navIndex: -1,
    indexing: { active: false, progress: 0, phase: 'idle', indexed: 0, total: 0 }
  },
  listeners: new Map(),

  on(key, fn) {
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key).add(fn);
    return () => this.listeners.get(key)?.delete(fn);
  },

  emit(key, payload) {
    this.listeners.get(key)?.forEach(fn => {
      try { fn(payload, this.state); } catch (e) { console.error('Store listener error:', e); }
    });
    this.listeners.get('*')?.forEach(fn => {
      try { fn(key, payload, this.state); } catch (e) { console.error('Store wildcard error:', e); }
    });
  },

  set(patch) {
    Object.assign(this.state, patch);
    for (const k of Object.keys(patch)) {
      this.emit(k, patch[k]);
    }
    this._persist();
  },

  _persist() {
    savePersisted({
      activeRepoId: this.state.activeRepoId,
      theme: this.state.theme,
      sidebarCollapsed: this.state.sidebarCollapsed,
      inspectorWidth: this.state.inspectorWidth,
      density: this.state.density,
      privacyMode: this.state.privacyMode,
      bookmarks: this.state.bookmarks,
      recentCommits: this.state.recentCommits
    });
  },

  recordRecentCommit(repoId, commit) {
    if (!repoId || !commit?.sha) return;
    const list = (this.state.recentCommits[repoId] || []).filter(c => c.sha !== commit.sha);
    list.unshift({
      sha: commit.sha,
      subject: commit.subject || '',
      authorName: commit.authorName || '',
      commitDate: commit.commitDate || ''
    });
    this.state.recentCommits[repoId] = list.slice(0, 20);
    this._persist();
    this.emit('recentCommits', this.state.recentCommits);
  },

  toggleBookmark(repoId, item) {
    if (!repoId || !item?.id) return false;
    const list = [...(this.state.bookmarks[repoId] || [])];
    const idx = list.findIndex(b => b.type === item.type && b.id === item.id);
    let added;
    if (idx >= 0) {
      list.splice(idx, 1);
      added = false;
    } else {
      list.unshift({ ...item, savedAt: Date.now() });
      added = true;
    }
    this.state.bookmarks[repoId] = list.slice(0, 50);
    this._persist();
    this.emit('bookmarks', this.state.bookmarks);
    return added;
  },

  isBookmarked(repoId, type, id) {
    return (this.state.bookmarks[repoId] || []).some(b => b.type === type && b.id === id);
  },

  pushHistory(entry) {
    const cur = this.state.navHistory[this.state.navIndex];
    if (cur && cur.view === entry.view && cur.sha === entry.sha && cur.file === entry.file) return;
    const next = this.state.navHistory.slice(0, this.state.navIndex + 1);
    next.push(entry);
    if (next.length > 50) next.shift();
    this.state.navHistory = next;
    this.state.navIndex = next.length - 1;
    this.emit('navHistory', { canBack: this.state.navIndex > 0, canForward: false });
  }
};
