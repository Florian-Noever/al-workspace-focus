import { describe, expect, it } from 'vitest';

import { FocusError } from '../../src/shared/focusTypes';
import { BRANCH_MEMORY_VERSION, EXTENSION_NAME } from '../../src/shared/settings';
import { EMPTY_BRANCH_MEMORY, findRemembered, MAX_BRANCH_MEMORY_BYTES, MAX_REMEMBERED_BRANCHES, parseBranchMemory, rememberBranch, rememberedSelection, sameFocus, sameSelection, serializeBranchMemory } from '../../src/workspace/branchMemory';
import { appId } from '../support/fixtures';

import type { BranchMemory, RememberedSelection } from '../../src/workspace/branchMemory';

const SELECTION: RememberedSelection = { selectedIds: [appId(1), appId(2)], includeTests: false, exactSelection: false };
const INVALID = 'Remembered Git branch focuses are invalid or use an unsupported format.';

function memoryText(branches: readonly unknown[], overrides: Readonly<Record<string, unknown>> = {}): string {
    return JSON.stringify({ owner: EXTENSION_NAME, formatVersion: BRANCH_MEMORY_VERSION, checkedOut: 'main', branches, ...overrides });
}

function entry(overrides: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
    return { branch: 'main', focus: { selectedIds: [appId(1)], includeTests: false, exactSelection: false }, updated: 1, ...overrides };
}

