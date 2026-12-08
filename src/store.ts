import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { captureGitContext, captureGitSnapshot } from './git.js';
import { renderHandoffMarkdown } from './render.js';
import {
  TASK_STATUSES,
  type HandoffResult,
  type RelayHistoryEntry,
  type RelayState,
  type RelayTask,
  type SaveHandoffInput,
  type SaveHandoffResult,
  type TaskStatus,
  type UpdateTaskInput,
  type UpdateTaskResult,
} from './types.js';

export const RELAY_DIR_NAME = '.relay';
export const STATE_FILE_NAME = 'state.json';
export const HANDOFF_FILE_NAME = 'HANDOFF.md';
export const MAX_HISTORY = 10;

export function getRelayPaths(rootDir: string): {
  relayDir: string;
  statePath: string;
  handoffPath: string;
  gitignorePath: string;
} {
  const relayDir = path.join(rootDir, RELAY_DIR_NAME);
  return {
    relayDir,
    statePath: path.join(relayDir, STATE_FILE_NAME),
    handoffPath: path.join(relayDir, HANDOFF_FILE_NAME),
    gitignorePath: path.join(relayDir, '.gitignore'),
  };
}

/**
 * Ensures `.relay/` exists and contains `.relay/.gitignore` (`*\n`) so repo-local
 * state creates zero git noise even if the root `.gitignore` does not list `.relay/`.
 */
export function ensureRelayDir(rootDir: string): void {
  const { relayDir, gitignorePath } = getRelayPaths(rootDir);
  mkdirSync(relayDir, { recursive: true });
  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, '*\n', 'utf8');
  }
}

export function isValidTaskStatus(status: string): status is TaskStatus {
  return (TASK_STATUSES as readonly string[]).includes(status);
}

/**
 * Generates the next sequential Relay Task ID (`R-01`, `R-02`, ...).
 */
export function nextTaskId(tasks: readonly RelayTask[]): string {
  let max = 0;
  for (const task of tasks) {
    const match = /^R-(\d+)$/i.exec(task.id.trim());
    if (match) {
      const num = Number.parseInt(match[1]!, 10);
      if (num > max) max = num;
    }
  }
  return `R-${String(max + 1).padStart(2, '0')}`;
}

