# relay

relay maintains lightweight, repo-local session handoffs and task state so AI coding agents can resume cleanly across chats and tool switches without git noise.

## Language

**Relay State**:
The structured JSON document persisted at `.relay/state.json` containing the current **Handoff**, active **Relay Tasks**, and rolling **Session History**.
_Avoid_: Session cache, scratchpad

**Handoff**:
A structured snapshot of the active coding session (`summary`, `nextSteps`, `blockers`, `decisions`, git `branch`, and `headCommit`), automatically rendered to `.relay/HANDOFF.md`.
_Avoid_: Chat dump, transcript

**Relay Task**:
A tracked work item in **Relay State** with a stable ID (e.g., `R-01`), `title`, `status` (`open`, `in_progress`, `done`, `blocked`), optional external `ref`, and `note`.
_Avoid_: Ticket, backlog row

**Session History**:
The bounded rolling archive (last 10 entries) of previous **Handoff** summaries preserved when saving a new session.
_Avoid_: Audit log, full changelog

**Git Drift**:
The live git context computed on read (`currentBranch`, `currentHead`, `dirtyFiles`, and `commitsSinceHandoff` when `HEAD` moved since the last saved **Handoff**).
_Avoid_: Repo diff, sync lag
