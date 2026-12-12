import { isValidTaskStatus } from './store.js';
import { TASK_STATUSES, type SaveTaskInput, type TaskStatus } from './types.js';

export interface ParsedGetArgs {
  rootDir?: string;
  json: boolean;
}

export interface ParsedSaveArgs {
  rootDir?: string;
  summary: string;
  nextSteps: string[];
  blockers: string[];
  decisions: string[];
  tasks?: SaveTaskInput[];
  replaceTasks: boolean;
  json: boolean;
}

export interface ParsedTaskArgs {
  action: 'add' | 'set' | 'delete' | 'prune';
  rootDir?: string;
  id?: string;
  title?: string;
  status?: TaskStatus;
  ref?: string;
  note?: string;
  json: boolean;
}

function takeValue(args: string[], index: number, flag: string): string {
  const val = args[index + 1];
  if (!val || val.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val;
}

function parseTasksJson(raw: string): SaveTaskInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'Invalid JSON for --tasks. Expected an array of { title, status?, id?, ref?, note? }.',
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Invalid --tasks value: expected a JSON array.');
  }
  return parsed.map((item, idx) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`Invalid task at --tasks[${idx}]: expected an object.`);
    }
    const obj = item as Record<string, unknown>;
    if (typeof obj.title !== 'string' || !obj.title.trim()) {
      throw new Error(`Invalid task at --tasks[${idx}]: "title" must be a non-empty string.`);
    }
    if (obj.status !== undefined && (typeof obj.status !== 'string' || !isValidTaskStatus(obj.status))) {
      throw new Error(
        `Invalid status "${String(obj.status)}" at --tasks[${idx}]. Expected one of: ${TASK_STATUSES.join(', ')}.`,
      );
    }
    return {
      ...(typeof obj.id === 'string' ? { id: obj.id } : {}),
      title: obj.title,
      ...(typeof obj.status === 'string' ? { status: obj.status as TaskStatus } : {}),
      ...(typeof obj.ref === 'string' ? { ref: obj.ref } : {}),
      ...(typeof obj.note === 'string' ? { note: obj.note } : {}),
    };
  });
}

export function parseGetArgs(args: string[]): ParsedGetArgs {
  const parsed: ParsedGetArgs = { json: false };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--dir' || arg === '--root') {
      parsed.rootDir = takeValue(args, i, arg);
      i++;
    } else if (arg === '--json') {
      parsed.json = true;
    } else {
      throw new Error(`Unknown flag for get: ${arg}`);
    }
  }

  return parsed;
}

export function parseSaveArgs(args: string[]): ParsedSaveArgs {
  let summary = '';
  const tasks: SaveTaskInput[] = [];
  const parsed: ParsedSaveArgs = {
    summary: '',
    nextSteps: [],
    blockers: [],
    decisions: [],
    replaceTasks: false,
    json: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--dir' || arg === '--root') {
      parsed.rootDir = takeValue(args, i, arg);
      i++;
    } else if (arg === '--summary' || arg === '-s') {
      summary = takeValue(args, i, arg);
      i++;
    } else if (arg === '--next' || arg === '-n') {
      parsed.nextSteps.push(takeValue(args, i, arg));
      i++;
    } else if (arg === '--blocker' || arg === '-b') {
      parsed.blockers.push(takeValue(args, i, arg));
      i++;
    } else if (arg === '--decision' || arg === '-d') {
      parsed.decisions.push(takeValue(args, i, arg));
      i++;
    } else if (arg === '--task' || arg === '-t') {
      tasks.push({ title: takeValue(args, i, arg) });
      i++;
    } else if (arg === '--tasks') {
      const rawTasks = takeValue(args, i, arg);
      tasks.push(...parseTasksJson(rawTasks));
      i++;
    } else if (arg === '--replace-tasks') {
      parsed.replaceTasks = true;
    } else if (arg === '--json') {
      parsed.json = true;
    } else {
      throw new Error(`Unknown flag for save: ${arg}`);
    }
  }

  if (!summary.trim()) {
    throw new Error('Missing required flag --summary "<text>" for save.');
  }

  parsed.summary = summary.trim();
  if (tasks.length > 0) {
    parsed.tasks = tasks;
  }
  return parsed;
}

export function parseTaskArgs(args: string[]): ParsedTaskArgs {
  const [subcommand, ...rest] = args;
  if (
    subcommand !== 'add' &&
    subcommand !== 'set' &&
    subcommand !== 'delete' &&
    subcommand !== 'prune'
  ) {
    throw new Error(
      'Expected "relay task add <title>", "relay task set <id> [status]", "relay task delete <id>", or "relay task prune".',
    );
  }

  const positionals: string[] = [];
  let rootDir: string | undefined;
  let ref: string | undefined;
  let note: string | undefined;
  let titleFlag: string | undefined;
  let statusFlag: TaskStatus | undefined;
  let json = false;

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--dir' || arg === '--root') {
      rootDir = takeValue(rest, i, arg);
      i++;
    } else if (arg === '--ref') {
      ref = takeValue(rest, i, arg);
      i++;
    } else if (arg === '--note') {
      note = takeValue(rest, i, arg);
      i++;
    } else if (arg === '--title') {
      titleFlag = takeValue(rest, i, arg);
      i++;
    } else if (arg === '--status') {
      const raw = takeValue(rest, i, arg);
      if (!isValidTaskStatus(raw)) {
        throw new Error(
          `Invalid status "${raw}". Expected one of: ${TASK_STATUSES.join(', ')}.`,
        );
      }
      statusFlag = raw;
      i++;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag for task ${subcommand}: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  if (subcommand === 'add') {
    const title = titleFlag ?? positionals.join(' ').trim();
    if (!title) {
      throw new Error('Missing task title. Usage: relay task add "<title>" [--ref T-01]');
    }
    return {
      action: 'add',
      rootDir,
      title,
      status: statusFlag ?? 'open',
      ref,
      note,
      json,
    };
  }

  if (subcommand === 'delete') {
    const [id] = positionals;
    if (!id) {
      throw new Error('Missing task ID. Usage: relay task delete <id> [--dir <path>] [--json]');
    }
    return {
      action: 'delete',
      rootDir,
      id,
      json,
    };
  }

  if (subcommand === 'prune') {
    if (positionals.length > 0) {
      throw new Error(`Unexpected extra argument for task prune: ${positionals[0]}`);
    }
    return {
      action: 'prune',
      rootDir,
      json,
    };
  }

  const [id, rawStatus] = positionals;
  if (!id) {
    throw new Error(
      'Missing task ID. Usage: relay task set <id> [<status>] [--status <s>] [--title "..."] [--ref "..."] [--note "..."]',
    );
  }
  const statusCandidate = rawStatus ?? statusFlag;
  if (statusCandidate !== undefined && !isValidTaskStatus(statusCandidate)) {
    throw new Error(
      `Invalid status "${statusCandidate}". Expected one of: ${TASK_STATUSES.join(', ')}.`,
    );
  }
  if (
    statusCandidate === undefined &&
    titleFlag === undefined &&
    ref === undefined &&
    note === undefined
  ) {
    throw new Error(
      `Missing task status or field to update. Expected one of: ${TASK_STATUSES.join(', ')} or --title/--ref/--note.`,
    );
  }

  return {
    action: 'set',
    rootDir,
    id,
    status: statusCandidate,
    title: titleFlag,
    ref,
    note,
    json,
  };
}
