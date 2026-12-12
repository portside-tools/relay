import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { captureGitContext, captureGitSnapshot } from './git.js';
import { renderHandoffMarkdown } from './render.js';
import {
  TASK_STATUSES,
  type DeleteTaskResult,
  type HandoffResult,
  type PruneTasksResult,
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
export const LOCK_FILE_NAME = '.lock';
export const MAX_HISTORY = 10;

const LOCK_TIMEOUT_MS = 5_000;
const STALE_LOCK_MS = 10_000;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

/**
 * Acquires a short-lived exclusive `.relay/.lock` file around state mutations
 * so parallel subagents do not overwrite each other's `.relay/state.json` updates.
 */
export function withRelayLock<T>(rootDir: string, fn: () => T): T {
  ensureRelayDir(rootDir);
  const { relayDir } = getRelayPaths(rootDir);
  const lockPath = path.join(relayDir, LOCK_FILE_NAME);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;

  while (true) {
    try {
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
        { flag: 'wx', encoding: 'utf8' },
      );
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        throw err;
      }

      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > STALE_LOCK_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock file may have been removed between EEXIST and statSync/unlinkSync
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for Relay lock: ${lockPath}`);
      }
      sleepSyncMs(25);
    }
  }

  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // Best-effort lock cleanup
    }
  }
}

const TaskStatusSchema = z.enum(['open', 'in_progress', 'done', 'blocked']);

const RelayHandoffSchema = z.object({
  summary: z.string(),
  nextSteps: z.array(z.string()),
  blockers: z.array(z.string()),
  decisions: z.array(z.string()),
  branch: z.string().optional(),
  headCommit: z.string().optional(),
  savedAt: z.string(),
});

const RelayTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: TaskStatusSchema,
  ref: z.string().optional(),
  note: z.string().optional(),
  updatedAt: z.string(),
});

const RelayHistoryEntrySchema = z.object({
  savedAt: z.string(),
  branch: z.string().optional(),
  headCommit: z.string().optional(),
  summary: z.string(),
  nextStepsCount: z.number().int().nonnegative(),
});

const RelayStateSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  current: RelayHandoffSchema.nullable(),
  tasks: z.array(RelayTaskSchema),
  history: z.array(RelayHistoryEntrySchema),
});

function writeFileAtomic(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.relay.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, targetPath);
  } catch (err) {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Best-effort cleanup
      }
    }
    throw err;
  }
}

export function getRelayPaths(rootDir: string): {
  relayDir: string;
  statePath: string;
  handoffPath: string;
  gitignorePath: string;
} {
  const relayDir = path.join(path.resolve(rootDir), RELAY_DIR_NAME);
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

  const validated = RelayStateSchema.safeParse(parsed);
  if (!validated.success) {
    const details = validated.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Unsupported or invalid Relay State schema in ${statePath}: ${details}`);
  }

  return {
    ...validated.data,
    history: validated.data.history.slice(0, MAX_HISTORY),
  };
}

function persistRelayState(
  rootDir: string,
  state: RelayState,
): { statePath: string; handoffPath: string; markdown: string } {
  ensureRelayDir(rootDir);
  const { statePath, handoffPath } = getRelayPaths(rootDir);
  const markdown = renderHandoffMarkdown(state);
  writeFileAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`);
  writeFileAtomic(handoffPath, `${markdown}\n`);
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

  return withRelayLock(rootDir, () => {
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

    let tasks: RelayTask[] = input.replaceTasks
      ? []
      : existing
        ? existing.tasks.map((t) => ({ ...t }))
        : [];
    if (input.tasks) {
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
          const updatedTask: RelayTask = {
            ...prev,
            title,
            status: item.status ?? prev.status,
            ...(item.ref !== undefined
              ? item.ref.trim()
                ? { ref: item.ref.trim() }
                : { ref: undefined }
              : prev.ref !== undefined
                ? { ref: prev.ref }
                : {}),
            ...(item.note !== undefined
              ? item.note.trim()
                ? { note: item.note.trim() }
                : { note: undefined }
              : prev.note !== undefined
                ? { note: prev.note }
                : {}),
            updatedAt: now,
          };
          if (updatedTask.ref === undefined) delete updatedTask.ref;
          if (updatedTask.note === undefined) delete updatedTask.note;
          tasks[existingIndex] = updatedTask;
        } else {
          tasks.push({
            id: item.id?.trim() || nextTaskId(tasks),
            title,
            status,
            ...(item.ref?.trim() ? { ref: item.ref.trim() } : {}),
            ...(item.note?.trim() ? { note: item.note.trim() } : {}),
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
  });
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

  return withRelayLock(rootDir, () => {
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
  });
}

/**
 * Atomically deletes a Relay Task by ID (case-insensitive) and re-renders `.relay/HANDOFF.md`.
 */
export function deleteTask(rootDir: string, id: string): DeleteTaskResult {
  const normalizedId = id.trim();
  if (!normalizedId) {
    throw new Error('Task ID is required when deleting a task.');
  }

  if (!existsSync(getRelayPaths(rootDir).statePath)) {
    throw new Error(`Task "${normalizedId}" not found (no Relay State exists yet).`);
  }

  return withRelayLock(rootDir, () => {
    const state = readRelayState(rootDir);
    if (!state) {
      throw new Error(`Task "${normalizedId}" not found (no Relay State exists yet).`);
    }

    const existingIndex = state.tasks.findIndex(
      (t) => t.id.toLowerCase() === normalizedId.toLowerCase(),
    );
    if (existingIndex === -1) {
      throw new Error(`Task "${normalizedId}" not found.`);
    }

    const [deletedTask] = state.tasks.splice(existingIndex, 1);
    state.updatedAt = new Date().toISOString();
    const { statePath, handoffPath, markdown } = persistRelayState(rootDir, state);

    return {
      deleted: true,
      deletedTask: deletedTask!,
      state,
      statePath,
      handoffPath,
      markdown,
    };
  });
}

/**
 * Atomically removes all tasks with `status === 'done'` and re-renders `.relay/HANDOFF.md`.
 */
export function pruneDoneTasks(rootDir: string): PruneTasksResult {
  const { statePath, handoffPath } = getRelayPaths(rootDir);
  if (!existsSync(statePath)) {
    return {
      removedCount: 0,
      removedIds: [],
      remainingCount: 0,
      state: null,
      statePath,
      handoffPath,
      markdown: renderHandoffMarkdown(null),
    };
  }

  return withRelayLock(rootDir, () => {
    const state = readRelayState(rootDir);
    if (!state) {
      return {
        removedCount: 0,
        removedIds: [],
        remainingCount: 0,
        state: null,
        statePath,
        handoffPath,
        markdown: renderHandoffMarkdown(null),
      };
    }

    const removedIds: string[] = [];
    const remaining: RelayTask[] = [];
    for (const task of state.tasks) {
      if (task.status === 'done') {
        removedIds.push(task.id);
      } else {
        remaining.push(task);
      }
    }

    state.tasks = remaining;
    state.updatedAt = new Date().toISOString();
    const persisted = persistRelayState(rootDir, state);

    return {
      removedCount: removedIds.length,
      removedIds,
      remainingCount: remaining.length,
      state,
      statePath: persisted.statePath,
      handoffPath: persisted.handoffPath,
      markdown: persisted.markdown,
    };
  });
}

export { captureGitContext, captureGitSnapshot } from './git.js';
export { renderHandoffMarkdown } from './render.js';
export * from './types.js';
