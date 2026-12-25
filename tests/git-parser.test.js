import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compareSemverDesc,
  parseCommitIndexRecord,
  parseCommitIndexStream,
  parseFullCommit,
  parseLsTreeZ,
  parseNameStatusZ,
  parseNumstatZ,
  parsePatchIds,
  parseRefs,
  parseRemotes,
  parseSemver,
  parseUnifiedDiff,
  parseWorktrees,
  RS,
  US
} from '../server/git-parser.js';

describe('git-parser', () => {
  it('parses SHA-1 and SHA-256 commit index records safely with unicode & special chars', () => {
    const sha1 = 'a'.repeat(40);
    const parent = 'b'.repeat(40);
    const rec = [
      sha1, parent,
      'Sofía Méndez', 'sofia@example.com',
      '2026-01-15T10:20:30+05:30', '1768452630',
      'Sofía Méndez', 'sofia@example.com',
      '2026-01-15T10:20:30+05:30', '1768452630',
      'feat: add "架构说明" & quotes | pipes ✨'
    ].join(US);
    const parsed = parseCommitIndexRecord(rec);
    assert.equal(parsed.sha, sha1);
    assert.deepEqual(parsed.parents, [parent]);
    assert.equal(parsed.authorName, 'Sofía Méndez');
    assert.ok(parsed.subject.includes('架构说明'));

    // SHA-256 object ID support
    const sha256 = 'c'.repeat(64);
    const rec256 = [sha256, '', 'A', 'a@b', '', '1', 'A', 'a@b', '', '1', 'Root'].join(US);
    assert.equal(parseCommitIndexRecord(rec256).sha, sha256);
    assert.deepEqual(parseCommitIndexRecord(rec256).parents, []);
  });

  it('streams chunked commit records across arbitrary chunk boundaries', () => {
    const r1 = ['1'.repeat(40), '', 'A', 'a@x', '', '10', 'A', 'a@x', '', '10', 'One'].join(US) + RS;
    const r2 = ['2'.repeat(40), '1'.repeat(40), 'B', 'b@x', '', '20', 'B', 'b@x', '', '20', 'Two'].join(US) + RS;
    const full = r1 + r2;
    const mid = Math.floor(r1.length + 12);
    const results = [];
    let left = '';
    left = parseCommitIndexStream(full.slice(0, mid), left, (r) => results.push(r));
    left = parseCommitIndexStream(full.slice(mid), left, (r) => results.push(r));
    assert.equal(results.length, 2);
    assert.equal(results[0].subject, 'One');
    assert.equal(results[1].subject, 'Two');
    assert.equal(left, '');
  });

  it('parses multiline full commit messages', () => {
    const raw = [
      'd'.repeat(40), 'e'.repeat(40) + ' ' + 'f'.repeat(40),
      'Dev', 'd@x', 'Dev Raw', 'dr@x', '2026-02-01T00:00:00Z', '100',
      'Com', 'c@x', '2026-02-01T00:00:00Z', '100',
      'Merge PR #42', 'Line 1\nLine 2\nLine 3'
    ].join(US) + RS;
    const c = parseFullCommit(raw);
    assert.equal(c.parents.length, 2);
    assert.equal(c.body, 'Line 1\nLine 2\nLine 3');
  });

  it('parses annotated vs lightweight tags and semver sorting', () => {
    const output = [
      ['refs/tags/v2.0.0', 'v2.0.0', 'tag', '1'.repeat(40), '2'.repeat(40), '', '', '', 'Elena', '<elena@x>', '2026-03-01T00:00:00Z', '2026-03-01T00:00:00Z', 'Release 2', 'Body'].join(US),
      ['refs/tags/v2.0.0-rc.1', 'v2.0.0-rc.1', 'commit', '3'.repeat(40), '', '', '', '', '', '', '', '2026-02-20T00:00:00Z', '', ''].join(US)
    ].join(RS) + RS;
    const refs = parseRefs(output);
    assert.equal(refs[0].isAnnotatedTag, true);
    assert.equal(refs[0].targetSha, '2'.repeat(40));
    assert.equal(refs[1].isAnnotatedTag, false);
    assert.equal(refs[1].semver.isPrerelease, true);
    assert.ok(compareSemverDesc(parseSemver('v2.0.0'), parseSemver('v2.0.0-rc.1')) < 0);
  });

  it('parses worktrees, remotes, numstat renames/binary, name-status, ls-tree, unified diff, patch-id', () => {
    const wt = parseWorktrees('worktree /tmp/a\0HEAD ' + 'a'.repeat(40) + '\0branch refs/heads/main\0\0worktree /tmp/b\0HEAD ' + 'b'.repeat(40) + '\0detached\0\0');
    assert.equal(wt.length, 2);
    assert.equal(wt[0].branch, 'main');
    assert.equal(wt[1].detached, true);

    const remotes = parseRemotes('origin\thttps://github.com/org/repo.git (fetch)\norigin\thttps://github.com/org/repo.git (push)');
    assert.equal(remotes.length, 1);

    const ns = parseNumstatZ('10\t2\t\0old.js\0new.js\0-\t-\timg.png\0');
    assert.equal(ns.length, 2);
    assert.equal(ns[0].renamed, true);
    assert.equal(ns[0].oldPath, 'old.js');
    assert.equal(ns[1].binary, true);

    const st = parseNameStatusZ('R095\0a.js\0b.js\0A\0c.js\0');
    assert.equal(st[0].status, 'renamed');
    assert.equal(st[0].similarity, 95);
    assert.equal(st[1].status, 'added');

    const tree = parseLsTreeZ('040000 tree ' + 'a'.repeat(40) + ' -\tsrc\x00100644 blob ' + 'b'.repeat(40) + ' 42\tREADME.md\x00');
    assert.equal(tree[0].type, 'tree');
    assert.equal(tree[1].size, 42);

    const diff = parseUnifiedDiff('diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n');
    assert.equal(diff.length, 1);
    assert.equal(diff[0].additions, 1);
    assert.equal(diff[0].deletions, 1);

    const pids = parsePatchIds(`${'1'.repeat(40)} ${'2'.repeat(40)}\n`);
    assert.deepEqual(pids.get('1'.repeat(40)), ['2'.repeat(40)]);
  });
});
