import * as vscode from 'vscode';

import { normalizedUri, readOptional } from '../host/browserHost';
import { errorMessage } from '../shared/errors';
import { parseGitDirPointer, parseHeadBranch } from '../workspace/gitHead';
import { resolvePathValue } from './workspaceOrigin';

import type { WorkspaceUris } from './workspaceOrigin';

const MAX_ANCESTORS = 64;
const MAX_GIT_FILE_BYTES = 4096;

export interface GitHeadLocation {
    readonly gitDirectory: vscode.Uri;
    readonly head: vscode.Uri;
}

async function statOrNull(uri: vscode.Uri): Promise<vscode.FileStat | null> {
    try {
        return await vscode.workspace.fs.stat(uri);
    } catch {
        return null;
    }
}

function isFilesystemRoot(directory: vscode.Uri, parent: vscode.Uri): boolean {
    return parent.path === directory.path || /^\/[a-z]:\/?$/i.test(directory.path);
}

/**
 * Finds the HEAD file of the repository containing start, following the `.git` files that worktrees and
 * submodules use. The browser worker cannot run git or reach the Git extension's API in another host.
 */
export async function locateHead(start: vscode.Uri, uris: Pick<WorkspaceUris, 'validate'>): Promise<GitHeadLocation | null> {
    let directory = normalizedUri(start);
    for (let level = 0; level < MAX_ANCESTORS; level++) {
        const dotGit = vscode.Uri.joinPath(directory, '.git');
        const info = await statOrNull(dotGit);
        if (info !== null && (info.type & vscode.FileType.Directory) !== 0) {
            return { gitDirectory: dotGit, head: vscode.Uri.joinPath(dotGit, 'HEAD') };
        }
        if (info !== null && (info.type & vscode.FileType.File) !== 0) {
            const text = await readOptional(dotGit, MAX_GIT_FILE_BYTES);
            const pointer = text === null ? null : parseGitDirPointer(text);
            const target = pointer === null ? null : resolvePathValue(directory, pointer);
            if (target === null) {
                return null;
            }
            uris.validate(target);
            const gitDirectory = normalizedUri(target);
            return { gitDirectory, head: vscode.Uri.joinPath(gitDirectory, 'HEAD') };
        }
        const parent = normalizedUri(vscode.Uri.joinPath(directory, '..'));
        if (isFilesystemRoot(directory, parent)) {
            return null;
        }
        directory = parent;
    }
    return null;
}

/** Reads the checked-out branch; null when HEAD is missing, detached or unsupported. */
export async function readBranch(head: vscode.Uri): Promise<string | null> {
    const text = await readOptional(head, MAX_GIT_FILE_BYTES);
    return text === null ? null : parseHeadBranch(text);
}

/** Reports branch changes of one repository. A checkout replaces HEAD, so its writes are debounced into one read. */
export class BranchWatcher implements vscode.Disposable {
    private readonly changes = new vscode.EventEmitter<string | null>();
    public readonly onDidChangeBranch = this.changes.event;
    private readonly subscriptions: vscode.Disposable[] = [];
    private timer: ReturnType<typeof setTimeout> | undefined;
    private reading: Promise<void> = Promise.resolve();
    private disposed = false;

    public constructor(private readonly location: GitHeadLocation, private branch: string | null, private readonly log: Pick<vscode.LogOutputChannel, 'debug'>, private readonly delay: number) {
        // A simple pattern gets a non-recursive watcher that files.watcherExclude does not apply to.
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(location.gitDirectory, 'HEAD'));
        const schedule = (): void => { this.schedule(); };
        this.subscriptions.push(
            watcher,
            watcher.onDidChange(schedule),
            watcher.onDidCreate(schedule),
            watcher.onDidDelete(schedule),
            // Watchers on network shares or WSL mounts can miss events, so HEAD is also re-read when the window regains focus.
            vscode.window.onDidChangeWindowState(state => {
                if (state.focused) {
                    this.schedule();
                }
            })
        );
    }

    public dispose(): void {
        this.disposed = true;
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        for (const subscription of this.subscriptions.splice(0)) {
            subscription.dispose();
        }
        this.changes.dispose();
    }

    private schedule(): void {
        if (this.disposed) {
            return;
        }
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.reading = this.reading.then(() => this.check());
        }, this.delay);
    }

    // A read queued before dispose still runs, but its result is dropped below.
    private async check(): Promise<void> {
        let branch: string | null;
        try {
            branch = await readBranch(this.location.head);
        } catch (error) {
            this.log.debug(`Cannot read the Git HEAD at ${this.location.head.toString()}: ${errorMessage(error, 'unknown error')}`);
            return;
        }
        if (!this.disposed && branch !== this.branch) {
            this.branch = branch;
            this.changes.fire(branch);
        }
    }
}
