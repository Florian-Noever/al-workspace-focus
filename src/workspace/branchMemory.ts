import * as z from 'zod';

import { FocusError } from '../shared/focusTypes';
import { BRANCH_MEMORY_VERSION, EXTENSION_NAME } from '../shared/settings';
import { boundedText, readSchema } from '../shared/validation';
import { CacheIdSchema } from './cacheMetadata';

export const MAX_REMEMBERED_BRANCHES = 200;
export const MAX_BRANCH_MEMORY_BYTES = 1024 * 1024;

const MEMORY_ERROR = 'Remembered Git branch focuses are invalid or use an unsupported format.';
const LEGACY_MEMORY_VERSION = 1;

/** A focus selection by app ID, so it stays valid when a checkout changes app.json or workspace contents. */
export interface RememberedSelection {
    readonly selectedIds: readonly string[];
    readonly includeTests: boolean;
    readonly exactSelection: boolean;
}

/** How a branch was last used: with a focus, or without one (null). */
export interface RememberedBranch {
    readonly branch: string;
    readonly focus: RememberedSelection | null;
    readonly updated: number;
}

export interface BranchMemory {
    /** The branch checked out when the memory was last updated; any other HEAD means the branch was switched. */
    readonly checkedOut: string | null;
    readonly branches: readonly RememberedBranch[];
}

export const EMPTY_BRANCH_MEMORY: BranchMemory = { checkedOut: null, branches: [] };

function isSortedUnique(ids: readonly string[]): boolean {
    return ids.every((id, index) => index === 0 || (ids[index - 1] ?? '') < id);
}

function hasUniqueBranches(value: { readonly branches: ReadonlyArray<{ readonly branch: string }> }): boolean {
    return new Set(value.branches.map(entry => entry.branch)).size === value.branches.length;
}

const BranchNameSchema = boundedText(1024, MEMORY_ERROR);
const UpdatedSchema = z.number({ error: MEMORY_ERROR }).refine(value => Number.isSafeInteger(value) && value >= 0, { error: MEMORY_ERROR });
const SelectionShape = {
    selectedIds: z.array(CacheIdSchema, { error: MEMORY_ERROR }).min(1, { error: MEMORY_ERROR }).max(10000, { error: MEMORY_ERROR }).refine(isSortedUnique, { error: MEMORY_ERROR }),
    includeTests: z.boolean({ error: MEMORY_ERROR }),
    exactSelection: z.boolean({ error: MEMORY_ERROR }).default(false)
};

const RememberedBranchSchema = z.strictObject({
    branch: BranchNameSchema,
    focus: z.strictObject(SelectionShape, { error: MEMORY_ERROR }).nullable(),
    updated: UpdatedSchema
}, { error: MEMORY_ERROR });

// Entries are an array rather than an object keyed by branch, so any branch name is a plain value.
const BranchMemorySchema = z.strictObject({
    owner: z.literal(EXTENSION_NAME, { error: MEMORY_ERROR }),
    formatVersion: z.literal(BRANCH_MEMORY_VERSION, { error: MEMORY_ERROR }),
    checkedOut: BranchNameSchema.nullable(),
    branches: z.array(RememberedBranchSchema, { error: MEMORY_ERROR }).max(MAX_REMEMBERED_BRANCHES, { error: MEMORY_ERROR })
}, { error: MEMORY_ERROR }).refine(hasUniqueBranches, { error: MEMORY_ERROR });

// Version 1.1.0 remembered only branches used with a focus, and not the checked-out branch.
const LegacyBranchMemorySchema = z.strictObject({
    owner: z.literal(EXTENSION_NAME, { error: MEMORY_ERROR }),
    formatVersion: z.literal(LEGACY_MEMORY_VERSION, { error: MEMORY_ERROR }),
    branches: z.array(z.strictObject({ branch: BranchNameSchema, ...SelectionShape, updated: UpdatedSchema }, { error: MEMORY_ERROR }), { error: MEMORY_ERROR }).max(MAX_REMEMBERED_BRANCHES, { error: MEMORY_ERROR })
}, { error: MEMORY_ERROR }).refine(hasUniqueBranches, { error: MEMORY_ERROR });

export function parseBranchMemory(text: string): BranchMemory {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new FocusError('invalid-branch-memory', MEMORY_ERROR);
    }
    const current = BranchMemorySchema.safeParse(value);
    if (current.success) {
        return { checkedOut: current.data.checkedOut, branches: current.data.branches };
    }
    const legacy = LegacyBranchMemorySchema.safeParse(value);
    if (legacy.success) {
        return { checkedOut: null, branches: legacy.data.branches.map(({ branch, selectedIds, includeTests, exactSelection, updated }) => ({ branch, focus: { selectedIds, includeTests, exactSelection }, updated })) };
    }
    throw new FocusError('invalid-branch-memory', MEMORY_ERROR);
}

export function serializeBranchMemory(memory: BranchMemory): string {
    return JSON.stringify({ owner: EXTENSION_NAME, formatVersion: BRANCH_MEMORY_VERSION, checkedOut: memory.checkedOut, branches: memory.branches }, null, 4) + '\n';
}

export function findRemembered(branches: readonly RememberedBranch[], branch: string): RememberedBranch | undefined {
    return branches.find(entry => entry.branch === branch);
}

export function sameSelection(left: RememberedSelection, right: RememberedSelection): boolean {
    return left.includeTests === right.includeTests && left.exactSelection === right.exactSelection && left.selectedIds.length === right.selectedIds.length && left.selectedIds.every((id, index) => id === right.selectedIds[index]);
}

/** Compares two branch states, where null means used without a focus. */
export function sameFocus(left: RememberedSelection | null, right: RememberedSelection | null): boolean {
    return left === null || right === null ? left === right : sameSelection(left, right);
}

export function rememberedSelection(focus: { readonly selectedIds: readonly string[]; readonly options: { readonly includeTests: boolean; readonly exactSelection: boolean } }): RememberedSelection {
    return { selectedIds: focus.selectedIds, includeTests: focus.options.includeTests, exactSelection: focus.options.exactSelection };
}

/** Puts how branch is used first, marks it as checked out and forgets the oldest branches beyond the limits. */
export function rememberBranch(memory: BranchMemory, branch: string, focus: RememberedSelection | null, now: number): BranchMemory {
    const entry = readSchema(RememberedBranchSchema, { branch, focus: focus === null ? null : { selectedIds: [...focus.selectedIds], includeTests: focus.includeTests, exactSelection: focus.exactSelection }, updated: now }, 'Remembered Git branch focus', 'invalid-branch-memory');
    const branches = [entry, ...memory.branches.filter(existing => existing.branch !== branch)].slice(0, MAX_REMEMBERED_BRANCHES);
    const encoder = new TextEncoder();
    // Forgets the least recently used branches until the file fits its size limit.
    while (encoder.encode(serializeBranchMemory({ checkedOut: entry.branch, branches })).length > MAX_BRANCH_MEMORY_BYTES) {
        if (branches.length <= 1) {
            throw new FocusError('branch-memory-limit', 'This selection is too large to remember for a Git branch.');
        }
        branches.pop();
    }
    return { checkedOut: entry.branch, branches };
}
