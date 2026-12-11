export const EXTENSION_NAME = 'al-workspace-focus';
export const CONFIGURATION_SECTION = 'alWorkspaceFocus';
export const INCLUDE_TESTS_SETTING = 'includeTests';
export const INCLUDE_TESTS_CONFIGURATION = `${CONFIGURATION_SECTION}.${INCLUDE_TESTS_SETTING}`;
export const SHOW_STARTUP_NOTIFICATION_SETTING = 'showStartupNotification';
export const SHOW_FOCUS_WARNINGS_SETTING = 'showFocusWarnings';
export const REMEMBER_BRANCH_FOCUS_SETTING = 'rememberFocusForGitBranches';
export const REMEMBER_BRANCH_FOCUS_CONFIGURATION = `${CONFIGURATION_SECTION}.${REMEMBER_BRANCH_FOCUS_SETTING}`;
export const FOCUS_READY_CONTEXT = `${CONFIGURATION_SECTION}.ready`;
export const FOCUS_APP_FOLDERS_CONTEXT = `${CONFIGURATION_SECTION}.appFolders`;
export const FOCUS_MCP_CONTEXT = `${CONFIGURATION_SECTION}.mcpAvailable`;
export const FOCUS_MCP_PROVIDER = `${CONFIGURATION_SECTION}.inheritedMcp`;
export const CACHE_FORMAT_VERSION = 2;
export const BROWSER_CACHE_DIRECTORY = '.focussed';
export const BRANCH_MEMORY_FILE = 'branches.json';
export const BRANCH_MEMORY_VERSION = 2;
export const TRANSFORM_VERSION = 1;
export const PATH_POLICY = 'context-aware-v1';

export interface FocusOptions {
    readonly includeTests: boolean;
    readonly exactSelection: boolean;
}
