import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, VAULT_FILE, VAULT_KEY_FILE } from './config.js';

/**
 * Security & privacy primitives:
 * - Loopback & Host/Origin/CSRF validation
 * - Canonical path validation against explicitly authorized roots
 * - Argument & ref validation to prevent flag/command injection
 * - Encrypted secret vault (AES-256-GCM) with machine-local key (0600)
 * - Log redaction
 */

export function ensureDir(dirPath, mode = 0o700) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode });
  }
}

/**
 * Validates that a string is a safe Git ref/revision (not starting with '-' and no NUL/control chars).
 */
export function assertSafeGitRef(ref, label = 'reference') {
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 512) {
    throw new SecurityError(`Invalid ${label}`);
  }
  if (ref.startsWith('-') || /[\x00-\x1f\x7f]/.test(ref)) {
    throw new SecurityError(`Unsafe ${label}: rejected control characters or leading hyphen`);
  }
  if (ref.includes('..') && !/^[A-Za-z0-9._/@:^~{}+-]+\.\.\.?[A-Za-z0-9._/@:^~{}+-]+$/.test(ref)) {
    throw new SecurityError(`Unsafe ${label}: malformed range syntax`);
  }
  return ref;
}

/**
 * Validates a single Git ref/revision (disallows `..` range syntax).
 */
export function assertSafeSingleGitRef(ref, label = 'reference') {
  assertSafeGitRef(ref, label);
  if (ref.includes('..')) {
    throw new SecurityError(`Unsafe ${label}: range syntax is not allowed`);
  }
  return ref;
}

/**
 * Validates an HTTP/HTTPS URL (used for provider API base URLs).
 */
