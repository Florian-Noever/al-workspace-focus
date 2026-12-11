import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import { resolveFocus } from '../../src/al/dependencyGraph';
import { digest } from '../support/digest';
import { FocusController } from '../../src/services/focusController';
import { FocusError } from '../../src/shared/focusTypes';
import { CACHE_FORMAT_VERSION, EXTENSION_NAME, FOCUS_READY_CONTEXT, PATH_POLICY, TRANSFORM_VERSION } from '../../src/shared/settings';
import { cacheInputs, sourceIdentity } from '../../src/workspace/cacheInputs';
import { appId, catalogFixture, dependency, rootFixture } from '../support/fixtures';
import { cancelProgress, commands, ConfigurationTarget, configurationUpdate, contextKeys, FileType, listenerCount, onQuickPick, resetVscode, setFile, setSetting, Uri, window, workspace } from '../support/vscodeMock';

import type { FocusCache } from '../../src/services/focusCache';
import type { BranchRecorder } from '../../src/services/focusController';
import type { WorkspaceFiles } from '../../src/services/workspaceFiles';
import type { ActiveFocus, CacheRecognition, FocusSelection, WorkspaceCatalog } from '../../src/shared/focusTypes';
import type { QuickPick } from '../support/vscodeMock';

const HOST = 'f'.repeat(64);
const controllers: FocusController[] = [];

beforeEach(() => {
    resetVscode();
});

afterEach(() => {
    for (const controller of controllers.splice(0)) {
        controller.dispose();
    }
});

function focusFor(catalog: WorkspaceCatalog, selection: FocusSelection): ActiveFocus {
    const inputHash = digest(cacheInputs(catalog, selection, HOST));
    const sourceKey = digest(sourceIdentity(catalog.origin, HOST));
    return {
        workspaceUri: `file:///temp/al-workspace-focus/${sourceKey}/${inputHash}/focus.code-workspace`,
        modified: false,
        metadata: {
            owner: EXTENSION_NAME,
            formatVersion: CACHE_FORMAT_VERSION,
            transformVersion: TRANSFORM_VERSION,
            pathPolicy: PATH_POLICY,
            hostFingerprint: HOST,
            sourceKey,
            inputHash,
            workspaceDigest: 'a'.repeat(64),
            origin: catalog.origin,
            selectedIds: selection.selectedIds,
            selectedNames: selection.selectedNames,
            options: selection.options,
            roots: selection.roots.map(root => root.name),
            appCount: selection.apps.length
        }
    };
}

function controllerFixture(active = false, recorder?: BranchRecorder) {
    const catalog = catalogFixture([
        rootFixture(0, 'Base'),
        rootFixture(1, 'WMS', { dependencies: [dependency(appId(1), 'Base')] }),
        rootFixture(2, 'Other'),
        rootFixture(3, 'WMS Test', { dependencies: [dependency(appId(1), 'Base')] }),
        rootFixture(4, '.resources', { id: null })
    ]);
    const selected = resolveFocus(catalog, [appId(2)], { includeTests: false, exactSelection: false });
    const focus = focusFor(catalog, selected);
    const recognition: CacheRecognition = active ? { candidate: true, active: focus, diagnostic: null } : { candidate: false, active: null, diagnostic: null };
    const cache = {
        recognize: vi.fn<FocusCache['recognize']>(() => Promise.resolve(recognition)),
        getOrCreate: vi.fn<FocusCache['getOrCreate']>((current, selection) => Promise.resolve({ active: focusFor(current, selection), hit: true, diagnostics: [] })),
        inputHash: vi.fn<FocusCache['inputHash']>((current, selection) => Promise.resolve(digest(cacheInputs(current, selection, HOST))))
    };
    const files = {
        load: vi.fn<WorkspaceFiles['load']>(() => Promise.resolve(catalog)),
        assertCatalogSaved: vi.fn<WorkspaceFiles['assertCatalogSaved']>()
    };
    const uris: ConstructorParameters<typeof FocusController>[2] = {
        same: (left, right) => left.toString() === right.toString(),
        validate: uri => {
            if (uri.scheme !== 'file') {
                throw new FocusError('unsupported-host', 'Unsupported fixture host');
            }
        },
        validateOrigin: origin => {
            if (!origin.uri.startsWith('file:')) {
                throw new FocusError('unsupported-host', 'Unsupported fixture origin');
            }
        }
    };
    const log = { error: vi.fn<() => void>(), warn: vi.fn<() => void>(), info: vi.fn<() => void>(), debug: vi.fn<() => void>(), show: vi.fn<() => void>() };
    const status: ConstructorParameters<typeof FocusController>[4] = { name: undefined, command: undefined, text: '', tooltip: undefined, backgroundColor: undefined, show: vi.fn<() => void>(), hide: vi.fn<() => void>() };
    const controller = new FocusController(cache, files, uris, log, status, { focus: 'alWorkspaceFocus.focus', focusApps: 'alWorkspaceFocus.focusApps', unfocus: 'alWorkspaceFocus.unfocus', refresh: 'alWorkspaceFocus.refresh' }, recorder);
    controllers.push(controller);
    workspace.workspaceFile = Uri.parse(active ? focus.workspaceUri : catalog.origin.uri);
    workspace.workspaceFolders = catalog.roots.map(root => ({ name: root.name, uri: Uri.parse(root.uri), index: root.index }));
    setFile(Uri.parse(catalog.origin.uri), catalog.workspaceText);
    return { controller, cache, files, catalog, focus, log, status };
}

