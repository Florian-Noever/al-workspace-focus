import { describe, expect, it } from 'vitest';

import { parseGitDirPointer, parseHeadBranch } from '../../src/workspace/gitHead';

describe('Git HEAD branch', () => {
    it.each([
        ['ref: refs/heads/main\n', 'main'],
        ['ref: refs/heads/feature/x\n', 'feature/x'],
        ['ref: refs/heads/release-1.0\r\n', 'release-1.0'],
        ['\uFEFFref: refs/heads/main', 'main'],
        ['  ref:   refs/heads/main  \n', 'main'],
        ['ref:refs/heads/main', 'main'],
        ['ref: refs/heads/main\nref: refs/heads/other\n', 'main']
    ])('reads the branch from %j', (text, branch) => {
        expect(parseHeadBranch(text)).toBe(branch);
    });

    it.each([
        ['a detached SHA-1 HEAD', '0123456789abcdef0123456789abcdef01234567\n'],
        ['a detached SHA-256 HEAD', `${'0123456789abcdef'.repeat(4)}\n`],
        ['the reftable placeholder', 'ref: refs/heads/.invalid\n'],
        ['a tag', 'ref: refs/tags/v1.0\n'],
        ['a remote-tracking ref', 'ref: refs/remotes/origin/main\n'],
        ['an empty file', ''],
        ['an empty branch', 'ref: refs/heads/\n'],
        ['a name with a space', 'ref: refs/heads/a b\n'],
        ['a NUL character', 'ref: refs/heads/a\0b\n'],
        ['an oversized name', `ref: refs/heads/${'a'.repeat(1025)}\n`]
    ])('returns null for %s', (_label, text) => {
        expect(parseHeadBranch(text)).toBeNull();
    });
});

describe('.git file pointer', () => {
    it.each([
        ['gitdir: ../repo/.git/worktrees/wt\n', '../repo/.git/worktrees/wt'],
        ['gitdir: C:/src/repo/.git/worktrees/wt\r\n', 'C:/src/repo/.git/worktrees/wt'],
        ['gitdir: /home/user/repo/.git/modules/sub', '/home/user/repo/.git/modules/sub'],
        ['gitdir:   //server/share/repo/.git  \n', '//server/share/repo/.git'],
        ['\uFEFFgitdir: .git/modules/x', '.git/modules/x']
    ])('reads the git directory from %j', (text, directory) => {
        expect(parseGitDirPointer(text)).toBe(directory);
    });

    it.each([
        ['an empty file', ''],
        ['an empty pointer', 'gitdir:   \n'],
        ['another first line', 'ref: refs/heads/main\ngitdir: ../repo/.git\n'],
        ['leading whitespace', ' gitdir: ../repo/.git'],
        ['a NUL character', 'gitdir: ../re\0po/.git'],
        ['an oversized path', `gitdir: ${'a'.repeat(32769)}`]
    ])('returns null for %s', (_label, text) => {
        expect(parseGitDirPointer(text)).toBeNull();
    });
});
