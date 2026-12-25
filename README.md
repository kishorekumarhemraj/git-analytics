# Git Analytics

**Zero-dependency, read-only Git repository evolution explorer** — turn any repository's commit history into an interactive map with deterministic DAG layout, timeline scrubbing, semantic zoom, time machine, and exportable reports.

[![CI](https://github.com/kishorekumarhemraj/git-analytics/actions/workflows/ci.yml/badge.svg)](https://github.com/kishorekumarhemraj/git-analytics/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-6366F1.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-22C55E.svg)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-06B6D4.svg)](#highlights)

![Git Analytics Commit Graph (Dark Theme)](docs/screenshots/graph-dark.png)

## Quick Start

Requires **Node.js 20+** (Node 22.5+/24 recommended for built-in `node:sqlite` caching) and **Git**.

```bash
git clone https://github.com/kishorekumarhemraj/git-analytics.git
cd git-analytics
npm start
```

Open **http://127.0.0.1:4377** and click **Explore Demo Repository** (or point it at any local Git repository).

## Why Git Analytics?

- **Zero npm dependencies, zero frameworks**: Pure Node.js ES modules, native Git CLI, HTML5 Canvas 2D, inline SVG, and Web Workers.
- **Strictly read-only & safe for private enterprise repos**: Allowlisted Git subcommands only (never runs `commit`, `push`, `pull`, `fetch`, `rebase`, `reset`, `checkout`, or `gc`), `shell: false`, disabled hooks/fsmonitor/pagers, loopback-only HTTP with Origin/Host/CSRF checks, and AES-256-GCM encrypted provider tokens.
- **Deterministic topology, not force-directed soup**: Stable, repeatable lane assignment supporting octopus merges, unrelated root histories, detached HEAD, worktrees, shallow clones, and SHA-1/SHA-256 repositories.
- **Built for real scale**: Streaming indexer, persistent local cache outside your repository, virtualized HiDPI Canvas rendering, and Web Worker layout.

## Highlights

- **Dual Orientation & Ordering**: Switch between the **Vertical Commit Graph** (with a full-height vertical minimap rail) and the **Horizontal Evolution Timeline** (with a full-width bottom scrubber), in **Topological** or **Chronological** order.
- **4-Level Semantic Zoom**: Zoom seamlessly between **L1 Milestones**, **L2 Merges / MRs**, **L3 Commits**, and **L4 Change Inspection** — collapsed chains report exact commit counts without misrepresenting Git topology.
- **Deep Historical Intelligence**:
  - **Overview** — KPIs strictly separating Git merge commits from provider merge requests, monthly commit chart, branch categories, 52-week UTC heatmap, hotspots, and tags.
  - **Merge Requests** — Optional GitHub / GitHub Enterprise and GitLab / self-managed GitLab adapters with MR-grouped graph mode.
  - **Releases & Tags** — Interactive release timeline, tag comparator, and Markdown release reports.
  - **Branches & Comparison** — Ahead/behind, merge-base, divergence diagram, two-clone comparison, and optional `git patch-id` equivalence analysis.
  - **Contributors** — `.mailmap` normalization, collaboration overlap, and Privacy Mode (hides email addresses).
  - **File Evolution** — Heuristic `--follow` rename tracking, churn chart, and collapsible side-by-side syntax-highlighted diff viewer.
  - **Time Machine** — Read-only historical slider, playback speed controls, file tree, and blob preview at any commit.
- **Bookmarkable URLs & Navigation**: Full History API routing (`/overview`, `/graph`, `/timeline`, `/merge-requests`, `/releases`, `/branches`, `/contributors`, `/files`, `/time-machine`, `/compare`, `/settings`) with deep-linking query params (`?repo=`, `?sha=`, `?path=`, `?from=`, `?to=`).
- **Structured Global Search**: Combine `author:`, `branch:`, `tag:`, `release:`, `type:merge|octopus|root`, `file:`, `mr:`, `after:`, `before:`, SHA prefix, or free text.
- **Exports & Themes**: Secret-free **SVG / PNG** graphs, **CSV** metrics, **JSON** commits, and **Markdown** release reports in polished **Dark** and **Light** themes.

## Screenshots

![Git Analytics Overview (Dark Theme)](docs/screenshots/overview-dark.png)

![Git Analytics Horizontal Evolution Timeline](docs/screenshots/timeline-dark.png)

![Git Analytics Commit Graph (Light Theme)](docs/screenshots/graph-light.png)

## Benchmarks

Measured locally on macOS (Node.js `v24.14.1`, Git `2.54.0`, native `node:sqlite` cache) via `node scripts/benchmark.js --100k`:

| Repository Scale | Stream Index | Warm Cache Load | Search | DAG + Layout | RSS Delta |
| --- | ---: | ---: | ---: | ---: | ---: |
| **1,000 commits** | 112 ms | 103 ms | 0.63 ms | 2.48 ms | 1.4 MB |
| **10,000 commits** | 175 ms | 117 ms | 3.20 ms | 19.78 ms | 15.8 MB |
| **50,000 commits** | 584 ms | 272 ms | 13.32 ms | 90.94 ms | 49.8 MB |

See [docs/benchmarks.md](docs/benchmarks.md) for methodology and caveats.

## Commands

```bash
npm start      # Start local server at http://127.0.0.1:4377
npm run dev    # Start with auto-reload (node --watch)
npm test       # Run automated unit, security, routing, provider & integration tests
npm run bench  # Benchmark indexing, cache, search, layout & memory
npm run demo   # Pre-generate the sample repository in the local app data directory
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
| `Alt + ← / →` | Back / Forward |
| `Esc` | Close modal, inspector, or full-screen mode |

## Documentation

- [Architecture](docs/architecture.md)
- [Git Data Model & Honesty Guarantees](docs/git-data-model.md)
- [Deterministic Graph Layout Algorithm](docs/graph-layout.md)
- [Local HTTP API Reference](docs/api.md)
- [Security & Privacy Model](docs/security.md)
- [Performance Benchmarks](docs/benchmarks.md)
- [Contributing](CONTRIBUTING.md) · [Security Policy](SECURITY.md)

## Known Limitations

- **Branch creation dates & deleted branches**: Git references do not record creation dates or preserve deleted branch names; Git Analytics explicitly never fabricates them.
- **Time Machine branch refs**: Present-day Git data cannot always reconstruct where branch pointers stood at an arbitrary historical commit.
- **Browser slice cap**: Default graph payload loads 15,000 commits per slice (`GET /api/repos/:id/graph?limit=15000`); the backend streams up to 250,000 commits.
- **Future provider adapters**: GitHub, GitHub Enterprise, GitLab, and self-managed GitLab are implemented. Azure DevOps and Bitbucket are documented extension points on `BaseProviderAdapter`.
- **Node 24 SQLite warning**: Node.js `v24.14.1` currently emits an `ExperimentalWarning` for built-in `node:sqlite`.

## License

[MIT](LICENSE) © 2026 Kishore Kumar Hemraj
