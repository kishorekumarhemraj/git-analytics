/**
 * Shared date/time filter parsing and commit-filtering helpers.
 * All timestamps are Unix epoch seconds matching Git's committer timestamp (`%ct`).
 */

const UNIX_SECONDS_RE = /^\d{9,11}$/;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_NO_SEC_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?:Z|[+-]\d{2}:?\d{2})?$/i;
const DATE_TIME_SEC_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function normalizeDateTimeString(str) {
  return str.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
}

function isValidClockTime(hour, minute, second = 0) {
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

/**
 * Parses a date or date/time bound into Unix epoch seconds.
 * Returns:
 * - `null` when empty/missing
 * - integer Unix seconds when valid
 * - `NaN` when non-empty and invalid
 *
 * Semantics:
 * - Date-only `YYYY-MM-DD`: `since` = 00:00:00Z, `until` = 23:59:59Z
 * - Minute precision `YYYY-MM-DDTHH:MM[TZ]`: `since` = :00, `until` = :59
 * - Second precision `YYYY-MM-DDTHH:MM:SS[.sss][TZ]`: exact second (floored)
 * - Numeric Unix seconds (9-11 digits): exact second
 */
export function parseDateTimeBound(raw, bound = 'since', { allowLoose = false } = {}) {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;

  if (UNIX_SECONDS_RE.test(str)) {
    return Number(str);
  }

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
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    if (!isValidCalendarDate(y, mo, d) || !isValidClockTime(hh, mm)) return Number.NaN;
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
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    const ss = Number(m[6]);
    if (!isValidCalendarDate(y, mo, d) || !isValidClockTime(hh, mm, ss)) return Number.NaN;
    const ms = Date.parse(normalizeDateTimeString(str));
    if (Number.isNaN(ms)) return Number.NaN;
    return Math.floor(ms / 1000);
  }

  if (allowLoose) {
    const ms = Date.parse(str);
    if (!Number.isNaN(ms)) {
      const base = Math.floor(ms / 1000);
      const hasTime = /\d{1,2}:\d{2}/.test(str);
      return bound === 'until' && !hasTime ? base + 86399 : base;
    }
  }

  return Number.NaN;
}

/**
 * Parses `since`/`until` (also accepts `from`/`to` aliases when `allowAliases` is true)
 * from URLSearchParams or a plain object. Throws 400 error on invalid input or inverted range.
 */
export function parseDateFilterParams(source) {
  const get = (k) => {
    if (!source) return null;
    if (typeof source.get === 'function') return source.get(k);
    return source[k] ?? null;
  };

  const sinceRaw = get('since');
  const untilRaw = get('until');
  const since = parseDateTimeBound(sinceRaw, 'since');
  const until = parseDateTimeBound(untilRaw, 'until');

  if (since !== null && Number.isNaN(since)) {
    const err = new Error('Invalid "since" date/time filter. Use ISO 8601 (e.g. 2026-01-15T14:30:00Z) or YYYY-MM-DD.');
    err.statusCode = 400;
    throw err;
  }
  if (until !== null && Number.isNaN(until)) {
    const err = new Error('Invalid "until" date/time filter. Use ISO 8601 (e.g. 2026-01-15T14:30:00Z) or YYYY-MM-DD.');
    err.statusCode = 400;
    throw err;
  }
  if (since !== null && until !== null && since > until) {
    const err = new Error('Invalid date/time range: "since" must be earlier than or equal to "until".');
    err.statusCode = 400;
    throw err;
  }

  return {
    since,
    until,
    sinceRaw: sinceRaw ? String(sinceRaw).trim() : null,
    untilRaw: untilRaw ? String(untilRaw).trim() : null,
    active: since !== null || until !== null
  };
}

export function getCommitTimestamp(commit) {
  if (!commit) return 0;
  if (typeof commit.commitTime === 'number' && commit.commitTime > 0) return commit.commitTime;
  const ms = Date.parse(commit.commitDate || commit.authorDate || '');
  return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
}

export function getIsoTimestamp(isoStr) {
  if (!isoStr) return null;
  const ms = Date.parse(isoStr);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

export function isTimestampInRange(unixSec, filter) {
  if (!filter || !filter.active) return true;
  if (unixSec === null || unixSec === undefined || Number.isNaN(unixSec)) return false;
  if (filter.since !== null && unixSec < filter.since) return false;
  if (filter.until !== null && unixSec > filter.until) return false;
  return true;
}

export function filterCommitsByDate(commits, filter) {
  if (!Array.isArray(commits) || !filter || !filter.active) return commits || [];
  return commits.filter(c => isTimestampInRange(getCommitTimestamp(c), filter));
}

export function mergeDateBounds(a, b) {
  const sinceA = a?.since ?? null;
  const sinceB = b?.since ?? null;
  const untilA = a?.until ?? null;
  const untilB = b?.until ?? null;

  let since = null;
  if (sinceA !== null && sinceB !== null) since = Math.max(sinceA, sinceB);
  else since = sinceA ?? sinceB;

  let until = null;
  if (untilA !== null && untilB !== null) until = Math.min(untilA, untilB);
  else until = untilA ?? untilB;

  return {
    since,
    until,
    active: since !== null || until !== null
  };
}

export function buildGitDateArgs(filter) {
  if (!filter || !filter.active) return [];
  const args = [];
  if (filter.since !== null) args.push(`--since=@${filter.since}`);
  if (filter.until !== null) args.push(`--until=@${filter.until}`);
  return args;
}

export function formatDateFilterMeta(filter) {
  if (!filter || !filter.active) {
    return { active: false, since: null, until: null, sinceTs: null, untilTs: null };
  }
  return {
    active: true,
    since: filter.since !== null ? new Date(filter.since * 1000).toISOString() : null,
    until: filter.until !== null ? new Date(filter.until * 1000).toISOString() : null,
    sinceTs: filter.since,
    untilTs: filter.until
  };
}
