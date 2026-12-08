import { isValidTaskStatus } from './store.js';
import { TASK_STATUSES, type TaskStatus } from './types.js';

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
  json: boolean;
}

export interface ParsedTaskArgs {
  action: 'add' | 'set';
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
  const parsed: ParsedSaveArgs = {
    summary: '',
    nextSteps: [],
    blockers: [],
    decisions: [],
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
  return parsed;
}

export function parseTaskArgs(args: string[]): ParsedTaskArgs {
  const [subcommand, ...rest] = args;
  if (subcommand !== 'add' && subcommand !== 'set') {
    throw new Error('Expected "relay task add <title>" or "relay task set <id> <status>".');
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
    } else if (arg.startsWith('--')) {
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

  const [id, rawStatus] = positionals;
  if (!id) {
    throw new Error('Missing task ID. Usage: relay task set <id> <status> [--note "..."]');
  }
  const statusCandidate = rawStatus ?? statusFlag;
  if (!statusCandidate) {
    throw new Error(
      `Missing task status. Expected one of: ${TASK_STATUSES.join(', ')}.`,
    );
  }
  if (!isValidTaskStatus(statusCandidate)) {
    throw new Error(
      `Invalid status "${statusCandidate}". Expected one of: ${TASK_STATUSES.join(', ')}.`,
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
