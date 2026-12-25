# Security & Privacy Model

Git Analytics is designed to be safe for inspecting private enterprise repositories.

## Read-Only by Design

`server/git-executor.js` enforces an explicit allowlist of read-only Git subcommands. Mutating commands (`commit`, `push`, `pull`, `fetch`, `rebase`, `reset`, `checkout`, `branch -D`, `tag -a`, `remote add`, `config` writes, `worktree remove`, `gc`) are programmatically rejected before spawning.

Every Git invocation also passes:
- `shell: false` (argument-array spawning only — immune to shell command injection)
- `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c diff.external= -c core.pager=cat`
- `GIT_TERMINAL_PROMPT=0` and `GIT_CONFIG_NOSYSTEM=1`

Remote `clone` is isolated to an explicit user-authorized endpoint (`confirmed: true`) targeting only Git Analytics' managed local cache directory.

## Local Backend Hardening

- Binds to `127.0.0.1` loopback by default.
- Validates `Host` and `Origin` headers to block DNS rebinding and cross-origin attacks.
- Requires timing-safe `X-Git-Analytics-CSRF` header validation on every mutating endpoint.
- Sets strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
- Canonicalizes filesystem paths via `realpathSync` and enforces authorized directory boundaries.
- Rejects `..`, absolute paths, NUL bytes, leading hyphens, and unsafe URL schemes (`file://`, `ext::`).

## Credential & Data Privacy

- Optional GitHub/GitLab tokens are encrypted at rest with **AES-256-GCM** using a machine-local key file (`0600` permissions) inside the OS app data directory.
- Tokens are never sent back to the frontend, logged, or included in exports.
- Error messages pass through `redactSecrets()` before reaching responses or logs.
- Optional **Privacy Mode** omits email addresses from overview, graph, contributor views, and exports.
- Repository contents are never transmitted to any external service.
- Cached indexes and metadata are stored outside the inspected repository.
