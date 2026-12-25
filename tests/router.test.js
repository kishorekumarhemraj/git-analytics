import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildRouteUrl, parseRoute, VALID_VIEWS } from '../public/js/router.js';

describe('client-side router', () => {
  it('parses all canonical routes, aliases, and fallback', () => {
    for (const v of VALID_VIEWS) {
      assert.equal(parseRoute(`/${v}`).viewId, v);
      assert.equal(parseRoute(`/${v}/`).viewId, v);
    }
    assert.equal(parseRoute('/').viewId, 'overview');
    assert.equal(parseRoute('/prs').viewId, 'merge-requests');
    assert.equal(parseRoute('/file-evolution').viewId, 'files');
    assert.equal(parseRoute('/unknown-page').viewId, 'overview');
    assert.equal(parseRoute('/unknown-page').isFallback, true);
  });

  it('round-trips deep-link query params for graph, files, compare, and time-machine', () => {
    const uGraph = buildRouteUrl('graph', { initialSha: 'abc1234', initialGroupByMR: true }, 'deadbeef');
    assert.equal(uGraph, '/graph?repo=deadbeef&sha=abc1234&mr=1');
    const pGraph = parseRoute('/graph', '?repo=deadbeef&sha=abc1234&mr=1');
    assert.equal(pGraph.repoId, 'deadbeef');
    assert.equal(pGraph.opts.initialSha, 'abc1234');
    assert.equal(pGraph.opts.initialGroupByMR, true);

    const uFiles = buildRouteUrl('files', { initialFile: 'src/metrics/collector.js' }, 'repo1');
    assert.equal(parseRoute('/files', uFiles.split('?')[1]).opts.initialFile, 'src/metrics/collector.js');

    const uCmp = buildRouteUrl('compare', { initialFrom: 'v1.0.0', initialTo: 'v2.0.0' }, 'repo1');
    const pCmp = parseRoute('/compare', uCmp.split('?')[1]);
    assert.equal(pCmp.opts.initialFrom, 'v1.0.0');
    assert.equal(pCmp.opts.initialTo, 'v2.0.0');

    // Settings URL omits repo and date filter params
    assert.equal(buildRouteUrl('settings', { since: '2026-01-15T10:00:00Z' }, 'repo1'), '/settings');

    // Date/time filter round-trips across repo views
    const uOv = buildRouteUrl('overview', { since: '2026-01-15T10:00:00Z', until: '2026-02-01T12:30:00Z' }, 'repo1');
    const pOv = parseRoute('/overview', uOv.split('?')[1]);
    assert.equal(pOv.opts.since, '2026-01-15T10:00:00Z');
    assert.equal(pOv.opts.until, '2026-02-01T12:30:00Z');
  });
});
