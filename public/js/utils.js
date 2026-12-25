/**
 * Escaping, formatting, color hashing, syntax highlighting, and timing utilities.
 * Every untrusted string (commit message, author, filename, provider text) MUST pass
 * through escapeHtml before HTML insertion.
 */

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function shortSha(sha, len = 8) {
  return sha ? String(sha).slice(0, len) : '';
}

export function formatDate(isoOrUnix, includeTime = false) {
  if (!isoOrUnix) return '—';
  const d = typeof isoOrUnix === 'number' ? new Date(isoOrUnix * 1000) : new Date(isoOrUnix);
  if (Number.isNaN(d.getTime())) return '—';
  const opts = includeTime
    ? { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { year: 'numeric', month: 'short', day: 'numeric' };
  return d.toLocaleDateString(undefined, opts);
}

export function relativeTime(isoOrUnix) {
  if (!isoOrUnix) return '—';
  const ms = typeof isoOrUnix === 'number' ? isoOrUnix * 1000 : Date.parse(isoOrUnix);
  if (Number.isNaN(ms)) return '—';
  const diffSec = Math.round((Date.now() - ms) / 1000);
  const abs = Math.abs(diffSec);
  const suffix = diffSec >= 0 ? 'ago' : 'from now';
  if (abs < 60) return `${abs}s ${suffix}`;
  if (abs < 3600) return `${Math.floor(abs / 60)}m ${suffix}`;
  if (abs < 86400) return `${Math.floor(abs / 3600)}h ${suffix}`;
  if (abs < 86400 * 30) return `${Math.floor(abs / 86400)}d ${suffix}`;
  if (abs < 86400 * 365) return `${Math.floor(abs / (86400 * 30))}mo ${suffix}`;
  return `${Math.floor(abs / (86400 * 365))}y ${suffix}`;
}

export function formatNumber(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return Number(n).toLocaleString();
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatAge(days) {
  if (days === null || days === undefined) return '—';
  if (days < 1) return '< 1 day';
  if (days < 30) return `${days}d`;
  if (days < 365) return `${Math.floor(days / 30)}mo ${days % 30}d`;
  const y = Math.floor(days / 365);
  const m = Math.floor((days % 365) / 30);
  return m > 0 ? `${y}y ${m}mo` : `${y}y`;
}

export const GRAPH_PALETTE = [
  '#6366F1', // Indigo
  '#06B6D4', // Cyan
  '#22C55E', // Green
  '#A855F7', // Purple
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#3B82F6', // Blue
  '#14B8A6', // Teal
  '#F97316', // Orange
  '#8B5CF6', // Violet
  '#84CC16', // Lime
  '#EF4444'  // Red
];

export function hashColor(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return GRAPH_PALETTE[Math.abs(h) % GRAPH_PALETTE.length];
}

export function initials(name) {
  if (!name) return '?';
  const parts = String(name).trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return parts[0].slice(0, 2).toUpperCase();
}

export function debounce(fn, ms = 180) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/**
 * Lightweight, safe syntax highlighter producing escaped HTML spans.
 */
const KEYWORDS = /\b(const|let|var|function|return|import|export|from|default|class|extends|new|async|await|try|catch|finally|throw|if|else|switch|case|break|continue|for|while|of|in|true|false|null|undefined|def|elif|pass|with|as|lambda|yield|pub|fn|struct|enum|impl|match|type|interface|package|func|go|defer|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|JOIN)\b/g;

export function highlightCode(rawLine, filePath = '') {
  if (rawLine === null || rawLine === undefined) return '';
  const line = String(rawLine);
  const ext = (filePath || '').split('.').pop()?.toLowerCase() || '';
  if (['md', 'txt', 'csv'].includes(ext)) return escapeHtml(line);

  // Single-pass tokenizer avoids re-matching inside emitted HTML tags
  const tokenRe = /(\/\/.*$|#.*$|--\s.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b(?:const|let|var|function|return|import|export|from|default|class|extends|new|async|await|try|catch|finally|throw|if|else|switch|case|break|continue|for|while|of|in|true|false|null|undefined|def|elif|pass|with|as|lambda|yield|pub|fn|struct|enum|impl|match|type|interface|package|func|go|defer)\b)/g;
  void KEYWORDS;

  let out = '';
  let last = 0;
  let m;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) out += escapeHtml(line.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('//') || (tok.startsWith('#') && !['js', 'ts', 'jsx', 'tsx', 'css', 'json'].includes(ext)) || tok.startsWith('-- ')) {
      out += `<span class="tok-cmt">${escapeHtml(tok)}</span>`;
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      out += `<span class="tok-str">${escapeHtml(tok)}</span>`;
    } else if (/^\d/.test(tok)) {
      out += `<span class="tok-num">${escapeHtml(tok)}</span>`;
    } else {
      out += `<span class="tok-kw">${escapeHtml(tok)}</span>`;
    }
    last = m.index + tok.length;
  }
  if (last < line.length) out += escapeHtml(line.slice(last));
  return out;
}

export function toast(message, type = 'info', durationMs = 3400) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 200ms ease';
    setTimeout(() => el.remove(), 220);
  }, durationMs);
}
