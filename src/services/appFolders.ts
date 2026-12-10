import * as vscode from 'vscode';
import pMap from 'p-map';

import { sameUri } from '../host/browserHost';
import { errorMessage } from '../shared/errors';
import { FOCUS_APP_FOLDERS_CONTEXT } from '../shared/settings';

type AppFolderLog = Pick<vscode.LogOutputChannel, 'warn'>;

async function hasManifest(folder: vscode.Uri): Promise<boolean> {
    try {
        const info = await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, 'app.json'));
        return (info.type & vscode.FileType.File) !== 0;
    } catch {
        return false;
    }
}

// The Explorer's resourcePath is the platform path for local files and the URI path elsewhere, so both are keys.
export function appFolderKeys(folders: readonly vscode.Uri[]): Readonly<Record<string, true>> {
    return Object.fromEntries(folders.flatMap(uri => [[uri.fsPath, true], [uri.path, true]] as const));
}

/** Publishes the workspace roots that directly contain app.json for the Explorer folder menu's `in` clause. */
export class AppFolderContext implements vscode.Disposable {
    private readonly subscriptions: vscode.Disposable[] = [];
    private revision = 0;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private disposed = false;

    public constructor(private readonly log: AppFolderLog, private readonly delay = 250) {
        const watcher = vscode.workspace.createFileSystemWatcher('**/app.json', false, true, false);
        const manifestChanged = (uri: vscode.Uri): void => {
            const folder = vscode.Uri.joinPath(uri, '..');
            if ((vscode.workspace.workspaceFolders ?? []).some(root => sameUri(root.uri, folder))) {
                this.schedule();
            }
        };
        this.subscriptions.push(
            watcher,
            watcher.onDidCreate(manifestChanged),
            watcher.onDidDelete(manifestChanged),
            vscode.workspace.onDidChangeWorkspaceFolders(() => { this.schedule(); })
        );
    }

    public dispose(): void {
        this.disposed = true;
        this.revision++;
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        for (const subscription of this.subscriptions.splice(0)) {
            subscription.dispose();
        }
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
            this.update().catch((error: unknown) => {
                this.log.warn(`Could not refresh the app folders for the Explorer menu: ${errorMessage(error, 'unknown error')}`);
            });
        }, this.delay);
    }

    public async update(): Promise<void> {
        const revision = ++this.revision;
        const folders = (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri);
        const apps = await pMap(folders, async folder => await hasManifest(folder) ? folder : null, { concurrency: 64 });
        if (this.disposed || revision !== this.revision) {
            return;
        }
        try {
            await vscode.commands.executeCommand('setContext', FOCUS_APP_FOLDERS_CONTEXT, appFolderKeys(apps.filter(folder => folder !== null)));
        } catch (error) {
            this.log.warn(`Could not publish the app folders for the Explorer menu: ${errorMessage(error, 'unknown error')}`);
        }
    }
}
