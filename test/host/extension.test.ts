import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import manifest from '../../package.json';
import { resolveFocus } from '../../src/al/dependencyGraph';
import { activate } from '../../src/extension/extension';
import { originSourceKey } from '../../src/services/cacheFolders';
import { FocusCache } from '../../src/services/focusCache';
import { FocusController } from '../../src/services/focusController';
import { filesystemHost, WorkspaceUris } from '../../src/services/workspaceOrigin';
import { FOCUS_APP_FOLDERS_CONTEXT, FOCUS_MCP_CONTEXT, FOCUS_MCP_PROVIDER, FOCUS_READY_CONTEXT } from '../../src/shared/settings';
import { serializeBranchMemory } from '../../src/workspace/branchMemory';
import { appId, catalogFixture, rootFixture } from '../support/fixtures';
import { changeWorkspaceFolders, commands, contextKeys, FileType, grantWorkspaceTrust, lm, memoryFiles, outputChannel, resetVscode, setFile, setSetting, token, Uri, window, workspace } from '../support/vscodeMock';

import type * as vscode from 'vscode';

const contexts: vscode.ExtensionContext[] = [];

beforeEach(() => {
    resetVscode();
    workspace.workspaceFile = Uri.file(path.join(process.cwd(), 'source.code-workspace'));
    workspace.workspaceFolders = [{ name: 'App', uri: Uri.file(process.cwd()), index: 0 }];
});

afterEach(() => {
    for (const context of contexts.splice(0)) {
        for (const subscription of context.subscriptions) {
            subscription.dispose();
        }
    }
});

function contextFixture(): vscode.ExtensionContext {
    const subscriptions: vscode.ExtensionContext['subscriptions'] = [];
    const context = { subscriptions, extension: { packageJSON: manifest } } as vscode.ExtensionContext;
    contexts.push(context);
    return context;
}

function mcpProvider(): vscode.McpServerDefinitionProvider {
    const registration = lm.registerMcpServerDefinitionProvider.mock.calls.find(([id]) => id === FOCUS_MCP_PROVIDER);
    if (registration === undefined) {
        throw new Error('Inherited MCP provider was not registered');
    }
    return registration[1];
}

async function focusedMcpFixture(base = Uri.parse('file:///repo%20%26%20tools')) {
    const origin = Uri.joinPath(base, 'original.code-workspace');
    const uris = new WorkspaceUris(filesystemHost(origin));
    const app = Uri.joinPath(base, 'App');
    const root = rootFixture(0, 'App', { uri: app.toString(), absolutePath: uris.pathValue(app) });
    const catalog = catalogFixture([root], {}, { kind: 'workspace', uri: origin.toString(), label: 'original.code-workspace' });
    setFile(base, '', FileType.Directory);
    setFile(app, '', FileType.Directory);
    setFile(Uri.parse(root.manifestUri), root.manifestText ?? '');
    setFile(origin, catalog.workspaceText);
    const vscodeDirectory = Uri.joinPath(base, '.vscode');
    const config = Uri.joinPath(vscodeDirectory, 'mcp.json');
    setFile(vscodeDirectory, '', FileType.Directory);
    setFile(config, '{"servers":{"al-symbols-mcp":{"type":"stdio","command":"npx","args":["al-mcp-server"]}}}');
    const cache = new FocusCache(uris);
    const { active } = await cache.getOrCreate(catalog, resolveFocus(catalog, [appId(1)], { includeTests: false, exactSelection: false }), new AbortController().signal);
    workspace.workspaceFile = Uri.parse(active.workspaceUri);
    workspace.workspaceFolders = [{ name: 'App', uri: app, index: 0 }];
    return { base, config, vscodeDirectory, focus: workspace.workspaceFile };
}

