import * as z from 'zod';

import { FocusError } from '../shared/focusTypes';
import { BRANCH_MEMORY_VERSION, EXTENSION_NAME } from '../shared/settings';
import { boundedText, readSchema } from '../shared/validation';
import { CacheIdSchema } from './cacheMetadata';

export const MAX_REMEMBERED_BRANCHES = 200;
export const MAX_BRANCH_MEMORY_BYTES = 1024 * 1024;

const MEMORY_ERROR = 'Remembered Git branch focuses are invalid or use an unsupported format.';

/** A focus selection by app ID, so it stays valid when a checkout changes app.json or workspace contents. */
export interface RememberedSelection {
    readonly selectedIds: readonly string[];
    readonly includeTests: boolean;
}

export interface RememberedFocus extends RememberedSelection {
    readonly branch: string;
    readonly updated: number;
}

function isSortedUnique(ids: readonly string[]): boolean {
    return ids.every((id, index) => index === 0 || (ids[index - 1] ?? '') < id);
}

const RememberedFocusSchema = z.strictObject({
    branch: boundedText(1024, MEMORY_ERROR),
    selectedIds: z.array(CacheIdSchema, { error: MEMORY_ERROR }).min(1, { error: MEMORY_ERROR }).max(10000, { error: MEMORY_ERROR }).refine(isSortedUnique, { error: MEMORY_ERROR }),
    includeTests: z.boolean({ error: MEMORY_ERROR }),
    updated: z.number({ error: MEMORY_ERROR }).refine(value => Number.isSafeInteger(value) && value >= 0, { error: MEMORY_ERROR })
}, { error: MEMORY_ERROR });

// Entries are an array rather than an object keyed by branch, so any branch name is a plain value.
const BranchMemorySchema = z.strictObject({
    owner: z.literal(EXTENSION_NAME, { error: MEMORY_ERROR }),
    formatVersion: z.literal(BRANCH_MEMORY_VERSION, { error: MEMORY_ERROR }),
    branches: z.array(RememberedFocusSchema, { error: MEMORY_ERROR }).max(MAX_REMEMBERED_BRANCHES, { error: MEMORY_ERROR })
}, { error: MEMORY_ERROR }).refine(value => new Set(value.branches.map(entry => entry.branch)).size === value.branches.length, { error: MEMORY_ERROR });

export function parseBranchMemory(text: string): readonly RememberedFocus[] {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new FocusError('invalid-branch-memory', MEMORY_ERROR);
    }
    const result = BranchMemorySchema.safeParse(value);
    if (!result.success) {
        throw new FocusError('invalid-branch-memory', MEMORY_ERROR);
    }
    return result.data.branches;
}

export function serializeBranchMemory(entries: readonly RememberedFocus[]): string {
    return JSON.stringify({ owner: EXTENSION_NAME, formatVersion: BRANCH_MEMORY_VERSION, branches: entries }, null, 4) + '\n';
}

export function findRemembered(entries: readonly RememberedFocus[], branch: string): RememberedFocus | undefined {
    return entries.find(entry => entry.branch === branch);
}

export function sameSelection(left: RememberedSelection, right: RememberedSelection): boolean {
    return left.includeTests === right.includeTests && left.selectedIds.length === right.selectedIds.length && left.selectedIds.every((id, index) => id === right.selectedIds[index]);
}

/** Puts the branch's selection first and forgets the least recently remembered branches beyond the limits. */
export function rememberBranch(entries: readonly RememberedFocus[], branch: string, selection: RememberedSelection, now: number): readonly RememberedFocus[] {
    const entry = readSchema(RememberedFocusSchema, { branch, selectedIds: [...selection.selectedIds], includeTests: selection.includeTests, updated: now }, 'Remembered Git branch focus', 'invalid-branch-memory');
    const next: RememberedFocus[] = [entry, ...entries.filter(existing => existing.branch !== branch)].slice(0, MAX_REMEMBERED_BRANCHES);
    const encoder = new TextEncoder();
    while (encoder.encode(serializeBranchMemory(next)).length > MAX_BRANCH_MEMORY_BYTES) {
        if (next.length === 1) {
            throw new FocusError('branch-memory-limit', 'This selection is too large to remember for a Git branch.');
        }
        next.pop();
    }
    return next;
}