function openCalls(): readonly unknown[][] {
    return commands.executeCommand.mock.calls.filter(([command]) => command === 'vscode.openFolder');
}

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
    let complete: (value: T) => void = () => { throw new Error('Promise not initialized'); };
    const promise = new Promise<T>(resolve => { complete = resolve; });
    return { promise, resolve: complete };
}

describe('startup readiness notification', () => {
    it('shows the readiness message once after publishing UI availability without loading app manifests', async () => {
        const { controller, files } = controllerFixture();
        contextKeys.set('isWorkspaceTrusted', false);
        await controller.updateAvailability();
        await controller.updateAvailability();
        expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(true);
        expect(contextKeys.get('isWorkspaceTrusted')).toBe(false);
        expect(window.showInformationMessage).toHaveBeenCalledExactlyOnceWith('AL Workspace Focus is ready. Open or reopen the context menu of an app folder or app.json to focus on an app.');
        expect(files.load).not.toHaveBeenCalled();
    });

    it('honors the disabled startup-notification setting without disabling the menu', async () => {
        const { controller } = controllerFixture();
        setSetting('alWorkspaceFocus.showStartupNotification', false);
        await controller.updateAvailability();
        expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(true);
        expect(window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('does not claim readiness before trust and workspace folders are available', async () => {
        const { controller } = controllerFixture();
        workspace.isTrusted = false;
        await controller.updateAvailability();
        expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(false);
        expect(window.showInformationMessage).not.toHaveBeenCalled();
        workspace.isTrusted = true;
        const folders = workspace.workspaceFolders;
        workspace.workspaceFolders = [];
        await controller.updateAvailability();
        expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(false);
        expect(window.showInformationMessage).not.toHaveBeenCalled();
        workspace.workspaceFolders = folders;
        await controller.updateAvailability();
        expect(window.showInformationMessage).toHaveBeenCalledOnce();
    });

    it('reports invalid settings rather than treating strings as booleans', async () => {
        const { controller, log } = controllerFixture();
        setSetting('alWorkspaceFocus.showStartupNotification', 'false');
        await controller.updateAvailability();
        expect(window.showInformationMessage).not.toHaveBeenCalled();
        expect(log.error).toHaveBeenCalled();
        expect(window.showErrorMessage).toHaveBeenCalled();
    });

    it('surfaces a rejected notification without rejecting startup', async () => {
        const { controller, log } = controllerFixture();
        window.showInformationMessage.mockRejectedValue(new Error('Notifications unavailable'));
        await controller.updateAvailability();
        await Promise.resolve();
        expect(log.error).toHaveBeenCalledWith('Showing startup notification: Notifications unavailable');
    });

    it('does not notify after disposal', async () => {
        const { controller } = controllerFixture();
        controller.dispose();
        await controller.updateAvailability();
        expect(window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('does not notify until the UI context update is acknowledged', async () => {
        const { controller } = controllerFixture();
        const acknowledged = deferred<unknown>();
        commands.executeCommand.mockReturnValue(acknowledged.promise);
        const update = controller.updateAvailability();
        await Promise.resolve();
        expect(commands.executeCommand).toHaveBeenCalledWith('setContext', FOCUS_READY_CONTEXT, true);
        expect(window.showInformationMessage).not.toHaveBeenCalled();
        acknowledged.resolve(undefined);
        await update;
        expect(window.showInformationMessage).toHaveBeenCalledOnce();
    });

    it('serializes UI updates and suppresses a notification for superseded availability', async () => {
        const { controller } = controllerFixture();
        const acknowledged = deferred<unknown>();
        commands.executeCommand.mockImplementation((command, ...args) => {
            if (command === 'setContext' && args[0] === FOCUS_READY_CONTEXT) {
                if (args[1] === true) {
                    return acknowledged.promise.then(() => { contextKeys.set(FOCUS_READY_CONTEXT, true); });
                }
                contextKeys.set(FOCUS_READY_CONTEXT, args[1]);
            }
            return Promise.resolve(undefined);
        });
        const first = controller.updateAvailability();
        await Promise.resolve();
        workspace.workspaceFolders = [];
        const second = controller.updateAvailability();
        expect(commands.executeCommand).toHaveBeenCalledTimes(1);
        acknowledged.resolve(undefined);
        await Promise.all([first, second]);
        expect(contextKeys.get(FOCUS_READY_CONTEXT)).toBe(false);
        expect(window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('surfaces a failed UI update without announcing readiness', async () => {
        const { controller, log } = controllerFixture();
        commands.executeCommand.mockRejectedValue(new Error('UI context unavailable'));
        await controller.updateAvailability();
        expect(window.showInformationMessage).not.toHaveBeenCalled();
        expect(log.error).toHaveBeenCalledWith('Updating Focus availability: UI context unavailable');
    });
});

describe('native focus command and original-catalog semantics', () => {
    it('opens a validated cached workspace in the same window without adding recent entries', async () => {
        const { controller, catalog, cache } = controllerFixture();
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(cache.getOrCreate).toHaveBeenCalledOnce();
        const call = openCalls()[0];
        expect(call?.[1]).toBeInstanceOf(Uri);
        expect(call?.[2]).toEqual({ forceReuseWindow: true, noRecentEntry: true });
        expect(listenerCount()).toBe(0);
    });

    it('uses a native multi-select picker and resolves the union of selected closures', async () => {
        const { controller, cache } = controllerFixture();
        window.showQuickPick.mockImplementation(items => Promise.resolve(items.slice(1, 3)));
        await controller.initialize();
        await controller.focus();
        expect(cache.getOrCreate.mock.calls[0]?.[1].selectedIds).toEqual([appId(2), appId(3)]);
        expect(cache.getOrCreate.mock.calls[0]?.[1].apps.map(app => app.root.name)).toEqual(['Base', 'WMS', 'Other']);
        expect(window.showQuickPick.mock.calls[0]?.[0]).toHaveLength(4);
    });

    it('always loads the original catalogue when selecting another focus from an active reduced workspace', async () => {
        const { controller, cache, files, catalog } = controllerFixture(true);
        workspace.workspaceFolders = [{ name: 'WMS', uri: Uri.parse(catalog.roots[1]?.uri ?? ''), index: 0 }];
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[2]?.manifestUri ?? ''));
        expect(files.load.mock.calls.every(([origin]) => origin.uri === catalog.origin.uri)).toBe(true);
        expect(cache.getOrCreate.mock.calls[0]?.[1].selectedIds).toEqual([appId(3)]);
        expect(openCalls()).toHaveLength(1);
    });

    it('treats choosing an identical intact active focus as a no-op while re-reading source inputs', async () => {
        const { controller, files, catalog, status } = controllerFixture(true);
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(files.load).toHaveBeenCalledTimes(2);
        expect(openCalls()).toHaveLength(0);
        expect(status.text).toBe('$(target) Focus: WMS (2 apps)');
    });

    it('captures effective automatic-tests options and includes only selected roots test pairs', async () => {
        const { controller, cache, catalog } = controllerFixture();
        setSetting('alWorkspaceFocus.includeTests', true);
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(cache.getOrCreate.mock.calls[0]?.[1].options.includeTests).toBe(true);
        expect(cache.getOrCreate.mock.calls[0]?.[1].apps.map(app => app.root.name)).toEqual(['Base', 'WMS', 'WMS Test']);
    });

    it('rejects invalid resource arguments and unlisted app.json context commands', async () => {
        const { controller, cache } = controllerFixture();
        await controller.initialize();
        await controller.focus('not a URI');
        await controller.focus(Uri.parse('file:///repo/nested/Unlisted/app.json'));
        expect(cache.getOrCreate).not.toHaveBeenCalled();
        expect(window.showErrorMessage).toHaveBeenCalledTimes(2);
        expect(openCalls()).toHaveLength(0);
    });

    it('treats cancelling or clearing the multi-select picker as cancellation, not an error', async () => {
        const { controller, cache } = controllerFixture();
        await controller.initialize();
        await controller.focus();
        window.showQuickPick.mockResolvedValue([]);
        await controller.focus();
        expect(cache.getOrCreate).not.toHaveBeenCalled();
        expect(window.showErrorMessage).not.toHaveBeenCalled();
    });

    it('surfaces diagnostics and lets warning-review cancellation retain the completed cache without opening it', async () => {
        const { controller, cache, catalog, log } = controllerFixture();
        cache.getOrCreate.mockImplementation((current, selection) => Promise.resolve({
            active: focusFor(current, selection),
            hit: false,
            diagnostics: [{ code: 'ambiguous-path', location: '$["settings"]["unknown"]', message: 'A relative path was preserved.' }]
        }));
        window.showWarningMessage.mockResolvedValue(undefined);
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(log.warn).toHaveBeenCalled();
        expect(window.showWarningMessage).toHaveBeenCalledOnce();
        expect(openCalls()).toHaveLength(0);
    });

    it('rejects changed source inputs after generation and before opening', async () => {
        const { controller, catalog, files } = controllerFixture();
        files.load.mockResolvedValueOnce(catalog).mockResolvedValueOnce({ ...catalog, workspaceText: `${catalog.workspaceText}// changed\n` });
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(openCalls()).toHaveLength(0);
        expect(window.showErrorMessage).toHaveBeenCalled();
    });

    it('rejects invalid options instead of silently defaulting them', async () => {
        const { controller, catalog, cache } = controllerFixture();
        setSetting('alWorkspaceFocus.includeTests', 'false');
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(cache.getOrCreate).not.toHaveBeenCalled();
        expect(window.showErrorMessage).toHaveBeenCalled();
    });
});

describe('trust, lifecycle and safe Unfocus', () => {
    it('reconstructs status from metadata without loading manifests on activation or simulated reload', async () => {
        const first = controllerFixture(true);
        await first.controller.initialize();
        expect(first.files.load).not.toHaveBeenCalled();
        expect(first.status.text).toBe('$(target) Focus: WMS (2 apps)');
        expect(first.status.command).toBe('alWorkspaceFocus.unfocus');
        expect(first.status.tooltip).toContain('Automatic tests: off');
        expect(first.status.tooltip).toContain('file:///repo/source.code-workspace');
        first.controller.dispose();
        const reloaded = controllerFixture(true);
        await reloaded.controller.initialize();
        expect(reloaded.files.load).not.toHaveBeenCalled();
        expect(reloaded.status.text).toBe(first.status.text);
    });

    it('blocks generation and refresh when untrusted while permitting validated Unfocus', async () => {
        const { controller, catalog, files } = controllerFixture(true);
        await controller.initialize();
        workspace.isTrusted = false;
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        await controller.refresh();
        expect(files.load).not.toHaveBeenCalled();
        await controller.unfocus();
        expect(openCalls()).toHaveLength(1);
        const target = openCalls()[0]?.[1];
        expect(target instanceof Uri ? target.toString() : null).toBe(catalog.origin.uri);
        expect(workspace.fs.writeFile).not.toHaveBeenCalled();
    });

    it('uses captured selections/options for Refresh rather than reducing the original catalogue', async () => {
        const { controller, catalog, cache } = controllerFixture(true);
        await controller.initialize();
        setSetting('alWorkspaceFocus.includeTests', true);
        await controller.refresh();
        expect(cache.getOrCreate.mock.calls[0]?.[0].origin.uri).toBe(catalog.origin.uri);
        expect(cache.getOrCreate.mock.calls[0]?.[1].options.includeTests).toBe(false);
    });

    it('keeps validated in-memory Unfocus available after OS temp cleanup in the current host', async () => {
        const { controller, cache, catalog } = controllerFixture(true);
        await controller.initialize();
        cache.recognize.mockResolvedValue({ candidate: true, active: null, diagnostic: 'Cache removed' });
        await controller.unfocus();
        const target = openCalls()[0]?.[1];
        expect(target instanceof Uri ? target.toString() : null).toBe(catalog.origin.uri);
    });

    it('does not fabricate an original after restart with missing sidecar metadata', async () => {
        const { controller, cache, status, files } = controllerFixture(true);
        cache.recognize.mockResolvedValue({ candidate: true, active: null, diagnostic: 'Cache removed; reopen the original manually.' });
        await controller.initialize();
        await controller.unfocus();
        expect(status.text).toBe('$(warning) Focus cache unavailable');
        expect(files.load).not.toHaveBeenCalled();
        expect(openCalls()).toHaveLength(0);
        expect(window.showErrorMessage).toHaveBeenCalled();
    });

    it('keeps modified-focus status and returns to the exact original URI without removing caches', async () => {
        const { controller, cache, catalog, focus, status } = controllerFixture(true);
        cache.recognize.mockResolvedValue({ candidate: true, active: { ...focus, modified: true }, diagnostic: 'Modified cache retained' });
        await controller.initialize();
        expect(status.tooltip).toContain('modified or removed');
        await controller.unfocus();
        const target = openCalls()[0]?.[1];
        expect(target instanceof Uri ? target.toString() : null).toBe(catalog.origin.uri);
        expect(cache.getOrCreate).not.toHaveBeenCalled();
        expect(workspace.fs.delete).not.toHaveBeenCalled();
    });

    it('opens an exact folder origin and reports a missing original rather than a successful restore', async () => {
        const { controller, cache, focus } = controllerFixture(true);
        const origin = { kind: 'folder' as const, uri: 'file:///repo/WMS', label: 'WMS' };
        cache.recognize.mockResolvedValue({ candidate: true, active: { ...focus, metadata: { ...focus.metadata, origin } }, diagnostic: null });
        setFile(Uri.parse(origin.uri), '', FileType.Directory);
        await controller.initialize();
        await controller.unfocus();
        const target = openCalls()[0]?.[1];
        expect(target instanceof Uri ? target.toString() : null).toBe(origin.uri);
        workspace.fs.stat.mockRejectedValue(new Error('Missing original'));
        commands.executeCommand.mockClear();
        await controller.unfocus();
        expect(openCalls()).toHaveLength(0);
        expect(window.showErrorMessage).toHaveBeenCalled();
    });

    it('cancels progress and prevents disposed or superseded async operations from opening a workspace', async () => {
        const fixture = controllerFixture();
        await fixture.controller.initialize();
        const pending = deferred<WorkspaceCatalog>();
        fixture.files.load.mockReturnValue(pending.promise);
        const running = fixture.controller.focus(Uri.parse(fixture.catalog.roots[1]?.manifestUri ?? ''));
        cancelProgress();
        pending.resolve(fixture.catalog);
        await running;
        expect(openCalls()).toHaveLength(0);
        expect(listenerCount()).toBe(0);
        expect(window.showErrorMessage).not.toHaveBeenCalled();
        resetVscode();
        const disposed = controllerFixture();
        await disposed.controller.initialize();
        const wait = deferred<WorkspaceCatalog>();
        disposed.files.load.mockReturnValue(wait.promise);
        const work = disposed.controller.focus(Uri.parse(disposed.catalog.roots[1]?.manifestUri ?? ''));
        disposed.controller.dispose();
        wait.resolve(disposed.catalog);
        await work;
        expect(openCalls()).toHaveLength(0);
        expect(window.showErrorMessage).not.toHaveBeenCalled();
    });

    it('rejects a stale result when a second focus supersedes the first', async () => {
        const { controller, files, cache, catalog } = controllerFixture();
        await controller.initialize();
        const pending = deferred<WorkspaceCatalog>();
        files.load.mockReturnValueOnce(pending.promise).mockResolvedValue(catalog);
        const first = controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        const second = controller.focus(Uri.parse(catalog.roots[2]?.manifestUri ?? ''));
        await second;
        pending.resolve(catalog);
        await first;
        expect(openCalls()).toHaveLength(1);
        expect(cache.getOrCreate.mock.calls[0]?.[1].selectedIds).toEqual([appId(3)]);
    });

    it('reports a real staging cleanup failure even if the user cancelled the operation', async () => {
        const { controller, cache, catalog, log } = controllerFixture();
        await controller.initialize();
        cache.getOrCreate.mockImplementation(() => {
            cancelProgress();
            return Promise.reject(new AggregateError([new Error('Ownership marker changed')], 'Cache staging cleanup failed'));
        });
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(openCalls()).toHaveLength(0);
        expect(window.showErrorMessage).toHaveBeenCalled();
        expect(log.error).toHaveBeenCalled();
    });
});

const WARNING = { code: 'ambiguous-path', location: '$["settings"]["unknown"]', message: 'A relative path was preserved.' };

function warnOnGenerate(cache: ReturnType<typeof controllerFixture>['cache']): void {
    cache.getOrCreate.mockImplementation((current, selection) => Promise.resolve({ active: focusFor(current, selection), hit: false, diagnostics: [WARNING] }));
}

function recorderFixture() {
    return { record: vi.fn<BranchRecorder['record']>(() => Promise.resolve()) };
}

function openCallOrder(): number | undefined {
    const index = commands.executeCommand.mock.calls.findIndex(([command]) => command === 'vscode.openFolder');
    return index < 0 ? undefined : commands.executeCommand.mock.invocationCallOrder[index];
}

describe('focus warning dialog preference', () => {
    it('offers Don\'t Show Again, saves it as a User setting and continues the focus', async () => {
        const { controller, cache, catalog, log } = controllerFixture();
        warnOnGenerate(cache);
        window.showWarningMessage.mockResolvedValue('Don\'t Show Again');
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(window.showWarningMessage.mock.calls[0]?.slice(2)).toEqual(['Continue Focus', 'Don\'t Show Again', 'Show Log']);
        expect(configurationUpdate).toHaveBeenCalledExactlyOnceWith('alWorkspaceFocus.showFocusWarnings', false, ConfigurationTarget.Global);
        expect(openCalls()).toHaveLength(1);

        window.showWarningMessage.mockClear();
        await controller.focus(Uri.parse(catalog.roots[2]?.manifestUri ?? ''));
        expect(window.showWarningMessage).not.toHaveBeenCalled();
        expect(openCalls()).toHaveLength(2);
        expect(log.warn).toHaveBeenCalledWith('ambiguous-path at $["settings"]["unknown"]: A relative path was preserved.');
    });

    it('logs warnings and opens without a dialog while the setting is off', async () => {
        const { controller, cache, catalog, log } = controllerFixture();
        setSetting('alWorkspaceFocus.showFocusWarnings', false);
        warnOnGenerate(cache);
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(window.showWarningMessage).not.toHaveBeenCalled();
        expect(log.warn).toHaveBeenCalledWith('ambiguous-path at $["settings"]["unknown"]: A relative path was preserved.');
        expect(log.info).toHaveBeenCalledWith('Opening without the warning dialog because alWorkspaceFocus.showFocusWarnings is off; the 1 warning(s) are listed above.');
        expect(openCalls()).toHaveLength(1);
        expect(configurationUpdate).not.toHaveBeenCalled();
    });

    it('still opens the focus when saving the preference fails', async () => {
        const { controller, cache, catalog, log } = controllerFixture();
        warnOnGenerate(cache);
        window.showWarningMessage.mockResolvedValue('Don\'t Show Again');
        configurationUpdate.mockRejectedValue(new Error('User settings are read-only'));
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(log.error).toHaveBeenCalledWith('Saving the focus warning preference: User settings are read-only');
        expect(openCalls()).toHaveLength(1);
    });

    it('rejects an invalid preference instead of skipping the dialog', async () => {
        const { controller, cache, catalog } = controllerFixture();
        setSetting('alWorkspaceFocus.showFocusWarnings', 'false');
        warnOnGenerate(cache);
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(window.showWarningMessage).not.toHaveBeenCalled();
        expect(window.showErrorMessage).toHaveBeenCalled();
        expect(openCalls()).toHaveLength(0);
    });
});

describe('app folder and multi-select resources', () => {
    it('focuses the app of a listed app folder', async () => {
        const { controller, cache, catalog } = controllerFixture();
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.uri ?? ''));
        expect(cache.getOrCreate.mock.calls[0]?.[1].selectedIds).toEqual([appId(2)]);
        expect(openCalls()).toHaveLength(1);
    });

    it('focuses the union of selected app folders and app.json files', async () => {
        const { controller, cache, catalog } = controllerFixture();
        await controller.initialize();
        await controller.focus([Uri.parse(catalog.roots[2]?.uri ?? ''), Uri.parse(catalog.roots[1]?.manifestUri ?? ''), Uri.parse(catalog.roots[1]?.uri ?? '')]);
        expect(cache.getOrCreate.mock.calls[0]?.[1].selectedIds).toEqual([appId(2), appId(3)]);
        expect(window.showQuickPick).not.toHaveBeenCalled();
    });

    it('rejects a selection that contains an unlisted folder, a non-URI item or nothing', async () => {
        const { controller, cache, catalog } = controllerFixture();
        await controller.initialize();
        await controller.focus([Uri.parse(catalog.roots[1]?.uri ?? ''), Uri.parse('file:///repo/nested/Unlisted')]);
        expect(window.showErrorMessage).toHaveBeenLastCalledWith('AL Workspace Focus: file:///repo/nested/Unlisted is not an app folder or app.json listed directly in the original workspace. Add its app folder to the original workspace first.', 'Show Log');
        await controller.focus([Uri.parse(catalog.roots[1]?.uri ?? ''), 'not a URI']);
        await controller.focus([]);
        await controller.focus(Uri.parse(catalog.roots[4]?.uri ?? ''));
        expect(window.showErrorMessage).toHaveBeenCalledTimes(4);
        expect(cache.getOrCreate).not.toHaveBeenCalled();
        expect(openCalls()).toHaveLength(0);
    });
});

describe('Git branch recording', () => {
    it('records the opened selection before reopening the window', async () => {
        const recorder = recorderFixture();
        const { controller, catalog, focus } = controllerFixture(false, recorder);
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.uri ?? ''));
        expect(recorder.record).toHaveBeenCalledExactlyOnceWith(catalog.origin, focus.metadata.sourceKey, { selectedIds: [appId(2)], includeTests: false, exactSelection: false });
        expect(recorder.record.mock.invocationCallOrder[0]).toBeLessThan(openCallOrder() ?? 0);
    });

    it('records an identical active focus without reopening it', async () => {
        const recorder = recorderFixture();
        const { controller, catalog, focus } = controllerFixture(true, recorder);
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(openCalls()).toHaveLength(0);
        expect(recorder.record).toHaveBeenCalledExactlyOnceWith(focus.metadata.origin, focus.metadata.sourceKey, { selectedIds: [appId(2)], includeTests: false, exactSelection: false });
    });

    it('records leaving the focus before reopening the original workspace', async () => {
        const recorder = recorderFixture();
        const { controller, focus } = controllerFixture(true, recorder);
        await controller.initialize();
        await controller.unfocus();
        expect(recorder.record).toHaveBeenCalledExactlyOnceWith(focus.metadata.origin, focus.metadata.sourceKey, null);
        expect(recorder.record.mock.invocationCallOrder[0]).toBeLessThan(openCallOrder() ?? 0);
    });

    it('records nothing when the original workspace is missing', async () => {
        const recorder = recorderFixture();
        const { controller } = controllerFixture(true, recorder);
        await controller.initialize();
        workspace.fs.stat.mockRejectedValue(new Error('Missing original'));
        await controller.unfocus();
        expect(recorder.record).not.toHaveBeenCalled();
        expect(openCalls()).toHaveLength(0);
    });

    it('records nothing when the focus is cancelled at the warning dialog', async () => {
        const recorder = recorderFixture();
        const { controller, cache, catalog } = controllerFixture(false, recorder);
        warnOnGenerate(cache);
        window.showWarningMessage.mockResolvedValue(undefined);
        await controller.initialize();
        await controller.focus(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(recorder.record).not.toHaveBeenCalled();
        expect(openCalls()).toHaveLength(0);
    });
});

describe('opening a remembered Git branch focus', () => {
    it('opens the remembered apps the branch still lists with the remembered options', async () => {
        const recorder = recorderFixture();
        const { controller, cache, log } = controllerFixture(true, recorder);
        await controller.initialize();
        await controller.openRememberedFocus('feature/x', { selectedIds: [appId(3), appId(99)], includeTests: true, exactSelection: false });
        expect(window.withProgress.mock.calls[0]?.[0]).toMatchObject({ title: 'AL Workspace Focus: Focus for branch feature/x' });
        expect(cache.getOrCreate.mock.calls[0]?.[1].selectedIds).toEqual([appId(3)]);
        expect(cache.getOrCreate.mock.calls[0]?.[1].options).toEqual({ includeTests: true, exactSelection: false });
        expect(log.warn).toHaveBeenCalledWith('1 app(s) remembered for Git branch feature/x are not listed in the original workspace on this branch and were left out.');
        expect(recorder.record).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.any(String), { selectedIds: [appId(3)], includeTests: true, exactSelection: false });
        expect(openCalls()).toHaveLength(1);
    });

    it('opens the remembered focus from the original workspace', async () => {
        const recorder = recorderFixture();
        const { controller, cache, catalog, files } = controllerFixture(false, recorder);
        await controller.initialize();
        await controller.openRememberedFocus('feature/x', { selectedIds: [appId(3)], includeTests: false, exactSelection: false });
        expect(files.load.mock.calls[0]?.[0]).toEqual(catalog.origin);
        expect(cache.getOrCreate.mock.calls[0]?.[1].selectedIds).toEqual([appId(3)]);
        expect(recorder.record).toHaveBeenCalledExactlyOnceWith(catalog.origin, expect.any(String), { selectedIds: [appId(3)], includeTests: false, exactSelection: false });
        expect(openCalls()).toHaveLength(1);
    });

    it('keeps the current window when none of the remembered apps are listed', async () => {
        const recorder = recorderFixture();
        const { controller, cache, log } = controllerFixture(true, recorder);
        await controller.initialize();
        await controller.openRememberedFocus('main', { selectedIds: [appId(99)], includeTests: false, exactSelection: false });
        expect(cache.getOrCreate).not.toHaveBeenCalled();
        expect(openCalls()).toHaveLength(0);
        expect(recorder.record).not.toHaveBeenCalled();
        expect(log.info).toHaveBeenCalledWith('Not opening the focus remembered for Git branch main because none of its apps are listed in the original workspace.');
    });

    it('does not interrupt a running focus operation', async () => {
        const { controller, files, cache, catalog } = controllerFixture(true);
        await controller.initialize();
        const pending = deferred<WorkspaceCatalog>();
        files.load.mockReturnValueOnce(pending.promise);
        const running = controller.focus(Uri.parse(catalog.roots[2]?.manifestUri ?? ''));
        await controller.openRememberedFocus('main', { selectedIds: [appId(1)], includeTests: false, exactSelection: false });
        pending.resolve(catalog);
        await running;
        expect(cache.getOrCreate).toHaveBeenCalledOnce();
        expect(cache.getOrCreate.mock.calls[0]?.[1].selectedIds).toEqual([appId(3)]);
        expect(openCalls()).toHaveLength(1);
    });

    it('does nothing while the window shows a modified focus', async () => {
        const { controller, cache, files, focus } = controllerFixture(true);
        cache.recognize.mockResolvedValue({ candidate: true, active: { ...focus, modified: true }, diagnostic: 'Modified cache retained' });
        await controller.initialize();
        await controller.openRememberedFocus('main', { selectedIds: [appId(3)], includeTests: false, exactSelection: false });
        expect(files.load).not.toHaveBeenCalled();
        expect(window.withProgress).not.toHaveBeenCalled();
    });
});

describe('the window that follows Git branches', () => {
    it('describes an intact focus and the original workspace, but not a modified focus', async () => {
        const focused = controllerFixture(true);
        await focused.controller.initialize();
        expect(focused.controller.branchWindow).toEqual({ origin: focused.focus.metadata.origin, focus: focused.focus });
        const original = controllerFixture();
        await original.controller.initialize();
        expect(original.controller.branchWindow).toEqual({ origin: original.catalog.origin, focus: null });
        const modified = controllerFixture(true);
        modified.cache.recognize.mockResolvedValue({ candidate: true, active: { ...modified.focus, modified: true }, diagnostic: 'Modified cache retained' });
        await modified.controller.initialize();
        expect(modified.controller.branchWindow).toBeNull();
    });

    it('does not describe a workspace that Focus cannot use', async () => {
        const { controller } = controllerFixture();
        await controller.initialize();
        workspace.workspaceFile = Uri.parse('untitled:Untitled-1');
        expect(controller.branchWindow).toBeNull();
        workspace.workspaceFile = undefined;
        workspace.workspaceFolders = [];
        expect(controller.branchWindow).toBeNull();
    });
});

describe('leaving a focus for a Git branch', () => {
    it('reopens the original workspace and remembers that the branch is used without a focus', async () => {
        const recorder = recorderFixture();
        const { controller, catalog, focus } = controllerFixture(true, recorder);
        await controller.initialize();
        await controller.unfocusForBranch('release');
        expect(window.withProgress.mock.calls[0]?.[0]).toMatchObject({ title: 'AL Workspace Focus: Unfocus for branch release' });
        expect(recorder.record).toHaveBeenCalledExactlyOnceWith(focus.metadata.origin, focus.metadata.sourceKey, null);
        const target = openCalls()[0]?.[1];
        expect(target instanceof Uri ? target.toString() : null).toBe(catalog.origin.uri);
    });

    it('does nothing in the original workspace, in a modified focus or while another operation runs', async () => {
        const original = controllerFixture();
        await original.controller.initialize();
        await original.controller.unfocusForBranch('release');
        const modified = controllerFixture(true);
        modified.cache.recognize.mockResolvedValue({ candidate: true, active: { ...modified.focus, modified: true }, diagnostic: 'Modified cache retained' });
        await modified.controller.initialize();
        await modified.controller.unfocusForBranch('release');
        expect(window.withProgress).not.toHaveBeenCalled();

        const { controller, files, catalog } = controllerFixture(true);
        await controller.initialize();
        const pending = deferred<WorkspaceCatalog>();
        files.load.mockReturnValueOnce(pending.promise);
        const running = controller.focus(Uri.parse(catalog.roots[2]?.manifestUri ?? ''));
        await controller.unfocusForBranch('release');
        pending.resolve(catalog);
        await running;
        expect(window.withProgress).toHaveBeenCalledOnce();
        expect(openCalls().map(([, target]) => target instanceof Uri ? target.toString() : null)).not.toContain(catalog.origin.uri);
    });
});

describe('Focus on Apps checklist', () => {
    function checklist(act: (picker: QuickPick) => void = picker => { picker.accept(); }): { readonly shown: string[][] } {
        const shown: string[][] = [];
        onQuickPick(picker => {
            shown.push(picker.checkedLabels());
            act(picker);
        });
        return { shown };
    }

    it('starts from the apps Focus on App includes and opens exactly the checked apps', async () => {
        const { controller, cache, catalog } = controllerFixture();
        const { shown } = checklist();
        await controller.initialize();
        await controller.focusApps(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(shown).toEqual([['Base', 'WMS']]);
        const selection = cache.getOrCreate.mock.calls[0]?.[1];
        expect(selection?.selectedIds).toEqual([appId(1), appId(2)]);
        expect(selection?.options).toEqual({ includeTests: false, exactSelection: true });
        expect(selection?.apps.map(app => app.root.name)).toEqual(['Base', 'WMS']);
        expect(window.showWarningMessage).not.toHaveBeenCalled();
        expect(openCalls()).toHaveLength(1);
    });

    it('starts with matching tests checked when automatic tests are on and adds no test that was unchecked', async () => {
        const { controller, cache, catalog } = controllerFixture();
        setSetting('alWorkspaceFocus.includeTests', true);
        const { shown } = checklist(picker => {
            picker.toggle('WMS Test');
            picker.accept();
        });
        await controller.initialize();
        await controller.focusApps(Uri.parse(catalog.roots[1]?.uri ?? ''));
        expect(shown).toEqual([['Base', 'WMS', 'WMS Test']]);
        expect(cache.getOrCreate.mock.calls[0]?.[1].options).toEqual({ includeTests: true, exactSelection: true });
        expect(cache.getOrCreate.mock.calls[0]?.[1].apps.map(app => app.root.name)).toEqual(['Base', 'WMS']);
    });

    it('leaves out an unchecked dependency, adds checked apps and warns before opening', async () => {
        const { controller, cache, catalog } = controllerFixture();
        checklist(picker => {
            picker.toggle('Base');
            picker.toggle('Other');
            picker.accept();
        });
        await controller.initialize();
        await controller.focusApps(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        const selection = cache.getOrCreate.mock.calls[0]?.[1];
        expect(selection?.apps.map(app => app.root.name)).toEqual(['WMS', 'Other']);
        expect(selection?.diagnostics.map(diagnostic => diagnostic.code)).toEqual(['excluded-dependency']);
        expect(window.showWarningMessage).toHaveBeenCalledOnce();
        expect(openCalls()).toHaveLength(1);
    });

    it('starts from the union of an Explorer multi-selection', async () => {
        const { controller, cache, catalog } = controllerFixture();
        const { shown } = checklist(picker => { picker.hide(); });
        await controller.initialize();
        await controller.focusApps([Uri.parse(catalog.roots[2]?.uri ?? ''), Uri.parse(catalog.roots[1]?.manifestUri ?? '')]);
        expect(shown).toEqual([['Base', 'WMS', 'Other']]);
        expect(cache.getOrCreate).not.toHaveBeenCalled();
        expect(window.showErrorMessage).not.toHaveBeenCalled();
    });

    it.each([
        [true, ['Base', 'WMS']],
        [false, []]
    ] as const)('starts from the apps of the active focus in the command palette (focused: %s)', async (active, expected) => {
        const { controller } = controllerFixture(active);
        const { shown } = checklist(picker => { picker.hide(); });
        await controller.initialize();
        await controller.focusApps();
        expect(shown).toEqual([expected]);
    });

    it('keeps an exact focus exact on Refresh, in the command palette and in the status bar', async () => {
        const { controller, cache, catalog, status } = controllerFixture();
        checklist(picker => {
            picker.toggle('Base');
            picker.accept();
        });
        await controller.initialize();
        await controller.focusApps(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        const exact = cache.getOrCreate.mock.calls[0]?.[1];
        if (exact === undefined) {
            throw new Error('No focus was generated');
        }
        const focus = focusFor(catalog, exact);
        cache.recognize.mockResolvedValue({ candidate: true, active: focus, diagnostic: null });
        workspace.workspaceFile = Uri.parse(focus.workspaceUri);
        await controller.initialize();
        expect(status.tooltip).toContain('Apps: exactly the checked apps; no dependencies or tests are added.');
        await controller.refresh();
        const { shown } = checklist();
        await controller.focusApps();
        expect(shown).toEqual([['WMS']]);
        expect(cache.getOrCreate.mock.calls.map(([, selection]) => [selection.selectedIds, selection.options])).toEqual(Array.from({ length: 3 }, () => [[appId(2)], { includeTests: false, exactSelection: true }]));
        expect(openCalls()).toHaveLength(1);
    });

    it('opens a remembered exact focus exactly', async () => {
        const recorder = recorderFixture();
        const { controller, cache } = controllerFixture(false, recorder);
        await controller.initialize();
        await controller.openRememberedFocus('feature/x', { selectedIds: [appId(2)], includeTests: true, exactSelection: true });
        expect(cache.getOrCreate.mock.calls[0]?.[1].options).toEqual({ includeTests: true, exactSelection: true });
        expect(cache.getOrCreate.mock.calls[0]?.[1].apps.map(app => app.root.name)).toEqual(['WMS']);
        expect(recorder.record).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.any(String), { selectedIds: [appId(2)], includeTests: true, exactSelection: true });
        expect(openCalls()).toHaveLength(1);
    });

    it('reports invalid resources and treats an empty or closed checklist as cancellation', async () => {
        const { controller, cache, catalog, log } = controllerFixture();
        await controller.initialize();
        await controller.focusApps('not a URI');
        expect(window.showErrorMessage).toHaveBeenCalledOnce();
        await controller.focusApps(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        checklist(picker => {
            picker.toggle('Base');
            picker.toggle('WMS');
            picker.accept();
        });
        await controller.focusApps(Uri.parse(catalog.roots[1]?.manifestUri ?? ''));
        expect(log.debug).toHaveBeenCalledTimes(2);
        expect(log.debug).toHaveBeenCalledWith('Focus cancelled: no apps checked.');
        expect(cache.getOrCreate).not.toHaveBeenCalled();
        expect(window.showErrorMessage).toHaveBeenCalledOnce();
        expect(listenerCount()).toBe(0);
    });
});
