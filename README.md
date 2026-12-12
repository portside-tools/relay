<p align="center">
  <img src="assets/relay-pixel.svg" alt="relay" width="112" height="112" />
</p>

# relay — Repo-Local Agent Session Handoff & Task State

[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat&logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK](https://img.shields.io/badge/MCP-SDK_1.32-111111?style=flat&logo=modelcontextprotocol&logoColor=white)](https://modelcontextprotocol.io/)
[![Zod](https://img.shields.io/badge/Zod-4.6-3E67B1?style=flat&logo=zod&logoColor=white)](https://zod.dev/)
[![Vitest](https://img.shields.io/badge/Vitest-5.1-6E9F18?style=flat&logo=vitest&logoColor=white)](https://vitest.dev/)
[![GitHub Actions](https://img.shields.io/badge/CI-GitHub_Actions-2088FF?style=flat&logo=githubactions&logoColor=white)](https://github.com/portside-tools/relay/actions)
[![Agent-Agnostic](https://img.shields.io/badge/Agents-Antigravity_%7C_Claude_%7C_Cursor-6C47FF?style=flat)](https://modelcontextprotocol.io/)

An agent-agnostic **CLI, MCP server, and Skill bundle** that persists lightweight, repo-local session handoffs (`.relay/state.json`), auto-renders a human-readable `.relay/HANDOFF.md`, tracks **Relay Tasks**, and detects live **Git Drift** since the last session—with zero git noise.

---

## Why It Exists

When switching between AI coding chats, models, or IDEs on the same repository:
- Long chat transcripts hit context limits, forcing you to manually re-explain where you left off.
- Ad-hoc handoff files pollute `git status` or drift out of sync with recent commits and branch switches.
- Task trackers live outside the repo, disconnected from the actual code and working tree.

`relay` stores crisp, structured session state right inside `.relay/` (self-ignored via `.relay/.gitignore`), automatically renders `.relay/HANDOFF.md` for humans, and computes live **Git Drift** (`commitsSinceHandoff`, `dirtyFiles`, `branchChanged`) whenever the next agent calls `get_handoff`.

---

## Core Design

- **Zero Git Noise by Default**: Initializing `.relay/` automatically writes `.relay/.gitignore` containing `*`, so `.relay/` never shows up in `git status` even if the host repo's root `.gitignore` doesn't mention it.
- **Dual Representation (`state.json` + `HANDOFF.md`)**: Zod-validated, atomically written `.relay/state.json` for deterministic updates and rolling history, paired with an auto-rendered `.relay/HANDOFF.md` on every save or task update.
- **Live Git Drift Detection**: `get_handoff` inspects live git state (`currentBranch`, `currentHead`, `dirtyFiles`, `branchChanged`, `diverged` after rebases/force-pushes, and `commitsSinceHandoff` when `HEAD` moved since the last saved **Handoff**).
- **Bounded Rolling History**: Every `save_handoff` archives the previous **Handoff** into `history` (capped at the last 10 sessions) so state stays tiny and fast to load.
- **Atomic Task Tracking**: `update_task` adds tasks with auto-generated sequential IDs (`R-01`, `R-02`, ...) or updates `status` (`open` | `in_progress` | `done` | `blocked`), `title`, `ref`, and `note`.

---

## MCP Tools (Agent-First Loop)

| Tool | When to Call | What It Returns |
|---|---|---|
| `get_handoff` | **Start of session / resuming work** | Current **Relay State** (or clean uninitialized payload), live **Git Drift** (`currentBranch`, `currentHead`, `dirtyFiles`, `commitsSinceHandoff`, `branchChanged`), and rendered `markdown` |
| `update_task` | **Mid-session** (add, update, or delete a task with `delete: true`) | Created/updated/deleted **Relay Task** (`R-01`, `R-02`, ...), updated state, and freshly rendered `.relay/HANDOFF.md` |
| `prune_tasks` | **Cleanup** (remove all `done` tasks) | `removedCount`, `removedIds`, `remainingCount`, and freshly rendered `.relay/HANDOFF.md` |
| `save_handoff` | **End of session / before switching chats** | Archived rolling **Session History** (max 10), saved **Handoff** with live git branch/commit, and rendered `.relay/HANDOFF.md` |

---

## CLI Usage

```bash
# Read .relay/state.json + live Git Drift
relay get [--dir <path>] [--json]

# Save a new Handoff (archives prior session, renders .relay/HANDOFF.md)
relay save --summary "Implemented token refresh" \
  --next "Wire client retry hook" \
  --next "Run proof collect" \
  --blocker "Waiting on staging OAuth URL" \
  --decision "Store refresh tokens in httpOnly cookies" \
  [--replace-tasks] [--dir <path>] [--json]

# Add, update, delete, or prune Relay Tasks
relay task add "Add RLS isolation test" --ref T-01 [--note "..."] [--dir <path>]
relay task set R-01 in_progress --note "Working on tenant policies" [--dir <path>]
relay task set R-01 --note "Updated note without changing status" [--status done] [--title "..."] [--ref T-02]
relay task delete R-01 [--dir <path>] [--json]
relay task prune [--dir <path>] [--json]

# Start the MCP server over stdio
relay mcp
```

Example `.relay/HANDOFF.md`:

```markdown
# Relay Handoff

**Updated:** 2026-12-08T04:30:00.000Z · **Branch:** `feat/auth` · **Commit:** `a1b2c3d`

## Summary
Implemented token refresh and verified unit tests.

## Next Steps
- [ ] Wire client retry hook
- [ ] Run proof collect

## Blockers
- Waiting on staging OAuth URL

## Decisions
- Store refresh tokens in httpOnly cookies

## Tasks
| ID | Status | Title | Ref | Note |
| --- | --- | --- | --- | --- |
| R-01 | `in_progress` | Add RLS isolation test | T-01 | Working on tenant policies |
```

---

## Setup

### 1. Run via `npx` or Build Locally

```bash
npx @saksia/relay get
```

Or from source:

```bash
npm install
npm run build
npm link
relay get
```

### 2. Register MCP Server

Add `"relay"` to your MCP client config (e.g., `~/.gemini/config/mcp_config.json`, Claude Code, or Cursor):

```json
{
  "mcpServers": {
    "relay": {
      "command": "node",
      "args": ["/absolute/path/to/relay/dist/index.js"]
    }
  }
}
```

### 3. Make Session Handoffs Automatic

Add this snippet to your project's `AGENTS.md` / `CLAUDE.md` or global `GEMINI.md`:

```markdown
## relay

1. When resuming work in a repo with `.relay/state.json`, call relay's `get_handoff` MCP tool first.
2. Call `update_task` when adding or completing tracked tasks.
3. Before ending a session or handing off, call `save_handoff` with a concise summary, next steps, blockers, and decisions.
```

---

## Git Worktrees & Isolated Clones

Because `.relay/` is gitignored by default (`.relay/.gitignore`), `git worktree` checkouts and isolated clones do not automatically share `.relay/state.json` or `.relay/HANDOFF.md`:

- **Shared handoff across worktrees / subagents:** Pass the main worktree's path as `rootDir` (or `--dir <main-worktree>`) when calling `get_handoff`, `save_handoff`, `update_task`, or `prune_tasks`. State mutations are serialized via `.relay/.lock` so parallel subagents do not overwrite each other's updates.
- **Standalone isolated clone / worktree:** If you want a worktree or clone to start with existing handoff context without sharing mutations back to the main checkout, copy `.relay/state.json` into the new directory before running `relay get`.

## Architecture

1. **Types & Schema** (`src/types.ts`): Defines `RelayState` (v1), `RelayHandoff`, `RelayTask`, `RelayHistoryEntry`, and `GitContext`.
2. **Git Drift Detector** (`src/git.ts`): Captures current branch, `HEAD`, dirty files (`git status --porcelain`), branch changes, and `commitsSinceHandoff` (`git log <prev>..HEAD`).
3. **Markdown Renderer** (`src/render.ts`): Deterministically renders **Relay State** and optional live **Git Drift** into `.relay/HANDOFF.md`.
4. **State Store** (`src/store.ts`): Manages `.relay/` initialization (including `.relay/.gitignore`), rolling 10-session history, task ID generation (`R-01`, `R-02`, ...), and atomic writes.
5. **CLI & MCP Server** (`src/cli.ts`, `src/server.ts`, `src/index.ts`, `skills/relay/SKILL.md`): Exposes `get_handoff`, `save_handoff`, and `update_task` over stdio MCP and `relay get` / `relay save` / `relay task` on the CLI.
