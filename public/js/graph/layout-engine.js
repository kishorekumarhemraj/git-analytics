/**
 * Deterministic, topology-aware DAG lane layout engine.
 * ZERO randomness — identical commit topology always produces identical lanes & colors.
 *
 * Supports:
 * - Linear history, branch divergence, branch convergence
 * - Regular merges & multi-parent octopus merges
 * - Disconnected / unrelated root histories
 * - Vertical commit-row layout & horizontal evolution timeline layout
 * - Minimal edge crossings via first-parent lane continuity & deterministic free-slot reuse
 */

export const LANE_COLORS = [
  '#6366F1', // Indigo
  '#06B6D4', // Cyan
  '#22C55E', // Green
  '#A855F7', // Purple
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#3B82F6', // Blue
  '#14B8A6', // Teal
  '#F97316', // Orange
  '#84CC16', // Lime
  '#E879F9', // Fuchsia
  '#EF4444'  // Red
];

function nextColor(colorCursor) {
  return LANE_COLORS[colorCursor % LANE_COLORS.length];
}

/**
 * Computes deterministic lane indices, node positions, and typed edge connections.
 *
 * Each node gets: { row, col, color, commit, isAggregated, collapsedBelow, kind, refs, mrs }
 * Each edge gets: { fromRow, fromCol, toRow, toCol, color, isFirstParent, isMerge, isOctopus, fromSha, toSha, collapsedCount }
 */
export function computeGraphLayout(nodes, refsBySha = new Map(), {
  orientation = 'vertical',
  density = 'normal',
  mrByCommit = new Map()
} = {}) {
  const rowHeight = density === 'compact' ? 30 : density === 'comfortable' ? 46 : 38;
  const colSpacing = density === 'compact' ? 18 : density === 'comfortable' ? 28 : 22;
  const horizSpacing = density === 'compact' ? 62 : density === 'comfortable' ? 104 : 80;
  const horizLaneSpacing = density === 'compact' ? 26 : density === 'comfortable' ? 42 : 34;

  // Map active lanes: laneIndex -> { sha, color } | null
  const lanes = [];
  const rowBySha = new Map();
  let colorSeq = 0;

  for (let i = 0; i < nodes.length; i++) {
    rowBySha.set(nodes[i].sha, i);
  }

  const findFreeLane = () => {
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === null) return i;
    }
    lanes.push(null);
    return lanes.length - 1;
  };

  const layoutNodes = new Array(nodes.length);
  const edges = [];
  let maxCol = 0;

  for (let row = 0; row < nodes.length; row++) {
    const node = nodes[row];
    const sha = node.sha;

    // 1. Find all active lanes expecting this commit SHA
    const matchingLanes = [];
    for (let l = 0; l < lanes.length; l++) {
      if (lanes[l] && lanes[l].sha === sha) matchingLanes.push(l);
    }

    let col;
    let color;

    if (matchingLanes.length > 0) {
      // Primary lane is the leftmost expecting lane (keeps main trunk anchored left!)
      col = matchingLanes[0];
      color = lanes[col].color;

      // Collapse any extra converging lanes cleanly
      for (let k = 1; k < matchingLanes.length; k++) {
        lanes[matchingLanes[k]] = null;
      }
    } else {
      // New branch tip or disconnected root tip
      col = findFreeLane();
      const refs = refsBySha.get(sha) || [];
      if (refs.some(r => r.isDefault)) {
        color = '#22C55E'; // Reliable green for default branch
      } else {
        color = nextColor(colorSeq++);
      }
      lanes[col] = { sha, color };
    }

    if (col > maxCol) maxCol = col;

    // Snapshot active pass-through lanes at this row (excluding current node)
    const visibleParents = node.parents.filter(p => rowBySha.has(p));

    // Free current node's slot before allocating parents
    const inheritedColor = color;
    lanes[col] = null;

    // 2. Allocate lanes for each parent deterministically
    const parentAssignments = [];
    for (let pIdx = 0; pIdx < visibleParents.length; pIdx++) {
      const pSha = visibleParents[pIdx];
      // Does another lane already track this parent?
      const existingLane = lanes.findIndex(entry => entry && entry.sha === pSha);

      let pCol;
      let pColor;

      if (pIdx === 0) {
        // First parent tries to stay on the current node's lane for straight trunk continuity
        if (existingLane !== -1) {
          pCol = existingLane;
          pColor = lanes[existingLane].color;
        } else {
          pCol = col;
          pColor = inheritedColor;
          lanes[pCol] = { sha: pSha, color: pColor };
        }
      } else {
        // Secondary / octopus parents
        if (existingLane !== -1) {
          pCol = existingLane;
          pColor = lanes[existingLane].color;
        } else {
          pCol = findFreeLane();
          pColor = nextColor(colorSeq++);
          lanes[pCol] = { sha: pSha, color: pColor };
        }
      }

      if (pCol > maxCol) maxCol = pCol;
      parentAssignments.push({ pSha, pCol, pColor, pIdx });
    }

    // 3. Emit edges from this node to its parents
    for (const pa of parentAssignments) {
      const toRow = rowBySha.get(pa.pSha);
      if (toRow === undefined) continue;
      const isMerge = visibleParents.length >= 2 && pa.pIdx > 0;
      const edgeColor = isMerge ? pa.pColor : inheritedColor;
      edges.push({
        fromRow: row,
        fromCol: col,
        toRow,
        toCol: pa.pCol,
        color: edgeColor,
        isFirstParent: pa.pIdx === 0,
        isMerge,
        isOctopus: visibleParents.length >= 3,
        fromSha: sha,
        toSha: pa.pSha,
        collapsedCount: pa.pIdx === 0 ? (node.collapsedBelow || 0) : 0
      });
    }

    // Trim trailing null lanes so lane count stays compact
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
    }

    layoutNodes[row] = {
      row,
      col,
      color: inheritedColor,
      sha,
      commit: node,
      kind: node.kind || 'commit',
      isAggregated: Boolean(node.isAggregated),
      aggregatedCount: node.aggregatedCount || 1,
      collapsedBelow: node.collapsedBelow || 0,
      refs: refsBySha.get(sha) || [],
      mrs: mrByCommit.get(sha) || node.mergeRequests || [],
      // Precomputed base coordinates in unscaled world space
      vx: col * colSpacing,
      vy: row * rowHeight,
      hx: row * horizSpacing,
      hy: col * horizLaneSpacing
    };
  }

  return {
    nodes: layoutNodes,
    edges,
    maxCol,
    rowBySha,
    orientation,
    metrics: {
      rowHeight,
      colSpacing,
      horizSpacing,
      horizLaneSpacing,
      graphLaneWidth: (maxCol + 1) * colSpacing + 28,
      totalVerticalHeight: nodes.length * rowHeight + 48,
      totalHorizontalWidth: nodes.length * horizSpacing + 120,
      totalHorizontalHeight: (maxCol + 1) * horizLaneSpacing + 160
    }
  };
}
