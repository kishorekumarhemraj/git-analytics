# Git Analytics Architecture

Git Analytics is a zero-dependency, read-only Git Repository Evolution Explorer built with native Node.js ES modules, the native Git CLI, HTML5 Canvas 2D, inline SVG, and a Web Worker.

## High-Level Layers

```text
┌──────────────────────────────────────────────────────────────────────┐
│ Browser Frontend (public/) - Vanilla JS ES Modules, Zero Frameworks  │
│  ├─ State Manager & Router (state.js, app.js)                        │
│  ├─ Views (overview, graph/timeline, MR, releases, branches,         │
│  │         contributors, file evolution, time machine, comparison)   │
│  ├─ Components (inspector, diff viewer, charts, command palette)     │
│  ├─ DAG Engine & Semantic Zoom (graph/graph-engine.js)               │
│  ├─ Deterministic Lane Layout (graph/layout-engine.js + worker)      │
│  └─ Canvas 2D Rendering Engine (graph/renderer.js, SVG/PNG export)   │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Loopback HTTP + CSRF + SSE
┌───────────────────────────────▼──────────────────────────────────────┐
│ Local Backend (server/) - Node.js 20+ (native node:sqlite on 22.5+)  │
│  ├─ HTTP Server & Security Gate (index.js, security.js)              │
│  ├─ Repository Manager (repo-manager.js)                             │
│  ├─ Streaming Indexer (indexer.js) + Persistent Cache (cache.js)     │
│  ├─ Read-Only Git Executor (git-executor.js) & Parser (git-parser.js)│
│  ├─ Analytics Engine (analytics.js) & Search Engine (search-engine)  │
│  ├─ Export Builders (exports.js)                                     │
│  └─ Provider Manager & Adapters (GitHub / GitLab / future adapters)  │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ spawn(git, argv, { shell: false })
┌───────────────────────────────▼──────────────────────────────────────┐
│ Native Git CLI (strictly read-only allowlist)                        │
└──────────────────────────────────────────────────────────────────────┘
```

## Module Responsibilities

- **Repository Manager** (`server/repo-manager.js`): Opens local repositories, discovers repos inside explicitly authorized parent directories, handles worktree/bare/shallow/detached-HEAD/default-branch detection, manages favorites & recents, and coordinates explicitly authorized bare remote clones.
- **Git Command Executor** (`server/git-executor.js`): Spawns `git` with argument arrays (`shell: false`), strict read-only allowlist, disabled hooks/fsmonitor/pagers, cancellation via `AbortSignal`, and timeout enforcement.
- **Git Metadata Parser** (`server/git-parser.js`): Delimiter-safe parsers (`\x1e`, `\x1f`, `\x00`) supporting SHA-1 & SHA-256 object identifiers, multiline commit messages, Unicode paths, annotated vs lightweight tags, renames, binary files, unified diffs, and `patch-id` records.
- **Repository Cache** (`server/cache.js`): Stores indexed commits and optional provider metadata *outside* the user's repository using `node:sqlite` (WAL mode) with an atomic JSON fallback.
- **Commit Graph Engine & Layout Engine** (`public/js/graph/`): Pure ES modules completely decoupled from Git execution and the DOM. They run inside a Web Worker (`layout-worker.js`) so the UI remains responsive on large repositories.
- **Graph Rendering Engine** (`public/js/graph/renderer.js`): Virtualized Canvas 2D renderer with HiDPI scaling, cubic bezier lanes with crossing casings, distinct non-color-only node shapes, minimap, vertical & horizontal timeline orientations, and SVG/PNG exports.
- **Provider Integration Manager** (`server/providers/`): Common `BaseProviderAdapter` implemented for GitHub / GitHub Enterprise and GitLab / self-managed GitLab, with documented extension points for Azure DevOps and Bitbucket.

## External Dependencies

**Zero runtime or build-time npm dependencies.** Git Analytics relies solely on:
- Node.js built-ins (`node:http`, `node:child_process`, `node:crypto`, `node:fs`, `node:path`, `node:sqlite`, `node:test`).
- The system `git` executable.
- Native browser Web APIs (Canvas 2D, SVG, Web Workers, Fetch, EventSource, Clipboard).
