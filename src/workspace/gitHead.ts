const BRANCH_REF = /^ref:\s*refs\/heads\/(\S+)$/;
const GIT_DIR_POINTER = 'gitdir:';
const MAX_BRANCH_LENGTH = 1024;
const MAX_PATH_LENGTH = 32768;

function firstLine(text: string): string {
    return (text.startsWith('\uFEFF') ? text.slice(1) : text).split(/\r?\n/, 1)[0] ?? '';
}

/** Returns the branch a `.git/HEAD` file names, or null for a detached or unsupported HEAD. */
export function parseHeadBranch(text: string): string | null {
    const branch = BRANCH_REF.exec(firstLine(text).trim())?.[1];
    // Reftable repositories keep the real HEAD elsewhere and leave this placeholder for older tools.
    if (branch === undefined || branch === '.invalid' || branch.length > MAX_BRANCH_LENGTH || branch.includes('\0')) {
        return null;
    }
    return branch;
}

/** Returns the git directory named by a `.git` file, which worktrees and submodules use instead of a folder. */
export function parseGitDirPointer(text: string): string | null {
    const line = firstLine(text);
    if (!line.startsWith(GIT_DIR_POINTER)) {
        return null;
    }
    const value = line.slice(GIT_DIR_POINTER.length).trim();
    return value.length > 0 && value.length <= MAX_PATH_LENGTH && !value.includes('\0') ? value : null;
}
