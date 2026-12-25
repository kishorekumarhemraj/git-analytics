# Git Data Model & Verification Guarantees

Git Analytics treats the native Git executable as the single source of truth and never parses the human-formatted ASCII output of `git log --graph`.

## Delimiter-Safe Extraction

All batch extractions use ASCII control delimiters:
- Record Separator (`\x1e`) between commits/references
- Unit Separator (`\x1f`) between fields
- NUL (`\x00`) for file paths, worktree records, and `ls-tree` entries

`core.quotepath=false` ensures Unicode file names and non-ASCII characters are returned verbatim.

## Object Identifiers

Both SHA-1 (40 hex characters) and SHA-256 (64 hex characters) repositories are supported across indexing, parsing, search, and detail inspection.

## Distinguished Concepts & Honesty Guarantees

| Concept | Verified Fact vs. Inference |
| --- | --- |
| **Default branch** | Detected in order: remote symbolic HEAD (`origin/HEAD`), `init.defaultBranch`, sole local branch, then labeled inferred fallback. Never blindly assumes `main` or `master`. |
| **Git merge commits vs. Merge requests** | Strictly separated. Merge commits (`parents.length >= 2`) come from Git. Merge/pull request counts show **Unavailable** unless synced from GitHub/GitLab. |
| **Git tags vs. Provider releases** | Annotated and lightweight tags are distinct from provider-hosted releases. Neither implies a production deployment occurred. |
| **Branch metadata** | Tip SHA and tip commit date are verified Git facts. Git does not store branch creation dates or deleted branch history — deleted branches are never fabricated. |
| **File rename detection** | Uses `git log --follow -M`, which is heuristic content-similarity tracking; clearly labeled in the UI. |
| **Rewritten history comparison** | Exact commit SHA identity is distinguished from optional `git patch-id --stable` diff-equivalence heuristics. |
| **Time Machine** | Uses read-only `git ls-tree` and `git show <sha>:<path>`. Explicitly notes that exact historical positions of branch references cannot always be reconstructed. |
| **Contributor normalization** | Uses `--use-mailmap` when `.mailmap` is present. Explicitly disclaims that commit counts are not definitive measures of engineering productivity. |
