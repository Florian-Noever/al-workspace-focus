import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BranchFocus } from '../../src/services/branchFocus';
import { BranchMemoryStore } from '../../src/services/branchMemoryStore';
import { originSourceKey } from '../../src/services/cacheFolders';
import { filesystemHost, WorkspaceUris } from '../../src/services/workspaceOrigin';
import { BRANCH_MEMORY_VERSION, CACHE_FORMAT_VERSION, EXTENSION_NAME, PATH_POLICY, TRANSFORM_VERSION } from '../../src/shared/settings';
import { serializeBranchMemory } from '../../src/workspace/branchMemory';
import { appId, ORIGIN } from '../support/fixtures';
import { changeSetting, changeWindowState, FileType, fireFileEvent, grantWorkspaceTrust, memoryFiles, RelativePattern, resetVscode, setFile, setSetting, Uri, watcherCount, workspace } from '../support/vscodeMock';

import type { BranchFocusTarget } from '../../src/services/branchFocus';
import type { BranchWindow } from '../../src/services/focusController';
import type { ActiveFocus, WorkspaceOrigin } from '../../src/shared/focusTypes';
import type { BranchMemory, RememberedBranch, RememberedSelection } from '../../src/workspace/branchMemory';

const SETTING = 'alWorkspaceFocus.rememberFocusForGitBranches';
const REPO = Uri.parse('file:///repo');
const GIT = Uri.joinPath(REPO, '.git');
const HEAD = Uri.joinPath(GIT, 'HEAD');
const DETACHED = '0123456789abcdef0123456789abcdef01234567\n';
const FOCUS_2: RememberedSelection = { selectedIds: [appId(2)], includeTests: false, exactSelection: false };
const FOCUS_3: RememberedSelection = { selectedIds: [appId(3)], includeTests: true, exactSelection: false };
const instances: BranchFocus[] = [];
// The memory of the original workspace, where its focused and original windows both find it.
let sourceKey = '';
let memoryUri = Uri.parse('file:///unset');

beforeAll(async () => {
    sourceKey = await originSourceKey(ORIGIN);
    memoryUri = Uri.parse(`file:///repo/.focussed/${sourceKey}/branches.json`);
});

beforeEach(() => {
    resetVscode();
    setFile(REPO, '', FileType.Directory);
    setFile(GIT, '', FileType.Directory);
    setFile(HEAD, 'ref: refs/heads/main\n');
    setSetting(SETTING, true);
});

afterEach(() => {
    for (const instance of instances.splice(0)) {
        instance.dispose();
    }
});

function activeFocus(selectedIds: readonly string[], origin: WorkspaceOrigin): ActiveFocus {
    return {
        workspaceUri: `file:///repo/.focussed/${sourceKey}/${'c'.repeat(64)}/${'d'.repeat(32)}/focus.code-workspace`,
        modified: false,
        metadata: {
            owner: EXTENSION_NAME,
            formatVersion: CACHE_FORMAT_VERSION,
            transformVersion: TRANSFORM_VERSION,
            pathPolicy: PATH_POLICY,
            hostFingerprint: 'f'.repeat(64),
            sourceKey,
            inputHash: 'c'.repeat(64),
            workspaceDigest: 'a'.repeat(64),
            origin,
            selectedIds,
            selectedNames: selectedIds,
            options: { includeTests: false, exactSelection: false },
            roots: selectedIds,
            appCount: selectedIds.length
        }
    };
}

function windowFixture(branchWindow: BranchWindow | null) {
    return {
        branchWindow,
        openRememberedFocus: vi.fn<BranchFocusTarget['openRememberedFocus']>(() => Promise.resolve()),
        unfocusForBranch: vi.fn<BranchFocusTarget['unfocusForBranch']>(() => Promise.resolve())
    };
}

/** A window that shows the focus on app 2. */
function focusedWindow(origin: WorkspaceOrigin = ORIGIN) {
    return windowFixture({ origin, focus: activeFocus([appId(2)], origin) });
}

function originalWindow() {
    return windowFixture({ origin: ORIGIN, focus: null });
}

