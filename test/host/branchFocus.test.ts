import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BranchFocus } from '../../src/services/branchFocus';
import { BranchMemoryStore } from '../../src/services/branchMemoryStore';
import { filesystemHost, WorkspaceUris } from '../../src/services/workspaceOrigin';
import { BRANCH_MEMORY_VERSION, CACHE_FORMAT_VERSION, EXTENSION_NAME, PATH_POLICY, TRANSFORM_VERSION } from '../../src/shared/settings';
import { serializeBranchMemory } from '../../src/workspace/branchMemory';
import { appId, ORIGIN } from '../support/fixtures';
import { changeSetting, changeWindowState, FileType, fireFileEvent, grantWorkspaceTrust, memoryFiles, RelativePattern, resetVscode, setFile, setSetting, Uri, watcherCount, workspace } from '../support/vscodeMock';

import type { BranchFocusTarget } from '../../src/services/branchFocus';
import type { ActiveFocus, WorkspaceOrigin } from '../../src/shared/focusTypes';
import type { RememberedFocus } from '../../src/workspace/branchMemory';

const SETTING = 'alWorkspaceFocus.rememberFocusForGitBranches';
const SOURCE_KEY = 'b'.repeat(64);
const REPO = Uri.parse('file:///repo');
const GIT = Uri.joinPath(REPO, '.git');
const HEAD = Uri.joinPath(GIT, 'HEAD');
const MEMORY = Uri.parse(`file:///repo/.focussed/${SOURCE_KEY}/branches.json`);
const DETACHED = '0123456789abcdef0123456789abcdef01234567\n';
const instances: BranchFocus[] = [];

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

function activeFocus(selectedIds: readonly string[] = [appId(2)], origin: WorkspaceOrigin = ORIGIN): ActiveFocus {
    return {
        workspaceUri: `file:///repo/.focussed/${SOURCE_KEY}/${'c'.repeat(64)}/${'d'.repeat(32)}/focus.code-workspace`,
        modified: false,
        metadata: {
            owner: EXTENSION_NAME,
            formatVersion: CACHE_FORMAT_VERSION,
            transformVersion: TRANSFORM_VERSION,
            pathPolicy: PATH_POLICY,
            hostFingerprint: 'f'.repeat(64),
            sourceKey: SOURCE_KEY,
            inputHash: 'c'.repeat(64),
            workspaceDigest: 'a'.repeat(64),
            origin,
            selectedIds,
            selectedNames: selectedIds,
            options: { includeTests: false },
            roots: selectedIds,
            appCount: selectedIds.length
        }
    };
}

function targetFixture(focus: ActiveFocus | null = activeFocus()) {
    return { intactFocus: focus, openRememberedFocus: vi.fn<BranchFocusTarget['openRememberedFocus']>(() => Promise.resolve()) };
}

function branchFocus() {
    const log = { info: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>(), debug: vi.fn<(message: string) => void>() };
    const uris = new WorkspaceUris(filesystemHost(REPO));
    const branches = new BranchFocus(new BranchMemoryStore(uris, log), uris, log, 0);
    instances.push(branches);
    return { branches, log };
}

function remember(entries: ReadonlyArray<Omit<RememberedFocus, 'updated'>>): void {
    setFile(Uri.parse('file:///repo/.focussed'), '', FileType.Directory);
    setFile(Uri.joinPath(MEMORY, '..'), '', FileType.Directory);
    setFile(MEMORY, serializeBranchMemory(entries.map(entry => ({ ...entry, updated: 1 }))));
}

function remembered(): readonly RememberedFocus[] | undefined {
    const file = memoryFiles().get(MEMORY.toString());
    if (file === undefined) {
        return undefined;
    }
    const memory = JSON.parse(new TextDecoder().decode(file.bytes)) as { readonly owner: string; readonly formatVersion: number; readonly branches: readonly RememberedFocus[] };
    expect(memory).toMatchObject({ owner: EXTENSION_NAME, formatVersion: BRANCH_MEMORY_VERSION });
    return memory.branches;
}

function checkout(text: string): void {
    setFile(HEAD, text);
    fireFileEvent('change', HEAD);
}

