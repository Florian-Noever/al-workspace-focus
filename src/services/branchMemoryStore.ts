import * as vscode from 'vscode';

import { ensureDirectory, isDirectory, orMissing, randomToken, readOptional, sameUri } from '../host/browserHost';
import { FocusError } from '../shared/focusTypes';
import { errorMessage } from '../shared/errors';
import { BRANCH_MEMORY_FILE } from '../shared/settings';
import { MAX_BRANCH_MEMORY_BYTES, parseBranchMemory, serializeBranchMemory } from '../workspace/branchMemory';
import { isDigest } from '../workspace/cacheMetadata';
import { cacheRoot, ensureCacheRoot } from './cacheFolders';

import type { WorkspaceOrigin } from '../shared/focusTypes';
import type { RememberedFocus } from '../workspace/branchMemory';
import type { WorkspaceUris } from './workspaceOrigin';

type Entries = readonly RememberedFocus[];

interface MemoryLocation {
    readonly root: vscode.Uri;
    readonly directory: vscode.Uri;
    readonly file: vscode.Uri;
}

/**
 * Keeps remembered branch focuses in `.focussed/<source key>/branches.json` beside the original workspace,
 * so they follow the workspace across profiles and remote clients and stay out of Git like the cache.
 */
export class BranchMemoryStore {
    private queue: Promise<unknown> = Promise.resolve();

    public constructor(private readonly uris: Pick<WorkspaceUris, 'validateOrigin'>, private readonly log: Pick<vscode.LogOutputChannel, 'warn'>) {}

    private location(origin: WorkspaceOrigin, sourceKey: string): MemoryLocation {
        this.uris.validateOrigin(origin);
        if (!isDigest(sourceKey)) {
            throw new FocusError('invalid-cache-path', 'The focus source key is not a supported digest.');
        }
        const root = cacheRoot(origin);
        const directory = vscode.Uri.joinPath(root, sourceKey);
        return { root, directory, file: vscode.Uri.joinPath(directory, BRANCH_MEMORY_FILE) };
    }

    /** A missing, unreadable or invalid file counts as no remembered focuses; the next change rewrites it. */
    public async read(origin: WorkspaceOrigin, sourceKey: string): Promise<Entries> {
        const { root, directory, file } = this.location(origin, sourceKey);
        try {
            if (!await isDirectory(root) || !await isDirectory(directory)) {
                return [];
            }
            const text = await readOptional(file, MAX_BRANCH_MEMORY_BYTES);
            return text === null ? [] : parseBranchMemory(text);
        } catch (error) {
            this.log.warn(`Ignoring the remembered Git branch focuses in ${file.toString()}: ${errorMessage(error, 'unknown filesystem error')}`);
            return [];
        }
    }

    /** Applies change to the current entries; null leaves the file untouched. Changes from this window run one at a time. */
    public update(origin: WorkspaceOrigin, sourceKey: string, change: (entries: Entries) => Entries | null): Promise<void> {
        const result = this.queue.then(async () => {
            const next = change(await this.read(origin, sourceKey));
            if (next !== null) {
                await this.write(origin, sourceKey, next);
            }
        });
        this.queue = result.catch(() => undefined);
        return result;
    }

    private async write(origin: WorkspaceOrigin, sourceKey: string, entries: Entries): Promise<void> {
        const { root, directory, file } = this.location(origin, sourceKey);
        if (vscode.workspace.textDocuments.some(document => document.isDirty && sameUri(document.uri, file))) {
            throw new FocusError('dirty-cache-file', `Save or close the unsaved edits to ${file.toString()} so remembered branch focuses can be updated.`);
        }
        // Also restores a deleted .focussed/.gitignore before anything is written beside it.
        await ensureCacheRoot(origin, new AbortController().signal);
        await ensureDirectory(root, directory);
        const temporary = vscode.Uri.joinPath(directory, `${randomToken()}.tmp`);
        let moved = false;
        try {
            await vscode.workspace.fs.writeFile(temporary, new TextEncoder().encode(serializeBranchMemory(entries)));
            await vscode.workspace.fs.rename(temporary, file, { overwrite: true });
            moved = true;
        } finally {
            if (!moved) {
                await orMissing(vscode.workspace.fs.delete(temporary, { recursive: false })).catch((error: unknown) => {
                    this.log.warn(`Could not remove ${temporary.toString()}: ${errorMessage(error, 'unknown filesystem error')}`);
                });
            }
        }
    }
}
