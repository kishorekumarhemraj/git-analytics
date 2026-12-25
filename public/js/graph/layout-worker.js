/**
 * Web Worker running DAG construction, ordering, semantic zoom aggregation,
 * and deterministic lane layout off the main UI thread.
 */
import { applySemanticZoom, buildDag, orderCommits } from './graph-engine.js';
import { computeGraphLayout } from './layout-engine.js';

self.onmessage = (event) => {
  const { id, payload } = event.data;
  try {
    const t0 = performance.now();
    const {
      commits,
      refs,
      headSha,
      mergeRequests,
      defaultBranch,
      sortMode,
      semanticLevel,
      groupByMR,
      orientation,
      density
    } = payload;

    const dag = buildDag(commits, refs, headSha, mergeRequests, defaultBranch);
    const ordered = orderCommits(commits, sortMode || 'topo');
    const projected = applySemanticZoom(ordered, dag, semanticLevel || 3, Boolean(groupByMR));
    const layout = computeGraphLayout(projected, dag.refsBySha, {
      orientation: orientation || 'vertical',
      density: density || 'normal',
      mrByCommit: dag.mrByCommit
    });

    // Serialize minimal edge/node maps cleanly (Maps transfer natively via structured clone!)
    const layoutMs = Math.round((performance.now() - t0) * 100) / 100;
    self.postMessage({
      id,
      ok: true,
      result: {
        layout,
        layoutMs,
        rawCommitCount: commits.length,
        displayedCount: projected.length
      }
    });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
