import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildDateQueryString,
  filterCommitsByDateRange,
  hasDateFilter,
  isoToLocalInput,
  isIsoInDateRange,
  localInputToIso,
  parseDateFilterRange
} from '../public/js/date-filter-utils.js';
import {
  buildGitDateArgs,
  filterCommitsByDate,
  formatDateFilterMeta,
  mergeDateBounds,
  parseDateFilterParams,
  parseDateTimeBound
} from '../server/date-filter.js';
import { generateRichRepo } from '../server/demo-generator.js';
import { createGitAnalyticsServer } from '../server/index.js';
import { parseSearchQuery } from '../server/search-engine.js';

describe('date/time filter utilities (server & client)', () => {
  it('parses date-only, minute-precision, second-precision, timezone offsets, and unix seconds', () => {
    // Date-only bounds cover the full UTC day
    assert.equal(parseDateTimeBound('2026-01-15', 'since'), Math.floor(Date.UTC(2026, 0, 15, 0, 0, 0) / 1000));
    assert.equal(parseDateTimeBound('2026-01-15', 'until'), Math.floor(Date.UTC(2026, 0, 15, 23, 59, 59) / 1000));

    // Minute-precision until expands to :59, since starts at :00
    assert.equal(parseDateTimeBound('2026-01-15T14:30Z', 'since'), Math.floor(Date.UTC(2026, 0, 15, 14, 30, 0) / 1000));
    assert.equal(parseDateTimeBound('2026-01-15T14:30Z', 'until'), Math.floor(Date.UTC(2026, 0, 15, 14, 30, 59) / 1000));

    // Second-precision with timezone offset (both +HH:MM and +HHMM)
    const exactUtc = Math.floor(Date.UTC(2026, 0, 15, 9, 0, 12) / 1000);
    assert.equal(parseDateTimeBound('2026-01-15T14:30:12+05:30', 'since'), exactUtc);
    assert.equal(parseDateTimeBound('2026-01-15T14:30:12+05:30', 'until'), exactUtc);
    assert.equal(parseDateTimeBound('2026-01-15T14:30:12+0530', 'until'), exactUtc);

    // Unix epoch seconds
    assert.equal(parseDateTimeBound(String(exactUtc), 'since'), exactUtc);

    // Empty / invalid
    assert.equal(parseDateTimeBound('', 'since'), null);
    assert.ok(Number.isNaN(parseDateTimeBound('2026-02-31', 'since')));
    assert.ok(Number.isNaN(parseDateTimeBound('not-a-date', 'since')));
  });

  it('validates inverted ranges and malformed params in parseDateFilterParams', () => {
    const ok = parseDateFilterParams(new URLSearchParams('since=2026-01-15T10:00:00Z&until=2026-01-15T12:00:00Z'));
    assert.equal(ok.active, true);
    assert.equal(ok.since < ok.until, true);
    assert.deepEqual(buildGitDateArgs(ok), [`--since=@${ok.since}`, `--until=@${ok.until}`]);
    assert.equal(formatDateFilterMeta(ok).since, '2026-01-15T10:00:00.000Z');

    assert.throws(
      () => parseDateFilterParams(new URLSearchParams('since=2026-02-01T00:00:00Z&until=2026-01-01T00:00:00Z')),
      /earlier than or equal/i
    );
    assert.throws(
      () => parseDateFilterParams(new URLSearchParams('since=bad-date')),
      /Invalid "since"/i
    );
  });

  it('preserves exact times in parseSearchQuery before:/after: tokens', () => {
    const q = parseSearchQuery('after:2026-01-15T10:00:00Z before:2026-01-15T10:05:10Z fix');
    assert.equal(q.after, Math.floor(Date.UTC(2026, 0, 15, 10, 0, 0) / 1000));
    assert.equal(q.before, Math.floor(Date.UTC(2026, 0, 15, 10, 5, 10) / 1000));
    assert.deepEqual(q.text, ['fix']);

    const merged = mergeDateBounds(
      { since: 1000, until: 5000 },
      { since: 2000, until: 4000 }
    );
    assert.equal(merged.since, 2000);
    assert.equal(merged.until, 4000);
  });

  it('keeps client date-filter-utils consistent with server filtering', () => {
    const commits = [
      { sha: '1', commitTime: 1768471200, commitDate: '2026-01-15T10:00:00Z' },
      { sha: '2', commitTime: 1768471500, commitDate: '2026-01-15T10:05:00Z' },
      { sha: '3', commitTime: 1768471800, commitDate: '2026-01-15T10:10:00Z' }
    ];
    const df = { since: '2026-01-15T10:02:00Z', until: '2026-01-15T10:08:00Z' };
    assert.equal(hasDateFilter(df), true);
    assert.equal(parseDateFilterRange(df).valid, true);
    assert.deepEqual(filterCommitsByDateRange(commits, df).map(c => c.sha), ['2']);
    assert.deepEqual(
      filterCommitsByDate(commits, parseDateFilterParams(df)).map(c => c.sha),
      ['2']
    );
    assert.equal(isIsoInDateRange('2026-01-15T10:05:00Z', df), true);
    assert.equal(isIsoInDateRange('2026-01-15T10:09:00Z', df), false);
    assert.equal(buildDateQueryString(df, { limit: 10 }), '?limit=10&since=2026-01-15T10%3A02%3A00Z&until=2026-01-15T10%3A08%3A00Z');

    // Local input round-trip
    const local = isoToLocalInput('2026-01-15T10:05:30Z');
    assert.equal(localInputToIso(local, 'since'), '2026-01-15T10:05:30Z');
    assert.equal(localInputToIso('2026-01-15T10:05:30Z', 'since'), '2026-01-15T10:05:30Z');
    assert.equal(localInputToIso('0026-01-15T10:00:00', 'since'), null);
  });

  it('filters commit-count, overview, graph, hotspots, branches, tags, contributors, compare, search, file-history, time-machine, and exports over HTTP', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'git-analytics-df-'));
    const repoDir = path.join(tmp, 'repo');
    const prevDataDir = process.env.GIT_ANALYTICS_DATA_DIR;
    process.env.GIT_ANALYTICS_DATA_DIR = path.join(tmp, 'data');

    let srv;
    try {
      generateRichRepo(repoDir);
      srv = await createGitAnalyticsServer({ port: 0, host: '127.0.0.1' });
      const base = `http://127.0.0.1:${srv.port}`;

      const getJson = async (p) => {
        const res = await fetch(`${base}${p}`);
        const body = await res.json();
        return { status: res.status, body };
      };

      const sess = await getJson('/api/session');
      const openRes = await fetch(`${base}/api/repos/open`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Git-Analytics-CSRF': sess.body.csrfToken
        },
        body: JSON.stringify({ path: repoDir, authorize: true })
      });
      const { repo } = await openRes.json();

      // Load full graph to choose exact midpoint commit timestamp
      const fullGraph = (await getJson(`/api/repos/${repo.id}/graph?limit=500`)).body;
      const sortedTimes = fullGraph.commits.map(c => c.commitTime).sort((a, b) => a - b);
      const midTs = sortedTimes[Math.floor(sortedTimes.length / 2)];
      const sinceIso = new Date(midTs * 1000).toISOString();
      const expectedCount = fullGraph.commits.filter(c => c.commitTime >= midTs).length;
      assert.ok(expectedCount > 0 && expectedCount < fullGraph.commits.length, 'Midpoint should split history strictly');

      const qs = `since=${encodeURIComponent(sinceIso)}`;

      const countRes = await getJson(`/api/repos/${repo.id}/commit-count?${qs}`);
      assert.equal(countRes.status, 200);
      assert.equal(countRes.body.count, expectedCount);
      assert.equal(countRes.body.totalIndexed, fullGraph.commits.length);

      const ovRes = await getJson(`/api/repos/${repo.id}/overview?${qs}`);
      assert.equal(ovRes.status, 200);
      assert.equal(ovRes.body.overview.totalCommits, expectedCount);
      assert.equal(ovRes.body.overview.totalIndexedCommits, fullGraph.commits.length);
      assert.equal(ovRes.body.overview.dateFilter.active, true);

      const hsRes = await getJson(`/api/repos/${repo.id}/hotspots?${qs}`);
      assert.equal(hsRes.status, 200);
      assert.equal(hsRes.body.filtered, true);
      assert.equal(hsRes.body.matchedCommits, expectedCount);

      const gRes = await getJson(`/api/repos/${repo.id}/graph?${qs}`);
      assert.equal(gRes.status, 200);
      assert.equal(gRes.body.totalCommits, expectedCount);
      assert.equal(gRes.body.totalUnfilteredCommits, fullGraph.commits.length);

      const tagsRes = await getJson(`/api/repos/${repo.id}/tags?${qs}`);
      assert.equal(tagsRes.status, 200);
      assert.equal(tagsRes.body.commitsInRange, expectedCount);
      assert.ok(tagsRes.body.tags.length < tagsRes.body.totalTagsUnfiltered);

      const brRes = await getJson(`/api/repos/${repo.id}/branches?${qs}`);
      assert.equal(brRes.status, 200);
      assert.equal(brRes.body.totalCommitsInRange, expectedCount);
      const mainBr = brRes.body.branches.find(b => b.name === 'main');
      assert.ok(mainBr && typeof mainBr.commitsInRange === 'number' && mainBr.commitsInRange > 0);

      const contribRes = await getJson(`/api/repos/${repo.id}/contributors?${qs}`);
      assert.equal(contribRes.status, 200);
      assert.equal(contribRes.body.totalCommits, expectedCount);
      const sumContrib = contribRes.body.contributors.reduce((s, c) => s + c.commits, 0);
      assert.equal(sumContrib, expectedCount);

      const cmpRes = await getJson(`/api/repos/${repo.id}/compare?from=v0.1.0&to=v2.0.0&${qs}`);
      assert.equal(cmpRes.status, 200);
      assert.ok(cmpRes.body.commitCount <= cmpRes.body.unfilteredCommitCount);
      assert.equal(cmpRes.body.dateFilter.active, true);

      const searchRes = await getJson(`/api/repos/${repo.id}/search?q=&${qs}`);
      assert.equal(searchRes.status, 200);
      assert.equal(searchRes.body.totalMatches, expectedCount);

      const fhFull = (await getJson(`/api/repos/${repo.id}/file-history?path=src/auth/token.js`)).body;
      const fhFiltered = (await getJson(`/api/repos/${repo.id}/file-history?path=src/auth/token.js&${qs}`)).body;
      assert.equal(fhFiltered.totalCommitsUnfiltered, fhFull.commits.length);
      assert.ok(fhFiltered.commits.length <= fhFull.commits.length);

      const tmRes = await getJson(`/api/repos/${repo.id}/time-machine?${qs}`);
      assert.equal(tmRes.status, 200);
      assert.equal(tmRes.body.dateFilter.active, true);
      assert.ok(tmRes.body.totalReachableInRange <= tmRes.body.totalReachableInIndex);

      // Exports include filtered commit count & scope metadata
      const jsonExport = await (await fetch(`${base}/api/repos/${repo.id}/export/commits.json?${qs}`)).json();
      assert.equal(jsonExport.scope.commitCount, expectedCount);
      assert.equal(jsonExport.scope.dateFilter.since, sinceIso);

      const csvExport = await (await fetch(`${base}/api/repos/${repo.id}/export/metrics.csv?${qs}`)).text();
      assert.ok(csvExport.includes('Date/Time Filter'));

      const mdExport = await (await fetch(`${base}/api/repos/${repo.id}/export/release-report.md?from=v0.1.0&to=v2.0.0&${qs}`)).text();
      assert.ok(mdExport.includes('Date/Time filter:'));

      // Invalid range returns 400
      const badRes = await getJson(`/api/repos/${repo.id}/commit-count?since=2026-12-01T00:00:00Z&until=2026-01-01T00:00:00Z`);
      assert.equal(badRes.status, 400);
    } finally {
      if (srv) await srv.close();
      if (prevDataDir === undefined) delete process.env.GIT_ANALYTICS_DATA_DIR;
      else process.env.GIT_ANALYTICS_DATA_DIR = prevDataDir;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
