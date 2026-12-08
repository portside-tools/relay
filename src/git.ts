import { execFileSync } from 'node:child_process';
import type { CommitSummary, GitContext, RelayHandoff } from './types.js';

export interface GitSnapshot {
  isGitRepo: boolean;
  branch?: string;
  headCommit?: string;
}

function runGit(rootDir: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

function parsePorcelainFiles(output: string): string[] {
  const files: string[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    if (rawLine.length < 4) continue;
    let filePath = rawLine.slice(3).trim();
    if (!filePath) continue;
    // Handle rename format: "old/path -> new/path"
    const arrowIndex = filePath.indexOf(' -> ');
    if (arrowIndex !== -1) {
      filePath = filePath.slice(arrowIndex + 4).trim();
    }
    // Strip surrounding quotes git adds for paths with spaces
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1);
    }
    files.push(filePath.replace(/\\/g, '/'));
  }
  return files;
}

function parseCommitLog(output: string): CommitSummary[] {
  const commits: CommitSummary[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const tabIndex = line.indexOf('\t');
    if (tabIndex === -1) continue;
    const hash = line.slice(0, tabIndex).trim();
    const subject = line.slice(tabIndex + 1).trim();
    if (hash) {
      commits.push({ hash, subject });
    }
  }
  return commits;
}

/**
 * Captures the current git branch and HEAD commit hash for saving into a Handoff.
 */
export function captureGitSnapshot(rootDir: string): GitSnapshot {
  const inGitRepo = runGit(rootDir, ['rev-parse', '--is-inside-work-tree'])?.trim() === 'true';
  if (!inGitRepo) {
    return { isGitRepo: false };
  }

  const branch = runGit(rootDir, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() || undefined;
  const headCommit = runGit(rootDir, ['rev-parse', 'HEAD'])?.trim() || undefined;
  return { isGitRepo: true, branch, headCommit };
}

const GIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/i;

/**
 * Captures live Git Drift relative to the last saved Handoff.
 */
export function captureGitContext(
  rootDir: string,
  lastHandoff?: Pick<RelayHandoff, 'branch' | 'headCommit'> | null,
): GitContext {
  const snapshot = captureGitSnapshot(rootDir);
  if (!snapshot.isGitRepo) {
    return {
      isGitRepo: false,
      dirtyFiles: [],
      commitsSinceHandoff: [],
      branchChanged: false,
      diverged: false,
    };
  }

  const porcelain = runGit(rootDir, ['-c', 'core.quotepath=false', 'status', '--porcelain']) ?? '';
  const dirtyFiles = parsePorcelainFiles(porcelain);

  let commitsSinceHandoff: CommitSummary[] = [];
  let diverged = false;
  if (
    lastHandoff?.headCommit &&
    GIT_SHA_PATTERN.test(lastHandoff.headCommit) &&
    snapshot.headCommit &&
    lastHandoff.headCommit !== snapshot.headCommit
  ) {
    const isAncestor =
      runGit(rootDir, ['merge-base', '--is-ancestor', lastHandoff.headCommit, 'HEAD']) !== null;
    if (!isAncestor) {
      diverged = true;
    }

    const logOut = runGit(rootDir, [
      'log',
      '--format=%h\t%s',
      '-n',
      '20',
      `${lastHandoff.headCommit}..HEAD`,
      '--',
    ]);
    if (logOut) {
      commitsSinceHandoff = parseCommitLog(logOut);
    }
  }

  const branchChanged = Boolean(
    lastHandoff?.branch && snapshot.branch && lastHandoff.branch !== snapshot.branch,
  );

  return {
    isGitRepo: true,
    currentBranch: snapshot.branch,
    currentHead: snapshot.headCommit,
    dirtyFiles,
    commitsSinceHandoff,
    branchChanged,
    diverged,
  };
}
