import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppFolderContext } from '../../src/services/appFolders';
import { FOCUS_APP_FOLDERS_CONTEXT } from '../../src/shared/settings';
import { changeWorkspaceFolders, commands, contextKeys, FileType, fireFileEvent, resetVscode, setFile, setUriPlatform, Uri, watcherCount, workspace } from '../support/vscodeMock';

const WMS = Uri.file('C:\\repo\\WMS');
const TOOLS = Uri.file('C:\\repo\\AI-Tools');
const LINKED = Uri.file('C:\\repo\\Linked');
const contexts: AppFolderContext[] = [];

beforeEach(() => {
    resetVscode();
    setUriPlatform('win32');
    vi.useFakeTimers();
    setFile(Uri.joinPath(WMS, 'app.json'), '{}');
    setFile(Uri.joinPath(TOOLS, 'src', 'app.json'), '{}');
    setFile(Uri.joinPath(LINKED, 'app.json'), '', FileType.Directory);
    workspace.workspaceFolders = [WMS, TOOLS, LINKED].map((uri, index) => ({ name: uri.path.slice(uri.path.lastIndexOf('/') + 1), uri, index }));
});

afterEach(() => {
    for (const context of contexts.splice(0)) {
        context.dispose();
    }
    vi.useRealTimers();
});

function contextFixture() {
    const log = { warn: vi.fn<(message: string) => void>() };
    const context = new AppFolderContext(log, 10);
    contexts.push(context);
    return { context, log };
}

describe('app folders for the Explorer folder menu', () => {
    it('publishes the roots that directly contain a regular app.json under both path forms', async () => {
        const { context } = contextFixture();
        await context.update();
        expect(contextKeys.get(FOCUS_APP_FOLDERS_CONTEXT)).toEqual({ 'C:\\repo\\WMS': true, '/C:/repo/WMS': true });
    });

    it('refreshes when app.json is created or deleted directly in a root', async () => {
        const { context } = contextFixture();
        await context.update();
        fireFileEvent('create', Uri.joinPath(TOOLS, 'src', 'nested', 'app.json'));
        fireFileEvent('change', Uri.joinPath(WMS, 'app.json'));
        expect(vi.getTimerCount()).toBe(0);
        setFile(Uri.joinPath(TOOLS, 'app.json'), '{}');
        fireFileEvent('create', Uri.joinPath(TOOLS, 'app.json'));
        fireFileEvent('create', Uri.joinPath(TOOLS, 'app.json'));
        expect(vi.getTimerCount()).toBe(1);
        await vi.waitFor(() => { expect(contextKeys.get(FOCUS_APP_FOLDERS_CONTEXT)).toHaveProperty(['/C:/repo/AI-Tools'], true); });
    });

    it('refreshes when workspace folders change', async () => {
        const { context } = contextFixture();
        await context.update();
        changeWorkspaceFolders([{ name: 'AI-Tools', uri: TOOLS, index: 0 }]);
        await vi.waitFor(() => { expect(contextKeys.get(FOCUS_APP_FOLDERS_CONTEXT)).toEqual({}); });
    });

    it('drops a result that a newer update superseded', async () => {
        const { context } = contextFixture();
        const stat = workspace.fs.stat.getMockImplementation();
        if (stat === undefined) {
            throw new Error('Filesystem fixture stat is missing');
        }
        let release: () => void = () => { throw new Error('Stat was not blocked'); };
        const blocked = new Promise<void>(resolve => { release = resolve; });
        workspace.fs.stat.mockImplementation(async uri => {
            await blocked;
            return stat(uri);
        });
        const first = context.update();
        workspace.fs.stat.mockImplementation(stat);
        workspace.workspaceFolders = [];
        await context.update();
        release();
        await first;
        expect(contextKeys.get(FOCUS_APP_FOLDERS_CONTEXT)).toEqual({});
    });

    it('logs a failed context update', async () => {
        const { context, log } = contextFixture();
        commands.executeCommand.mockRejectedValue(new Error('Context unavailable'));
        await context.update();
        expect(log.warn).toHaveBeenCalledWith('Could not publish the app folders for the Explorer menu: Context unavailable');
    });

    it('stops listening when disposed', () => {
        const { context } = contextFixture();
        expect(watcherCount()).toBe(1);
        context.dispose();
        expect(watcherCount()).toBe(0);
        changeWorkspaceFolders([]);
        expect(vi.getTimerCount()).toBe(0);
    });
});
