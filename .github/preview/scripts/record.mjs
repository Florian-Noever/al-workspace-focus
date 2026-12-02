/**
 * Records .github/preview/preview.gif: focusing a multi-root AL workspace on one app reopens it with
 * just that app, its local dependency, its test app and the shared folders; the status bar item
 * unfocuses again. Run `npm run preview`; needs VS Code and ffmpeg (see harness.mjs).
 */

import path from 'node:path';

import { record } from './harness.mjs';

// [folder, app id, dependencies by folder, first object id, AL object]
const APPS = [
    ['Base', 'b7e4c2a1-5d38-4f6e-9a0b-1c2d3e4f5a01', [], 50100, 'codeunit 50100 "Contoso Base Mgt."'],
    ['Sales', 'c3f1a9d2-7e46-4b85-8c1d-2e3f4a5b6c02', ['Base'], 50200, 'codeunit 50200 "Contoso Sales Mgt."'],
    ['Sales Test', 'd8a2b6e3-9f57-4c16-ad2e-3f4a5b6c7d03', ['Sales'], 50250, 'codeunit 50250 "Contoso Sales Tests"'],
    ['Purchase', 'e1b3c7f4-2a68-4d27-be3f-4a5b6c7d8e04', ['Base'], 50300, 'codeunit 50300 "Contoso Purchase Mgt."'],
    ['Purchase Test', 'f6c4d8a5-3b79-4e38-8f4a-5b6c7d8e9f05', ['Purchase'], 50350, 'codeunit 50350 "Contoso Purchase Tests"'],
    ['Warehouse', 'a2d5e9b6-4c8a-4f49-9a5b-6c7d8e9f0a06', ['Base', 'Purchase'], 50400, 'codeunit 50400 "Contoso Warehouse Mgt."'],
    ['Warehouse Test', 'b9e6f1c7-5d9b-4a5a-ab6c-7d8e9f0a1b07', ['Warehouse'], 50450, 'codeunit 50450 "Contoso Warehouse Tests"'],
    ['Service', 'c4f7a2d8-6eac-4b6b-bc7d-8e9f0a1b2c08', ['Sales'], 50500, 'codeunit 50500 "Contoso Service Mgt."'],
    ['Reports', 'd1a8b3e9-7fbd-4c7c-8d8e-9f0a1b2c3d09', ['Sales', 'Purchase'], 50600, 'codeunit 50600 "Contoso Reports Mgt."']
];

const appName = folder => `Contoso ${folder}`;

function manifest([folder, id, dependencies, firstId]) {
    return JSON.stringify({
        id,
        name: appName(folder),
        publisher: 'Contoso',
        version: '1.0.0.0',
        dependencies: dependencies.map(dependency => ({ id: APPS.find(app => app[0] === dependency)[1], name: appName(dependency), publisher: 'Contoso', version: '1.0.0.0' })),
        platform: '27.0.0.0',
        application: '27.0.0.0',
        idRanges: [{ from: firstId, to: firstId + 49 }],
        runtime: '16.0',
        features: ['NoImplicitWith', 'TranslationFile']
    }, null, 2) + '\n';
}

function source([folder, , , , object]) {
    const test = folder.endsWith(' Test');
    return `${object}\n{\n${test ? '    Subtype = Test;\n\n    [Test]\n    procedure Smoke()\n    begin\n    end;\n' : '    procedure Run()\n    begin\n    end;\n'}}\n`;
}

await record({
    script: import.meta.url,
    name: 'al-workspace-focus',
    settings: {
        'alWorkspaceFocus.includeTests': true,
        'alWorkspaceFocus.showStartupNotification': false
    },
    prepare({ demo, writeFiles }) {
        const files = {
            'Scripts/Publish-Apps.ps1': 'param([string] $Container = \'contoso\')\n\nGet-ChildItem -Path "$PSScriptRoot/../apps" -Filter app.json -Recurse | ForEach-Object {\n    Write-Host "Publishing $($_.Directory.Name) to $Container"\n}\n',
            'Contoso.code-workspace': JSON.stringify({
                folders: [...APPS.map(([folder]) => ({ path: `apps/${folder}` })), { path: 'Scripts' }],
                settings: { 'editor.formatOnSave': true, 'al.enableCodeAnalysis': true }
            }, null, 4) + '\n'
        };
        for (const app of APPS) {
            const [folder] = app;
            files[`apps/${folder}/app.json`] = manifest(app);
            files[`apps/${folder}/src/${folder.replace(/ /g, '')}.Codeunit.al`] = source(app);
        }
        writeFiles(demo, files);
        return path.join(demo, 'Contoso.code-workspace');
    },
    async scenario(vs) {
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
        await vs.runCommand('focus on apps', 'Focus on Apps');
        const sales = vs.quickPickItem('Contoso Sales |');
        await sales.waitFor();
        await vs.wait(1300);
        await vs.click(sales, { anchor: 'left', offsetX: 60 });
        await vs.wait(800);
        await vs.markDocument();
        await vs.press('Enter');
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
