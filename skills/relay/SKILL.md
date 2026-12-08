---
name: relay
description: Maintain lightweight repo-local agent session handoffs (.relay/state.json + .relay/HANDOFF.md), task state, and Git Drift detection across chats.
---

# relay Workflow

Use `relay`'s MCP tools to persist concise, repo-local session handoffs and task state with zero git noise (`.relay/.gitignore` is created automatically).

## 1. Starting or Resuming a Session

- Call `get_handoff` at the start of a new chat or when resuming work in a repository.
- Review the previous **Handoff** (`summary`, `nextSteps`, `blockers`, `decisions`), open **Relay Tasks**, and live **Git Drift** (`commitsSinceHandoff`, `dirtyFiles`, `branchChanged`) before making edits.

## 2. Tracking, Deleting, and Pruning Tasks Mid-Session

- Call `update_task` whenever you add a new work item (omit `id` to auto-assign `R-01`, `R-02`, ...), transition an existing task (`open`, `in_progress`, `done`, `blocked`), or remove a task (`id` + `delete: true`).
- Call `prune_tasks` to remove all completed (`done`) tasks and keep `.relay/HANDOFF.md` crisp.
- `.relay/HANDOFF.md` is re-rendered automatically on every update, delete, or prune.

## 3. Ending a Session or Handing Off

- Before ending a long session or switching chats/tools, call `save_handoff` with:
  - `summary`: what was accomplished and the current state.
  - `nextSteps`: concrete, ordered next actions for the resuming agent.
  - `blockers`: any open issues, failing gates, or decisions needed.
  - `decisions`: key choices made so the next session does not relitigate them.
- Previous handoffs are automatically archived in rolling **Session History** (last 10 entries).
