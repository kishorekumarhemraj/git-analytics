import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEMO_DIR } from './config.js';
import { ensureDir } from './security.js';

/**
 * Generates a realistic, deterministic demonstration Git repository covering:
 * - Linear history
 * - Feature, release, hotfix, bugfix, and nested branches
 * - Fast-forward, regular merge, squash merge, and octopus merge commits
 * - Annotated and lightweight semantic/pre-release tags
 * - Unrelated root history (orphan branch merged via --allow-unrelated-histories)
 * - File renames & Unicode file names / commit messages
 * - `.mailmap` contributor identity normalization
 * - Multiple contributors over ~14 months of realistic development
 */
export function ensureDemoRepo(targetDir = DEMO_DIR) {
  if (fs.existsSync(path.join(targetDir, '.git', 'HEAD'))) {
    return targetDir;
  }
  generateRichRepo(targetDir);
  return targetDir;
}

export function generateRichRepo(targetDir, { force = false } = {}) {
  if (force && fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  ensureDir(targetDir, 0o755);

  const AUTHORS = {
    elena: { name: 'Elena Rostova', email: 'elena@git-analytics.dev' },
    marcus: { name: 'Marcus Chen', email: 'marcus@git-analytics.dev' },
    priya: { name: 'Priya Patel', email: 'priya@git-analytics.dev' },
    priyaAlt: { name: 'P. Patel', email: 'priya.patel@personal.example' },
    jonas: { name: 'Jonas Lindqvist', email: 'jonas@git-analytics.dev' },
    sofia: { name: 'Sofía Méndez', email: 'sofia@git-analytics.dev' }
  };

  let clock = Math.floor(new Date('2026-01-10T09:00:00Z').getTime() / 1000);
  const tick = (hours = 190) => {
    clock += Math.max(hours, hours === 0 ? 0 : 120) * 3600;
    return new Date(clock * 1000).toISOString();
  };

  const g = (args, author = AUTHORS.elena, isoDate = null) => {
    const dt = isoDate || tick(18);
    return execFileSync('git', args, {
      cwd: targetDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_AUTHOR_DATE: dt,
        GIT_COMMITTER_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
        GIT_COMMITTER_DATE: dt,
        GIT_CONFIG_NOSYSTEM: '1'
      }
    }).trim();
  };

  const write = (relPath, content) => {
    const full = path.join(targetDir, relPath);
    ensureDir(path.dirname(full), 0o755);
    fs.writeFileSync(full, content, 'utf8');
  };

  const commit = (msg, author = AUTHORS.elena, hours = 20) => {
    g(['add', '-A'], author, tick(0));
    return g(['commit', '-m', msg], author, tick(hours));
  };

  g(['init', '-b', 'main']);
  g(['config', 'user.name', AUTHORS.elena.name]);
  g(['config', 'user.email', AUTHORS.elena.email]);

  // 1. Initial linear history
  write('README.md', '# Aurora Telemetry Engine\n\nA lightweight distributed telemetry collector and query service.\n');
  write('package.json', JSON.stringify({ name: 'aurora-telemetry', version: '0.1.0', type: 'module', dependencies: {} }, null, 2) + '\n');
  write('.mailmap', 'Priya Patel <priya@git-analytics.dev> P. Patel <priya.patel@personal.example>\n');
  write('src/index.js', `import { createServer } from './server.js';\n\nconst port = Number(process.env.PORT || 8080);\ncreateServer().listen(port, () => console.log('Aurora listening on', port));\n`);
  write('src/server.js', `export function createServer() {\n  return {\n    listen(port, cb) {\n      if (cb) cb();\n    }\n  };\n}\n`);
  commit('Initial project scaffold and HTTP server stub', AUTHORS.elena, 4);

  write('src/config.js', `export const DEFAULT_CONFIG = {\n  batchSize: 100,\n  flushIntervalMs: 5000,\n  retentionDays: 14\n};\n`);
  commit('Add runtime configuration defaults', AUTHORS.marcus, 30);

  write('src/collector.js', `export class Collector {\n  constructor(config) {\n    this.config = config;\n    this.buffer = [];\n  }\n  record(metric) {\n    this.buffer.push({ ...metric, ts: Date.now() });\n    if (this.buffer.length >= this.config.batchSize) {\n      return this.flush();\n    }\n    return null;\n  }\n  flush() {\n    const batch = this.buffer;\n    this.buffer = [];\n    return batch;\n  }\n}\n`);
  commit('Implement in-memory metric collector buffer', AUTHORS.priyaAlt, 40);

  g(['tag', '-a', 'v0.1.0', '-m', 'Aurora 0.1.0 - initial prototype with metric collector'], AUTHORS.elena, tick(6));

  // 2. Feature branch: auth (regular merge)
  g(['checkout', '-b', 'feature/api-auth'], AUTHORS.marcus, tick(2));
  write('src/auth/token.js', `export function verifyToken(header, secret) {\n  if (!header || !header.startsWith('Bearer ')) return false;\n  return header.slice(7) === secret;\n}\n`);
  commit('Add bearer token verification helper', AUTHORS.marcus, 24);

  // Nested sub-branch inside auth
  g(['checkout', '-b', 'feature/auth-rate-limit'], AUTHORS.sofia, tick(2));
  write('src/auth/rate-limit.js', `export function createRateLimiter(limit = 120) {\n  const hits = new Map();\n  return (key) => {\n    const count = (hits.get(key) || 0) + 1;\n    hits.set(key, count);\n    return count <= limit;\n  };\n}\n`);
  commit('Add per-client token rate limiter', AUTHORS.sofia, 22);
  g(['checkout', 'feature/api-auth'], AUTHORS.marcus, tick(1));
  g(['merge', '--no-ff', 'feature/auth-rate-limit', '-m', 'Merge branch \'feature/auth-rate-limit\' into feature/api-auth'], AUTHORS.marcus, tick(10));

  // Parallel commit on main
  g(['checkout', 'main'], AUTHORS.elena, tick(1));
  write('src/config.js', `export const DEFAULT_CONFIG = {\n  batchSize: 250,\n  flushIntervalMs: 3000,\n  retentionDays: 30,\n  logLevel: 'info'\n};\n`);
  commit('Tune default batch size and retention policy', AUTHORS.elena, 18);

  // Merge feature/api-auth into main
  g(['merge', '--no-ff', 'feature/api-auth', '-m', 'Merge feature/api-auth: bearer tokens and rate limiting'], AUTHORS.elena, tick(12));

  // 3. Fast-forward feature branch
  g(['checkout', '-b', 'feature/health-endpoint'], AUTHORS.jonas, tick(2));
  write('src/health.js', `export function getHealthStatus(collector) {\n  return { ok: true, buffered: collector.buffer.length, uptimeSec: Math.round(process.uptime()) };\n}\n`);
  commit('Add /health diagnostics endpoint helper', AUTHORS.jonas, 20);
  g(['checkout', 'main'], AUTHORS.elena, tick(1));
  g(['merge', '--ff-only', 'feature/health-endpoint'], AUTHORS.elena, tick(8));
  g(['branch', '-d', 'feature/health-endpoint'], AUTHORS.elena, tick(1));

  // 4. File rename + Unicode file & commit message
  ensureDir(path.join(targetDir, 'src/metrics'), 0o755);
  fs.renameSync(path.join(targetDir, 'src/collector.js'), path.join(targetDir, 'src/metrics/collector.js'));
  write('docs/架构说明.md', '# Aurora 架构说明\n\n支持高吞吐量指标采集、异步批处理与多租户隔离。\n');
  write('docs/résumé-notes.md', '# Performance Notes\n\nMeasured baseline latency under 2.4ms p95.\n');
  commit('Refactor collector into src/metrics/ and add 中文/Français docs ✨', AUTHORS.sofia, 26);

  // 5. Release 1.0 branch + hotfix divergence
  g(['checkout', '-b', 'release/1.0'], AUTHORS.elena, tick(4));
  write('package.json', JSON.stringify({ name: 'aurora-telemetry', version: '1.0.0-rc.1', type: 'module', dependencies: { 'fast-hash': '^1.2.0' } }, null, 2) + '\n');
  commit('Bump version to 1.0.0-rc.1 for release candidate', AUTHORS.elena, 24);
  g(['tag', 'v1.0.0-rc.1'], AUTHORS.elena, tick(1)); // lightweight pre-release tag

  write('CHANGELOG.md', '## v1.0.0\n\n- Added bearer auth & rate limiting\n- Refactored metric collector module\n- Added health diagnostics\n');
  write('package.json', JSON.stringify({ name: 'aurora-telemetry', version: '1.0.0', type: 'module', dependencies: { 'fast-hash': '^1.2.0' } }, null, 2) + '\n');
  commit('Finalize v1.0.0 changelog and package version', AUTHORS.elena, 36);
  g(['tag', '-a', 'v1.0.0', '-m', 'Aurora 1.0.0 - first stable release\n\nIncludes authentication, rate limiting, and refactored metrics pipeline.'], AUTHORS.elena, tick(2));

  g(['checkout', 'main'], AUTHORS.elena, tick(2));
  g(['merge', '--no-ff', 'release/1.0', '-m', 'Merge release/1.0 into main'], AUTHORS.elena, tick(6));

  // 6. Parallel octopus merge of three independent branches!
  g(['checkout', '-b', 'feature/csv-export'], AUTHORS.priya, tick(2));
  write('src/exporters/csv.js', `export function toCsv(rows) {\n  if (!rows.length) return '';\n  const keys = Object.keys(rows[0]);\n  return [keys.join(','), ...rows.map(r => keys.map(k => JSON.stringify(r[k] ?? '')).join(','))].join('\\n');\n}\n`);
  commit('Add CSV metric exporter', AUTHORS.priya, 24);

  g(['checkout', 'main'], AUTHORS.elena, tick(1));
  g(['checkout', '-b', 'feature/json-export'], AUTHORS.marcus, tick(2));
  write('src/exporters/json.js', `export function toNdjson(rows) {\n  return rows.map(r => JSON.stringify(r)).join('\\n');\n}\n`);
  commit('Add NDJSON streaming exporter', AUTHORS.marcus, 20);

  g(['checkout', 'main'], AUTHORS.elena, tick(1));
  g(['checkout', '-b', 'feature/prometheus-export'], AUTHORS.jonas, tick(2));
  write('src/exporters/prometheus.js', `export function toPromText(rows) {\n  return rows.map(r => \`aurora_\${r.name} \${r.value}\`).join('\\n');\n}\n`);
  commit('Add Prometheus exposition format exporter', AUTHORS.jonas, 22);

  g(['checkout', 'main'], AUTHORS.elena, tick(2));
  g(['merge', '--no-ff', 'feature/csv-export', 'feature/json-export', 'feature/prometheus-export',
    '-m', 'Octopus merge: CSV, NDJSON, and Prometheus exporters'], AUTHORS.elena, tick(18));

  // 7. Hotfix branch off v1.0.0 tag
  g(['checkout', '-b', 'hotfix/auth-timing', 'v1.0.0'], AUTHORS.sofia, tick(4));
  write('src/auth/token.js', `import crypto from 'node:crypto';\n\nexport function verifyToken(header, secret) {\n  if (!header || !header.startsWith('Bearer ') || !secret) return false;\n  const a = Buffer.from(header.slice(7));\n  const b = Buffer.from(secret);\n  return a.length === b.length && crypto.timingSafeEqual(a, b);\n}\n`);
  commit('Use constant-time comparison for bearer token verification', AUTHORS.sofia, 14);
  g(['tag', '-a', 'v1.0.1', '-m', 'Aurora 1.0.1 - security hotfix for timing-safe token check'], AUTHORS.sofia, tick(2));

  g(['checkout', 'main'], AUTHORS.elena, tick(2));
  g(['merge', '--no-ff', 'hotfix/auth-timing', '-m', 'Merge hotfix/auth-timing into main'], AUTHORS.elena, tick(8));

  // 8. Unrelated orphan history merged in (e.g. acquired docs site)
  g(['checkout', '--orphan', 'docs/standalone-guide'], AUTHORS.jonas, tick(2));
  g(['rm', '-rf', '.'], AUTHORS.jonas, tick(0));
  write('guide/getting-started.md', '# Getting Started with Aurora\n\nThis handbook originated in an independent repository.\n');
  commit('Initial standalone handbook commit (unrelated root)', AUTHORS.jonas, 24);
  write('guide/deployment.md', '# Deployment Checklist\n\n- Configure TLS termination\n- Set retentionDays\n');
  commit('Document deployment topology and TLS settings', AUTHORS.jonas, 30);

  g(['checkout', 'main'], AUTHORS.elena, tick(2));
  g(['merge', '--allow-unrelated-histories', '--no-ff', 'docs/standalone-guide',
    '-m', 'Import standalone handbook repository into guide/'], AUTHORS.elena, tick(12));

  // 9. Squash-style merge commit on main + develop branch
  g(['checkout', '-b', 'develop'], AUTHORS.marcus, tick(4));
  write('src/query/planner.js', `export function planQuery(filter) {\n  return { scan: filter.metric || '*', limit: filter.limit || 500, strategy: filter.since ? 'range' : 'full' };\n}\n`);
  commit('Draft query planner with range scan selection', AUTHORS.marcus, 30);
  write('src/query/executor.js', `export function executeQuery(rows, plan) {\n  const matched = plan.scan === '*' ? rows : rows.filter(r => r.name === plan.scan);\n  return matched.slice(0, plan.limit);\n}\n`);
  commit('Implement in-memory query executor', AUTHORS.priya, 28);

  // Bugfix branch kept alive for branch exploration
  g(['checkout', '-b', 'bugfix/flush-empty-batch'], AUTHORS.priyaAlt, tick(4));
  write('src/metrics/collector.js', `export class Collector {\n  constructor(config) {\n    this.config = config;\n    this.buffer = [];\n  }\n  record(metric) {\n    this.buffer.push({ ...metric, ts: Date.now() });\n    if (this.buffer.length >= this.config.batchSize) {\n      return this.flush();\n    }\n    return null;\n  }\n  flush() {\n    if (this.buffer.length === 0) return [];\n    const batch = this.buffer;\n    this.buffer = [];\n    return batch;\n  }\n}\n`);
  commit('Guard against allocating empty batch arrays on flush', AUTHORS.priyaAlt, 20);

  g(['checkout', 'main'], AUTHORS.elena, tick(4));
  g(['merge', '--no-ff', 'develop', '-m', 'Merge develop: query planner and executor'], AUTHORS.elena, tick(20));

  write('src/query/cache.js', `export class QueryCache {\n  constructor(max = 64) { this.max = max; this.map = new Map(); }\n  get(k) { return this.map.get(k); }\n  set(k, v) {\n    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);\n    this.map.set(k, v);\n  }\n}\n`);
  commit('Add bounded LRU query cache (squash merge from feature/query-cache)', AUTHORS.marcus, 28);

  write('package.json', JSON.stringify({ name: 'aurora-telemetry', version: '2.0.0', type: 'module', dependencies: { 'fast-hash': '^2.0.0', 'lru-tiny': '^1.1.0' } }, null, 2) + '\n');
  write('CHANGELOG.md', '## v2.0.0\n\n- Added CSV, NDJSON, and Prometheus exporters\n- Added query planner, executor, and bounded cache\n- Merged standalone handbook into guide/\n- Fixed timing-safe bearer token comparison\n\n## v1.0.1\n\n- Security hotfix for bearer token verification\n\n## v1.0.0\n\n- Initial stable release\n');
  commit('Prepare Aurora v2.0.0 release', AUTHORS.elena, 36);
  g(['tag', '-a', 'v2.0.0', '-m', 'Aurora 2.0.0 - exporters, query engine, and handbook'], AUTHORS.elena, tick(2));

  // Ongoing feature branch (diverged from v2.0.0)
  g(['checkout', '-b', 'feature/streaming-grpc'], AUTHORS.sofia, tick(4));
  write('src/transport/grpc.js', `export function createGrpcStream(collector) {\n  return { push(event) { return collector.record(event); } };\n}\n`);
  commit('Prototype gRPC streaming ingestion transport', AUTHORS.sofia, 26);

  // Return to main
  g(['checkout', 'main'], AUTHORS.elena, tick(1));
  return targetDir;
}
