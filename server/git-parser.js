/**
 * Delimiter-safe Git output parsers.
 * Uses ASCII control delimiters (\x1e Record Separator, \x1f Unit Separator, \x00 NUL)
 * so multiline messages, quotes, pipes, unicode, and unusual file names never break parsing.
 */

export const RS = '\x1e';
export const US = '\x1f';
export const NUL = '\0';

/**
 * Format string for batched commit history extraction.
 * Supports SHA-1 (40 hex) and SHA-256 (64 hex) transparently.
 * Fields:
 *   0: sha (%H)
 *   1: parents space-separated (%P)
 *   2: authorName (%aN) - mailmap aware when useMailmap=true
 *   3: authorEmail (%aE)
 *   4: authorRawName (%an)
 *   5: authorRawEmail (%ae)
 *   6: authorDate ISO (%aI)
 *   7: authorTimestamp unix (%at)
 *   8: committerName (%cN)
 *   9: committerEmail (%cE)
 *   10: commitDate ISO (%cI)
 *   11: commitTimestamp unix (%ct)
 *   12: subject (%s)
 *   13: body (%b)
 */
export const COMMIT_LOG_FORMAT = [
  '%H', '%P',
  '%aN', '%aE', '%an', '%ae', '%aI', '%at',
  '%cN', '%cE', '%cI', '%ct',
  '%s', '%b'
].join(US) + RS;

/**
 * Lightweight format for high-speed indexing of huge (100k+) repositories.
 */
export const COMMIT_INDEX_FORMAT = [
  '%H', '%P',
  '%aN', '%aE', '%aI', '%at',
  '%cN', '%cE', '%cI', '%ct',
  '%s'
].join(US) + RS;

export function parseCommitIndexRecord(rawRecord) {
  const trimmed = rawRecord.replace(/^\n+/, '');
  if (!trimmed) return null;
  const fields = trimmed.split(US);
  if (fields.length < 11) return null;
  const sha = fields[0].trim();
  if (!/^[0-9a-f]{40,64}$/i.test(sha)) return null;
  const parents = fields[1] ? fields[1].trim().split(/\s+/).filter(Boolean) : [];
  return {
    sha,
    parents,
    authorName: fields[2] || '',
    authorEmail: fields[3] || '',
    authorDate: fields[4] || '',
    authorTime: Number(fields[5]) || 0,
    committerName: fields[6] || '',
    committerEmail: fields[7] || '',
    commitDate: fields[8] || '',
    commitTime: Number(fields[9]) || 0,
    subject: (fields[10] || '').replace(/\r?\n/g, ' ').trim()
  };
}

export function parseCommitIndexStream(chunk, leftover, onRecord) {
  const combined = leftover + chunk;
  const parts = combined.split(RS);
  const nextLeftover = parts.pop() || '';
  for (let i = 0; i < parts.length; i++) {
    const rec = parseCommitIndexRecord(parts[i]);
    if (rec) onRecord(rec);
  }
  return nextLeftover;
}

export function parseFullCommit(output) {
  const records = output.split(RS).map(r => r.replace(/^\n+/, '')).filter(Boolean);
  if (records.length === 0) return null;
  const fields = records[0].split(US);
  if (fields.length < 14) return null;
  const sha = fields[0].trim();
  if (!/^[0-9a-f]{40,64}$/i.test(sha)) return null;
  return {
    sha,
    parents: fields[1] ? fields[1].trim().split(/\s+/).filter(Boolean) : [],
    authorName: fields[2] || '',
    authorEmail: fields[3] || '',
    authorRawName: fields[4] || '',
    authorRawEmail: fields[5] || '',
    authorDate: fields[6] || '',
    authorTime: Number(fields[7]) || 0,
    committerName: fields[8] || '',
    committerEmail: fields[9] || '',
    commitDate: fields[10] || '',
    commitTime: Number(fields[11]) || 0,
    subject: (fields[12] || '').trim(),
    body: (fields[13] || '').trim()
  };
}

/**
 * Format string for `git for-each-ref`.
 */
export const REF_FORMAT = [
  '%(refname)',
  '%(refname:short)',
  '%(objecttype)',
  '%(objectname)',
  '%(*objectname)',
  '%(upstream)',
  '%(upstream:short)',
  '%(symref)',
  '%(taggername)',
  '%(taggeremail)',
  '%(taggerdate:iso-strict)',
  '%(creatordate:iso-strict)',
  '%(contents:subject)',
  '%(contents:body)'
].join(US) + RS;

