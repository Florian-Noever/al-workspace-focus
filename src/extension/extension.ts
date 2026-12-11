import * as vscode from 'vscode';

import { FocusError, isRecord } from '../shared/focusTypes';
import { FOCUS_MCP_PROVIDER, FOCUS_READY_CONTEXT } from '../shared/settings';
import { AppFolderContext } from '../services/appFolders';
import { BranchFocus } from '../services/branchFocus';
import { BranchMemoryStore } from '../services/branchMemoryStore';
import { FocusCache } from '../services/focusCache';
import { FocusController } from '../services/focusController';
import { FocusMcpProvider } from '../services/focusMcp';
import { WorkspaceFiles } from '../services/workspaceFiles';
import { filesystemHost, WorkspaceUris } from '../services/workspaceOrigin';

import type { CommandIds } from '../services/focusController';

function commandIds(manifest: unknown): CommandIds {
    if (!isRecord(manifest) || !isRecord(manifest.contributes) || !Array.isArray(manifest.contributes.commands)) {
        throw new FocusError('invalid-extension', 'The extension manifest has no command contributions.');
    }
    const commands: unknown[] = manifest.contributes.commands;
    function find(suffix: string): string {
        const match = commands.find(value => isRecord(value) && typeof value.command === 'string' && value.command.endsWith(`.${suffix}`));
        if (!isRecord(match) || typeof match.command !== 'string') {
            throw new FocusError('invalid-extension', `The extension manifest has no ${suffix} command.`);
        }
        return match.command;
    }
    return { focus: find('focus'), focusApps: find('focusApps'), unfocus: find('unfocus'), refresh: find('refresh') };
}

// Explorer passes the clicked item and the whole selection; other menus pass a non-array second argument.
function explorerTarget(resource: unknown, selected: unknown): unknown {
    return Array.isArray(selected) && selected.length > 1 ? selected : resource;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const log = vscode.window.createOutputChannel('AL Workspace Focus', { log: true });
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
    context.subscriptions.push(log, status);
    const ids = commandIds(context.extension.packageJSON);
    await vscode.commands.executeCommand('setContext', FOCUS_READY_CONTEXT, false);
    const base = vscode.workspace.workspaceFile ?? vscode.workspace.workspaceFolders?.[0]?.uri;
    const uris = new WorkspaceUris(filesystemHost(base));
    const cache = new FocusCache(uris);
    const files = new WorkspaceFiles(uris);
    const branches = new BranchFocus(new BranchMemoryStore(uris, log), uris, log);
    const controller = new FocusController(cache, files, uris, log, status, ids, branches);
    const appFolders = new AppFolderContext(log);
    context.subscriptions.push(controller, branches, appFolders);
    await controller.initialize();
    context.subscriptions.push(
        vscode.commands.registerCommand(ids.focus, (resource: unknown, selected: unknown) => controller.focus(explorerTarget(resource, selected))),
        vscode.commands.registerCommand(ids.focusApps, (resource: unknown, selected: unknown) => controller.focusApps(explorerTarget(resource, selected))),
        vscode.commands.registerCommand(ids.unfocus, () => controller.unfocus()),
        vscode.commands.registerCommand(ids.refresh, () => controller.refresh()),
        vscode.workspace.onDidGrantWorkspaceTrust(() => controller.updateAvailability()),
        vscode.workspace.onDidChangeWorkspaceFolders(() => controller.updateAvailability())
    );
    await appFolders.update();
    await controller.updateAvailability();
    branches.start(controller);

    const mcp = new FocusMcpProvider(() => controller.intactFocus, cache, uris, log);
    context.subscriptions.push(mcp);
    try {
        context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider(FOCUS_MCP_PROVIDER, mcp));
    } catch {
        log.warn('Could not register the inherited MCP provider.');
        return;
    }
    context.subscriptions.push(
        controller.onDidReuseFocus(() => mcp.refresh()),
        vscode.workspace.onDidGrantWorkspaceTrust(() => mcp.refresh()),
        vscode.workspace.onDidChangeWorkspaceFolders(() => mcp.refresh())
    );
    await mcp.updateVisibility();
}