function branchFocus() {
    const log = { info: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>(), debug: vi.fn<(message: string) => void>() };
    const uris = new WorkspaceUris(filesystemHost(REPO));
    const branches = new BranchFocus(new BranchMemoryStore(uris, log), uris, log, 0);
    instances.push(branches);
    return { branches, log };
}

function remember(checkedOut: string | null, branches: ReadonlyArray<Omit<RememberedBranch, 'updated'>>): void {
    setFile(Uri.parse('file:///repo/.focussed'), '', FileType.Directory);
    setFile(Uri.joinPath(memoryUri, '..'), '', FileType.Directory);
    setFile(memoryUri, serializeBranchMemory({ checkedOut, branches: branches.map(entry => ({ ...entry, updated: 1 })) }));
}

function remembered(): BranchMemory | undefined {
    const file = memoryFiles().get(memoryUri.toString());
    if (file === undefined) {
        return undefined;
    }
    const memory = JSON.parse(new TextDecoder().decode(file.bytes)) as BranchMemory & { readonly owner: string; readonly formatVersion: number };
    expect(memory).toMatchObject({ owner: EXTENSION_NAME, formatVersion: BRANCH_MEMORY_VERSION });
    return { checkedOut: memory.checkedOut, branches: memory.branches };
}

/** How each remembered branch is used, most recent first. */
function states(): ReadonlyArray<readonly [string, RememberedSelection | null]> | undefined {
    return remembered()?.branches.map(entry => [entry.branch, entry.focus] as const);
}

function checkout(text: string): void {
    setFile(HEAD, text);
    fireFileEvent('change', HEAD);
}

async function checkedOut(branch: string): Promise<void> {
    await vi.waitFor(() => { expect(remembered()?.checkedOut).toBe(branch); });
}

