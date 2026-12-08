export type TaskStatus = 'open' | 'in_progress' | 'done' | 'blocked';

export const TASK_STATUSES: readonly TaskStatus[] = [
  'open',
  'in_progress',
  'done',
  'blocked',
] as const;

export interface RelayHandoff {
  summary: string;
  nextSteps: string[];
  blockers: string[];
  decisions: string[];
  branch?: string;
  headCommit?: string;
  savedAt: string;
}

export interface RelayTask {
  id: string;
  title: string;
  status: TaskStatus;
  ref?: string;
  note?: string;
  updatedAt: string;
}

export interface RelayHistoryEntry {
  savedAt: string;
  branch?: string;
  headCommit?: string;
  summary: string;
  nextStepsCount: number;
}

export interface RelayState {
  version: 1;
  updatedAt: string;
  current: RelayHandoff | null;
  tasks: RelayTask[];
  history: RelayHistoryEntry[];
}

export interface CommitSummary {
  hash: string;
  subject: string;
}

export interface GitContext {
  isGitRepo: boolean;
  currentBranch?: string;
  currentHead?: string;
  dirtyFiles: string[];
  commitsSinceHandoff: CommitSummary[];
  branchChanged: boolean;
  diverged?: boolean;
}

export interface HandoffResult {
  initialized: boolean;
  statePath: string;
  handoffPath: string;
  state: RelayState | null;
  git: GitContext;
  markdown: string;
}

export interface SaveTaskInput {
  id?: string;
  title: string;
  status?: TaskStatus;
  ref?: string;
  note?: string;
}

export interface SaveHandoffInput {
  summary: string;
  nextSteps?: string[];
  blockers?: string[];
  decisions?: string[];
  tasks?: SaveTaskInput[];
  replaceTasks?: boolean;
}

export interface SaveHandoffResult {
  state: RelayState;
  statePath: string;
  handoffPath: string;
  markdown: string;
}

export interface UpdateTaskInput {
  id?: string;
  title?: string;
  status?: TaskStatus;
  ref?: string;
  note?: string;
}

export interface UpdateTaskResult {
  created: boolean;
  task: RelayTask;
  state: RelayState;
  statePath: string;
  handoffPath: string;
  markdown: string;
}

export interface DeleteTaskResult {
  deleted: boolean;
  deletedTask: RelayTask;
  state: RelayState;
  statePath: string;
  handoffPath: string;
  markdown: string;
}

export interface PruneTasksResult {
  removedCount: number;
  removedIds: string[];
  remainingCount: number;
  state: RelayState | null;
  statePath: string;
  handoffPath: string;
  markdown: string;
}