describe('remembered Git branch focuses', () => {
    it('round-trips how branches are used in a versioned file owned by the extension', () => {
        const memory = rememberBranch(rememberBranch(EMPTY_BRANCH_MEMORY, 'feature/x', SELECTION, 1), 'main', null, 2);
        const text = serializeBranchMemory(memory);
        expect(JSON.parse(text)).toEqual({
            owner: EXTENSION_NAME,
            formatVersion: BRANCH_MEMORY_VERSION,
            checkedOut: 'main',
            branches: [
                { branch: 'main', focus: null, updated: 2 },
                { branch: 'feature/x', focus: { selectedIds: [appId(1), appId(2)], includeTests: false, exactSelection: false }, updated: 1 }
            ]
        });
        expect(text.endsWith('}\n')).toBe(true);
        expect(parseBranchMemory(text)).toEqual(memory);
        expect(parseBranchMemory(memoryText([], { checkedOut: null }))).toEqual(EMPTY_BRANCH_MEMORY);
    });

    it('reads the format of version 1.1.0 as focuses without a checked-out branch', () => {
        const legacy = JSON.stringify({ owner: EXTENSION_NAME, formatVersion: 1, branches: [{ branch: 'main', selectedIds: [appId(1)], includeTests: true, updated: 5 }] });
        expect(parseBranchMemory(legacy)).toEqual({ checkedOut: null, branches: [{ branch: 'main', focus: { selectedIds: [appId(1)], includeTests: true, exactSelection: false }, updated: 5 }] });
        expect(() => parseBranchMemory(JSON.stringify({ owner: EXTENSION_NAME, formatVersion: 1, branches: [{ branch: 'main', focus: null, updated: 5 }] }))).toThrow(INVALID);
    });

    it('puts the latest branch first, replaces its previous state and marks it as checked out', () => {
        let memory = rememberBranch(EMPTY_BRANCH_MEMORY, 'main', SELECTION, 1);
        memory = rememberBranch(memory, 'feature/x', { selectedIds: [appId(3)], includeTests: true, exactSelection: false }, 2);
        memory = rememberBranch(memory, 'main', null, 3);
        expect(memory.checkedOut).toBe('main');
        expect(memory.branches.map(remembered => [remembered.branch, remembered.updated])).toEqual([['main', 3], ['feature/x', 2]]);
        expect(findRemembered(memory.branches, 'main')?.focus).toBeNull();
        expect(findRemembered(memory.branches, 'feature/x')?.focus).toEqual({ selectedIds: [appId(3)], includeTests: true, exactSelection: false });
        expect(findRemembered(memory.branches, 'Main')).toBeUndefined();
    });

    it('forgets the least recently remembered branches beyond the count limit', () => {
        let memory: BranchMemory = EMPTY_BRANCH_MEMORY;
        for (let index = 0; index <= MAX_REMEMBERED_BRANCHES; index++) {
            memory = rememberBranch(memory, `branch-${index.toString()}`, index % 2 === 0 ? SELECTION : null, index);
        }
        expect(memory.branches).toHaveLength(MAX_REMEMBERED_BRANCHES);
        expect(memory.branches[0]?.branch).toBe(`branch-${MAX_REMEMBERED_BRANCHES.toString()}`);
        expect(findRemembered(memory.branches, 'branch-0')).toBeUndefined();
        expect(findRemembered(memory.branches, 'branch-1')).toBeDefined();
    });

    it('forgets the least recently remembered branches beyond the size limit', () => {
        const selection = { selectedIds: Array.from({ length: 5000 }, (_, index) => appId(index + 1)), includeTests: false, exactSelection: false };
        let memory: BranchMemory = EMPTY_BRANCH_MEMORY;
        for (let index = 0; index < 6; index++) {
            memory = rememberBranch(memory, `branch-${index.toString()}`, selection, index);
        }
        expect(new TextEncoder().encode(serializeBranchMemory(memory)).length).toBeLessThanOrEqual(MAX_BRANCH_MEMORY_BYTES);
        expect(memory.branches.length).toBeGreaterThan(1);
        expect(memory.branches.length).toBeLessThan(6);
        expect(memory.branches[0]?.branch).toBe('branch-5');
        expect(findRemembered(memory.branches, 'branch-0')).toBeUndefined();
    });

    it.each([
        ['no apps', 'main', { selectedIds: [], includeTests: false, exactSelection: false }],
        ['an invalid app ID', 'main', { selectedIds: ['not-a-guid'], includeTests: false, exactSelection: false }],
        ['an upper-case app ID', 'main', { selectedIds: [appId(10).toUpperCase()], includeTests: false, exactSelection: false }],
        ['unsorted app IDs', 'main', { selectedIds: [appId(2), appId(1)], includeTests: false, exactSelection: false }],
        ['duplicate app IDs', 'main', { selectedIds: [appId(1), appId(1)], includeTests: false, exactSelection: false }],
        ['an empty branch name', '', SELECTION],
        ['an oversized branch name', 'a'.repeat(1025), SELECTION],
        ['an empty branch name without a focus', '', null]
    ])('refuses to remember %s', (_label, branch, selection) => {
        expect(() => rememberBranch(EMPTY_BRANCH_MEMORY, branch, selection, 1)).toThrow(FocusError);
    });

    it.each([
        ['text that is not JSON', '{ branches'],
        ['an empty object', '{}'],
        ['another owner', memoryText([], { owner: 'someone-else' })],
        ['another format version', memoryText([], { formatVersion: BRANCH_MEMORY_VERSION + 1 })],
        ['an unknown property', memoryText([], { extra: true })],
        ['no checked-out branch property', JSON.stringify({ owner: EXTENSION_NAME, formatVersion: BRANCH_MEMORY_VERSION, branches: [] })],
        ['an empty checked-out branch', memoryText([], { checkedOut: '' })],
        ['an entry with an unknown property', memoryText([entry({ extra: true })])],
        ['an entry without a focus property', memoryText([{ branch: 'main', updated: 1 }])],
        ['an entry in the format of version 1.1.0', memoryText([{ branch: 'main', selectedIds: [appId(1)], includeTests: false, updated: 1 }])],
        ['an entry without apps', memoryText([entry({ focus: { selectedIds: [], includeTests: false, exactSelection: false } })])],
        ['an entry with an invalid app ID', memoryText([entry({ focus: { selectedIds: ['not-a-guid'], includeTests: false, exactSelection: false } })])],
        ['an entry with unsorted app IDs', memoryText([entry({ focus: { selectedIds: [appId(2), appId(1)], includeTests: false, exactSelection: false } })])],
        ['an entry with a non-boolean test option', memoryText([entry({ focus: { selectedIds: [appId(1)], includeTests: 'false' } })])],
        ['an entry with a negative time', memoryText([entry({ updated: -1 })])],
        ['duplicate branches', memoryText([entry(), entry({ focus: null, updated: 2 })])],
        ['too many branches', memoryText(Array.from({ length: MAX_REMEMBERED_BRANCHES + 1 }, (_, index) => entry({ branch: `branch-${index.toString()}` })))]
    ])('rejects a file with %s', (_label, text) => {
        expect(() => parseBranchMemory(text)).toThrow(INVALID);
    });

    it('compares selections by app IDs and the test option', () => {
        expect(sameSelection(SELECTION, { selectedIds: [appId(1), appId(2)], includeTests: false, exactSelection: false })).toBe(true);
        expect(sameSelection(SELECTION, { ...SELECTION, includeTests: true })).toBe(false);
        expect(sameSelection(SELECTION, { selectedIds: [appId(1)], includeTests: false, exactSelection: false })).toBe(false);
        expect(sameSelection(SELECTION, { selectedIds: [appId(1), appId(3)], includeTests: false, exactSelection: false })).toBe(false);
    });

    it('compares branch states, where null means used without a focus', () => {
        expect(sameFocus(null, null)).toBe(true);
        expect(sameFocus(SELECTION, null)).toBe(false);
        expect(sameFocus(null, SELECTION)).toBe(false);
        expect(sameFocus(SELECTION, { selectedIds: [appId(1), appId(2)], includeTests: false, exactSelection: false })).toBe(true);
        expect(sameFocus(SELECTION, { ...SELECTION, includeTests: true })).toBe(false);
    });

    it('takes the remembered selection from focus metadata', () => {
        expect(rememberedSelection({ selectedIds: [appId(1)], options: { includeTests: true, exactSelection: true } })).toEqual({ selectedIds: [appId(1)], includeTests: true, exactSelection: true });
    });
});

describe('exact selections in remembered Git branch focuses', () => {
    it('round-trips them and reads entries written before them as including dependencies', () => {
        const exact = { ...SELECTION, exactSelection: true };
        expect(parseBranchMemory(serializeBranchMemory(rememberBranch(EMPTY_BRANCH_MEMORY, 'main', exact, 1))).branches[0]?.focus).toEqual(exact);
        expect(parseBranchMemory(memoryText([entry({ focus: { selectedIds: [appId(1)], includeTests: true } })])).branches[0]?.focus).toEqual({ selectedIds: [appId(1)], includeTests: true, exactSelection: false });
        expect(() => parseBranchMemory(memoryText([entry({ focus: { ...SELECTION, exactSelection: 'true' } })]))).toThrow(INVALID);
        expect(sameSelection(SELECTION, exact)).toBe(false);
    });
});