describe('following Git branches in a focused window', () => {
    it('remembers the focus for the checked-out branch when nothing is remembered yet', async () => {
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        expect(remembered()).toEqual({ checkedOut: 'main', branches: [{ branch: 'main', focus: FOCUS_2, updated: expect.any(Number) as number }] });
        expect(memoryFiles().has('file:///repo/.focussed/.gitignore')).toBe(true);
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(watcherCount()).toBe(1);
    });

    it('opens the focus a checked-out branch was last used with', async () => {
        remember('main', [{ branch: 'main', focus: FOCUS_2 }, { branch: 'feature/x', focus: FOCUS_3 }]);
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        checkout('ref: refs/heads/feature/x\n');
        await vi.waitFor(() => { expect(target.openRememberedFocus).toHaveBeenCalledExactlyOnceWith('feature/x', FOCUS_3); });
        expect(target.unfocusForBranch).not.toHaveBeenCalled();
        expect(remembered()?.checkedOut).toBe('feature/x');
        expect(states()).toEqual([['feature/x', FOCUS_3], ['main', FOCUS_2]]);
    });

    it('reopens the original workspace for a branch last used without a focus', async () => {
        remember('main', [{ branch: 'main', focus: FOCUS_2 }, { branch: 'release', focus: null }]);
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        checkout('ref: refs/heads/release\n');
        await vi.waitFor(() => { expect(target.unfocusForBranch).toHaveBeenCalledExactlyOnceWith('release'); });
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
    });

    it('keeps the focus for a branch that was never used and remembers it', async () => {
        remember('main', [{ branch: 'main', focus: FOCUS_2 }]);
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        checkout('ref: refs/heads/new\n');
        await checkedOut('new');
        await branches.idle();
        expect(states()).toEqual([['new', FOCUS_2], ['main', FOCUS_2]]);
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(target.unfocusForBranch).not.toHaveBeenCalled();
    });

    it('restores a branch at activation after a checkout while VS Code was closed', async () => {
        remember('feature', [{ branch: 'main', focus: FOCUS_3 }]);
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        expect(target.openRememberedFocus).toHaveBeenCalledExactlyOnceWith('main', FOCUS_3);
        expect(remembered()?.checkedOut).toBe('main');
        // How the branch that was left looked is unknown, so it is not guessed.
        expect(states()).toEqual([['main', FOCUS_3]]);
    });

    it('keeps an equal remembered focus without rewriting the file', async () => {
        remember('main', [{ branch: 'main', focus: FOCUS_2 }]);
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(workspace.fs.writeFile).not.toHaveBeenCalled();
    });

    it('remembers another focus opened on the checked-out branch instead of replacing it', async () => {
        remember('main', [{ branch: 'main', focus: FOCUS_3 }]);
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(states()).toEqual([['main', FOCUS_2]]);
    });

    it('ignores a detached HEAD', async () => {
        setFile(HEAD, DETACHED);
        remember('main', [{ branch: 'release', focus: FOCUS_3 }]);
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        expect(remembered()?.checkedOut).toBe('main');
        expect(watcherCount()).toBe(1);
        checkout('ref: refs/heads/release\n');
        await vi.waitFor(() => { expect(target.openRememberedFocus).toHaveBeenCalledOnce(); });
        workspace.fs.readFile.mockClear();
        checkout(DETACHED);
        await vi.waitFor(() => { expect(workspace.fs.readFile).toHaveBeenCalledWith(HEAD); });
        await branches.idle();
        expect(target.openRememberedFocus).toHaveBeenCalledOnce();
        expect(remembered()?.checkedOut).toBe('release');
    });

    it('re-reads HEAD when the window regains focus', async () => {
        remember('main', [{ branch: 'feature', focus: FOCUS_3 }]);
        const { branches } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        setFile(HEAD, 'ref: refs/heads/feature\n');
        changeWindowState(true);
        await vi.waitFor(() => { expect(target.openRememberedFocus).toHaveBeenCalledWith('feature', FOCUS_3); });
    });

    it('follows a worktree through its .git file', async () => {
        setFile(GIT, 'gitdir: ../store/.git/worktrees/repo\n');
        const worktree = Uri.parse('file:///store/.git/worktrees/repo');
        setFile(Uri.joinPath(worktree, 'HEAD'), 'ref: refs/heads/topic\n');
        const { branches } = branchFocus();
        branches.start(focusedWindow());
        await branches.idle();
        expect(states()).toEqual([['topic', FOCUS_2]]);
        const pattern = workspace.createFileSystemWatcher.mock.calls[0]?.[0];
        expect(pattern instanceof RelativePattern ? [pattern.baseUri.toString(), pattern.pattern] : null).toEqual([worktree.toString(), 'HEAD']);
    });

    it('stays inactive outside a Git repository', async () => {
        setFile(Uri.parse('file:///elsewhere'), '', FileType.Directory);
        const { branches, log } = branchFocus();
        branches.start(focusedWindow({ kind: 'workspace', uri: 'file:///elsewhere/source.code-workspace', label: 'source.code-workspace' }));
        await branches.idle();
        expect(log.info).toHaveBeenCalledWith('The original workspace is not inside a Git repository; focuses are not remembered per branch.');
        expect(watcherCount()).toBe(0);
    });

    it('does nothing while the window shows a modified or unrecognized focus', async () => {
        const { branches } = branchFocus();
        branches.start(windowFixture(null));
        await branches.idle();
        expect(watcherCount()).toBe(0);
        expect(workspace.fs.stat).not.toHaveBeenCalled();
    });

    it('starts and stops with the setting', async () => {
        setSetting(SETTING, false);
        const { branches } = branchFocus();
        branches.start(focusedWindow());
        await branches.idle();
        expect(watcherCount()).toBe(0);
        expect(remembered()).toBeUndefined();
        changeSetting(SETTING, true);
        await branches.idle();
        expect(watcherCount()).toBe(1);
        expect(states()).toHaveLength(1);
        changeSetting(SETTING, false);
        expect(watcherCount()).toBe(0);
    });

    it('starts when the workspace becomes trusted', async () => {
        workspace.isTrusted = false;
        const { branches } = branchFocus();
        branches.start(focusedWindow());
        await branches.idle();
        expect(watcherCount()).toBe(0);
        grantWorkspaceTrust();
        await branches.idle();
        expect(watcherCount()).toBe(1);
        expect(states()).toHaveLength(1);
    });

    it('replaces an invalid memory file', async () => {
        remember(null, []);
        setFile(memoryUri, '{ "branches": ');
        const { branches, log } = branchFocus();
        branches.start(focusedWindow());
        await branches.idle();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Replacing the remembered Git branch focuses'));
        expect(states()).toEqual([['main', FOCUS_2]]);
    });

    it('does not overwrite remembered branches it could not read', async () => {
        remember('feature', [{ branch: 'main', focus: FOCUS_3 }]);
        const before = remembered();
        const read = workspace.fs.readFile.getMockImplementation();
        workspace.fs.readFile.mockImplementation((uri: Uri) => uri.toString() === memoryUri.toString() ? Promise.reject(new Error('The file is busy.')) : read?.(uri) ?? Promise.reject(new Error('No implementation.')));
        const { branches, log } = branchFocus();
        const target = focusedWindow();
        branches.start(target);
        await branches.idle();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('The file is busy.'));
        expect(remembered()).toEqual(before);
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
    });

    it('does not overwrite unsaved edits to the memory file', async () => {
        workspace.textDocuments = [{ uri: memoryUri, isDirty: true }];
        const { branches, log } = branchFocus();
        branches.start(focusedWindow());
        await branches.idle();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Save or close the unsaved edits'));
        expect(remembered()).toBeUndefined();
    });

    it('stops watching when disposed', async () => {
        const { branches } = branchFocus();
        branches.start(focusedWindow());
        await branches.idle();
        branches.dispose();
        expect(watcherCount()).toBe(0);
        changeSetting(SETTING, true);
        await branches.idle();
        expect(watcherCount()).toBe(0);
    });
});

