# Changelog

All notable changes to this project will be documented in this file.

## [0.3.1] - 2026-12-12

### Features

- implement v0.3.1 issues (#5-#8) (#10)
- compact MCP responses across all relay tools (#4)

### Bug Fixes

- **cli:** omit empty tasks from parseSaveArgs result (#2)
- apply 0.3.x fixes, backfill changelog, and use CHANGELOG.md in release workflow

## [0.3.0] - 2026-12-08

### Features

- **Task Deletion & Done-Task Pruning (`update_task`, `prune_tasks`, `relay task delete` / `prune`)**:
  - Added `delete: true` support to the `update_task` MCP tool and added the `prune_tasks` MCP tool to remove all `done` **Relay Tasks** and return `removedCount`, `removedIds`, `remainingCount`, and freshly rendered `.relay/HANDOFF.md` Markdown.
  - Added `relay task delete <id> [--dir <path>] [--json]` and `relay task prune [--dir <path>] [--json]` CLI subcommands.
- **CLI Parity & Flags**:
  - Added `--tasks '<json>'` and `--replace-tasks` to `relay save` to match `save_handoff` capabilities.
  - Added `--status`, `--title`, `--ref`, and `--note` flags to `relay task set` so metadata can be updated with or without changing task status, plus `--json` output across `get`, `save`, and `task` commands and `--version` / `-v`.
- **Release Automation**:
  - Added a tag-triggered GitHub Actions release workflow (`.github/workflows/release.yml`) that publishes to npm and creates GitHub Releases using notes extracted from `CHANGELOG.md`.

## [0.2.0] - 2026-12-08

### Bug Fixes

- **State Validation, Git Hardening & Atomic Writes**:
  - Added Zod schema validation when loading `.relay/state.json`, switched state and `.relay/HANDOFF.md` writes to atomic file operations, and escaped Markdown table cells in `src/render.ts`.
  - Hardened git commands against option injection (`--` delimiter, `^[0-9a-f]{7,40}$` SHA validation, `-c core.quotepath=false`) and added `diverged` detection via `git merge-base --is-ancestor` after rebases or force-pushes.
  - Hardened GitHub Actions CI and release workflows.
- **Encoding & Repository Metadata**:
  - Restored clean UTF-8 encoding in `README.md` and `package.json` and updated repository/CI URLs to the `portside-tools` organization.

## [0.1.0] - 2026-12-08

### Features

- **Repo-Local State Store (`src/store.ts`)**:
  - Initializes `.relay/` with a self-ignoring `.relay/.gitignore` (`*`) for zero git noise, persists `.relay/state.json` with bounded rolling `history` (capped at 10 sessions), and manages sequential **Relay Tasks** (`R-01`, `R-02`, ...) with `open` | `in_progress` | `done` | `blocked` statuses.
- **Live Git Drift Detector (`src/git.ts`)**:
  - Captures `currentBranch`, `currentHead`, `dirtyFiles` (`git status --porcelain`), `branchChanged`, and `commitsSinceHandoff` (`git log <prev>..HEAD`).
- **Deterministic Handoff Renderer (`src/render.ts`)**:
  - Auto-renders `.relay/HANDOFF.md` on every save or task update with Summary, Next Steps, Blockers, Decisions, and a Tasks table.
- **CLI, Stdio MCP Server & Agent Skill**:
  - Added `relay get`, `relay save`, `relay task add`, `relay task set`, and `relay mcp` CLI commands (`src/cli.ts`, `src/index.ts`), `get_handoff`, `save_handoff`, and `update_task` MCP tools (`src/server.ts`), `skills/relay/SKILL.md`, and the Vitest suite (`test/relay.test.ts`).

[0.3.1]: https://github.com/portside-tools/relay/compare/v0.3.0...v0.3.1
