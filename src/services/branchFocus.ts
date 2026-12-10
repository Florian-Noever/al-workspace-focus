import * as vscode from 'vscode';

import { errorMessage } from '../shared/errors';
import { CONFIGURATION_SECTION, REMEMBER_BRANCH_FOCUS_CONFIGURATION, REMEMBER_BRANCH_FOCUS_SETTING } from '../shared/settings';
import { findRemembered, rememberBranch, sameSelection } from '../workspace/branchMemory';
import { BranchWatcher, locateHead, readBranch } from './gitBranch';
import { originDirectory } from './workspaceOrigin';

import type { ActiveFocus, WorkspaceOrigin } from '../shared/focusTypes';
import type { RememberedSelection } from '../workspace/branchMemory';
import type { BranchMemoryStore } from './branchMemoryStore';
import type { SelectionRecorder } from './focusController';
import type { WorkspaceUris } from './workspaceOrigin';

export interface BranchFocusTarget {
    readonly intactFocus: ActiveFocus | null;
    openRememberedFocus(branch: string, remembered: RememberedSelection): Promise<void>;
}

type BranchLog = Pick<vscode.LogOutputChannel, 'info' | 'warn' | 'debug'>;

/**
 * Remembers the focus used on each Git branch of the original workspace's repository and, in an intact focused
 * window, opens the remembered focus when another branch is checked out.
 */
export class BranchFocus implements SelectionRecorder, vscode.Disposable {
    private readonly subscriptions: vscode.Disposable[] = [];
    private target: BranchFocusTarget | null = null;
    private watcher: BranchWatcher | null = null;
    private session = 0;
    private pending: Promise<void> = Promise.resolve();
    private disposed = false;
    private invalidSettingReported = false;

    public constructor(private readonly store: Pick<BranchMemoryStore, 'read' | 'update'>, private readonly uris: Pick<WorkspaceUris, 'validate'>, private readonly log: BranchLog, private readonly delay = 500) {
        this.subscriptions.push(
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration(REMEMBER_BRANCH_FOCUS_CONFIGURATION)) {
                    this.restart();
                }
            }),
            vscode.workspace.onDidGrantWorkspaceTrust(() => { this.restart(); })
        );
    }

    /** Settles once the queued repository lookup and branch checks have finished. */
    public idle(): Promise<void> {
        return this.pending;
    }

    public start(target: BranchFocusTarget): void {
        this.target = target;
        this.restart();
    }

    public dispose(): void {
        this.disposed = true;
        this.session++;
        this.watcher?.dispose();
        this.watcher = null;
        for (const subscription of this.subscriptions.splice(0)) {
            subscription.dispose();
        }
    }

    private enabled(): boolean {
        const value = vscode.workspace.getConfiguration(CONFIGURATION_SECTION).get<unknown>(REMEMBER_BRANCH_FOCUS_SETTING, false);
        if (typeof value === 'boolean') {
            return value;
        }
        if (!this.invalidSettingReported) {
            this.invalidSettingReported = true;
            this.log.warn(`${REMEMBER_BRANCH_FOCUS_CONFIGURATION} must be a boolean; focuses are not remembered per Git branch.`);
        }
        return false;
    }

    public async record(origin: WorkspaceOrigin, sourceKey: string, selection: RememberedSelection): Promise<void> {
        if (this.disposed || !this.enabled()) {
            return;
        }
        try {
            const location = await locateHead(originDirectory(origin), this.uris);
            const branch = location === null ? null : await readBranch(location.head);
            if (branch === null) {
                this.log.debug('No Git branch is checked out for the original workspace; the focus was not remembered.');
                return;
            }
            await this.store.update(origin, sourceKey, entries => rememberBranch(entries, branch, selection, Date.now()));
            this.log.info(`Remembered this focus for Git branch ${branch}.`);
        } catch (error) {
            this.log.warn(`Could not remember the focus for the current Git branch: ${errorMessage(error, 'unknown error')}`);
        }
    }

    private enqueue(work: () => Promise<void>): void {
        this.pending = this.pending.then(work).catch((error: unknown) => {
            this.log.warn(`Following Git branch changes failed: ${errorMessage(error, 'unknown error')}`);
        });
    }

    private current(session: number): ActiveFocus | null {
        const focus = this.target?.intactFocus ?? null;
        return focus !== null && session === this.session && !this.disposed && vscode.workspace.isTrusted && this.enabled() ? focus : null;
    }

    private restart(): void {
        const session = ++this.session;
        this.watcher?.dispose();
        this.watcher = null;
        this.enqueue(async () => {
            const focus = this.current(session);
            if (focus === null) {
                return;
            }
            const location = await locateHead(originDirectory(focus.metadata.origin), this.uris);
            if (location === null) {
                this.log.info('The original workspace is not inside a Git repository; focuses are not remembered per branch.');
                return;
            }
            const branch = await readBranch(location.head);
            if (this.current(session) === null) {
                return;
            }
            this.watcher = new BranchWatcher(location, branch, this.log, this.delay);
            this.watcher.onDidChangeBranch(next => { this.enqueue(() => this.sync(session, next)); });
            // Also covers a checkout made while VS Code was closed.
            await this.sync(session, branch);
        });
    }

    private async sync(session: number, branch: string | null): Promise<void> {
        const focus = this.current(session);
        if (focus === null || branch === null) {
            return;
        }
        const { origin, sourceKey } = focus.metadata;
        const active: RememberedSelection = { selectedIds: focus.metadata.selectedIds, includeTests: focus.metadata.options.includeTests };
        const remembered = findRemembered(await this.store.read(origin, sourceKey), branch);
        if (this.current(session) === null) {
            return;
        }
        if (remembered === undefined) {
            await this.store.update(origin, sourceKey, entries => findRemembered(entries, branch) === undefined ? rememberBranch(entries, branch, active, Date.now()) : null);
            this.log.info(`Remembered the current focus for Git branch ${branch}.`);
        } else if (!sameSelection(remembered, active)) {
            this.log.info(`Git branch ${branch} has a remembered focus; opening it.`);
            await this.target?.openRememberedFocus(branch, remembered);
        }
    }
}
