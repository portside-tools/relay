# Repo-Local State with Self-Ignoring Directory and Auto-Rendered Handoff

- **Status**: accepted

`relay` stores structured session state in `.relay/state.json` and auto-renders a human-readable `.relay/HANDOFF.md` on every save or task update so both agents and developers can read the latest state with zero setup. On initialization, `relay` writes `.relay/.gitignore` containing `*` so `.relay/` produces zero git noise even when the host repository's root `.gitignore` does not mention `.relay/`. Session history is capped at a rolling 10 archived handoffs to keep `.relay/state.json` compact and fast to load.
