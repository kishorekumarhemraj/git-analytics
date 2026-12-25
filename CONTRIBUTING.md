# Contributing to Git Analytics

Thanks for your interest in contributing! Git Analytics is a zero-dependency, read-only Git repository evolution explorer built with native Node.js, HTML5 Canvas, and ES modules.

## Principles

- **Zero unnecessary dependencies**: Prefer native Node.js and Web APIs. Any proposed dependency must be small, permissively licensed, and justified in the PR description.
- **Strictly read-only**: Never introduce automatic mutating Git commands (`commit`, `push`, `pull`, `fetch`, `rebase`, `reset`, `checkout`, `gc`, etc.).
- **Honest data**: Never fabricate branch creation dates, deleted branches, merge-request counts, or deployment events.
- **Deterministic graph layout**: Commit history layout must remain topology-aware and deterministic.

## Local Development

```bash
git clone https://github.com/kishorekumarhemraj/git-analytics.git
cd git-analytics
npm run dev   # starts http://127.0.0.1:4377 with auto-reload
```

## Testing

Run the full automated suite before opening a pull request:

```bash
npm test
npm run bench   # optional: measure indexing, cache, search & layout performance
```

## Pull Request Checklist

1. Keep changes focused and modular.
2. Add or update unit/integration tests under `tests/` for behavioral changes.
3. Verify both Dark and Light themes if touching UI or Canvas rendering.
4. Confirm no mutating Git commands or external network calls are introduced without explicit user authorization.