describe('following Git branches in a focused window', () => {
    it('remembers the current focus for a branch that has none and keeps it open', async () => {
        const { branches } = branchFocus();
        const target = targetFixture();
        branches.start(target);
        await branches.idle();
        expect(remembered()).toEqual([{ branch: 'main', selectedIds: [appId(2)], includeTests: false, updated: expect.any(Number) as number }]);
        expect(memoryFiles().has('file:///repo/.focussed/.gitignore')).toBe(true);
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(watcherCount()).toBe(1);
    });

    it('opens the focus remembered for a branch when it is checked out', async () => {
        remember([{ branch: 'feature/x', selectedIds: [appId(3)], includeTests: true }]);
        const { branches } = branchFocus();
        const target = targetFixture();
        branches.start(target);
        await branches.idle();
        checkout('ref: refs/heads/feature/x\n');
        await vi.waitFor(() => { expect(target.openRememberedFocus).toHaveBeenCalledOnce(); });
        expect(target.openRememberedFocus).toHaveBeenCalledWith('feature/x', expect.objectContaining({ selectedIds: [appId(3)], includeTests: true }));
    });

    it('opens the remembered focus at activation after a checkout while the window was closed', async () => {
        remember([{ branch: 'main', selectedIds: [appId(3)], includeTests: false }]);
        const { branches } = branchFocus();
        const target = targetFixture();
        branches.start(target);
        await branches.idle();
        expect(target.openRememberedFocus).toHaveBeenCalledExactlyOnceWith('main', expect.objectContaining({ selectedIds: [appId(3)] }));
    });

    it('keeps an equal remembered focus without rewriting the file', async () => {
        remember([{ branch: 'main', selectedIds: [appId(2)], includeTests: false }]);
        const { branches } = branchFocus();
        const target = targetFixture();
        branches.start(target);
        await branches.idle();
        expect(target.openRememberedFocus).not.toHaveBeenCalled();
        expect(workspace.fs.writeFile).not.toHaveBeenCalled();
    });

    it('ignores a detached HEAD', async () => {
        setFile(HEAD, DETACHED);
        remember([{ branch: 'release', selectedIds: [appId(3)], includeTests: false }]);
        const { branches } = branchFocus();
        const target = targetFixture();
        branches.start(target);
        await branches.idle();
        expect(remembered()).toHaveLength(1);
        expect(watcherCount()).toBe(1);
        checkout('ref: refs/heads/release\n');
        await vi.waitFor(() => { expect(target.openRememberedFocus).toHaveBeenCalledOnce(); });
        workspace.fs.readFile.mockClear();
        checkout(DETACHED);
        await vi.waitFor(() => { expect(workspace.fs.readFile).toHaveBeenCalledWith(HEAD); });
        await branches.idle();
        expect(target.openRememberedFocus).toHaveBeenCalledOnce();
        expect(remembered()?.map(entry => entry.branch)).toEqual(['release']);
    });

    it('re-reads HEAD when the window regains focus', async () => {
        remember([{ branch: 'feature', selectedIds: [appId(3)], includeTests: false }]);
        const { branches } = branchFocus();
        const target = targetFixture();
        branches.start(target);
        await branches.idle();
        setFile(HEAD, 'ref: refs/heads/feature\n');
        changeWindowState(true);
        await vi.waitFor(() => { expect(target.openRememberedFocus).toHaveBeenCalledWith('feature', expect.anything()); });
    });

    it('follows a worktree through its .git file', async () => {
        setFile(GIT, 'gitdir: ../store/.git/worktrees/repo\n');
        const worktree = Uri.parse('file:///store/.git/worktrees/repo');
        setFile(Uri.joinPath(worktree, 'HEAD'), 'ref: refs/heads/topic\n');
        const { branches } = branchFocus();
        branches.start(targetFixture());
        await branches.idle();
        expect(remembered()?.map(entry => entry.branch)).toEqual(['topic']);
        const pattern = workspace.createFileSystemWatcher.mock.calls[0]?.[0];
        expect(pattern instanceof RelativePattern ? [pattern.baseUri.toString(), pattern.pattern] : null).toEqual([worktree.toString(), 'HEAD']);
    });

    it('stays inactive outside a Git repository', async () => {
        setFile(Uri.parse('file:///elsewhere'), '', FileType.Directory);
        const { branches, log } = branchFocus();
        branches.start(targetFixture(activeFocus([appId(2)], { kind: 'workspace', uri: 'file:///elsewhere/source.code-workspace', label: 'source.code-workspace' })));
        await branches.idle();
        expect(log.info).toHaveBeenCalledWith('The original workspace is not inside a Git repository; focuses are not remembered per branch.');
        expect(watcherCount()).toBe(0);
    });

    it('does nothing without an intact focus', async () => {
        const { branches } = branchFocus();
        branches.start(targetFixture(null));
        await branches.idle();
        expect(watcherCount()).toBe(0);
        expect(workspace.fs.stat).not.toHaveBeenCalled();
    });

    it('starts and stops with the setting', async () => {
        setSetting(SETTING, false);
        const { branches } = branchFocus();
        branches.start(targetFixture());
        await branches.idle();
        expect(watcherCount()).toBe(0);
        expect(remembered()).toBeUndefined();
        changeSetting(SETTING, true);
        await branches.idle();
        expect(watcherCount()).toBe(1);
        expect(remembered()).toHaveLength(1);
        changeSetting(SETTING, false);
        expect(watcherCount()).toBe(0);
    });

    it('starts when the workspace becomes trusted', async () => {
        workspace.isTrusted = false;
        const { branches } = branchFocus();
        branches.start(targetFixture());
        await branches.idle();
        expect(watcherCount()).toBe(0);
        grantWorkspaceTrust();
        await branches.idle();
        expect(watcherCount()).toBe(1);
        expect(remembered()).toHaveLength(1);
    });

    it('replaces an invalid memory file', async () => {
        remember([]);
        setFile(MEMORY, '{ "branches": ');
        const { branches, log } = branchFocus();
        branches.start(targetFixture());
        await branches.idle();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Ignoring the remembered Git branch focuses'));
        expect(remembered()?.map(entry => entry.branch)).toEqual(['main']);
    });

    it('does not overwrite unsaved edits to the memory file', async () => {
        workspace.textDocuments = [{ uri: MEMORY, isDirty: true }];
        const { branches, log } = branchFocus();
        branches.start(targetFixture());
        await branches.idle();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Save or close the unsaved edits'));
        expect(remembered()).toBeUndefined();
    });

    it('stops watching when disposed', async () => {
        const { branches } = branchFocus();
        const target = targetFixture();
        branches.start(target);
        await branches.idle();
        branches.dispose();
        expect(watcherCount()).toBe(0);
        changeSetting(SETTING, true);
        await branches.idle();
        expect(watcherCount()).toBe(0);
    });
});

