# <img src="./assets/icon-x48.png" alt="" height="48"> AL Workspace Focus

Work on the AL apps you need without loading every app in your workspace. AL Workspace Focus opens a smaller workspace containing your selected apps and their local dependencies, while keeping your original workspace and app files unchanged.

![AL Workspace Focus: right-clicking the Sales app folder and choosing Focus on App reopens the multi-root workspace with Sales, its dependency, its test app and the shared folder; the status bar item unfocuses again](./.github/preview/preview.gif)

---

## Features

- **Focus on one or several apps** from the context menu of an app folder or its `app.json`, with the dependencies listed in your original workspace included automatically.
- **Choose exactly which apps to focus on** from a list that starts with the dependency tree checked: add other apps or leave dependencies out.
- **Keep shared folders and settings** available in the focused workspace.
- **Include matching test apps** with an optional setting.
- **Return to your full workspace** with Unfocus.
- **Keep your focus across reloads and restarts**, with no folder picker or manual workspace setup.
- **Remember per Git branch** whether you last used it with a focus, with an optional setting, and restore that when you check out the branch.

---

## Usage

1. Open a saved workspace that lists your AL app folders, or open an individual app folder.
2. Right-click an app folder or its `app.json` in Explorer, or an `app.json` in the editor, and choose **AL Workspace Focus: Focus on App**. The focus opens with the app and its dependencies listed in your original workspace. Select several app folders in Explorer to focus on all of them.
3. To choose the apps yourself, choose **AL Workspace Focus: Focus on Apps...** below it, or run it from the command palette (`Ctrl+Shift+P` / `Cmd+Shift+P`). It lists every app, with the apps you right-clicked and their dependencies already checked; from the command palette, the apps of the current focus are checked. Checking an app also checks its dependencies, and its matching test app when `alWorkspaceFocus.includeTests` is on. The focus contains exactly the checked apps.

A dependency you leave unchecked is not added to the focus, so AL resolves it from a symbol package instead, for example in `.alpackages`. The warning dialog lists such dependencies before the focus opens.

The folder menu appears on workspace folders that contain an `app.json` directly.

Click the **Focus** status bar item, or run **AL Workspace Focus: Unfocus**, to return to the original workspace. **AL Workspace Focus: Refresh Focus** updates the current selection after app dependencies change; a focus chosen with **Focus on Apps...** keeps exactly its apps.

Focus remains active until you explicitly Unfocus, even after reloading or restarting VS Code.

Focused workspaces are stored in `.focussed` beside your original workspace file, or inside an opened app folder. Its own `.gitignore` keeps the contents out of normal Git staging without changing your repository's ignore rules.

If the new focus has dependency, path or test-match warnings, a dialog lists them before it opens. **Don't Show Again** turns off `alWorkspaceFocus.showFocusWarnings` in your User settings; warnings are then only written to the **AL Workspace Focus** output channel.

> Cached workspaces copy your settings. Gitignore does not make those files private or prevent cloud syncing. Review any dependency or path warnings before continuing.

### Git branches

Turn on `alWorkspaceFocus.rememberFocusForGitBranches` to remember for each Git branch whether you last used it with a focus, and with which one:

- Focus, Refresh and Unfocus are remembered for the branch that is checked out in the repository containing the original workspace file or folder. So is a window you open on that branch, for example the original workspace from the recent list.
- Checking out a branch restores how you last used it, in a focused window as well as in the original workspace. A branch last used with a focus reopens the window with that focus; a branch last used without one reopens the original workspace. A branch you have not used yet keeps the current window and remembers it.
- A checkout made while VS Code was closed is restored when the window opens. Apps that a branch no longer lists are left out. A detached HEAD, for example during a rebase, is ignored.

The original workspace only follows branches once a focus was remembered for it. Reopening the window closes integrated terminals. Worktrees and submodules are supported; repositories that use the reftable format are not. Remembered branches are stored in the same `.focussed` folder as the focused workspaces.

### MCP servers

In a trusted focused workspace, Focus can make compatible servers from the original `.vscode/mcp.json` available to VS Code Copilot. It reads the file beside the original workspace file (or inside the original folder) without copying it. If that directory is still a workspace root, VS Code handles its MCP file directly.

Simple HTTP servers and local desktop `stdio` servers are supported. Stdio commands run from the original directory unless a literal `cwd` is configured. Only trust workspaces whose MCP commands you want to make available. Interactive variables, legacy SSE and editor-only options such as `envFile` or sandbox rules are not imported. Use **Refresh Focus** or reload the window to pick up saved changes; see the **AL Workspace Focus** output channel for skipped definitions. Loading AL symbols is still up to the MCP server.

---

## Extension Settings

Find these under **AL Workspace Focus** in VS Code Settings.

| Setting | Default | Description |
| --- | --- | --- |
| `alWorkspaceFocus.includeTests` | `false` | Include matching test apps for the production apps you select, or check them in **Focus on Apps...**. |
| `alWorkspaceFocus.showStartupNotification` | `true` | Show a message when Focus becomes available. |
| `alWorkspaceFocus.showFocusWarnings` | `true` | Ask before opening a focus that has warnings. **Don't Show Again** in that dialog turns this off. |
| `alWorkspaceFocus.rememberFocusForGitBranches` | `false` | Remember for each Git branch whether it was last used with a focus, and restore that when the branch is checked out. |

---

## Requirements

- VS Code 1.134 or later.
- A trusted workspace with saved workspace and `app.json` changes.
- App folders listed directly in the workspace; repository subfolders are not scanned automatically.

Works with local desktop workspaces, Remote SSH, WSL and Dev Containers. Focus manages workspace folders; it does not build apps or download missing dependencies.

---

## Installing

For a packaged `.vsix` file, run **Extensions: Install from VSIX...** in VS Code and select the file.

## Developer Notes

Use Node 22.22.2+, Node 24.15.0+, or Node 26+, with npm 10 or later.

```powershell
npm ci
npm run ci:check
npm run watch
npm run package
```

Press **F5** to start the watchers and debug the extension in a separate VS Code window.

Normal and packaged builds are fully minified and contain no source maps. Dependency license notices are generated automatically. Watch builds stay readable with source maps for development.

---

## License

Licensed under the [MIT License](./LICENSE).
