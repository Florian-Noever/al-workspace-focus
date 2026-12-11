import * as vscode from 'vscode';

import { includedAppIds } from '../al/dependencyGraph';

import type { App, WorkspaceCatalog } from '../shared/focusTypes';

export interface AppQuickPickItem extends vscode.QuickPickItem {
    readonly app: App;
}

export function appItems(catalog: WorkspaceCatalog): AppQuickPickItem[] {
    return catalog.apps.map(app => ({
        label: app.root.name,
        description: `${app.manifest.name} | ${app.manifest.publisher} | ${app.manifest.version}${app.isTest ? ' | test' : ''}`,
        detail: app.root.uri,
        app
    }));
}

export function checkApps(catalog: WorkspaceCatalog, checkedIds: readonly string[], includeTests: boolean, token: vscode.CancellationToken): Promise<readonly string[] | undefined> {
    if (token.isCancellationRequested) {
        return Promise.resolve(undefined);
    }
    const items = appItems(catalog);
    let checked = new Set(checkedIds);
    const checkedItems = (): AppQuickPickItem[] => items.filter(item => checked.has(item.app.manifest.id));
    const picker = vscode.window.createQuickPick<AppQuickPickItem>();
    picker.title = 'AL Workspace Focus';
    picker.placeholder = `Check the apps to focus on; checking an app also checks its listed dependencies${includeTests ? ' and matching test app' : ''}. The focus contains exactly the checked apps.`;
    picker.canSelectMany = true;
    picker.ignoreFocusOut = true;
    picker.items = items;
    picker.selectedItems = checkedItems();
    return new Promise(resolve => {
        const subscriptions: vscode.Disposable[] = [];
        const finish = (result: readonly string[] | undefined): void => {
            for (const subscription of subscriptions) {
                subscription.dispose();
            }
            picker.dispose();
            resolve(result);
        };
        subscriptions.push(
            picker.onDidChangeSelection(selection => {
                const ids = selection.map(item => item.app.manifest.id);
                const added = ids.filter(id => !checked.has(id));
                checked = new Set([...ids, ...includedAppIds(catalog, added, { includeTests, exactSelection: false })]);
                if (checked.size !== ids.length) {
                    picker.selectedItems = checkedItems();
                }
            }),
            picker.onDidAccept(() => {
                finish(checkedItems().map(item => item.app.manifest.id));
            }),
            picker.onDidHide(() => {
                finish(undefined);
            }),
            token.onCancellationRequested(() => {
                finish(undefined);
            })
        );
        picker.show();
    });
}
