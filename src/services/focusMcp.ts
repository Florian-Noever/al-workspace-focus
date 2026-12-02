import * as vscode from 'vscode';

import { digest, isDirectory, readOptional, sameUri } from '../host/browserHost';
import { FocusError } from '../shared/focusTypes';
import { FOCUS_MCP_CONTEXT } from '../shared/settings';
import { readMcpConfig } from '../workspace/mcpConfig';
import { originDirectory } from './workspaceOrigin';

import type { ActiveFocus, WorkspaceOrigin } from '../shared/focusTypes';
import type { McpServer } from '../workspace/mcpConfig';
import type { FocusCache } from './focusCache';
import type { WorkspaceUris } from './workspaceOrigin';

const MAX_MCP_BYTES = 256 * 1024;
const MCP_FILE = '.vscode/mcp.json';

export class FocusMcpProvider implements vscode.McpServerDefinitionProvider, vscode.Disposable {
    private readonly changes = new vscode.EventEmitter<void>();
    public readonly onDidChangeMcpServerDefinitions = this.changes.event;
    private pending = Promise.resolve();
    private revision = 0;
    private disposed = false;

    public constructor(private readonly getIntactFocus: () => ActiveFocus | null, private readonly cache: Pick<FocusCache, 'recognize'>, private readonly uris: Pick<WorkspaceUris, 'resolveFolder'>, private readonly log: Pick<vscode.LogOutputChannel, 'warn'>) {}

    public dispose(): void {
        this.disposed = true;
        this.changes.dispose();
    }

    private get source(): ActiveFocus | null {
        const focus = !this.disposed && vscode.workspace.isTrusted ? this.getIntactFocus() : null;
        const folders = vscode.workspace.workspaceFolders;
        if (focus === null || folders === undefined || folders.length === 0) {
            return null;
        }
        const directory = originDirectory(focus.metadata.origin);
        return folders.some(folder => sameUri(folder.uri, directory)) ? null : focus;
    }

    public async updateVisibility(): Promise<void> {
        try {
            await vscode.commands.executeCommand('setContext', FOCUS_MCP_CONTEXT, this.source !== null);
        } catch {
            this.log.warn('Could not update inherited MCP availability.');
        }
    }

    public refresh(): Promise<void> {
        this.revision++;
        const visibility = this.updateVisibility();
        this.changes.fire();
        return visibility;
    }

    public provideMcpServerDefinitions(token: vscode.CancellationToken): Promise<vscode.McpServerDefinition[]> {
        const revision = this.revision;
        // VS Code can request a new list before the previous read has finished.
        const result = this.pending.then(() => this.readDefinitions(revision, token));
        this.pending = result.then(() => undefined);
        return result;
    }

    private async readDefinitions(revision: number, token: vscode.CancellationToken): Promise<vscode.McpServerDefinition[]> {
        const source = this.source;
        const isCurrent = () => revision === this.revision && !token.isCancellationRequested && source === this.source;
        if (source === null || !isCurrent()) {
            return [];
        }
        try {
            const origin = source.metadata.origin;
            const directory = originDirectory(origin);
            const configDirectory = vscode.Uri.joinPath(directory, '.vscode');
            if (!await isDirectory(configDirectory) || !isCurrent()) {
                return [];
            }
            const text = await readOptional(vscode.Uri.joinPath(configDirectory, 'mcp.json'), MAX_MCP_BYTES);
            if (text === null || !isCurrent()) {
                return [];
            }
            const { servers, skipped } = readMcpConfig(text);
            const allowStdio = directory.scheme === 'file' && vscode.env.uiKind === vscode.UIKind.Desktop;
            const version = await digest(JSON.stringify(servers));
            const definitions: vscode.McpServerDefinition[] = [];
            let invalid = skipped;
            let nonLocal = 0;
            for (const server of servers) {
                if (server.type === 'stdio' && !allowStdio) {
                    nonLocal++;
                    continue;
                }
                try {
                    definitions.push(this.definition(server, origin, directory, version));
                } catch (error) {
                    if (!(error instanceof FocusError)) {
                        throw error;
                    }
                    invalid++;
                }
            }
            if (!isCurrent()) {
                return [];
            }
            if (invalid > 0) {
                this.log.warn(`Skipped ${invalid.toString()} invalid or unsupported definitions in the original ${MCP_FILE}.`);
            }
            if (nonLocal > 0) {
                this.log.warn(`Skipped ${nonLocal.toString()} inherited stdio MCP definitions: a local desktop workspace is required.`);
            }
            if (definitions.length > 0) {
                const { active } = await this.cache.recognize(source.workspaceUri);
                if (!isCurrent()) {
                    return [];
                }
                if (active?.modified !== false || active.metadata.origin.uri !== origin.uri || active.metadata.origin.kind !== origin.kind || active.metadata.workspaceDigest !== source.metadata.workspaceDigest) {
                    this.log.warn('The active focus no longer matches its validated cache entry. No MCP servers were inherited.');
                    return [];
                }
            }
            return definitions;
        } catch (error) {
            if (isCurrent()) {
                const invalidConfig = error instanceof FocusError && (error.code === 'invalid-jsonc' || error.code === 'invalid-mcp-config');
                this.log.warn(invalidConfig ? `The original ${MCP_FILE} is invalid or uses unsupported file-wide settings.` : `The original ${MCP_FILE} could not be read as a regular UTF-8 file up to 256 KiB. No MCP servers were inherited.`);
            }
            return [];
        }
    }

    private definition(server: McpServer, origin: WorkspaceOrigin, directory: vscode.Uri, version: string): vscode.McpServerDefinition {
        if (server.type === 'http') {
            return new vscode.McpHttpServerDefinition(server.name, vscode.Uri.parse(server.url, true), server.headers, version);
        }
        const definition = new vscode.McpStdioServerDefinition(server.name, server.command, server.args, server.env, version);
        definition.cwd = server.cwd === undefined ? directory : this.uris.resolveFolder(origin, { path: server.cwd });
        return definition;
    }
}