describe('following Git branches in the original workspace', () => {
    it('opens the focus a checked-out branch was last used with', async () => {
        remember('main', [{ branch: 'main', focus: null }, { branch: 'feature', focus: FOCUS_3 }]);
        const { branches } = branchFocus();
        const target = originalWindow();
        branches.start(target);
        await branches.idle();
        expect(workspace.fs.writeFile).not.toHaveBeenCalled();
        checkout('ref: refs/heads/feature\n');
        await vi.waitFor(() => { expect(target.openRememberedFocus).toHaveBeenCalledExactlyOnceWith('feature', FOCUS_3); });
        expect(remembered()?.checkedOut).toBe('feature');
    });

    it('stays in the original workspace for a branch last used without a focus', async () => {
        remember('main', [{ branch: 'main', focus: null }, { branch: 'release', focus: null }]);
        const { branches } = branchFocus();
        const target = originalWindow();
        branches.start(target);
        await branches.idle();
        checkout('ref: refs/heads/release\n');
        await checkedOut('release');
        await branches.idle();
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(target.unfocusForBranch).not.toHaveBeenCalled();
    });

    it('remembers a branch that was never used as used without a focus', async () => {
        remember('main', [{ branch: 'main', focus: FOCUS_2 }]);
        const { branches } = branchFocus();
        const target = originalWindow();
        branches.start(target);
        await branches.idle();
        checkout('ref: refs/heads/new\n');
        await checkedOut('new');
        expect(states()).toEqual([['new', null], ['main', null]]);
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
    });

    it('remembers that the checked-out branch is used without a focus when the original workspace opens', async () => {
        remember('main', [{ branch: 'main', focus: FOCUS_3 }]);
        const { branches } = branchFocus();
        const target = originalWindow();
        branches.start(target);
        await branches.idle();
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(states()).toEqual([['main', null]]);
    });

    it('opens the remembered focus at activation after a checkout while VS Code was closed', async () => {
        remember('feature', [{ branch: 'main', focus: FOCUS_3 }]);
        const { branches } = branchFocus();
        const target = originalWindow();
        branches.start(target);
        await branches.idle();
        expect(target.openRememberedFocus).toHaveBeenCalledExactlyOnceWith('main', FOCUS_3);
    });

    it('reads the memory of version 1.1.0 without opening its focus at once', async () => {
        remember(null, []);
        setFile(memoryUri, JSON.stringify({ owner: EXTENSION_NAME, formatVersion: 1, branches: [{ branch: 'main', selectedIds: [appId(3)], includeTests: true, updated: 1 }, { branch: 'feature', selectedIds: [appId(2)], includeTests: false, updated: 1 }] }));
        const { branches } = branchFocus();
        const target = originalWindow();
        branches.start(target);
        await branches.idle();
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(remembered()).toEqual({ checkedOut: 'main', branches: [{ branch: 'main', focus: null, updated: expect.any(Number) as number }, { branch: 'feature', focus: FOCUS_2, updated: 1 }] });
        checkout('ref: refs/heads/feature\n');
        await vi.waitFor(() => { expect(target.openRememberedFocus).toHaveBeenCalledExactlyOnceWith('feature', FOCUS_2); });
    });

    it('leaves a workspace alone until a focus was remembered for it', async () => {
        const { branches } = branchFocus();
        const target = originalWindow();
        branches.start(target);
        await branches.idle();
        expect(watcherCount()).toBe(0);
        expect(memoryFiles().has('file:///repo/.focussed')).toBe(false);
        expect(workspace.fs.createDirectory).not.toHaveBeenCalled();
        expect(workspace.fs.writeFile).not.toHaveBeenCalled();
    });
});

