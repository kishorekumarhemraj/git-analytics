# Git Analytics — Repository Evolution Explorer

A fast, read-only, zero-dependency interactive application for exploring, visualizing, and understanding the complete evolution of any Git repository.

![Git Analytics Overview (Dark Theme)](docs/screenshots/overview-dark.png)

## Highlights

- **Graph-First Workspace**: Deterministic, topology-aware DAG lane layout rendered on a virtualized HiDPI HTML5 Canvas with Web Worker offloading, minimap, smooth curves, distinct node glyphs, and full-screen mode.
- **Dual Orientation & Ordering**: Switch effortlessly between the **Vertical Commit Graph** and the **Horizontal Repository Evolution Timeline**, in **Topological** or **Chronological** order.
- **4-Level Semantic Zoom**: Zoom seamlessly between **L1 Milestones**, **L2 Merge Requests / Merges**, **L3 Commits**, and **L4 Change Inspection** — aggregated edges always report exact collapsed commit counts without misrepresenting Git topology.
- **Complete Historical Intelligence**: Overview analytics & heatmap, Merge Requests (GitHub & GitLab + Enterprise/self-managed), Releases & Tags comparator, Branch explorer, Contributor insights (with `.mailmap` normalization & Privacy Mode), File Evolution (heuristic rename tracking + side-by-side syntax-highlighted diff viewer), read-only **Time Machine**, and Repository / Ref Comparison (with optional `git patch-id` equivalence analysis).
- **Structured Global Search**: Filter by `author:`, `branch:`, `tag:`, `release:`, `type:merge|octopus|root`, `file:`, `mr:`, `after:`, `before:`, SHA prefix, or message text.
- **Read-Only & Private by Design**: Never runs `commit`, `push`, `pull`, `fetch`, `rebase`, `reset`, `checkout`, or `gc`. Binds strictly to `127.0.0.1` with Origin/Host/CSRF checks, canonical path authorization, command-injection protection, and AES-256-GCM encrypted provider tokens.
- **Exports**: Graph as **SVG** or **PNG**, metrics as **CSV**, commits as **JSON**, and release comparisons as **Markdown**.
- **Zero External Dependencies**: Pure Node.js (`>=20`, native `node:sqlite` on Node `22.5+` with atomic JSON fallback), HTML5, CSS custom properties (Dark & Light themes), and Vanilla JS ES modules.

![Git Analytics Commit Graph & Inspector (Dark Theme)](docs/screenshots/graph-dark.png)

![Git Analytics Horizontal Evolution Timeline](docs/screenshots/timeline-dark.png)

![Git Analytics Commit Graph (Light Theme)](docs/screenshots/graph-light.png)

## Quick Start

Requires **Node.js 20+** (Node 22.5+/24 recommended for built-in SQLite cache) and **Git**.

```bash
npm start
```

Then open **http://127.0.0.1:4377** in your browser.

On first launch, click **Explore Demo Repository** to generate and explore a rich sample repository showcasing linear history, nested feature branches, fast-forward merges, regular merges, an octopus merge, unrelated root histories, annotated & lightweight tags, file renames, Unicode commit messages/files, and `.mailmap` normalization.

### Additional Commands

```bash
npm test              # Run automated unit, security, provider & Git integration tests
npm run bench         # Measure indexing, cache, search, layout & memory on 1K / 10K commit repos
npm run demo          # Pre-generate the demonstration repository in the app data directory
```

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl + K` | Command palette |
| `/` | Focus global search |
| `[` | Toggle left navigation sidebar |
| `T` | Toggle Dark / Light theme |
| `F` | Toggle full-screen graph |
| `R` | Refresh repository index |
| `Alt + ← / →` | Undoable back / forward navigation |
| `Esc` | Close modal, inspector, or full-screen mode |

## Documentation

- [Architecture](docs/architecture.md)
- [Git Data Model & Honesty Guarantees](docs/git-data-model.md)
- [Deterministic Graph Layout Algorithm](docs/graph-layout.md)
- [Local HTTP API Reference](docs/api.md)
- [Security & Privacy Model](docs/security.md)
- [Performance Benchmarks](docs/benchmarks.md)

## Known Limitations

- **Branch creation dates & deleted branches**: Git references do not record when a branch was created or preserve deleted branch names; Git Analytics explicitly never fabricates them.
- **Time Machine branch refs**: Present-day Git data cannot always reconstruct where branch pointers stood at an arbitrary historical commit.
- **Large repositories in browser**: Default graph payload loads 15,000 commits per slice (`GET /api/repos/:id/graph?limit=15000`); the backend streams up to 250,000 commits.
- **Future provider adapters**: GitHub, GitHub Enterprise, GitLab, and self-managed GitLab are implemented. Azure DevOps and Bitbucket are documented extension points on `BaseProviderAdapter`.
- **Node 24 SQLite warning**: Node.js `v24.14.1` currently emits an `ExperimentalWarning` for built-in `node:sqlite`.
- **File diff size cap**: Single file previews cap at 1 MB; diffs cap at 4 MB per request to keep the browser responsive.

## License

MIT