describe('activation readiness', () => {
    it('notifies after initialization and command registration without waiting for dismissal', async () => {
        let complete: () => void = () => { throw new Error('Initialization promise not created'); };
        const initialization = new Promise<void>(resolve => { complete = resolve; });
        vi.spyOn(FocusController.prototype, 'initialize').mockReturnValue(initialization);
        let dismiss: (value: string | undefined) => void = () => { throw new Error('Notification promise not created'); };
        const notification = new Promise<string | undefined>(resolve => { dismiss = resolve; });
        window.showInformationMessage.mockReturnValue(notification);
        const activation = activate(contextFixture());
        expect(commands.registerCommand).not.toHaveBeenCalled();
        expect(window.showInformationMessage).not.toHaveBeenCalled();
        complete();
        await activation;
        expect(commands.registerCommand.mock.calls.map(([id]) => id)).toEqual(['alWorkspaceFocus.focus', 'alWorkspaceFocus.focusApps', 'alWorkspaceFocus.unfocus', 'alWorkspaceFocus.refresh']);
        expect(window.showInformationMessage).toHaveBeenCalledOnce();
        expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(true);
        expect(window.showInformationMessage.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...commands.registerCommand.mock.invocationCallOrder));
        expect(workspace.fs.readFile).not.toHaveBeenCalled();
        expect(workspace.fs.writeFile).not.toHaveBeenCalled();
        await expect(mcpProvider().provideMcpServerDefinitions(token)).resolves.toEqual([]);
        expect(workspace.fs.readFile).not.toHaveBeenCalled();
        dismiss(undefined);
    });

    describe('MCP registration in focused workspaces', () => {
        it('reads the original config only after trust and avoids rediscovering a live native root', async () => {
            const { base, config } = await focusedMcpFixture();
            workspace.isTrusted = false;
            await activate(contextFixture());
            const provider = mcpProvider();
            await expect(provider.provideMcpServerDefinitions(token)).resolves.toEqual([]);
            expect(workspace.fs.readFile).not.toHaveBeenCalledWith(config);
            expect(contextKeys.get(FOCUS_MCP_CONTEXT)).toBe(false);

            grantWorkspaceTrust();
            await expect(provider.provideMcpServerDefinitions(token)).resolves.toMatchObject([
                { label: 'al-symbols-mcp', command: 'npx', args: ['al-mcp-server'], cwd: base }
            ]);
            expect(contextKeys.get(FOCUS_MCP_CONTEXT)).toBe(true);

            changeWorkspaceFolders([...(workspace.workspaceFolders ?? []), { name: 'Original root', uri: base, index: 1 }]);
            await expect(provider.provideMcpServerDefinitions(token)).resolves.toEqual([]);
            expect(contextKeys.get(FOCUS_MCP_CONTEXT)).toBe(false);
        });

        it('refreshes definitions without reopening or rewriting the same focus', async () => {
            const { base, config } = await focusedMcpFixture();
            await activate(contextFixture());
            const provider = mcpProvider();
            await expect(provider.provideMcpServerDefinitions(token)).resolves.toMatchObject([{ command: 'npx' }]);
            const changed = vi.fn<() => void>();
            provider.onDidChangeMcpServerDefinitions?.(changed);
            const command = commands.registerCommand.mock.calls.find(([id]) => id === 'alWorkspaceFocus.refresh')?.[1];
            if (command === undefined) {
                throw new Error('Refresh Focus command was not registered');
            }
            workspace.fs.writeFile.mockClear();
            setFile(config, '{"servers":{"updated":{"command":"node","cwd":"tools"}}}');
            await Promise.resolve(command());
            expect(changed).toHaveBeenCalledOnce();
            await expect(provider.provideMcpServerDefinitions(token)).resolves.toMatchObject([{ label: 'updated', command: 'node', cwd: Uri.joinPath(base, 'tools') }]);
            expect(commands.executeCommand.mock.calls.some(([id]) => id === 'vscode.openFolder')).toBe(false);
            expect(workspace.fs.writeFile).not.toHaveBeenCalled();

            await workspace.fs.delete(config);
            await Promise.resolve(command());
            expect(changed).toHaveBeenCalledTimes(2);
            await expect(provider.provideMcpServerDefinitions(token)).resolves.toEqual([]);
        });

        it('does not publish from a cache that is only recognized for Unfocus recovery', async () => {
            const { config, focus } = await focusedMcpFixture();
            setFile(focus, '{"folders":[]}');
            await activate(contextFixture());
            await expect(mcpProvider().provideMcpServerDefinitions(token)).resolves.toEqual([]);
            expect(contextKeys.get('alWorkspaceFocus.active')).toBe(true);
            expect(contextKeys.get(FOCUS_MCP_CONTEXT)).toBe(false);
            expect(workspace.fs.readFile).not.toHaveBeenCalledWith(config);
        });

        it('does not publish from a cache modified after activation', async () => {
            const { focus } = await focusedMcpFixture();
            await activate(contextFixture());
            setFile(focus, '{"folders":[]}');
            await expect(mcpProvider().provideMcpServerDefinitions(token)).resolves.toEqual([]);
            expect(outputChannel.warn.mock.calls.flat()).toContain('The active focus no longer matches its validated cache entry. No MCP servers were inherited.');
        });

        it('drops in-flight results when the workspace changes and ignores linked configs', async () => {
            const { config, vscodeDirectory } = await focusedMcpFixture();
            await activate(contextFixture());
            const provider = mcpProvider();
            const read = workspace.fs.readFile.getMockImplementation();
            if (read === undefined) {
                throw new Error('Filesystem fixture reader is missing');
            }
            let resume: () => void = () => { throw new Error('MCP config read has not started'); };
            const blocked = new Promise<void>(resolve => { resume = resolve; });
            workspace.fs.readFile.mockImplementation(async uri => {
                const bytes = await read(uri);
                if (uri.toString() === config.toString()) {
                    await blocked;
                }
                return bytes;
            });
            const pending = provider.provideMcpServerDefinitions(token);
            await vi.waitFor(() => { expect(workspace.fs.readFile).toHaveBeenCalledWith(config); });
            changeWorkspaceFolders([]);
            resume();
            await expect(pending).resolves.toEqual([]);

            changeWorkspaceFolders([{ name: 'App', uri: Uri.joinPath(vscodeDirectory, '..', 'App'), index: 0 }]);
            setFile(vscodeDirectory, '', FileType.Directory | FileType.SymbolicLink);
            workspace.fs.readFile.mockClear();
            await expect(provider.provideMcpServerDefinitions(token)).resolves.toEqual([]);
            expect(workspace.fs.readFile).not.toHaveBeenCalledWith(config);
            expect(outputChannel.warn.mock.calls.flat()).toContain('The original .vscode/mcp.json could not be read as a regular UTF-8 file up to 256 KiB. No MCP servers were inherited.');
        });

        it('provides remote HTTP definitions without projecting remote stdio paths as local files', async () => {
            const { config } = await focusedMcpFixture(Uri.parse('vscode-remote://ssh-remote+fixture/repo'));
            setFile(config, '{"servers":{"local":{"command":"node"},"remote":{"type":"http","url":"https://example.test/mcp"}}}');
            await activate(contextFixture());
            await expect(mcpProvider().provideMcpServerDefinitions(token)).resolves.toMatchObject([{ label: 'remote', uri: Uri.parse('https://example.test/mcp') }]);

            setFile(config, '{"servers":{"secret":{"command":"PRIVATE_COMMAND","args":["PRIVATE_ARGUMENT"]}}');
            await expect(mcpProvider().provideMcpServerDefinitions(token)).resolves.toEqual([]);
            expect(outputChannel.warn.mock.calls.flat().join(' ')).not.toContain('PRIVATE_');
            expect(outputChannel.warn.mock.calls.flat()).toContain('The original .vscode/mcp.json is invalid or uses unsupported file-wide settings.');
        });
    });

    it('publishes workspace roots that contain app.json for the Explorer folder menu', async () => {
        const root = workspace.workspaceFolders?.[0]?.uri ?? Uri.file(process.cwd());
        setFile(Uri.joinPath(root, 'app.json'), '{}');
        await activate(contextFixture());
        expect(contextKeys.get(FOCUS_APP_FOLDERS_CONTEXT)).toEqual({ [root.fsPath]: true, [root.path]: true });
        // The menu becomes available only after the folder list is in place.
        const order = (key: string): number[] => commands.executeCommand.mock.calls.flatMap(([id, name], index) => id === 'setContext' && name === key ? [commands.executeCommand.mock.invocationCallOrder[index] ?? 0] : []);
        expect(Math.max(...order(FOCUS_APP_FOLDERS_CONTEXT))).toBeLessThan(Math.max(...order(FOCUS_READY_CONTEXT)));
    });

    it.each(['focus', 'focusApps'] as const)('passes an Explorer multi-selection to %s and a single resource otherwise', async method => {
        const focus = vi.spyOn(FocusController.prototype, method).mockResolvedValue();
        await activate(contextFixture());
        const command = commands.registerCommand.mock.calls.find(([id]) => id === `alWorkspaceFocus.${method}`)?.[1];
        if (command === undefined) {
            throw new Error(`The ${method} command was not registered`);
        }
        const first = Uri.file(path.join(process.cwd(), 'First'));
        const second = Uri.file(path.join(process.cwd(), 'Second'));
        await command(first, [first, second]);
        await command(first, [first]);
        await command(first, { groupId: 1 });
        await command();
        expect(focus.mock.calls).toEqual([[[first, second]], [first], [first], [undefined]]);
    });

    it('remembers an intact focus for the checked-out Git branch when enabled', async () => {
        const { base } = await focusedMcpFixture();
        setFile(Uri.joinPath(base, '.git'), '', FileType.Directory);
        setFile(Uri.joinPath(base, '.git', 'HEAD'), 'ref: refs/heads/main\n');
        setSetting('alWorkspaceFocus.rememberFocusForGitBranches', true);
        await activate(contextFixture());
        const memory = (): Uint8Array | undefined => [...memoryFiles()].find(([key]) => key.endsWith('/branches.json'))?.[1].bytes;
        await vi.waitFor(() => { expect(memory()).toBeDefined(); });
        expect(JSON.parse(new TextDecoder().decode(memory()))).toMatchObject({ checkedOut: 'main', branches: [{ branch: 'main', focus: { selectedIds: [appId(1)], includeTests: false, exactSelection: false } }] });
        expect(commands.executeCommand.mock.calls.some(([id]) => id === 'vscode.openFolder')).toBe(false);
    });

    it('opens the focus a checked-out branch was last used with from the original workspace', async () => {
        const { base, focus } = await focusedMcpFixture();
        const original = Uri.joinPath(base, 'original.code-workspace');
        workspace.workspaceFile = original;
        setFile(Uri.joinPath(base, '.git'), '', FileType.Directory);
        setFile(Uri.joinPath(base, '.git', 'HEAD'), 'ref: refs/heads/main\n');
        const sourceKey = await originSourceKey({ kind: 'workspace', uri: original.toString(), label: 'original.code-workspace' });
        const memory = Uri.joinPath(base, '.focussed', sourceKey, 'branches.json');
        expect(memoryFiles().has(Uri.joinPath(memory, '..').toString())).toBe(true);
        setFile(memory, serializeBranchMemory({ checkedOut: 'feature', branches: [{ branch: 'main', focus: { selectedIds: [appId(1)], includeTests: false, exactSelection: false }, updated: 1 }] }));
        setSetting('alWorkspaceFocus.rememberFocusForGitBranches', true);
        await activate(contextFixture());
        await vi.waitFor(() => { expect(commands.executeCommand.mock.calls.some(([id]) => id === 'vscode.openFolder')).toBe(true); });
        const target = commands.executeCommand.mock.calls.find(([id]) => id === 'vscode.openFolder')?.[1];
        expect(target instanceof Uri ? target.toString() : null).toBe(focus.toString());
        expect(JSON.parse(new TextDecoder().decode(memoryFiles().get(memory.toString())?.bytes))).toMatchObject({ checkedOut: 'main' });
    });

    it('still registers commands when the notification is disabled', async () => {
        setSetting('alWorkspaceFocus.showStartupNotification', false);
        await activate(contextFixture());
        expect(commands.registerCommand).toHaveBeenCalledTimes(4);
        expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(true);
        expect(window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('notifies once when an initially untrusted workspace becomes trusted', async () => {
        workspace.isTrusted = false;
        await activate(contextFixture());
        expect(window.showInformationMessage).not.toHaveBeenCalled();
        grantWorkspaceTrust();
        grantWorkspaceTrust();
        await vi.waitFor(() => { expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(true); });
        expect(window.showInformationMessage).toHaveBeenCalledOnce();
    });

    it('notifies once when an empty window gains workspace folders', async () => {
        workspace.workspaceFile = undefined;
        const folders = workspace.workspaceFolders;
        workspace.workspaceFolders = undefined;
        await activate(contextFixture());
        expect(window.showInformationMessage).not.toHaveBeenCalled();
        changeWorkspaceFolders(folders);
        changeWorkspaceFolders(folders);
        await vi.waitFor(() => { expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(true); });
        expect(window.showInformationMessage).toHaveBeenCalledOnce();
    });

    it('disposes readiness listeners with the extension', async () => {
        workspace.isTrusted = false;
        const context = contextFixture();
        await activate(context);
        for (const subscription of context.subscriptions.splice(0)) {
            subscription.dispose();
        }
        grantWorkspaceTrust();
        changeWorkspaceFolders(workspace.workspaceFolders);
        expect(window.showInformationMessage).not.toHaveBeenCalled();
    });
});
