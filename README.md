# opencode-current-task

Shows a CURRENT TASK panel in the OpenCode TUI sidebar: one sentence with the agent's current objective for the session. The text comes from the harness workstream objective (set with `workstream_update`). The panel only reads the ledger; it never writes it.

## Install

Add it to `plugins` in your OpenCode config:

```jsonc
"plugins": ["acastro2/opencode-current-task#v0.1.0"]
```

## How it reads

- Ledger: `$XDG_STATE_HOME/harness/ledger.db`, else `~/.local/state/harness/ledger.db`.
- Reader: `bun:sqlite` when the TUI runs on Bun, else the `sqlite3` CLI (`-readonly`). Polls every 2 s.
- No ledger on the host: the panel shows "No objective yet."

Debug log: `/tmp/opencode-current-task.log`.
