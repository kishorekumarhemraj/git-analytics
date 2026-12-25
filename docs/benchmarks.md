# Performance Benchmarks

Measured locally on macOS using `node scripts/benchmark.js --100k` (Node.js `v24.14.1`, Git `2.54.0`, native `node:sqlite` cache).

Test repositories were generated programmatically with `git fast-import` including recurring feature branches and merge commits.

| Repository Scale | Stream Index Time | Warm SQLite Cache Load | Structured Search (`author:marcus type:merge`) | DAG + Deterministic Layout | Process RSS Delta | Lanes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **1,000 commits** | 112 ms | 103 ms | 0.63 ms | 2.48 ms | 1.4 MB | 2 |
| **10,000 commits** | 175 ms | 117 ms | 3.20 ms | 19.78 ms | 15.8 MB | 2 |
| **50,000 commits** | 584 ms | 272 ms | 13.32 ms | 90.94 ms | 49.8 MB | 2 |

## Notes

- Benchmarks reflect synthetic repositories generated with regular branching/merging topology; real-world repos with hundreds of concurrent long-lived branches, larger commit messages, or slower disks will exhibit higher indexing times and lane counts.
- In the browser, DAG ordering and lane assignment run inside a Web Worker (`layout-worker.js`), and the Canvas 2D renderer only draws rows/columns intersecting the visible viewport.
- Run your own measurements with `npm run bench` or `node scripts/benchmark.js --100k`.
