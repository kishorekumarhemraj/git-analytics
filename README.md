# Git Analytics

Explore how your codebase evolved. Open any local repository to inspect its commit graph, compare releases, trace file history, browse past snapshots, and export clean reports.

[![CI](https://github.com/kishorekumarhemraj/git-analytics/actions/workflows/ci.yml/badge.svg)](https://github.com/kishorekumarhemraj/git-analytics/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-6366F1.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-22C55E.svg)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-06B6D4.svg)](#quick-start)

![Git Analytics Commit Graph (Dark Theme)](docs/screenshots/graph-dark.png)

## Quick Start

Requires **Node.js 20+** (Node 22.5+/24 recommended for built-in `node:sqlite` caching) and **Git**.

```bash
git clone https://github.com/kishorekumarhemraj/git-analytics.git
cd git-analytics
npm start
```

Open **http://127.0.0.1:4377** and click **Explore Demo Repository**, or open any local repository folder.

## Features

- **Interactive Commit Graph**: Deterministic lane layout rendered on a virtualized HiDPI canvas. Supports octopus merges, unrelated root histories, detached HEAD, worktrees, shallow clones, and SHA-1/SHA-256 repositories.
- **Vertical Graph & Horizontal Timeline**: Switch between a commit row view with a right-side vertical minimap rail and a horizontal timeline with a full-width bottom scrubber, in topological or chronological order.
- **4-Level Semantic Zoom**: Step between milestones (L1), merges and pull requests (L2), individual commits (L3), and change inspection (L4). Collapsed chains always show exact commit counts.
- **Overview & Activity**: Monthly commit chart, 52-week UTC heatmap, branch categories, file hotspots, and tags. Keeps Git merge-commit counts strictly separate from provider merge-request counts.
- **Merge Requests**: Optional GitHub, GitHub Enterprise, GitLab, and self-managed GitLab adapters with MR-grouped graph mode.
- **Releases & Tags**: Release timeline, tag comparison, and exportable Markdown reports.
- **Branches & Comparison**: Ahead/behind counts, merge-base divergence diagram, two-clone comparison, and optional `git patch-id` equivalence checks.
- **Contributors**: `.mailmap` identity normalization, shared-file collaboration pairs, and Privacy Mode to hide email addresses.
- **File Evolution**: Heuristic `--follow` rename tracking, line churn chart, and a collapsible side-by-side syntax-highlighted diff viewer.
- **Time Machine**: Browse the repository tree and file contents at any commit using read-only object inspection without touching your working tree.
- **Global Search & URL Routing**: Filter by `author:`, `branch:`, `tag:`, `release:`, `type:merge|octopus|root`, `file:`, `mr:`, `after:`, `before:`, SHA prefix, or message text. Every page has a bookmarkable URL (`/graph`, `/timeline`, `/releases`, `/files`, `/compare`, `/time-machine`, etc.).
- **Exports & Themes**: Export graphs as **SVG/PNG**, metrics as **CSV**, commits as **JSON**, and release comparisons as **Markdown**. Includes Dark and Light themes.

## Built to Run Locally

- **No runtime dependencies**: Pure Node.js ES modules, native Git CLI, HTML5 Canvas, inline SVG, and Web Workers.
- **Safe for private repositories**: Uses an allowlist of read-only Git commands (`shell: false`, hooks and fsmonitor disabled), binds to `127.0.0.1` with Host/Origin/CSRF checks, and encrypts optional provider tokens locally with AES-256-GCM.
- **Fast on large histories**: Streams commit logs, caches indexes outside your repository, and runs layout calculations inside a Web Worker.

## Screenshots

![Git Analytics Overview (Dark Theme)](docs/screenshots/overview-dark.png)

![Git Analytics Horizontal Evolution Timeline](docs/screenshots/timeline-dark.png)

![Git Analytics Commit Graph (Light Theme)](docs/screenshots/graph-light.png)

## Benchmarks

Measured locally on macOS (Node.js `v24.14.1`, Git `2.54.0`, native `node:sqlite` cache) with `node scripts/benchmark.js --100k`:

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
npm test       # Run automated unit, security, routing, provider, and integration tests
npm run bench  # Benchmark indexing, cache, search, layout, and memory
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

- **Branch creation dates and deleted branches**: Git references do not record creation dates or preserve deleted branch names, so they are never fabricated.
- **Time Machine branch refs**: Present-day Git data cannot always reconstruct where branch pointers stood at an arbitrary historical commit.
- **Browser slice cap**: Default graph payload loads 15,000 commits per slice (`GET /api/repos/:id/graph?limit=15000`); the backend streams up to 250,000 commits.
- **Future provider adapters**: GitHub, GitHub Enterprise, GitLab, and self-managed GitLab are implemented. Azure DevOps and Bitbucket are documented extension points on `BaseProviderAdapter`.
- **Node 24 SQLite warning**: Node.js `v24.14.1` currently emits an `ExperimentalWarning` for built-in `node:sqlite`.

## License

[MIT](LICENSE) © 2026 Kishore Kumar Hemraj
