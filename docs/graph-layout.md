# Deterministic Graph Layout Algorithm

Git Analytics never uses a force-directed or randomized layout for commit history. Both `orderCommits` (`public/js/graph/graph-engine.js`) and `computeGraphLayout` (`public/js/graph/layout-engine.js`) are 100% deterministic: identical commit graphs always yield identical rows, lanes, and colors.

## Step 1: Ordering (`orderCommits`)

- **Topological (`topo`)**: Kahn's algorithm enforcing the strict DAG invariant that every child appears before all of its parents. Ties break deterministically by commit timestamp descending, then SHA. First-parent edges receive stack priority so primary development lines remain contiguous and straight.
- **Chronological (`chrono`)**: Ordered by commit timestamp descending with SHA tie-breaking, while preserving exact parent-child edges even when timestamps skew across branches.

## Step 2: Semantic Zoom Projection (`applySemanticZoom`)

- **Level 1 (Milestones)**: Retains HEAD, root commits, merge/octopus commits, tagged commits, and primary branch tips. Intermediate single-parent chains are collapsed while maintaining exact ancestor connectivity and recording the exact `collapsedBelow` count on edges and badges.
- **Level 2 (Merge Requests / Merges)**: Retains all refs, tags, merges, roots, and provider MR-linked commits.
- **Level 3 (Commits)**: Renders every indexed commit.
- **Level 4 (Change Inspection)**: Focuses the selected commit's changed files and diffs in the contextual inspector.

## Step 3: Topology-Aware Lane Assignment (`computeGraphLayout`)

1. Maintain an array `lanes[]` representing expected commit SHAs and stable lane colors.
2. For each commit row:
   - Locate all active lanes expecting `commit.sha`.
   - Choose the leftmost matching lane as the node's column (keeping primary trunks anchored left) and close any duplicate converging lanes.
   - If no lane expects `commit.sha` (new branch tip or disconnected root history), assign the lowest free lane slot deterministically.
   - Assign the **first parent** to continue on the node's own column when unoccupied.
   - Assign secondary and **octopus** parents to existing lanes tracking them, or to the lowest free lane slots.
3. Trim trailing `null` lanes after each row to keep lane width minimal.

## Step 4: Virtualized Rendering

The Canvas 2D renderer computes `[startRow, endRow]` (vertical) or `[startIdx, endIdx]` (horizontal) from scroll position and viewport size, drawing only visible nodes and intersecting edges. Crossing edges receive a subtle background casing stroke for clarity. Node glyphs encode topology by shape as well as color (circle, double-ring merge, numbered hexagon octopus merge, hollow square root, dashed halo HEAD, diamond tag pill).