describe('recording how a branch is used', () => {
    it('remembers the focus that opens for the checked-out branch, newest branch first', async () => {
        const { branches } = branchFocus();
        await branches.record(ORIGIN, sourceKey, FOCUS_3);
        expect(remembered()).toEqual({ checkedOut: 'main', branches: [{ branch: 'main', focus: FOCUS_3, updated: expect.any(Number) as number }] });
        setFile(HEAD, 'ref: refs/heads/feature\n');
        await branches.record(ORIGIN, sourceKey, FOCUS_2);
        expect(remembered()?.checkedOut).toBe('feature');
        expect(states()).toEqual([['feature', FOCUS_2], ['main', FOCUS_3]]);
    });

    it('remembers leaving a focus only for a workspace whose branches are remembered', async () => {
        const { branches, log } = branchFocus();
        await branches.record(ORIGIN, sourceKey, null);
        expect(remembered()).toBeUndefined();
        expect(memoryFiles().has('file:///repo/.focussed')).toBe(false);
        await branches.record(ORIGIN, sourceKey, FOCUS_2);
        await branches.record(ORIGIN, sourceKey, null);
        expect(states()).toEqual([['main', null]]);
        expect(log.info).toHaveBeenLastCalledWith('Remembered that Git branch main is used without a focus.');
    });

    it('records nothing while off, untrusted or detached, and logs instead of throwing', async () => {
        setSetting(SETTING, false);
        const { branches, log } = branchFocus();
        await branches.record(ORIGIN, sourceKey, FOCUS_2);
        expect(remembered()).toBeUndefined();
        setSetting(SETTING, true);
        workspace.isTrusted = false;
        await branches.record(ORIGIN, sourceKey, FOCUS_2);
        expect(remembered()).toBeUndefined();
        workspace.isTrusted = true;
        setFile(HEAD, DETACHED);
        await branches.record(ORIGIN, sourceKey, FOCUS_2);
        expect(remembered()).toBeUndefined();
        setFile(HEAD, 'ref: refs/heads/main\n');
        await expect(branches.record(ORIGIN, sourceKey, { selectedIds: ['not-a-guid'], includeTests: false, exactSelection: false })).resolves.toBeUndefined();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Could not remember how the current Git branch is used'));
        expect(remembered()).toBeUndefined();
    });

    it('reports an invalid setting once and treats it as off', async () => {
        setSetting(SETTING, 'true');
        const { branches, log } = branchFocus();
        await branches.record(ORIGIN, sourceKey, FOCUS_2);
        await branches.record(ORIGIN, sourceKey, FOCUS_2);
        expect(log.warn).toHaveBeenCalledExactlyOnceWith('alWorkspaceFocus.rememberFocusForGitBranches must be a boolean; focuses are not remembered per Git branch.');
        expect(remembered()).toBeUndefined();
    });
});