export function parseRefs(output) {
  const refs = [];
  const records = output.split(RS);
  for (const raw of records) {
    const cleaned = raw.replace(/^\r?\n/, '');
    if (!cleaned) continue;
    const f = cleaned.split(US);
    if (f.length < 14) continue;
    const fullName = f[0].trim();
    const shortName = f[1].trim();
    const objectType = f[2].trim();
    const objectName = f[3].trim();
    const peeledName = f[4].trim();
    const upstream = f[5].trim();
    const upstreamShort = f[6].trim();
    const symref = f[7].trim();
    const taggerName = f[8].trim();
    const taggerEmail = f[9].replace(/^<|>$/g, '').trim();
    const taggerDate = f[10].trim();
    const creatorDate = f[11].trim();
    const subject = f[12].trim();
    const body = f[13].trim();

    // Ignore symbolic remote HEAD pointers as branches, keep metadata separately
    let kind = 'other';
    if (fullName.startsWith('refs/heads/')) kind = 'local';
    else if (fullName.startsWith('refs/remotes/')) kind = 'remote';
    else if (fullName.startsWith('refs/tags/')) kind = 'tag';
    else if (fullName === 'refs/stash') kind = 'stash';
    else if (fullName.startsWith('refs/notes/')) kind = 'notes';

    const targetSha = peeledName || objectName;
    const isAnnotatedTag = kind === 'tag' && objectType === 'tag';

    refs.push({
      fullName,
      name: shortName,
      kind,
      objectType,
      objectName,
      targetSha,
      upstream: upstream || null,
      upstreamShort: upstreamShort || null,
      symref: symref || null,
      isAnnotatedTag,
      taggerName: isAnnotatedTag ? taggerName : null,
      taggerEmail: isAnnotatedTag ? taggerEmail : null,
      taggerDate: isAnnotatedTag ? taggerDate : null,
      creatorDate: creatorDate || null,
      subject: isAnnotatedTag ? subject : '',
      body: isAnnotatedTag ? body : '',
      semver: kind === 'tag' ? parseSemver(shortName) : null
    });
  }
  return refs;
}

export function parseSemver(tagName) {
  if (!tagName) return null;
  const m = tagName.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/i);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || null,
    build: m[5] || null,
    isPrerelease: Boolean(m[4]),
    normalized: `${m[1]}.${m[2]}.${m[3]}${m[4] ? '-' + m[4] : ''}`
  };
}

export function compareSemverDesc(a, b) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  if (a.major !== b.major) return b.major - a.major;
  if (a.minor !== b.minor) return b.minor - a.minor;
  if (a.patch !== b.patch) return b.patch - a.patch;
  if (a.isPrerelease !== b.isPrerelease) return a.isPrerelease ? 1 : -1;
  if (a.prerelease && b.prerelease) return b.prerelease.localeCompare(a.prerelease);
  return 0;
}

/**
 * Parses `git worktree list --porcelain -z` output.
 */
export function parseWorktrees(output) {
  const worktrees = [];
  let current = null;
  const tokens = output.split(NUL);
  for (const tok of tokens) {
    if (!tok) {
      if (current) {
        worktrees.push(current);
        current = null;
      }
      continue;
    }
    const idx = tok.indexOf(' ');
    const key = idx === -1 ? tok : tok.slice(0, idx);
    const val = idx === -1 ? '' : tok.slice(idx + 1);
    if (key === 'worktree') {
      if (current) worktrees.push(current);
      current = { path: val, head: null, branch: null, bare: false, detached: false, locked: false, prunable: false };
    } else if (current) {
      if (key === 'HEAD') current.head = val;
      else if (key === 'branch') current.branch = val.replace(/^refs\/heads\//, '');
      else if (key === 'bare') current.bare = true;
      else if (key === 'detached') current.detached = true;
      else if (key === 'locked') current.locked = true;
      else if (key === 'prunable') current.prunable = true;
    }
  }
  if (current) worktrees.push(current);
  return worktrees;
}

/**
 * Parses `git remote -v` output.
 */
export function parseRemotes(output) {
  const map = new Map();
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+(.+)\s+\((fetch|push)\)$/);
    if (!m) continue;
    const [, name, url, type] = m;
    if (!map.has(name)) map.set(name, { name, fetchUrl: null, pushUrl: null });
    const entry = map.get(name);
    if (type === 'fetch') entry.fetchUrl = url;
    else entry.pushUrl = url;
  }
  return Array.from(map.values());
}

/**
 * Parses `git diff-tree --numstat -z -M` output (handles renames & binary files).
 */
export function parseNumstatZ(output) {
  const files = [];
  const tokens = output.split(NUL);
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i++]?.replace(/^[\r\n]+/, '');
    if (!tok) continue;
    const m = tok.match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
    if (!m) continue;
    const [, addStr, delStr, rest] = m;
    const isBinary = addStr === '-' || delStr === '-';
    let oldPath = null;
    let filePath = rest;
    // In -z mode, renames emit "<add>\t<del>\t\0<oldPath>\0<newPath>"
    if (rest === '' && i + 1 < tokens.length) {
      oldPath = tokens[i++];
      filePath = tokens[i++];
    }
    files.push({
      path: filePath,
      oldPath,
      additions: isBinary ? 0 : Number(addStr),
      deletions: isBinary ? 0 : Number(delStr),
      binary: isBinary,
      renamed: Boolean(oldPath && oldPath !== filePath)
    });
  }
  return files;
}

/**
 * Parses `git diff --name-status -z -M` output.
 */