export function readRelayState(rootDir: string): RelayState | null {
  const { statePath } = getRelayPaths(rootDir);
  if (!existsSync(statePath)) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse ${statePath}: ${reason}`);
  }

  if (!parsed || typeof parsed !== 'object' || (parsed as { version?: unknown }).version !== 1) {
    throw new Error(`Unsupported or invalid Relay State schema in ${statePath}`);
  }

  const candidate = parsed as Partial<RelayState>;
  return {
    version: 1,
    updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : new Date().toISOString(),
    current: candidate.current ?? null,
    tasks: Array.isArray(candidate.tasks) ? candidate.tasks : [],
    history: Array.isArray(candidate.history) ? candidate.history.slice(0, MAX_HISTORY) : [],
  };
}

function persistRelayState(
  rootDir: string,
  state: RelayState,
): { statePath: string; handoffPath: string; markdown: string } {
  ensureRelayDir(rootDir);
  const { statePath, handoffPath } = getRelayPaths(rootDir);
  const markdown = renderHandoffMarkdown(state);
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  writeFileSync(handoffPath, `${markdown}\n`, 'utf8');
  return { statePath, handoffPath, markdown };
}

function cleanList(items?: string[]): string[] {
  if (!items) return [];
  return items.map((s) => s.trim()).filter(Boolean);
}

/**
 * Loads `.relay/state.json` (if present) and attaches live Git Drift since the last Handoff.
 */
export function getHandoff(rootDir: string): HandoffResult {
  const { statePath, handoffPath } = getRelayPaths(rootDir);
  const state = readRelayState(rootDir);
  const git = captureGitContext(rootDir, state?.current);
  const markdown = renderHandoffMarkdown(state, git);

  return {
    initialized: state !== null,
    statePath,
    handoffPath,
    state,
    git,
    markdown,
  };
}

/**
 * Archives the previous Handoff into rolling Session History (capped at 10),
 * saves the new Handoff with live git branch/HEAD, and re-renders `.relay/HANDOFF.md`.
 */
export function saveHandoff(rootDir: string, input: SaveHandoffInput): SaveHandoffResult {
  const summary = input.summary.trim();
  if (!summary) {
    throw new Error('Handoff summary must be a non-empty string.');
  }

  const now = new Date().toISOString();
  const existing = readRelayState(rootDir);
  const snapshot = captureGitSnapshot(rootDir);

  const history: RelayHistoryEntry[] = existing ? [...existing.history] : [];
  if (existing?.current) {
    history.unshift({
      savedAt: existing.current.savedAt,
      branch: existing.current.branch,
      headCommit: existing.current.headCommit,
      summary: existing.current.summary,
      nextStepsCount: existing.current.nextSteps.length,
    });
  }
  const boundedHistory = history.slice(0, MAX_HISTORY);

  let tasks: RelayTask[] = existing ? existing.tasks.map((t) => ({ ...t })) : [];
  if (input.tasks) {
    if (input.replaceTasks) {
      tasks = [];
    }
    for (const item of input.tasks) {
      const title = item.title.trim();
      if (!title) continue;
      const status = item.status ?? 'open';
      if (!isValidTaskStatus(status)) {
        throw new Error(`Invalid task status: ${String(status)}`);
      }
      const existingIndex = item.id
        ? tasks.findIndex((t) => t.id.toLowerCase() === item.id!.trim().toLowerCase())
        : -1;
      if (existingIndex !== -1) {
        const prev = tasks[existingIndex]!;
        tasks[existingIndex] = {
          ...prev,
          title,
          status: item.status ?? prev.status,
          ref: item.ref !== undefined ? item.ref : prev.ref,
          note: item.note !== undefined ? item.note : prev.note,
          updatedAt: now,
        };
      } else {
        tasks.push({
          id: item.id?.trim() || nextTaskId(tasks),
          title,
          status,
          ...(item.ref ? { ref: item.ref.trim() } : {}),
          ...(item.note ? { note: item.note.trim() } : {}),
          updatedAt: now,
        });
      }
    }
  }

  const nextState: RelayState = {
    version: 1,
    updatedAt: now,
    current: {
      summary,
      nextSteps: cleanList(input.nextSteps),
      blockers: cleanList(input.blockers),
      decisions: cleanList(input.decisions),
      ...(snapshot.branch ? { branch: snapshot.branch } : {}),
      ...(snapshot.headCommit ? { headCommit: snapshot.headCommit } : {}),
      savedAt: now,
    },
    tasks,
    history: boundedHistory,
  };

  const { statePath, handoffPath, markdown } = persistRelayState(rootDir, nextState);
  return { state: nextState, statePath, handoffPath, markdown };
}

/**
 * Atomically adds a new Relay Task (auto-generating `R-01`, `R-02`, ... if `id` is omitted)
 * or updates an existing task's `status`, `title`, `ref`, or `note`, then re-renders `.relay/HANDOFF.md`.
 */
export function updateTask(rootDir: string, input: UpdateTaskInput): UpdateTaskResult {
  if (input.status !== undefined && !isValidTaskStatus(input.status)) {
    throw new Error(
      `Invalid task status "${String(input.status)}". Expected one of: ${TASK_STATUSES.join(', ')}.`,
    );
  }

  const now = new Date().toISOString();
  const state: RelayState = readRelayState(rootDir) ?? {
    version: 1,
    updatedAt: now,
    current: null,
    tasks: [],
    history: [],
  };

  const normalizedId = input.id?.trim();
  const existingIndex = normalizedId
    ? state.tasks.findIndex((t) => t.id.toLowerCase() === normalizedId.toLowerCase())
    : -1;

  let task: RelayTask;
  let created: boolean;

  if (existingIndex !== -1) {
    const prev = state.tasks[existingIndex]!;
    task = {
      ...prev,
      title: input.title !== undefined && input.title.trim() ? input.title.trim() : prev.title,
      status: input.status ?? prev.status,
      ...(input.ref !== undefined
        ? input.ref.trim()
          ? { ref: input.ref.trim() }
          : { ref: undefined }
        : prev.ref !== undefined
          ? { ref: prev.ref }
          : {}),
      ...(input.note !== undefined
        ? input.note.trim()
          ? { note: input.note.trim() }
          : { note: undefined }
        : prev.note !== undefined
          ? { note: prev.note }
          : {}),
      updatedAt: now,
    };
    if (task.ref === undefined) delete task.ref;
    if (task.note === undefined) delete task.note;
    state.tasks[existingIndex] = task;
    created = false;
  } else {
    const title = input.title?.trim();
    if (!title) {
      if (normalizedId) {
        throw new Error(`Task "${normalizedId}" not found. Provide a title to create it.`);
      }
      throw new Error('Task title is required when adding a new task.');
    }
    task = {
      id: normalizedId || nextTaskId(state.tasks),
      title,
      status: input.status ?? 'open',
      ...(input.ref?.trim() ? { ref: input.ref.trim() } : {}),
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      updatedAt: now,
    };
    state.tasks.push(task);
    created = true;
  }

  state.updatedAt = now;
  const { statePath, handoffPath, markdown } = persistRelayState(rootDir, state);
  return { created, task, state, statePath, handoffPath, markdown };
}

export { captureGitContext, captureGitSnapshot } from './git.js';
export { renderHandoffMarkdown } from './render.js';
export * from './types.js';