describe('recording the focus that opens', () => {
    it('remembers the selection for the checked-out branch, newest branch first', async () => {
        const { branches } = branchFocus();
        await branches.record(ORIGIN, SOURCE_KEY, { selectedIds: [appId(1), appId(3)], includeTests: true });
        expect(remembered()).toEqual([{ branch: 'main', selectedIds: [appId(1), appId(3)], includeTests: true, updated: expect.any(Number) as number }]);
        setFile(HEAD, 'ref: refs/heads/feature\n');
        await branches.record(ORIGIN, SOURCE_KEY, { selectedIds: [appId(2)], includeTests: false });
        expect(remembered()?.map(entry => entry.branch)).toEqual(['feature', 'main']);
    });

    it('records nothing while off or detached, and logs instead of throwing', async () => {
        setSetting(SETTING, false);
        const { branches, log } = branchFocus();
        await branches.record(ORIGIN, SOURCE_KEY, { selectedIds: [appId(1)], includeTests: false });
        expect(remembered()).toBeUndefined();
        setSetting(SETTING, true);
        setFile(HEAD, DETACHED);
        await branches.record(ORIGIN, SOURCE_KEY, { selectedIds: [appId(1)], includeTests: false });
        expect(remembered()).toBeUndefined();
        setFile(HEAD, 'ref: refs/heads/main\n');
        await expect(branches.record(ORIGIN, SOURCE_KEY, { selectedIds: ['not-a-guid'], includeTests: false })).resolves.toBeUndefined();
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Could not remember the focus for the current Git branch'));
        expect(remembered()).toBeUndefined();
    });

    it('reports an invalid setting once and treats it as off', async () => {
        setSetting(SETTING, 'true');
        const { branches, log } = branchFocus();
        await branches.record(ORIGIN, SOURCE_KEY, { selectedIds: [appId(1)], includeTests: false });
        await branches.record(ORIGIN, SOURCE_KEY, { selectedIds: [appId(1)], includeTests: false });
        expect(log.warn).toHaveBeenCalledExactlyOnceWith('alWorkspaceFocus.rememberFocusForGitBranches must be a boolean; focuses are not remembered per Git branch.');
        expect(remembered()).toBeUndefined();
    });
});
