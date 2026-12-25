/**
 * Pure date/time filter utilities (DOM-free and safe to import in Node unit tests).
 */

const UNIX_SECONDS_RE = /^\d{9,11}$/;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_NO_SEC_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?:Z|[+-]\d{2}:?\d{2})?$/i;
const DATE_TIME_SEC_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

function normalizeDateTimeString(str) {
  return str.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
}

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function parseBoundToSeconds(raw, bound = 'since') {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;

  if (UNIX_SECONDS_RE.test(str)) return Number(str);

  let m = str.match(DATE_ONLY_RE);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (!isValidCalendarDate(y, mo, d)) return Number.NaN;
    const base = Math.floor(Date.UTC(y, mo - 1, d) / 1000);
    return bound === 'until' ? base + 86399 : base;
  }

  m = str.match(DATE_TIME_NO_SEC_RE);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (!isValidCalendarDate(y, mo, d)) return Number.NaN;
    const ms = Date.parse(normalizeDateTimeString(str));
    if (Number.isNaN(ms)) return Number.NaN;
    const base = Math.floor(ms / 1000);
    return bound === 'until' ? base + 59 : base;
  }

  m = str.match(DATE_TIME_SEC_RE);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (!isValidCalendarDate(y, mo, d)) return Number.NaN;
    const ms = Date.parse(normalizeDateTimeString(str));
    return Number.isNaN(ms) ? Number.NaN : Math.floor(ms / 1000);
  }

  return Number.NaN;
}

export function hasDateFilter(df) {
  return Boolean(df && ((df.since && String(df.since).trim()) || (df.until && String(df.until).trim())));
}

export function parseDateFilterRange(df) {
  const sinceTs = parseBoundToSeconds(df?.since ?? null, 'since');
  const untilTs = parseBoundToSeconds(df?.until ?? null, 'until');

  if (sinceTs !== null && Number.isNaN(sinceTs)) {
    return { sinceTs: null, untilTs: null, active: true, valid: false, error: 'Invalid "From" date/time' };
  }
  if (untilTs !== null && Number.isNaN(untilTs)) {
    return { sinceTs: null, untilTs: null, active: true, valid: false, error: 'Invalid "To" date/time' };
  }
  if (sinceTs !== null && untilTs !== null && sinceTs > untilTs) {
    return { sinceTs, untilTs, active: true, valid: false, error: '"From" must be before "To"' };
  }
  return {
    sinceTs,
    untilTs,
    active: sinceTs !== null || untilTs !== null,
    valid: true,
    error: null
  };
}

export function filterCommitsByDateRange(commits, df) {
  if (!Array.isArray(commits)) return [];
  const range = parseDateFilterRange(df);
  if (!range.active) return commits;
  if (!range.valid) return [];
  return commits.filter(c => {
    let ts = c.commitTime > 0 ? c.commitTime : 0;
    if (!ts) {
      const ms = Date.parse(c.commitDate || c.authorDate || '');
      ts = Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
    }
    if (range.sinceTs !== null && ts < range.sinceTs) return false;
    if (range.untilTs !== null && ts > range.untilTs) return false;
    return true;
  });
}

export function isIsoInDateRange(isoStr, df) {
  const range = parseDateFilterRange(df);
  if (!range.active) return true;
  if (!range.valid) return false;
  if (!isoStr) return false;
  const ms = Date.parse(isoStr);
  if (Number.isNaN(ms)) return false;
  const ts = Math.floor(ms / 1000);
  if (range.sinceTs !== null && ts < range.sinceTs) return false;
  if (range.untilTs !== null && ts > range.untilTs) return false;
  return true;
}

export function buildDateQueryParams(df, extra = {}) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  if (df?.since) params.set('since', String(df.since).trim());
  if (df?.until) params.set('until', String(df.until).trim());
  return params;
}

export function buildDateQueryString(df, extra = {}) {
  const qs = buildDateQueryParams(df, extra).toString();
  return qs ? `?${qs}` : '';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function isoToLocalInput(iso) {
  if (!iso) return '';
  const trimmed = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00`;
  }
  const ms = Date.parse(normalizeDateTimeString(trimmed));
  if (Number.isNaN(ms)) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function localInputToIso(val, bound = 'since') {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;

  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(normalizeDateTimeString(trimmed));
    return Number.isNaN(ms) ? null : new Date(ms).toISOString().replace('.000Z', 'Z');
  }

  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) {
    const dm = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!dm) return null;
    const y = Number(dm[1]);
    const mo = Number(dm[2]);
    const d = Number(dm[3]);
    if (y < 1970) return null;
    const dt = bound === 'until'
      ? new Date(y, mo - 1, d, 23, 59, 59)
      : new Date(y, mo - 1, d, 0, 0, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return dt.toISOString().replace('.000Z', 'Z');
  }

  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = m[6] !== undefined ? Number(m[6]) : (bound === 'until' ? 59 : 0);
  if (y < 1970) return null;
  const dt = new Date(y, mo - 1, d, hh, mm, ss);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt.toISOString().replace('.000Z', 'Z');
}
