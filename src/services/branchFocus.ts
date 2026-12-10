import * as vscode from 'vscode';

import { errorMessage } from '../shared/errors';
import { CONFIGURATION_SECTION, REMEMBER_BRANCH_FOCUS_CONFIGURATION, REMEMBER_BRANCH_FOCUS_SETTING } from '../shared/settings';
import { EMPTY_BRANCH_MEMORY, findRemembered, rememberBranch, rememberedSelection, sameFocus } from '../workspace/branchMemory';
import { originSourceKey } from './cacheFolders';
import { BranchWatcher, locateHead, readBranch } from './gitBranch';
import { originDirectory } from './workspaceOrigin';

import type { WorkspaceOrigin } from '../shared/focusTypes';
import type { RememberedBranch, RememberedSelection } from '../workspace/branchMemory';
import type { BranchMemoryStore } from './branchMemoryStore';
import type { BranchRecorder, BranchWindow } from './focusController';
import type { WorkspaceUris } from './workspaceOrigin';

export interface BranchFocusTarget {
    /** This window's original workspace and intact focus; null while it shows a modified or unrecognized focus. */
    readonly branchWindow: BranchWindow | null;
    openRememberedFocus(branch: string, remembered: RememberedSelection): Promise<void>;
    unfocusForBranch(branch: string): Promise<void>;
}

interface WindowState {
    readonly origin: WorkspaceOrigin;
    readonly sourceKey: string;
    /** The focus this window shows, or null in the original workspace. */
    readonly focus: RememberedSelection | null;
}

type BranchLog = Pick<vscode.LogOutputChannel, 'info' | 'warn' | 'debug'>;

/**
 * Remembers for each Git branch of the original workspace's repository whether it was last used with a focus, and
 * with which one, and restores that when the branch is checked out again, in a focused or the original window.
 */
export class BranchFocus implements BranchRecorder, vscode.Disposable {
    private readonly subscriptions: vscode.Disposable[] = [];
    private target: BranchFocusTarget | null = null;
    private watcher: BranchWatcher | null = null;
    private session = 0;
    private opened = 0;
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

    public async record(origin: WorkspaceOrigin, sourceKey: string, focus: RememberedSelection | null): Promise<void> {
        if (this.disposed || !vscode.workspace.isTrusted || !this.enabled()) {
            return;
        }
        try {
            const location = await locateHead(originDirectory(origin), this.uris);
            const branch = location === null ? null : await readBranch(location.head);
            if (branch === null) {
                this.log.debug('No Git branch is checked out for the original workspace; nothing was remembered.');
                return;
            }
            // Leaving a focus only updates a workspace whose branches are already remembered.
            const written = await this.store.update(origin, sourceKey, memory => memory === null && focus === null ? null : rememberBranch(memory ?? EMPTY_BRANCH_MEMORY, branch, focus, Date.now()));
            if (written) {
                this.log.info(focus === null ? `Remembered that Git branch ${branch} is used without a focus.` : `Remembered this focus for Git branch ${branch}.`);
            }
        } catch (error) {
            this.log.warn(`Could not remember how the current Git branch is used: ${errorMessage(error, 'unknown error')}`);
        }
    }

    private enqueue(work: () => Promise<void>): void {
        this.pending = this.pending.then(work).catch((error: unknown) => {
            this.log.warn(`Following Git branch changes failed: ${errorMessage(error, 'unknown error')}`);
        });
    }

    private stale(session: number): boolean {
        return session !== this.session || this.disposed;
    }

    private async windowState(session: number): Promise<WindowState | null> {
        const window = this.stale(session) || !vscode.workspace.isTrusted || !this.enabled() ? null : this.target?.branchWindow ?? null;
        if (window === null) {
            return null;
        }
        if (window.focus !== null) {
            const { origin, sourceKey } = window.focus.metadata;
            return { origin, sourceKey, focus: rememberedSelection(window.focus.metadata) };
        }
        const sourceKey = await originSourceKey(window.origin);
        return this.stale(session) ? null : { origin: window.origin, sourceKey, focus: null };
    }

    private restart(): void {
        const session = ++this.session;
        this.watcher?.dispose();
        this.watcher = null;
        this.enqueue(async () => {
            const state = await this.windowState(session);
            if (state === null) {
                return;
            }
            // An original workspace is only followed once a focus was remembered for it, so other workspaces stay untouched.
            if (state.focus === null && await this.store.read(state.origin, state.sourceKey) === null) {
                return;
            }
            const location = await locateHead(originDirectory(state.origin), this.uris);
            if (location === null) {
                this.log.info('The original workspace is not inside a Git repository; focuses are not remembered per branch.');
                return;
            }
            const branch = await readBranch(location.head);
            if (this.stale(session)) {
                return;
            }
            this.watcher = new BranchWatcher(location, branch, this.log, this.delay);
            this.watcher.onDidChangeBranch(next => { this.enqueue(() => this.sync(session, next)); });
            // Also covers a checkout made while VS Code was closed.
            await this.sync(session, branch);
        });
    }

    private async sync(session: number, branch: string | null): Promise<void> {
        // A detached HEAD, for example during a rebase, keeps the branch that was checked out before.
        if (branch === null) {
            return;
        }
        const state = await this.windowState(session);
        if (state === null) {
            return;
        }
        // The first branch this window sees shows how the user opened it; later ones are checkouts to follow.
        const opened = this.opened !== session;
        const arrival: { remembered: RememberedBranch | null } = { remembered: null };
        await this.store.update(state.origin, state.sourceKey, memory => {
            if (memory === null && state.focus === null) {
                return null;
            }
            const current = memory ?? EMPTY_BRANCH_MEMORY;
            const remembered = findRemembered(current.branches, branch);
            if (current.checkedOut !== null && current.checkedOut !== branch) {
                // A branch that was never remembered keeps the state of this window.
                arrival.remembered = remembered ?? null;
                return rememberBranch(current, branch, remembered === undefined ? state.focus : remembered.focus, Date.now());
            }
            const unchanged = current.checkedOut === branch && (!opened || remembered !== undefined && sameFocus(remembered.focus, state.focus));
            return unchanged ? null : rememberBranch(current, branch, state.focus, Date.now());
        });
        this.opened = session;
        const remembered = arrival.remembered;
        if (remembered === null || this.stale(session) || sameFocus(remembered.focus, state.focus)) {
            return;
        }
        if (remembered.focus === null) {
            this.log.info(`Git branch ${branch} was last used without a focus; reopening the original workspace.`);
            await this.target?.unfocusForBranch(branch);
        } else {
            this.log.info(`Git branch ${branch} was last used with a focus; opening it.`);
            await this.target?.openRememberedFocus(branch, remembered.focus);
        }
    }
}
