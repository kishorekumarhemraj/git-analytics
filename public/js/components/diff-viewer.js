import { icon } from '../icons.js';
import { copyToClipboard, debounce, escapeHtml, highlightCode, toast } from '../utils.js';

/**
 * Interactive Side-by-Side & Unified Diff Viewer with:
 * - Syntax highlighting
 * - Line numbers
 * - Addition / deletion indicators
 * - Debounced search filter within diff
 * - Copy diff button
 * - Collapsible files & binary/rename badges
 */

export function mountDiffViewer(container, files = [], { initialMode = 'split', title = 'Changes' } = {}) {
  let mode = initialMode;
  let searchQuery = '';
  const collapsedFiles = new Set();

  const render = () => {
    if (!files || files.length === 0) {
      container.innerHTML = `<div class="empty-state" style="padding:28px"><span class="card-subtitle">No textual diff changes to display.</span></div>`;
      return;
    }

    const totalAdd = files.reduce((s, f) => s + (f.additions || 0), 0);
    const totalDel = files.reduce((s, f) => s + (f.deletions || 0), 0);

    const filesHtml = files.map((file, idx) => {
      const displayPath = file.newPath || file.oldPath || `file-${idx}`;
      const isCollapsed = collapsedFiles.has(idx);
      const statusBadge = file.status === 'added' ? `<span class="badge badge-green">Added</span>`
        : file.status === 'deleted' ? `<span class="badge badge-red">Deleted</span>`
          : file.status === 'renamed' ? `<span class="badge badge-amber">Renamed${file.similarity ? ` ${file.similarity}%` : ''}</span>`
            : `<span class="badge badge-neutral">Modified</span>`;

      let bodyHtml = '';
      if (isCollapsed) {
        bodyHtml = '';
      } else if (file.binary) {
        bodyHtml = `<div style="padding:14px;color:var(--text-muted);font-family:var(--font-sans)">Binary file changed (text diff unavailable).</div>`;
      } else if (!file.hunks || file.hunks.length === 0) {
        bodyHtml = `<div style="padding:12px;color:var(--text-muted);font-family:var(--font-sans)">No hunk lines (mode change or empty rename).</div>`;
      } else {
        const qLow = searchQuery.trim().toLowerCase();
        bodyHtml = file.hunks.map(hunk => {
          const matchingLines = qLow
            ? hunk.lines.filter(l => (l.content || '').toLowerCase().includes(qLow))
            : hunk.lines;
          if (qLow && matchingLines.length === 0) return '';

          if (mode === 'unified') {
            const rows = matchingLines.map(l => {
              const cls = l.type === 'add' ? 'diff-row-add' : l.type === 'del' ? 'diff-row-del' : '';
              const sign = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
              return `<tr class="${cls}">
                <td class="diff-ln">${l.oldNum ?? ''}</td>
                <td class="diff-ln">${l.newNum ?? ''}</td>
                <td class="diff-sign" style="color:${l.type === 'add' ? 'var(--green)' : l.type === 'del' ? 'var(--red)' : 'var(--text-muted)'}">${sign}</td>
                <td>${highlightCode(l.content, displayPath)}</td>
              </tr>`;
            }).join('');
            return `<table class="diff-table"><tr class="diff-row-hunk"><td colspan="4">${escapeHtml(hunk.header)}</td></tr>${rows}</table>`;
          }

          // Side-by-side alignment
          const pairs = [];
          const lines = matchingLines;
          let i = 0;
          while (i < lines.length) {
            const cur = lines[i];
            if (cur.type === 'ctx' || cur.type === 'meta') {
              pairs.push([cur, cur]);
              i++;
            } else if (cur.type === 'del') {
              const dels = [];
              const adds = [];
              while (i < lines.length && lines[i].type === 'del') dels.push(lines[i++]);
              while (i < lines.length && lines[i].type === 'add') adds.push(lines[i++]);
              const maxLen = Math.max(dels.length, adds.length);
              for (let k = 0; k < maxLen; k++) pairs.push([dels[k] || null, adds[k] || null]);
            } else if (cur.type === 'add') {
              pairs.push([null, cur]);
              i++;
            } else {
              i++;
            }
          }

          const rowsHtml = pairs.map(([left, right]) => {
            const leftCls = !left ? 'diff-split-empty' : (left.type === 'del' ? 'diff-row-del' : '');
            const rightCls = !right ? 'diff-split-empty' : (right.type === 'add' ? 'diff-row-add' : '');
            return `<div class="diff-split-grid">
              <div class="diff-split-cell ${leftCls}">
                <div class="diff-ln">${left?.oldNum ?? ''}</div>
                <div class="diff-split-code">${left ? highlightCode(left.content, displayPath) : ''}</div>
              </div>
              <div class="diff-split-cell ${rightCls}">
                <div class="diff-ln">${right?.newNum ?? ''}</div>
                <div class="diff-split-code">${right ? highlightCode(right.content, displayPath) : ''}</div>
              </div>
            </div>`;
          }).join('');

          return `<div><div class="diff-row-hunk" style="padding:4px 10px;background:var(--diff-hunk-bg);color:var(--accent-hover);font-size:11px">${escapeHtml(hunk.header)}</div>${rowsHtml}</div>`;
        }).join('');
      }

      return `
        <div class="diff-file" data-file-idx="${idx}">
          <div class="diff-file-header" data-toggle-file="${idx}" style="cursor:pointer" title="Click to ${isCollapsed ? 'expand' : 'collapse'} file diff">
            <div style="display:flex;align-items:center;gap:8px;min-width:0">
              <span style="display:inline-flex;color:var(--text-muted)">${icon(isCollapsed ? 'chevronRight' : 'chevronDown', 13)}</span>
              ${statusBadge}
              <span class="mono" style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${
                file.status === 'renamed' && file.oldPath
                  ? `${escapeHtml(file.oldPath)} → ${escapeHtml(file.newPath)}`
                  : escapeHtml(displayPath)
              }</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
              <span class="mono" style="font-size:11px;color:var(--green)">+${file.additions || 0}</span>
              <span class="mono" style="font-size:11px;color:var(--red)">-${file.deletions || 0}</span>
              <button class="icon-btn" data-copy-file="${idx}" title="Copy file diff" style="width:24px;height:24px">${icon('copy', 13)}</button>
            </div>
          </div>
          ${isCollapsed ? '' : `<div class="diff-scroll">${bodyHtml}</div>`}
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <div class="diff-container">
        <div class="diff-toolbar">
          <div style="display:flex;align-items:center;gap:8px">
            <strong>${escapeHtml(title)}</strong>
            <span class="badge badge-neutral">${files.length} file${files.length === 1 ? '' : 's'}</span>
            <span class="mono" style="font-size:11px;color:var(--green)">+${totalAdd}</span>
            <span class="mono" style="font-size:11px;color:var(--red)">-${totalDel}</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <input type="search" class="input input-sm" data-diff-search placeholder="Filter diff lines…" value="${escapeHtml(searchQuery)}" style="width:155px" />
            <div class="segmented">
              <button data-diff-mode="split" class="${mode === 'split' ? 'active' : ''}">Split</button>
              <button data-diff-mode="unified" class="${mode === 'unified' ? 'active' : ''}">Unified</button>
            </div>
          </div>
        </div>
        ${filesHtml}
      </div>
    `;

    container.querySelectorAll('[data-diff-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.diffMode;
        render();
      });
    });

    container.querySelectorAll('[data-toggle-file]').forEach(hdr => {
      hdr.addEventListener('click', (e) => {
        if (e.target.closest('[data-copy-file]')) return;
        const idx = Number(hdr.dataset.toggleFile);
        if (collapsedFiles.has(idx)) collapsedFiles.delete(idx);
        else collapsedFiles.add(idx);
        render();
      });
    });

    const applySearch = debounce((val, pos) => {
      searchQuery = val;
      render();
      const refocused = container.querySelector('[data-diff-search]');
      if (refocused) { refocused.focus(); refocused.setSelectionRange(pos, pos); }
    }, 160);

    const searchInput = container.querySelector('[data-diff-search]');
    searchInput?.addEventListener('input', (e) => {
      applySearch(e.target.value, e.target.selectionStart);
    });

    container.querySelectorAll('[data-copy-file]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const f = files[Number(btn.dataset.copyFile)];
        const text = (f?.hunks || []).map(h =>
          [h.header, ...h.lines.map(l => `${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}${l.content}`)].join('\n')
        ).join('\n\n');
        await copyToClipboard(text);
        toast('Diff copied to clipboard', 'success');
      });
    });
  };

  render();
}
