import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CACHE_DIR } from './config.js';
import { ensureDir } from './security.js';

let SqliteModule = null;
let sqliteChecked = false;

async function tryLoadSqlite() {
  if (sqliteChecked) return SqliteModule;
  sqliteChecked = true;
  try {
    const mod = await import('node:sqlite');
    if (mod && mod.DatabaseSync) {
      SqliteModule = mod;
    }
  } catch {
    SqliteModule = null;
  }
  return SqliteModule;
}

/**
 * Persistent repository index cache stored outside the inspected repository.
 * Uses Node's built-in `node:sqlite` when available (zero dependencies), with an
 * atomic JSON fallback for older Node versions.
 */
export class RepositoryCache {
  constructor(cacheDir = CACHE_DIR) {
    this.cacheDir = cacheDir;
    this.mode = 'pending';
    this.db = null;
  }

  async init() {
    ensureDir(this.cacheDir, 0o700);
    const sqlite = await tryLoadSqlite();
    if (sqlite) {
      try {
        const dbPath = path.join(this.cacheDir, 'git-analytics-cache.sqlite');
        this.db = new sqlite.DatabaseSync(dbPath);
        this.db.exec(`
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = NORMAL;
          CREATE TABLE IF NOT EXISTS repo_index_meta (
            repo_id TEXT PRIMARY KEY,
            head_sha TEXT,
            refs_hash TEXT,
            commit_count INTEGER,
            updated_at INTEGER,
            meta_json TEXT
          );
          CREATE TABLE IF NOT EXISTS repo_commits (
            repo_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            sha TEXT NOT NULL,
            parents TEXT NOT NULL,
            author_name TEXT,
            author_email TEXT,
            author_date TEXT,
            author_time INTEGER,
            committer_name TEXT,
            committer_email TEXT,
            commit_date TEXT,
            commit_time INTEGER,
            subject TEXT,
            PRIMARY KEY (repo_id, seq)
          );
          CREATE INDEX IF NOT EXISTS idx_repo_commits_sha ON repo_commits (repo_id, sha);
          CREATE TABLE IF NOT EXISTS repo_providers (
            repo_id TEXT NOT NULL,
            provider_key TEXT NOT NULL,
            updated_at INTEGER,
            payload_json TEXT,
            PRIMARY KEY (repo_id, provider_key)
          );
        `);
        this.mode = 'sqlite';
        return;
      } catch {
        this.db = null;
      }
    }
    this.mode = 'json';
  }

  _repoCacheFile(repoId) {
    const safe = crypto.createHash('sha256').update(repoId).digest('hex').slice(0, 24);
    return path.join(this.cacheDir, `${safe}.index.json`);
  }

  _providerCacheFile(repoId, providerKey) {
    const safe = crypto.createHash('sha256').update(`${repoId}:${providerKey}`).digest('hex').slice(0, 24);
    return path.join(this.cacheDir, `${safe}.provider.json`);
  }