export function assertSafeHttpUrl(url, label = 'URL') {
  if (typeof url !== 'string' || url.trim().length === 0) {
    throw new SecurityError(`Invalid ${label}`);
  }
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new SecurityError(`Malformed ${label}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SecurityError(`Unsupported ${label} protocol: ${parsed.protocol}`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Validates a repo-relative file path (prevents absolute paths, NUL bytes, and parent traversal).
 */
export function assertSafeRepoFilePath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 4096) {
    throw new SecurityError('Invalid file path');
  }
  if (filePath.includes('\0') || filePath.includes('\r') || filePath.includes('\n')) {
    throw new SecurityError('Unsafe file path: control characters not permitted');
  }
  if (path.isAbsolute(filePath) || /^[A-Za-z]:/.test(filePath)) {
    throw new SecurityError('Unsafe file path: absolute paths not permitted');
  }
  const normalized = path.posix.normalize(filePath.replace(/\\/g, '/'));
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new SecurityError('Unsafe file path: directory traversal not permitted');
  }
  return normalized === '.' ? '' : normalized;
}

/**
 * Validates that a candidate filesystem path is canonical and resides inside one of the authorized root directories.
 */
export function canonicalizePath(inputPath) {
  if (typeof inputPath !== 'string' || inputPath.trim().length === 0) {
    throw new SecurityError('Path is required');
  }
  if (inputPath.includes('\0')) {
    throw new SecurityError('Path contains NUL byte');
  }
  const resolved = path.resolve(inputPath.trim());
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new SecurityError(`Path does not exist: ${inputPath}`);
    }
    throw err;
  }
}

export function isPathWithin(targetPath, rootPath) {
  const normTarget = path.resolve(targetPath);
  const normRoot = path.resolve(rootPath);
  const cmpTarget = process.platform === 'win32' ? normTarget.toLowerCase() : normTarget;
  const cmpRoot = process.platform === 'win32' ? normRoot.toLowerCase() : normRoot;
  if (cmpTarget === cmpRoot) return true;
  const rel = path.relative(cmpRoot, cmpTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function assertPathAuthorized(candidatePath, authorizedDirs) {
  const canonical = canonicalizePath(candidatePath);
  for (const dir of authorizedDirs) {
    try {
      const canonicalRoot = canonicalizePath(dir);
      if (isPathWithin(canonical, canonicalRoot)) {
        return canonical;
      }
    } catch {
      // Skip stale authorized roots
    }
  }
  throw new SecurityError('Access denied: path is outside explicitly authorized directories. Add its parent directory in Settings or authorize it when opening.');
}

/**
 * Validates remote repository URLs (http/https/ssh/git only; no file:// or ext:: tricks).
 */
export function assertSafeRemoteUrl(url) {
  if (typeof url !== 'string' || url.trim().length === 0) {
    throw new SecurityError('Remote URL is required');
  }
  const trimmed = url.trim();
  if (trimmed.startsWith('-') || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new SecurityError('Unsafe remote URL');
  }
  // Allow SCP-like SSH syntax: git@host:owner/repo.git
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+$/.test(trimmed)) {
    return trimmed;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SecurityError('Malformed remote URL');
  }
  const allowedProtocols = new Set(['https:', 'http:', 'ssh:', 'git:']);
  if (!allowedProtocols.has(parsed.protocol)) {
    throw new SecurityError(`Unsupported URL protocol: ${parsed.protocol}. Only https, http, ssh, and git are permitted.`);
  }
  return trimmed;
}

/**
 * Strip potential credentials from URLs before returning or logging.
 */
export function sanitizeRemoteUrl(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = '';
    if (parsed.username && parsed.username !== 'git') parsed.username = '***';
    return parsed.toString();
  } catch {
    return url.replace(/:\/\/[^@]+@/, '://***@');
  }
}

export function isLoopbackHostHeader(hostHeader, port) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const host = hostHeader.trim().toLowerCase();
  const allowed = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
    '127.0.0.1',
    'localhost',
    '[::1]'
  ]);
  return allowed.has(host);
}

export function isAllowedOrigin(origin, port) {
  if (!origin) return true; // Same-origin non-CORS requests or curl without Origin
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.toLowerCase();
    const isLoopback = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
    const portMatch = parsed.port === '' || Number(parsed.port) === Number(port);
    return isLoopback && portMatch && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function timingSafeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function redactSecrets(text, extraSecrets = []) {
  if (typeof text !== 'string') return '';
  let out = text
    .replace(/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, '$1_[REDACTED]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, 'github_pat_[REDACTED]')
    .replace(/\bglpat-[A-Za-z0-9_-]{16,}\b/g, 'glpat-[REDACTED]')
    .replace(/(Authorization:\s*(?:Bearer|token)\s+)[^\s]+/gi, '$1[REDACTED]')
    .replace(/(PRIVATE-TOKEN:\s*)[^\s]+/gi, '$1[REDACTED]');
  for (const s of extraSecrets) {
    if (s && typeof s === 'string' && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out;
}

export class SecurityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SecurityError';
    this.statusCode = 403;
  }
}

/**
 * Local encrypted credential vault using AES-256-GCM.
 * Tokens are never returned to the frontend or written to logs/exports.
 */
export class SecretVault {
  constructor(vaultFile = VAULT_FILE, keyFile = VAULT_KEY_FILE) {
    this.vaultFile = vaultFile;
    this.keyFile = keyFile;
  }

  _getKey() {
    ensureDir(path.dirname(this.keyFile), 0o700);
    if (fs.existsSync(this.keyFile)) {
      const raw = fs.readFileSync(this.keyFile, 'utf8').trim();
      return Buffer.from(raw, 'base64');
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.keyFile, key.toString('base64'), { mode: 0o600 });
    try { fs.chmodSync(this.keyFile, 0o600); } catch { /* Windows fallback */ }
    return key;
  }

  _readVault() {
    if (!fs.existsSync(this.vaultFile)) return {};
    try {
      const envelope = JSON.parse(fs.readFileSync(this.vaultFile, 'utf8'));
      const key = this._getKey();
      const iv = Buffer.from(envelope.iv, 'base64');
      const tag = Buffer.from(envelope.tag, 'base64');
      const data = Buffer.from(envelope.data, 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      return JSON.parse(plaintext);
    } catch {
      return {};
    }
  }

  _writeVault(secrets) {
    ensureDir(path.dirname(this.vaultFile), 0o700);
    const key = this._getKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(secrets), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope = {
      v: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64')
    };
    const tmp = `${this.vaultFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(envelope), { mode: 0o600 });
    fs.renameSync(tmp, this.vaultFile);
    try { fs.chmodSync(this.vaultFile, 0o600); } catch { /* Windows fallback */ }
  }

  set(key, value) {
    const secrets = this._readVault();
    if (!value) {
      delete secrets[key];
    } else {
      secrets[key] = String(value);
    }
    this._writeVault(secrets);
  }

  get(key) {
    const secrets = this._readVault();
    return secrets[key] || null;
  }

  has(key) {
    const secrets = this._readVault();
    return Boolean(secrets[key]);
  }

  delete(key) {
    const secrets = this._readVault();
    delete secrets[key];
    this._writeVault(secrets);
  }

  listKeys() {
    return Object.keys(this._readVault());
  }
}

export function ensureAppDataDirs() {
  ensureDir(DATA_DIR, 0o700);
}
