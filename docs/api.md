# Git Analytics Local HTTP API

Bound strictly to `127.0.0.1` (configurable via `GIT_ANALYTICS_PORT`). All mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) require the `X-Git-Analytics-CSRF` header returned by `GET /api/session`.

## Session & Configuration

- `GET /api/session`: Returns app version, CSRF token, Git version, cache stats, preferences, authorized directories, branch categories, and configured provider hosts (never tokens).
- `GET /api/events`: Server-Sent Events stream reporting live indexing progress.
- `PATCH /api/preferences`: Updates UI preferences (theme, density, privacy mode).
- `PUT /api/branch-categories`: Saves configurable branch category regex rules.
- `POST /api/authorized-dirs` / `DELETE /api/authorized-dirs`: Manages explicitly authorized filesystem roots.
- `GET /api/cache/stats` / `POST /api/cache/clear`: Inspects or clears persistent local cache.
- `GET /api/providers` / `POST /api/providers` / `DELETE /api/providers`: Manages GitHub / GitLab provider configs (tokens stored AES-256-GCM encrypted in vault).

## Repositories

- `GET /api/repos`: Lists registered repositories (favorites & recents first).
- `POST /api/repos/open`: Opens a local directory (`{ path, authorize }`).
- `POST /api/repos/demo`: Generates/opens the built-in demonstration repository.
- `POST /api/repos/discover`: Scans an authorized parent directory for Git repositories.
- `POST /api/repos/clone`: Performs an explicitly authorized bare clone (`{ url, depth, confirmed: true }`) into Git Analytics' managed local cache.
- `POST /api/repos/compare-two`: Compares commit identity between two local repositories.
- `DELETE /api/repos/:id`: Unregisters a repository and clears its cache.
- `POST /api/repos/:id/favorite`: Toggles favorite status.
- `POST /api/repos/:id/refresh`: Forces fresh repository index.
- `POST /api/repos/:id/cancel`: Cancels active background indexing job.

## Exploration & Analytics

- `GET /api/repos/:id/commit-count?since=...&until=...`: Fast commit, merge, and contributor count for a date/time window.
- `GET /api/repos/:id/overview?since=...&until=...`: Returns KPIs, timeline, heatmap, contributors, branch category counts, tags, and significant changes.
- `GET /api/repos/:id/hotspots?limit=300&since=...&until=...`: Returns most frequently modified files & directories.
- `GET /api/repos/:id/graph?offset=0&limit=15000&since=...&until=...`: Returns paginated commit nodes, refs, tags, and optional provider MR metadata.
- `GET /api/repos/:id/commits/:sha?diff=0&file=...`: Full commit metadata, changed files, numstat, and optional diff.
- `GET /api/repos/:id/tags?since=...&until=...`: Lists Git tags alongside provider releases.
- `GET /api/repos/:id/branches?base=...&since=...&until=...`: Ahead/behind, merge-base, reachability, optional range commit counts, and category metadata.
- `GET /api/repos/:id/contributors?since=...&until=...`: Mailmap-normalized contributor activity and collaboration matrix.
- `GET /api/repos/:id/compare?from=...&to=...&diff=0&patchEquivalence=0&since=...&until=...`: Compares any two refs/commits/tags.
- `GET /api/repos/:id/search?q=...&since=...&until=...`: Structured search supporting `author:`, `branch:`, `tag:`, `release:`, `type:`, `file:`, `mr:`, `after:`, `before:`, SHA, and free text.
- `GET /api/repos/:id/tree?ref=...&path=...`: Read-only directory listing.
- `GET /api/repos/:id/files?ref=HEAD`: Flat file path index for autocomplete.
- `GET /api/repos/:id/file-content?ref=...&path=...`: Read-only file content inspection (1 MB preview cap, binary safe).
- `GET /api/repos/:id/file-history?path=...&since=...&until=...`: Heuristic `--follow` history, renames, churn, and contributors.
- `GET /api/repos/:id/file-diff?from=...&to=...&path=...`: Structured diff between any two commits/refs.
- `GET /api/repos/:id/time-machine?sha=...&since=...&until=...`: Tree snapshot + reachable commits/contributors at a historical commit.
- `GET /api/repos/:id/provider` / `POST /api/repos/:id/provider/sync`: Inspects detected remote provider and triggers read-only metadata sync.

## Exports

- `GET /api/repos/:id/export/commits.json?since=...&until=...`: Secret-free JSON commit export.
- `GET /api/repos/:id/export/metrics.csv?since=...&until=...`: Formula-injection-safe CSV metrics export.
- `GET /api/repos/:id/export/release-report.md?from=...&to=...&since=...&until=...`: Markdown release comparison report.
