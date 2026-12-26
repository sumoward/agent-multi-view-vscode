# Agent Multi-View for VS Code

One to four live agent terminals in a single view, with approval triage, per-quadrant Git worktrees and a JSON config that agents can edit while you watch. A VS Code port of the [Agent Multi-View JetBrains plugin](https://github.com/sumoward/agent-multi-view).

## Install

```sh
code --install-extension agent-multi-view-0.1.0.vsix
```

or run **Extensions: Install from VSIX…** from the Command Palette. Requires VS Code 1.90+. Open a folder, then open **Agent Multi-View** in the bottom panel (or run `Agent Multi-View: Open Agent Multi-View`).

The agent CLIs (`copilot`, `claude`, `pi`, `herdr`) are not bundled; install the ones you use so they are on your shell's `PATH`.

## Use

| Action | How |
| --- | --- |
| Start the quadrant's agent | ▶ in its header |
| Switch provider, rename, worktree, diff, clear, restart | Provider button (`Copilot ▾`) |
| Rename a quadrant | Double-click its title |
| Zoom / restore | ⤢, double-click the header, or `Alt+Z` |
| Show 1–4 quadrants | `1 2 3 4` in the toolbar |
| Focus Q1–Q4 | `Alt+1` … `Alt+4` |
| Jump to the next waiting quadrant | `Alt+N` |
| Approve the waiting prompt | **Approve (y)** or `Alt+Y` |
| Send one prompt to every quadrant | **Broadcast** or `Alt+B` |
| Resize | Drag the dividers; **50/50** resets |
| Own window | **Detach** / **Dock** |
| Settings | ⚙ |

The `Alt` shortcuts apply while Agent Multi-View has focus (`Alt+N` and `Alt+Y` also whenever a quadrant is waiting).

## Configuration

`.vscode/agent-multi-view.json` is created the first time you open the view, with its schema beside it. Edits hot-reload without restarting shells. See the schema for every key; custom providers go in `defaults.providers`.

Quadrants running `pi` or `herdr`, or with a `statusFile`, read `.vscode/agent-multi-view-status-q{id}.json`:

```json
{ "state": "waiting_approval", "prompt": "Deploy?", "updatedAt": "2026-01-01T12:00:00Z", "costUsd": 0.12, "tokens": 3400 }
```

`state` is `running`, `waiting_approval`, `done` or `failed`. Files older than 10 minutes, over 8 KB, or outside the project and `~/.cache/pi-agent/` are ignored.

## Security

Auto-start and custom or overridden provider commands from the workspace config run only after Workspace Trust and an explicit **Trust and Run** of the exact commands. Trust is stored outside the repository and lapses when any command, argument or directory changes. See [SECURITY.md](SECURITY.md).

## Differences from the JetBrains plugin

- Quadrants are xterm.js terminals inside a webview, not VS Code terminals, because VS Code does not let an extension read terminal output. Your terminal profile, shell integration, links and find do not apply inside them.
- "Edge" moves VS Code's whole panel (including Terminal and Problems), since one view cannot be anchored on its own.
- "Detach" opens the grid as an editor tab moved into a new window; "floating" and "windowed" behave the same. Shells keep running; only recent screen and scrollback are replayed.
- Menus use VS Code's Quick Pick, input box and notifications. The diff glance is a read-only patch document, not a side-by-side diff window.
- Settings live in their own page (⚙) rather than in VS Code's Settings editor, and write to the project config.
- Config and status files live in `.vscode/` instead of `.idea/`.

## Known limitations

- Moving the panel to a narrow left dock and back can leave fragments of old Bash prompts above the current prompt; this also happens in VS Code's built-in terminal.

## Develop

```sh
npm ci
npm run typecheck
npm run test:unit
xvfb-run -a npm run test:integration   # no xvfb-run needed with a desktop
npm run package                        # universal .vsix (Linux, macOS, Windows; x64 and arm64)
```
