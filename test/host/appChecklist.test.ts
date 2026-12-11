import { beforeEach, describe, expect, it } from 'vitest';

import { appItems, checkApps } from '../../src/services/appChecklist';
import { appId, catalogFixture, dependency, rootFixture } from '../support/fixtures';
import { cancelProgress, listenerCount, onQuickPick, resetVscode, token, window } from '../support/vscodeMock';

import type { QuickPick } from '../support/vscodeMock';

const catalog = catalogFixture([
    rootFixture(0, 'Base'),
    rootFixture(1, 'WMS', { dependencies: [dependency(appId(1), 'Base')] }),
    rootFixture(2, 'Other'),
    rootFixture(3, 'WMS Test', { dependencies: [dependency(appId(2), 'WMS')] }),
    rootFixture(4, '.resources', { id: null })
]);

function pickers(): QuickPick[] {
    return window.createQuickPick.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []);
}

beforeEach(() => {
    resetVscode();
});

describe('Focus on Apps checklist', () => {
    it('shows each app by its name with only its publisher and version', () => {
        const named = catalogFixture([
            rootFixture(0, 'wms', { manifestName: 'Contoso WMS', publisher: 'Contoso', version: '2.1.0.0' }),
            rootFixture(1, 'wms-test', { manifestName: 'Contoso WMS Test', publisher: 'Contoso', version: '2.1.0.0' })
        ]);
        const items = appItems(named);
        expect(items.map(item => ({ label: item.label, description: item.description, detail: item.detail }))).toEqual([
            { label: 'Contoso WMS', description: 'Contoso | 2.1.0.0', detail: undefined },
            { label: 'Contoso WMS Test', description: 'Contoso | 2.1.0.0', detail: undefined }
        ]);
        expect(items.map(item => item.app.isTest)).toEqual([false, true]);
    });

    it('lists every app with the given apps checked and resolves the checked IDs in workspace order', async () => {
        let shown: string[] = [];
        onQuickPick(picker => {
            shown = picker.checkedLabels();
            picker.accept();
        });
        await expect(checkApps(catalog, [appId(2), appId(1)], false, token)).resolves.toEqual([appId(1), appId(2)]);
        expect(shown).toEqual(['Base', 'WMS']);
        const [picker] = pickers();
        expect(picker?.items.map(item => item.label)).toEqual(['Base', 'WMS', 'Other', 'WMS Test']);
        expect(picker).toMatchObject({ title: 'AL Workspace Focus', canSelectMany: true, ignoreFocusOut: true });
        expect(picker?.placeholder).toBe('Check the apps to focus on; checking an app also checks its listed dependencies. The focus contains exactly the checked apps.');
        expect(picker?.dispose).toHaveBeenCalledOnce();
    });

    it.each([
        [false, ['Base', 'WMS']],
        [true, ['Base', 'WMS', 'WMS Test']]
    ] as const)('checks the listed dependencies of a checked app, and its matching test when automatic tests are %s', async (includeTests, expected) => {
        let checked: string[] = [];
        onQuickPick(picker => {
            picker.toggle('WMS');
            checked = picker.checkedLabels();
            picker.accept();
        });
        await checkApps(catalog, [], includeTests, token);
        expect(checked).toEqual(expected);
        expect(pickers()[0]?.placeholder?.includes('and matching test app')).toBe(includeTests);
    });

    it('never unchecks other apps and keeps a dependency unchecked when another app is checked', async () => {
        onQuickPick(picker => {
            picker.toggle('Base');
            picker.toggle('Other');
            picker.accept();
        });
        await expect(checkApps(catalog, [appId(1), appId(2)], false, token)).resolves.toEqual([appId(2), appId(3)]);
    });

    it('treats a selection the workbench echoes back as no change', async () => {
        onQuickPick(picker => {
            picker.echo = true;
            picker.toggle('WMS');
            picker.toggle('Base');
            picker.accept();
        });
        await expect(checkApps(catalog, [], false, token)).resolves.toEqual([appId(2)]);
    });

    it('resolves nothing and disposes the checklist when it is hidden or the operation is cancelled', async () => {
        await expect(checkApps(catalog, [appId(1)], false, token)).resolves.toBeUndefined();
        onQuickPick(() => {
            cancelProgress();
        });
        await expect(checkApps(catalog, [appId(1)], false, token)).resolves.toBeUndefined();
        expect(pickers().map(picker => picker.dispose.mock.calls.length)).toEqual([1, 1]);
        expect(listenerCount()).toBe(0);
        await expect(checkApps(catalog, [appId(1)], false, token)).resolves.toBeUndefined();
        expect(window.createQuickPick).toHaveBeenCalledTimes(2);
    });
});
