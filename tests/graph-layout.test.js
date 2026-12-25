import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applySemanticZoom, buildDag, getAncestors, getDescendants, orderCommits } from '../public/js/graph/graph-engine.js';
import { computeGraphLayout } from '../public/js/graph/layout-engine.js';

function makeCommit(sha, parents = [], time = 100, subject = 'msg') {
  return {
    sha: sha.padEnd(40, '0'),
    parents: parents.map(p => p.padEnd(40, '0')),
    authorName: 'Dev',
    authorEmail: 'dev@test',
    authorDate: new Date(time * 1000).toISOString(),
    commitDate: new Date(time * 1000).toISOString(),
    commitTime: time,
    subject
  };
}

describe('graph-engine and deterministic layout', () => {
  it('handles merges, octopus merges, and disconnected root histories deterministically', () => {
    const cRoot1 = makeCommit('1', [], 10, 'Root 1');
    const cA = makeCommit('2', ['1'], 20, 'Branch A');
    const cB = makeCommit('3', ['1'], 30, 'Branch B');
    const cC = makeCommit('4', ['1'], 40, 'Branch C');
    const cOctopus = makeCommit('5', ['2', '3', '4'], 50, 'Octopus merge');
    const cRoot2 = makeCommit('6', [], 60, 'Unrelated Root 2');
    const cMergeUnrel = makeCommit('7', ['5', '6'], 70, 'Merge unrelated history');

    const commits = [cMergeUnrel, cRoot2, cOctopus, cC, cB, cA, cRoot1];
    const refs = [{ kind: 'local', name: 'trunk', targetSha: cMergeUnrel.sha }];
    const dag = buildDag(commits, refs, cMergeUnrel.sha, [], 'trunk');
    const ordered = orderCommits(commits, 'topo');

    // Every child must appear before its parents in topo order
    const pos = new Map(ordered.map((c, i) => [c.sha, i]));
    for (const c of ordered) {
      for (const p of c.parents) {
        assert.ok(pos.get(c.sha) < pos.get(p), `Child ${c.sha} should appear before parent ${p}`);
      }
    }

    // Deterministic repeatability
    const layout1 = computeGraphLayout(ordered, dag.refsBySha, { orientation: 'vertical', density: 'normal' });
    const layout2 = computeGraphLayout(ordered, dag.refsBySha, { orientation: 'vertical', density: 'normal' });
    assert.deepEqual(
      layout1.nodes.map(n => ({ sha: n.sha, row: n.row, col: n.col, color: n.color })),
      layout2.nodes.map(n => ({ sha: n.sha, row: n.row, col: n.col, color: n.color }))
    );

    // Ancestor & descendant queries
    const anc = getAncestors(dag, cOctopus.sha);
    assert.ok(anc.has(cRoot1.sha));
    assert.ok(!anc.has(cRoot2.sha));

    const desc = getDescendants(dag, cB.sha);
    assert.ok(desc.has(cOctopus.sha));
    assert.ok(desc.has(cMergeUnrel.sha));
    assert.ok(!desc.has(cA.sha));
  });

  it('semantic zoom L1 collapses linear chains accurately without dropping topology or counts', () => {
    const c1 = makeCommit('a1', [], 1, 'Root');
    const c2 = makeCommit('a2', ['a1'], 2, 'Step 2');
    const c3 = makeCommit('a3', ['a2'], 3, 'Step 3');
    const c4 = makeCommit('a4', ['a3'], 4, 'Step 4');
    const c5 = makeCommit('a5', ['a4'], 5, 'Tag v1');
    const commits = [c5, c4, c3, c2, c1];
    const refs = [{ kind: 'tag', name: 'v1.0.0', targetSha: c5.sha }];
    const dag = buildDag(commits, refs, c5.sha);
    const ordered = orderCommits(commits, 'topo');
    const proj = applySemanticZoom(ordered, dag, 1, false);

    assert.equal(proj.length, 2); // Only tag v1 + root remain
    assert.equal(proj[0].collapsedBelow, 3); // 3 hidden commits explicitly counted
    assert.deepEqual(proj[0].parents, [c1.sha]); // Exact parent reachability preserved
  });
});
