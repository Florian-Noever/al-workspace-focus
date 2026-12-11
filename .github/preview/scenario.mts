/**
 * README preview: right-clicking an app folder and choosing Focus on App reopens a multi-root AL
 * workspace with just that app, its local dependency, its test app and the shared folders; the
 * status bar item unfocuses again.
 * Recorded with vscode-readme-preview by `npm run preview`.
 */

import path from 'node:path';

import { defineScenario } from 'vscode-readme-preview';

interface App {
    readonly folder: string;
    readonly id: string;
    /** Folders of the apps it depends on. */
    readonly dependencies: readonly string[];
    readonly firstObjectId: number;
    readonly object: string;
}

const APPS: readonly App[] = [
    { folder: 'Base', id: 'b7e4c2a1-5d38-4f6e-9a0b-1c2d3e4f5a01', dependencies: [], firstObjectId: 50100, object: 'codeunit 50100 "Contoso Base Mgt."' },
    { folder: 'Sales', id: 'c3f1a9d2-7e46-4b85-8c1d-2e3f4a5b6c02', dependencies: ['Base'], firstObjectId: 50200, object: 'codeunit 50200 "Contoso Sales Mgt."' },
    { folder: 'Sales Test', id: 'd8a2b6e3-9f57-4c16-ad2e-3f4a5b6c7d03', dependencies: ['Sales'], firstObjectId: 50250, object: 'codeunit 50250 "Contoso Sales Tests"' },
    { folder: 'Purchase', id: 'e1b3c7f4-2a68-4d27-be3f-4a5b6c7d8e04', dependencies: ['Base'], firstObjectId: 50300, object: 'codeunit 50300 "Contoso Purchase Mgt."' },
    { folder: 'Purchase Test', id: 'f6c4d8a5-3b79-4e38-8f4a-5b6c7d8e9f05', dependencies: ['Purchase'], firstObjectId: 50350, object: 'codeunit 50350 "Contoso Purchase Tests"' },
    { folder: 'Warehouse', id: 'a2d5e9b6-4c8a-4f49-9a5b-6c7d8e9f0a06', dependencies: ['Base', 'Purchase'], firstObjectId: 50400, object: 'codeunit 50400 "Contoso Warehouse Mgt."' },
    { folder: 'Warehouse Test', id: 'b9e6f1c7-5d9b-4a5a-ab6c-7d8e9f0a1b07', dependencies: ['Warehouse'], firstObjectId: 50450, object: 'codeunit 50450 "Contoso Warehouse Tests"' },
    { folder: 'Service', id: 'c4f7a2d8-6eac-4b6b-bc7d-8e9f0a1b2c08', dependencies: ['Sales'], firstObjectId: 50500, object: 'codeunit 50500 "Contoso Service Mgt."' },
    { folder: 'Reports', id: 'd1a8b3e9-7fbd-4c7c-8d8e-9f0a1b2c3d09', dependencies: ['Sales', 'Purchase'], firstObjectId: 50600, object: 'codeunit 50600 "Contoso Reports Mgt."' }
];

const appName = (folder: string): string => `Contoso ${folder}`;

function appId(folder: string): string {
    const app = APPS.find(candidate => candidate.folder === folder);
    if (app === undefined) {
        throw new Error(`No demo app in ${folder}`);
    }
    return app.id;
}

function manifest(app: App): string {
    return JSON.stringify({
        id: app.id,
        name: appName(app.folder),
        publisher: 'Contoso',
        version: '1.0.0.0',
        dependencies: app.dependencies.map(folder => ({ id: appId(folder), name: appName(folder), publisher: 'Contoso', version: '1.0.0.0' })),
        platform: '27.0.0.0',
        application: '27.0.0.0',
        idRanges: [{ from: app.firstObjectId, to: app.firstObjectId + 49 }],
        runtime: '16.0',
        features: ['NoImplicitWith', 'TranslationFile']
    }, null, 2) + '\n';
}

function source(app: App): string {
    const body = app.folder.endsWith(' Test')
        ? '    Subtype = Test;\n\n    [Test]\n    procedure Smoke()\n    begin\n    end;\n'
        : '    procedure Run()\n    begin\n    end;\n';
    return `${app.object}\n{\n${body}}\n`;
}

export default defineScenario({
    settings: {
        'alWorkspaceFocus.includeTests': true,
        'alWorkspaceFocus.showStartupNotification': false
    },
    prepare({ demo, writeFiles }) {
        const files: Record<string, string> = {
            'Scripts/Publish-Apps.ps1': 'param([string] $Container = \'contoso\')\n\nGet-ChildItem -Path "$PSScriptRoot/../apps" -Filter app.json -Recurse | ForEach-Object {\n    Write-Host "Publishing $($_.Directory.Name) to $Container"\n}\n',
            'Contoso.code-workspace': JSON.stringify({
                folders: [...APPS.map(app => ({ path: `apps/${app.folder}` })), { path: 'Scripts' }],
                settings: { 'editor.formatOnSave': true, 'al.enableCodeAnalysis': true }
            }, null, 4) + '\n'
        };
        for (const app of APPS) {
            files[`apps/${app.folder}/app.json`] = manifest(app);
            files[`apps/${app.folder}/src/${app.folder.replace(/ /g, '')}.Codeunit.al`] = source(app);
        }
        writeFiles(demo, files);
        return path.join(demo, 'Contoso.code-workspace');
    },
    async run(vs) {
        await vs.explorerItem('Scripts').waitFor({ timeout: 90000 });
        await vs.runCommand('collapse folders in explorer', 'Collapse Folders in Explorer', { show: false });
        await vs.wait(500);
        await vs.explorerItem('Sales').click();
        await vs.explorerItem('app.json').click();
        await vs.page.locator('.tabs-container .tab.active').filter({ hasText: 'app.json' }).waitFor();
        await vs.page.locator('.monaco-editor').filter({ hasText: 'Contoso Sales' }).first().waitFor();
        await vs.wait(3000);

        await vs.startRecording();
        await vs.wait(1200);
        await vs.click(vs.explorerItem('Sales'), { button: 'right' });
        const focusOnApp = vs.page.locator('.monaco-menu .action-label').filter({ visible: true, hasText: /^Focus on App$/ });
        await focusOnApp.waitFor();
        await vs.wait(900);
        await vs.hover(focusOnApp);
        await vs.wait(800);
        await vs.markDocument();
        await vs.click(focusOnApp);
        await vs.waitForReload();
        await vs.cut(async () => {
            await vs.resumeAfterReload();
            await vs.statusBarItem('Focus:').waitFor({ timeout: 60000 });
            await vs.explorerItem('Sales Test').waitFor({ timeout: 30000 });
            await vs.wait(1000);
        }, { lead: 250 });
        await vs.wait(1200);
        const focus = vs.statusBarItem('Focus:');
        await vs.hover(focus);
        await vs.wait(2800);
        await vs.markDocument();
        await vs.click(focus);
        await vs.waitForReload();
        await vs.cut(async () => {
            await vs.resumeAfterReload();
            await vs.explorerItem('Warehouse Test').waitFor({ timeout: 60000 });
            await vs.wait(1000);
        }, { lead: 250 });
        await vs.wait(1200);
        await vs.stopRecording();
    }
});
