import { icon } from '../icons.js';
import { escapeHtml } from '../utils.js';

/**
 * Keyboard-driven Command Palette (Cmd/Ctrl+K).
 */
export function openCommandPalette(actions = []) {
  const root = document.getElementById('palette-root');
  if (!root) return;
  let activeIdx = 0;
  let filtered = [...actions];

  const close = () => {
    root.classList.add('hidden');
    root.innerHTML = '';
    document.removeEventListener('keydown', onKey);
  };

  const renderList = () => {
    const list = root.querySelector('.palette-list');
    if (!list) return;
    if (filtered.length === 0) {
      list.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-muted)">No matching commands.</div>`;
      return;
    }
    list.innerHTML = filtered.map((a, i) => `
      <div class="palette-item ${i === activeIdx ? 'active' : ''}" data-pal-idx="${i}">
        <span style="display:inline-flex;color:var(--accent-hover)">${icon(a.icon || 'sparkles', 15)}</span>
        <div style="flex:1;min-width:0">
          <div style="font-weight:500;font-size:13px">${escapeHtml(a.label)}</div>
          ${a.hint ? `<div style="font-size:11px;color:var(--text-muted)">${escapeHtml(a.hint)}</div>` : ''}
        </div>
        ${a.shortcut ? `<kbd class="kbd-hint">${escapeHtml(a.shortcut)}</kbd>` : ''}
      </div>
    `).join('');
    list.querySelectorAll('[data-pal-idx]').forEach(el => {
      el.addEventListener('click', () => {
        const chosen = filtered[Number(el.dataset.palIdx)];
        close();
        chosen?.run?.();
      });
    });
  };

  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = Math.min(filtered.length - 1, activeIdx + 1);
      renderList();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = Math.max(0, activeIdx - 1);
      renderList();
    } else if (e.key === 'Enter' && filtered[activeIdx]) {
      e.preventDefault();
      const chosen = filtered[activeIdx];
      close();
      chosen?.run?.();
    }
  };

  root.innerHTML = `
    <div class="palette-card">
      <input class="palette-input" type="text" placeholder="Type a command, jump to view, or search repository…" aria-label="Command palette input" />
      <div class="palette-list"></div>
    </div>
  `;
  root.classList.remove('hidden');
  root.addEventListener('click', (e) => { if (e.target === root) close(); });

  const input = root.querySelector('.palette-input');
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    filtered = q
      ? actions.filter(a => a.label.toLowerCase().includes(q) || (a.hint || '').toLowerCase().includes(q))
      : [...actions];
    activeIdx = 0;
    renderList();
  });

  document.addEventListener('keydown', onKey);
  renderList();
  setTimeout(() => input.focus(), 10);
}
