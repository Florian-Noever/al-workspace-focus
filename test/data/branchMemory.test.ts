import { describe, expect, it } from 'vitest';

import { FocusError } from '../../src/shared/focusTypes';
import { BRANCH_MEMORY_VERSION, EXTENSION_NAME } from '../../src/shared/settings';
import { findRemembered, MAX_BRANCH_MEMORY_BYTES, MAX_REMEMBERED_BRANCHES, parseBranchMemory, rememberBranch, sameSelection, serializeBranchMemory } from '../../src/workspace/branchMemory';
import { appId } from '../support/fixtures';

import type { RememberedFocus, RememberedSelection } from '../../src/workspace/branchMemory';

const SELECTION: RememberedSelection = { selectedIds: [appId(1), appId(2)], includeTests: false };
const INVALID = 'Remembered Git branch focuses are invalid or use an unsupported format.';

function memoryText(branches: readonly unknown[], overrides: Readonly<Record<string, unknown>> = {}): string {
    return JSON.stringify({ owner: EXTENSION_NAME, formatVersion: BRANCH_MEMORY_VERSION, branches, ...overrides });
}

function entry(overrides: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
    return { branch: 'main', selectedIds: [appId(1)], includeTests: false, updated: 1, ...overrides };
}

describe('remembered Git branch focuses', () => {
    it('round-trips entries in a versioned file owned by the extension', () => {
        const entries = rememberBranch([], 'feature/x', SELECTION, 1);
        const text = serializeBranchMemory(entries);
        expect(JSON.parse(text)).toEqual({ owner: EXTENSION_NAME, formatVersion: BRANCH_MEMORY_VERSION, branches: [{ branch: 'feature/x', selectedIds: [appId(1), appId(2)], includeTests: false, updated: 1 }] });
        expect(text.endsWith('}\n')).toBe(true);
        expect(parseBranchMemory(text)).toEqual(entries);
        expect(parseBranchMemory(memoryText([]))).toEqual([]);
    });

    it('puts the latest branch first and replaces its previous entry', () => {
        let entries = rememberBranch([], 'main', SELECTION, 1);
        entries = rememberBranch(entries, 'feature/x', { selectedIds: [appId(3)], includeTests: true }, 2);
        entries = rememberBranch(entries, 'main', { selectedIds: [appId(2)], includeTests: false }, 3);
        expect(entries.map(remembered => [remembered.branch, remembered.updated])).toEqual([['main', 3], ['feature/x', 2]]);
        expect(findRemembered(entries, 'main')?.selectedIds).toEqual([appId(2)]);
        expect(findRemembered(entries, 'Main')).toBeUndefined();
    });

    it('forgets the least recently remembered branches beyond the count limit', () => {
        let entries: readonly RememberedFocus[] = [];
        for (let index = 0; index <= MAX_REMEMBERED_BRANCHES; index++) {
            entries = rememberBranch(entries, `branch-${index.toString()}`, SELECTION, index);
        }
        expect(entries).toHaveLength(MAX_REMEMBERED_BRANCHES);
        expect(entries[0]?.branch).toBe(`branch-${MAX_REMEMBERED_BRANCHES.toString()}`);
        expect(findRemembered(entries, 'branch-0')).toBeUndefined();
        expect(findRemembered(entries, 'branch-1')).toBeDefined();
    });

    it('forgets the least recently remembered branches beyond the size limit', () => {
        const selection = { selectedIds: Array.from({ length: 5000 }, (_, index) => appId(index + 1)), includeTests: false };
        let entries: readonly RememberedFocus[] = [];
        for (let index = 0; index < 6; index++) {
            entries = rememberBranch(entries, `branch-${index.toString()}`, selection, index);
        }
        expect(new TextEncoder().encode(serializeBranchMemory(entries)).length).toBeLessThanOrEqual(MAX_BRANCH_MEMORY_BYTES);
        expect(entries.length).toBeGreaterThan(1);
        expect(entries.length).toBeLessThan(6);
        expect(entries[0]?.branch).toBe('branch-5');
        expect(findRemembered(entries, 'branch-0')).toBeUndefined();
    });

    it.each([
        ['no apps', 'main', { selectedIds: [], includeTests: false }],
        ['an invalid app ID', 'main', { selectedIds: ['not-a-guid'], includeTests: false }],
        ['an upper-case app ID', 'main', { selectedIds: [appId(10).toUpperCase()], includeTests: false }],
        ['unsorted app IDs', 'main', { selectedIds: [appId(2), appId(1)], includeTests: false }],
        ['duplicate app IDs', 'main', { selectedIds: [appId(1), appId(1)], includeTests: false }],
        ['an empty branch name', '', SELECTION],
        ['an oversized branch name', 'a'.repeat(1025), SELECTION]
    ])('refuses to remember %s', (_label, branch, selection) => {
        expect(() => rememberBranch([], branch, selection, 1)).toThrow(FocusError);
    });

    it.each([
        ['text that is not JSON', '{ branches'],
        ['an empty object', '{}'],
        ['another owner', memoryText([], { owner: 'someone-else' })],
        ['another format version', memoryText([], { formatVersion: BRANCH_MEMORY_VERSION + 1 })],
        ['an unknown property', memoryText([], { extra: true })],
        ['an entry with an unknown property', memoryText([entry({ extra: true })])],
        ['an entry without apps', memoryText([entry({ selectedIds: [] })])],
        ['an entry with an invalid app ID', memoryText([entry({ selectedIds: ['not-a-guid'] })])],
        ['an entry with unsorted app IDs', memoryText([entry({ selectedIds: [appId(2), appId(1)] })])],
        ['an entry with a non-boolean test option', memoryText([entry({ includeTests: 'false' })])],
        ['an entry with a negative time', memoryText([entry({ updated: -1 })])],
        ['duplicate branches', memoryText([entry(), entry({ updated: 2 })])],
        ['too many branches', memoryText(Array.from({ length: MAX_REMEMBERED_BRANCHES + 1 }, (_, index) => entry({ branch: `branch-${index.toString()}` })))]
    ])('rejects a file with %s', (_label, text) => {
        expect(() => parseBranchMemory(text)).toThrow(INVALID);
    });

    it('compares selections by app IDs and the test option', () => {
        expect(sameSelection(SELECTION, { selectedIds: [appId(1), appId(2)], includeTests: false })).toBe(true);
        expect(sameSelection(SELECTION, { ...SELECTION, includeTests: true })).toBe(false);
        expect(sameSelection(SELECTION, { selectedIds: [appId(1)], includeTests: false })).toBe(false);
        expect(sameSelection(SELECTION, { selectedIds: [appId(1), appId(3)], includeTests: false })).toBe(false);
    });
});
