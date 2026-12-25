import { icon } from '../icons.js';
import { escapeHtml } from '../utils.js';

/**
 * Lightweight accessible context menu for commits, branches, tags, and files.
 */
let cleanup = null;

export function hideContextMenu() {
  const root = document.getElementById('context-menu-root');
  if (root) {
    root.classList.add('hidden');
    root.innerHTML = '';
  }
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
}

export function showContextMenu(x, y, items = []) {
  hideContextMenu();
  const root = document.getElementById('context-menu-root');
  if (!root || items.length === 0) return;

  root.innerHTML = items.map((item, idx) => {
    if (item.separator) return `<div class="context-menu-sep"></div>`;
    return `<button class="context-menu-item" role="menuitem" data-ctx-idx="${idx}">
      ${item.icon ? icon(item.icon, 14) : ''}
      <span>${escapeHtml(item.label)}</span>
    </button>`;
  }).join('');

  root.classList.remove('hidden');
  const rect = root.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 10);
  const top = Math.min(y, window.innerHeight - rect.height - 10);
  root.style.left = `${Math.max(8, left)}px`;
  root.style.top = `${Math.max(8, top)}px`;

  root.querySelectorAll('[data-ctx-idx]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const it = items[Number(btn.dataset.ctxIdx)];
      hideContextMenu();
      it?.run?.();
    });
  });

  const onOutside = () => hideContextMenu();
  const onKey = (e) => { if (e.key === 'Escape') hideContextMenu(); };
  setTimeout(() => {
    document.addEventListener('click', onOutside);
    document.addEventListener('keydown', onKey);
  }, 0);
  cleanup = () => {
    document.removeEventListener('click', onOutside);
    document.removeEventListener('keydown', onKey);
  };
}