export function parseNameStatusZ(output) {
  const entries = [];
  const tokens = output.split(NUL);
  let i = 0;
  while (i < tokens.length) {
    const statusRaw = tokens[i++];
    if (!statusRaw) continue;
    const code = statusRaw[0];
    const similarity = statusRaw.length > 1 ? Number(statusRaw.slice(1)) || null : null;
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i++] || '';
      const newPath = tokens[i++] || '';
      entries.push({
        status: code === 'R' ? 'renamed' : 'copied',
        code,
        similarity,
        oldPath,
        path: newPath
      });
    } else {
      const filePath = tokens[i++] || '';
      const statusMap = { A: 'added', M: 'modified', D: 'deleted', T: 'typechange', U: 'unmerged', X: 'unknown' };
      entries.push({
        status: statusMap[code] || 'modified',
        code,
        similarity: null,
        oldPath: null,
        path: filePath
      });
    }
  }
  return entries;
}

/**
 * Parses `git ls-tree -l -z` output.
 */
export function parseLsTreeZ(output) {
  const entries = [];
  for (const tok of output.split(NUL)) {
    if (!tok) continue;
    const tabIdx = tok.indexOf('\t');
    if (tabIdx === -1) continue;
    const meta = tok.slice(0, tabIdx).trim().split(/\s+/);
    const name = tok.slice(tabIdx + 1);
    if (meta.length < 3) continue;
    const [mode, type, sha, sizeStr] = meta;
    const size = sizeStr && sizeStr !== '-' ? Number(sizeStr) : null;
    entries.push({ mode, type, sha, size, path: name });
  }
  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'tree' ? -1 : 1;
    return a.path.localeCompare(b.path);
  });
}

/**
 * Parses unified diff output into structured files -> hunks -> lines.
 */
export function parseUnifiedDiff(diffText) {
  const files = [];
  if (!diffText) return files;
  const lines = diffText.split(/\r?\n/);
  let currentFile = null;
  let currentHunk = null;
  let oldLine = 0;
  let newLine = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      currentFile = {
        header: line,
        oldPath: null,
        newPath: null,
        status: 'modified',
        binary: false,
        similarity: null,
        additions: 0,
        deletions: 0,
        hunks: []
      };
      currentHunk = null;
      files.push(currentFile);
      continue;
    }
    if (!currentFile) continue;

    if (line.startsWith('new file mode')) {
      currentFile.status = 'added';
    } else if (line.startsWith('deleted file mode')) {
      currentFile.status = 'deleted';
    } else if (line.startsWith('similarity index ')) {
      currentFile.similarity = Number(line.replace(/\D/g, '')) || null;
    } else if (line.startsWith('rename from ')) {
      currentFile.status = 'renamed';
      currentFile.oldPath = line.slice(12);
    } else if (line.startsWith('rename to ')) {
      currentFile.newPath = line.slice(10);
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      currentFile.binary = true;
    } else if (line.startsWith('--- ')) {
      const p = line.slice(4);
      if (p !== '/dev/null') currentFile.oldPath = p.replace(/^a\//, '');
    } else if (line.startsWith('+++ ')) {
      const p = line.slice(4);
      if (p !== '/dev/null') currentFile.newPath = p.replace(/^b\//, '');
    } else if (line.startsWith('@@ ')) {
      const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (m) {
        oldLine = Number(m[1]);
        newLine = Number(m[3]);
        currentHunk = {
          header: line,
          oldStart: oldLine,
          oldLines: m[2] !== undefined ? Number(m[2]) : 1,
          newStart: newLine,
          newLines: m[4] !== undefined ? Number(m[4]) : 1,
          context: (m[5] || '').trim(),
          lines: []
        };
        currentFile.hunks.push(currentHunk);
      }
    } else if (currentHunk) {
      if (line.startsWith('+')) {
        currentHunk.lines.push({ type: 'add', oldNum: null, newNum: newLine++, content: line.slice(1) });
        currentFile.additions++;
      } else if (line.startsWith('-')) {
        currentHunk.lines.push({ type: 'del', oldNum: oldLine++, newNum: null, content: line.slice(1) });
        currentFile.deletions++;
      } else if (line.startsWith(' ')) {
        currentHunk.lines.push({ type: 'ctx', oldNum: oldLine++, newNum: newLine++, content: line.slice(1) });
      } else if (line.startsWith('\\')) {
        currentHunk.lines.push({ type: 'meta', oldNum: null, newNum: null, content: line.slice(1).trim() });
      }
    }
  }
  return files;
}

/**
 * Parses `git cherry -v` output or patch-id comparisons.
 */
export function parsePatchIds(output) {
  const map = new Map(); // patchId -> sha[]
  for (const line of output.split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{40,64})\s+([0-9a-f]{40,64})$/i);
    if (!m) continue;
    const [, patchId, commitSha] = m;
    if (!map.has(patchId)) map.set(patchId, []);
    map.get(patchId).push(commitSha);
  }
  return map;
}