  getMeta(repoId) {
    if (this.mode === 'sqlite' && this.db) {
      const row = this.db.prepare('SELECT head_sha, refs_hash, commit_count, updated_at, meta_json FROM repo_index_meta WHERE repo_id = ?').get(repoId);
      if (!row) return null;
      return {
        headSha: row.head_sha,
        refsHash: row.refs_hash,
        commitCount: row.commit_count,
        updatedAt: row.updated_at,
        meta: row.meta_json ? JSON.parse(row.meta_json) : null
      };
    }
    const file = this._repoCacheFile(repoId);
    if (!fs.existsSync(file)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        headSha: parsed.headSha,
        refsHash: parsed.refsHash,
        commitCount: parsed.commits?.length || 0,
        updatedAt: parsed.updatedAt,
        meta: parsed.meta || null
      };
    } catch {
      return null;
    }
  }

  loadIndex(repoId) {
    if (this.mode === 'sqlite' && this.db) {
      const metaRow = this.db.prepare('SELECT head_sha, refs_hash, commit_count, updated_at, meta_json FROM repo_index_meta WHERE repo_id = ?').get(repoId);
      if (!metaRow) return null;
      const rows = this.db.prepare(`
        SELECT sha, parents, author_name, author_email, author_date, author_time,
               committer_name, committer_email, commit_date, commit_time, subject
        FROM repo_commits WHERE repo_id = ? ORDER BY seq ASC
      `).all(repoId);
      const commits = rows.map(r => ({
        sha: r.sha,
        parents: r.parents ? r.parents.split(' ').filter(Boolean) : [],
        authorName: r.author_name || '',
        authorEmail: r.author_email || '',
        authorDate: r.author_date || '',
        authorTime: r.author_time || 0,
        committerName: r.committer_name || '',
        committerEmail: r.committer_email || '',
        commitDate: r.commit_date || '',
        commitTime: r.commit_time || 0,
        subject: r.subject || ''
      }));
      return {
        headSha: metaRow.head_sha,
        refsHash: metaRow.refs_hash,
        updatedAt: metaRow.updated_at,
        meta: metaRow.meta_json ? JSON.parse(metaRow.meta_json) : null,
        commits
      };
    }
    const file = this._repoCacheFile(repoId);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  saveIndex(repoId, { headSha, refsHash, meta, commits }) {
    const updatedAt = Date.now();
    if (this.mode === 'sqlite' && this.db) {
      this.db.exec('BEGIN');
      try {
        this.db.prepare('DELETE FROM repo_commits WHERE repo_id = ?').run(repoId);
        const insert = this.db.prepare(`
          INSERT INTO repo_commits (
            repo_id, seq, sha, parents, author_name, author_email, author_date, author_time,
            committer_name, committer_email, commit_date, commit_time, subject
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (let i = 0; i < commits.length; i++) {
          const c = commits[i];
          insert.run(
            repoId, i, c.sha, c.parents.join(' '),
            c.authorName, c.authorEmail, c.authorDate, c.authorTime,
            c.committerName, c.committerEmail, c.commitDate, c.commitTime, c.subject
          );
        }
        this.db.prepare(`
          INSERT OR REPLACE INTO repo_index_meta (repo_id, head_sha, refs_hash, commit_count, updated_at, meta_json)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(repoId, headSha || '', refsHash || '', commits.length, updatedAt, JSON.stringify(meta || {}));
        this.db.exec('COMMIT');
        return;
      } catch (err) {
        try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    }
    const file = this._repoCacheFile(repoId);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ headSha, refsHash, updatedAt, meta, commits }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  saveProviderData(repoId, providerKey, payload) {
    const updatedAt = Date.now();
    if (this.mode === 'sqlite' && this.db) {
      this.db.prepare(`
        INSERT OR REPLACE INTO repo_providers (repo_id, provider_key, updated_at, payload_json)
        VALUES (?, ?, ?, ?)
      `).run(repoId, providerKey, updatedAt, JSON.stringify(payload));
      return;
    }
    const file = this._providerCacheFile(repoId, providerKey);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ updatedAt, payload }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  loadProviderData(repoId, providerKey) {
    if (this.mode === 'sqlite' && this.db) {
      const row = this.db.prepare('SELECT updated_at, payload_json FROM repo_providers WHERE repo_id = ? AND provider_key = ?').get(repoId, providerKey);
      if (!row) return null;
      return { updatedAt: row.updated_at, payload: JSON.parse(row.payload_json) };
    }
    const file = this._providerCacheFile(repoId, providerKey);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  deleteRepoCache(repoId) {
    if (this.mode === 'sqlite' && this.db) {
      this.db.prepare('DELETE FROM repo_commits WHERE repo_id = ?').run(repoId);
      this.db.prepare('DELETE FROM repo_index_meta WHERE repo_id = ?').run(repoId);
      this.db.prepare('DELETE FROM repo_providers WHERE repo_id = ?').run(repoId);
      return;
    }
    const file = this._repoCacheFile(repoId);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }

  clearAll() {
    if (this.mode === 'sqlite' && this.db) {
      this.db.exec('DELETE FROM repo_commits; DELETE FROM repo_index_meta; DELETE FROM repo_providers;');
      return;
    }
    if (fs.existsSync(this.cacheDir)) {
      for (const name of fs.readdirSync(this.cacheDir)) {
        if (name.endsWith('.index.json') || name.endsWith('.provider.json')) {
          try { fs.unlinkSync(path.join(this.cacheDir, name)); } catch { /* ignore */ }
        }
      }
    }
  }

  stats() {
    let totalSizeBytes = 0;
    let cachedRepos = 0;
    if (fs.existsSync(this.cacheDir)) {
      for (const name of fs.readdirSync(this.cacheDir)) {
        try {
          const st = fs.statSync(path.join(this.cacheDir, name));
          if (st.isFile()) totalSizeBytes += st.size;
        } catch { /* ignore */ }
      }
    }
    if (this.mode === 'sqlite' && this.db) {
      const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM repo_index_meta').get();
      cachedRepos = row?.cnt || 0;
    } else if (fs.existsSync(this.cacheDir)) {
      cachedRepos = fs.readdirSync(this.cacheDir).filter(f => f.endsWith('.index.json')).length;
    }
    return { mode: this.mode, cacheDir: this.cacheDir, totalSizeBytes, cachedRepos };
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch { /* ignore */ }
      this.db = null;
    }
  }
}
