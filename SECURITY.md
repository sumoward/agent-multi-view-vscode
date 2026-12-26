# Security

`.vscode/agent-multi-view.json` is untrusted input: it can arrive with any cloned repository.

- Built-in providers with their default command and no arguments are the only commands that run without trust, and only when you press ▶ or broadcast.
- Auto-start panes and custom or overridden providers need Workspace Trust plus a confirmation listing the exact commands. The stored SHA-256 fingerprint covers commands, arguments and working directories.
- Provider arguments are shell-quoted for POSIX shells, PowerShell and cmd.
- Approval patterns that risk catastrophic backtracking are discarded.
- Status files are confined by real path to the project or `~/.cache/pi-agent/`, size-capped and expire after 10 minutes.
- Worktrees are created only as siblings of the project folder, with validated branch names.

Broadcast text and **Approve** keystrokes are typed into live shells exactly as shown.

Report issues privately through GitHub security advisories on this repository.
