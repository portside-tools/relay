import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { parseGetArgs, parseSaveArgs, parseTaskArgs } from '../src/cli.js';
import {
  LOCK_FILE_NAME,
  MAX_HISTORY,
  deleteTask,
  getHandoff,
  getRelayPaths,
  pruneDoneTasks,
  saveHandoff,
  updateTask,
  withRelayLock,
} from '../src/store.js';
import { assertRootExists, createRelayServer } from '../src/server.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'relay-test-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initGitRepo(): string {
  const dir = makeTempDir('relay-git-');
  runGit(dir, ['init', '-b', 'main']);
  runGit(dir, ['config', 'user.email', 'test@saksia.dev']);
  runGit(dir, ['config', 'user.name', 'Relay Test']);
  writeFileSync(path.join(dir, 'README.md'), '# Sample Repo\n', 'utf8');
  runGit(dir, ['add', 'README.md']);
  runGit(dir, ['commit', '-m', 'chore: initial commit']);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('@saksia/relay store & handoff lifecycle', () => {
  it('returns an uninitialized payload when .relay/ does not exist yet', () => {
    const dir = makeTempDir();
    const res = getHandoff(dir);

    expect(res.initialized).toBe(false);
    expect(res.state).toBeNull();
    expect(res.git.isGitRepo).toBe(false);
    expect(res.markdown).toContain('No handoff saved yet');
    expect(existsSync(getRelayPaths(dir).relayDir)).toBe(false);
  });

  it('saves handoff, writes .relay/.gitignore with zero git noise, and renders .relay/HANDOFF.md', () => {
    const repo = initGitRepo();
    const saved = saveHandoff(repo, {
      summary: 'Implemented auth token refresh and verified unit tests.',
      nextSteps: ['Wire refresh hook into API client', 'Run full proof packet'],
      blockers: ['Waiting on staging OAuth callback URL'],
      decisions: ['Use rotating refresh tokens stored in httpOnly cookies'],
      tasks: [
        { title: 'Add refresh endpoint', status: 'done', ref: 'T-10' },
        { title: 'Integrate client retry', status: 'in_progress', note: 'Handles 401 once' },
      ],
    });

    const paths = getRelayPaths(repo);
    expect(existsSync(paths.statePath)).toBe(true);
    expect(existsSync(paths.handoffPath)).toBe(true);
    expect(existsSync(paths.gitignorePath)).toBe(true);
    expect(readFileSync(paths.gitignorePath, 'utf8')).toBe('*\n');

    // Verify `.relay/` produces zero git noise even without root `.gitignore`
    const porcelain = runGit(repo, ['status', '--porcelain']);
    expect(porcelain).toBe('');

    // Verify rendered HANDOFF.md
    const rendered = readFileSync(paths.handoffPath, 'utf8');
    expect(rendered).toContain('# Relay Handoff');
    expect(rendered).toContain('Implemented auth token refresh and verified unit tests.');
    expect(rendered).toContain('- [ ] Wire refresh hook into API client');
    expect(rendered).toContain('Waiting on staging OAuth callback URL');
    expect(rendered).toContain('Use rotating refresh tokens stored in httpOnly cookies');
    expect(rendered).toContain('| R-01 | `done` | Add refresh endpoint | T-10 |');
    expect(rendered).toContain('| R-02 | `in_progress` | Integrate client retry |  | Handles 401 once |');

    // Verify round-trip read
    const loaded = getHandoff(repo);
    expect(loaded.initialized).toBe(true);
    expect(loaded.state?.current?.summary).toBe(saved.state.current?.summary);
    expect(loaded.state?.current?.branch).toBe('main');
    expect(loaded.state?.current?.headCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(loaded.git.dirtyFiles).toEqual([]);
    expect(loaded.git.commitsSinceHandoff).toEqual([]);
    expect(loaded.git.branchChanged).toBe(false);
  });

  it('caps rolling session history at 10 archived handoffs (newest first)', () => {
    const dir = makeTempDir();

    for (let i = 1; i <= 13; i++) {
      saveHandoff(dir, {
        summary: `Session #${i}`,
        nextSteps: i % 2 === 0 ? ['Step A', 'Step B'] : ['Step A'],
      });
    }

    const loaded = getHandoff(dir);
    expect(loaded.state?.current?.summary).toBe('Session #13');
    expect(loaded.state?.history).toHaveLength(MAX_HISTORY);
    expect(loaded.state?.history[0]?.summary).toBe('Session #12');
    expect(loaded.state?.history[0]?.nextStepsCount).toBe(2);
    expect(loaded.state?.history[9]?.summary).toBe('Session #3');
  });

  it('atomically adds and updates tasks with auto-generated IDs and re-renders HANDOFF.md', () => {
    const dir = makeTempDir();

    const first = updateTask(dir, {
      title: 'Scaffold schema migrations',
      ref: 'ISSUE-42',
    });
    expect(first.created).toBe(true);
    expect(first.task.id).toBe('R-01');
    expect(first.task.status).toBe('open');

    const second = updateTask(dir, {
      title: 'Add RLS isolation test',
      status: 'in_progress',
    });
    expect(second.created).toBe(true);
    expect(second.task.id).toBe('R-02');

    // Update R-01 (case-insensitive ID match)
    const updated = updateTask(dir, {
      id: 'r-01',
      status: 'blocked',
      note: 'Needs tenant_id index decision',
    });
    expect(updated.created).toBe(false);
    expect(updated.task.id).toBe('R-01');
    expect(updated.task.status).toBe('blocked');
    expect(updated.task.ref).toBe('ISSUE-42');
    expect(updated.task.note).toBe('Needs tenant_id index decision');

    const handoffMd = readFileSync(getRelayPaths(dir).handoffPath, 'utf8');
    expect(handoffMd).toContain('| R-01 | `blocked` | Scaffold schema migrations | ISSUE-42 | Needs tenant_id index decision |');
    expect(handoffMd).toContain('| R-02 | `in_progress` | Add RLS isolation test |');

    // Error cases
    expect(() => updateTask(dir, { id: 'R-99', status: 'done' })).toThrow(/not found/i);
    expect(() => updateTask(dir, { title: '' })).toThrow(/title is required/i);
  });

  it('supports merging vs replacing tasks on saveHandoff', () => {
    const dir = makeTempDir();
    updateTask(dir, { title: 'Keep me', status: 'open' });
    updateTask(dir, { title: 'Update me', status: 'open' });

    const merged = saveHandoff(dir, {
      summary: 'Merged tasks',
      tasks: [
        { id: 'R-02', title: 'Updated title', status: 'done' },
        { title: 'Brand new task' },
      ],
    });
    expect(merged.state.tasks.map((t) => `${t.id}:${t.status}`)).toEqual([
      'R-01:open',
      'R-02:done',
      'R-03:open',
    ]);

    const replaced = saveHandoff(dir, {
      summary: 'Replaced tasks',
      replaceTasks: true,
      tasks: [{ title: 'Fresh start', status: 'in_progress' }],
    });
    expect(replaced.state.tasks).toHaveLength(1);
    expect(replaced.state.tasks[0]?.id).toBe('R-01');
    expect(replaced.state.tasks[0]?.title).toBe('Fresh start');
  });

  it('detects live git drift (commits, dirty files, and branch switch) since last handoff', () => {
    const repo = initGitRepo();

    saveHandoff(repo, {
      summary: 'Baseline before feature work',
      nextSteps: ['Create feature branch and add parser'],
    });

    // Switch branch, make two commits, and leave a dirty file
    runGit(repo, ['checkout', '-b', 'feat/parser']);
    writeFileSync(path.join(repo, 'parser.ts'), 'export const parse = () => true;\n', 'utf8');
    runGit(repo, ['add', 'parser.ts']);
    runGit(repo, ['commit', '-m', 'feat: add parser module']);

    writeFileSync(path.join(repo, 'parser.ts'), 'export const parse = (v: string) => v.trim();\n', 'utf8');
    runGit(repo, ['add', 'parser.ts']);
    runGit(repo, ['commit', '-m', 'fix: trim input in parser']);

    writeFileSync(path.join(repo, 'notes.txt'), 'uncommitted draft\n', 'utf8');

    const loaded = getHandoff(repo);
    expect(loaded.git.isGitRepo).toBe(true);
    expect(loaded.git.currentBranch).toBe('feat/parser');
    expect(loaded.git.branchChanged).toBe(true);
    expect(loaded.git.commitsSinceHandoff).toHaveLength(2);
    expect(loaded.git.commitsSinceHandoff[0]?.subject).toBe('fix: trim input in parser');
    expect(loaded.git.commitsSinceHandoff[1]?.subject).toBe('feat: add parser module');
    expect(loaded.git.dirtyFiles).toEqual(['notes.txt']);

    expect(loaded.markdown).toContain('## Git Drift Since Last Handoff');
    expect(loaded.markdown).toContain('`main` -> `feat/parser`');
    expect(loaded.markdown).toContain('fix: trim input in parser');
    expect(loaded.markdown).toContain('`notes.txt`');
  });

  it('deletes individual tasks and prunes done tasks atomically', () => {
    const dir = makeTempDir();
    updateTask(dir, { title: 'Task one', status: 'done' });
    updateTask(dir, { title: 'Task two', status: 'in_progress' });
    updateTask(dir, { title: 'Task three', status: 'done' });
    updateTask(dir, { title: 'Task four', status: 'open' });

    const deleted = deleteTask(dir, 'r-04');
    expect(deleted.deleted).toBe(true);
    expect(deleted.deletedTask.id).toBe('R-04');
    expect(deleted.state.tasks.map((t) => t.id)).toEqual(['R-01', 'R-02', 'R-03']);
    expect(readFileSync(getRelayPaths(dir).handoffPath, 'utf8')).not.toContain('Task four');

    expect(() => deleteTask(dir, 'R-99')).toThrow(/not found/i);

    const pruned = pruneDoneTasks(dir);
    expect(pruned.removedCount).toBe(2);
    expect(pruned.removedIds).toEqual(['R-01', 'R-03']);
    expect(pruned.remainingCount).toBe(1);
    expect(pruned.state?.tasks.map((t) => t.id)).toEqual(['R-02']);
    const rendered = readFileSync(getRelayPaths(dir).handoffPath, 'utf8');
    expect(rendered).toContain('Task two');
    expect(rendered).not.toContain('Task one');
    expect(rendered).not.toContain('Task three');
  });
});

describe('CLI argument parsers', () => {
  it('parses get, save, and task arguments cleanly', () => {
    expect(parseGetArgs(['--dir', './repo', '--json'])).toEqual({
      rootDir: './repo',
      json: true,
    });

    expect(
      parseSaveArgs([
        '--summary',
        'Wrapped up API',
        '--next',
        'Add tests',
        '--next',
        'Deploy',
        '--blocker',
        'Needs key',
        '--decision',
        'Use Zod 4',
        '--dir',
        './repo',
      ]),
    ).toEqual({
      rootDir: './repo',
      summary: 'Wrapped up API',
      nextSteps: ['Add tests', 'Deploy'],
      blockers: ['Needs key'],
      decisions: ['Use Zod 4'],
      replaceTasks: false,
      json: false,
    });

    expect(
      parseSaveArgs(['--summary', 'Reset', '--decision', 'A', '--decision', 'B', '--replace-tasks']),
    ).toEqual({
      summary: 'Reset',
      nextSteps: [],
      blockers: [],
      decisions: ['A', 'B'],
      replaceTasks: true,
      json: false,
    });

    expect(parseTaskArgs(['add', 'Write', 'docs', '--ref', 'T-01', '--note', 'Short'])).toEqual({
      action: 'add',
      rootDir: undefined,
      title: 'Write docs',
      status: 'open',
      ref: 'T-01',
      note: 'Short',
      json: false,
    });

    expect(parseTaskArgs(['set', 'R-01', 'done', '--note', 'Merged', '--json'])).toEqual({
      action: 'set',
      rootDir: undefined,
      id: 'R-01',
      status: 'done',
      title: undefined,
      ref: undefined,
      note: 'Merged',
      json: true,
    });

    expect(
      parseTaskArgs(['set', 'R-01', '--note', 'Only note update', '--title', 'Renamed', '--ref', 'PR-7']),
    ).toEqual({
      action: 'set',
      rootDir: undefined,
      id: 'R-01',
      status: undefined,
      title: 'Renamed',
      ref: 'PR-7',
      note: 'Only note update',
      json: false,
    });

    expect(parseTaskArgs(['set', 'R-01', '--status', 'blocked', '--dir', './repo'])).toEqual({
      action: 'set',
      rootDir: './repo',
      id: 'R-01',
      status: 'blocked',
      title: undefined,
      ref: undefined,
      note: undefined,
      json: false,
    });

    expect(parseTaskArgs(['delete', 'R-02', '--dir', './repo', '--json'])).toEqual({
      action: 'delete',
      rootDir: './repo',
      id: 'R-02',
      json: true,
    });

    expect(parseTaskArgs(['prune', '--dir', './repo', '--json'])).toEqual({
      action: 'prune',
      rootDir: './repo',
      json: true,
    });

    expect(() => parseSaveArgs([])).toThrow(/--summary/i);
    expect(() => parseTaskArgs(['set', 'R-01', 'invalid'])).toThrow(/Invalid status/i);
    expect(() => parseTaskArgs(['set', 'R-01'])).toThrow(/Missing task status/i);
  });
});

describe('Hardening regressions', () => {
  it('blocks git option injection in headCommit (e.g. --output=pwn)', () => {
    const repo = initGitRepo();
    saveHandoff(repo, { summary: 'Initial' });

    const paths = getRelayPaths(repo);
    const raw = JSON.parse(readFileSync(paths.statePath, 'utf8'));
    raw.current.headCommit = '--output=pwn';
    writeFileSync(paths.statePath, JSON.stringify(raw, null, 2), 'utf8');

    const loaded = getHandoff(repo);
    expect(loaded.git.commitsSinceHandoff).toEqual([]);
    expect(existsSync(path.join(repo, 'pwn'))).toBe(false);
  });

  it('rejects malformed state.json via Zod validation', () => {
    const dir = makeTempDir();
    saveHandoff(dir, { summary: 'Valid' });
    const paths = getRelayPaths(dir);

    // Missing nested arrays in current
    writeFileSync(
      paths.statePath,
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        current: { summary: 'Broken', savedAt: new Date().toISOString() },
        tasks: [],
        history: [],
      }),
      'utf8',
    );

    expect(() => getHandoff(dir)).toThrow(/Unsupported or invalid Relay State schema/);
  });

  it('collapses multiline fields in history summary and list items when rendering Markdown', () => {
    const dir = makeTempDir();
    saveHandoff(dir, {
      summary: 'First line\nSecond line\nThird line',
      nextSteps: ['Step one\ncontinued'],
    });
    saveHandoff(dir, {
      summary: 'Current session',
      nextSteps: ['Alpha\nBeta'],
      blockers: ['Blocker\nLine 2'],
      decisions: ['Decision\nLine 2'],
    });

    const loaded = getHandoff(dir);
    expect(loaded.markdown).toContain('- [ ] Alpha Beta');
    expect(loaded.markdown).toContain('- Blocker Line 2');
    expect(loaded.markdown).toContain('- Decision Line 2');
    expect(loaded.markdown).toContain('First line Second line Third line _(1 next step(s))_');
  });

  it('detects diverged history when last handoff commit is no longer an ancestor of HEAD', () => {
    const repo = initGitRepo();
    saveHandoff(repo, { summary: 'Before amend' });

    writeFileSync(path.join(repo, 'README.md'), '# Amended Repo\n', 'utf8');
    runGit(repo, ['add', 'README.md']);
    runGit(repo, ['commit', '--amend', '-m', 'chore: amended initial commit']);

    const loaded = getHandoff(repo);
    expect(loaded.git.diverged).toBe(true);
    expect(loaded.markdown).toContain('History diverged');
  });
});

describe('@saksia/relay MCP server compact responses', () => {
  it('returns minified JSON without markdown and compact payloads across all 4 tools', async () => {
    const dir = makeTempDir();
    writeFileSync(path.join(dir, 'package.json'), '{}', 'utf8');
    const server = createRelayServer(dir);
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const callToolJson = async (name: string, args: Record<string, unknown>) => {
        const res = await client.callTool({ name, arguments: args });
        const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
        expect(text).not.toContain('\n');
        const parsed = JSON.parse(text) as Record<string, unknown>;
        expect(parsed).not.toHaveProperty('markdown');
        return parsed;
      };

      const saved1 = await callToolJson('save_handoff', {
        rootDir: dir,
        summary: 'First session',
        tasks: [{ title: 'Done task', status: 'done' }],
      });
      expect(saved1.ok).toBe(true);
      expect(saved1).not.toHaveProperty('state');
      expect(saved1).toHaveProperty('handoffPath');
      expect(saved1).toHaveProperty('current');
      expect(saved1).toHaveProperty('tasks');
      expect(saved1.historyCount).toBe(0);

      await callToolJson('save_handoff', {
        rootDir: dir,
        summary: 'Second session',
      });

      const handoffCompact = await callToolJson('get_handoff', { rootDir: dir });
      expect(handoffCompact.initialized).toBe(true);
      expect(handoffCompact).toHaveProperty('stateDir');
      expect(handoffCompact).toHaveProperty('current');
      expect(handoffCompact).toHaveProperty('tasks');
      expect(handoffCompact).toHaveProperty('git');
      expect(handoffCompact.historyCount).toBe(1);
      expect(handoffCompact).not.toHaveProperty('history');

      const handoffWithHistory = await callToolJson('get_handoff', {
        rootDir: dir,
        includeHistory: true,
      });
      expect(Array.isArray(handoffWithHistory.history)).toBe(true);
      expect((handoffWithHistory.history as unknown[]).length).toBe(1);

      const added = await callToolJson('update_task', {
        rootDir: dir,
        title: 'Open task',
        status: 'open',
      });
      expect(added.ok).toBe(true);
      expect(added.taskCount).toBe(2);
      expect(added).toHaveProperty('task');

      const deleted = await callToolJson('update_task', {
        rootDir: dir,
        id: 'R-02',
        delete: true,
      });
      expect(deleted.ok).toBe(true);
      expect(deleted.deleted).toBe(true);
      expect(deleted).toHaveProperty('deletedTask');
      expect(deleted.taskCount).toBe(1);

      const pruned = await callToolJson('prune_tasks', { rootDir: dir });
      expect(pruned.ok).toBe(true);
      expect(pruned.removedCount).toBe(1);
      expect(pruned.removedIds).toEqual(['R-01']);
      expect(pruned.remainingCount).toBe(0);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('v0.3.1 issues (#5-#8)', () => {
  it('acquires and releases .relay/.lock around state mutations and cleans up stale locks (#5)', () => {
    const dir = makeTempDir();
    const { relayDir } = getRelayPaths(dir);
    const lockPath = path.join(relayDir, LOCK_FILE_NAME);

    saveHandoff(dir, { summary: 'Initial' });
    expect(existsSync(lockPath)).toBe(false);

    let lockSeenInside = false;
    withRelayLock(dir, () => {
      lockSeenInside = existsSync(lockPath);
    });
    expect(lockSeenInside).toBe(true);
    expect(existsSync(lockPath)).toBe(false);

    // Simulate a stale lock left behind by a crashed process
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, createdAt: 0 }), 'utf8');
    const past = new Date(Date.now() - 30_000);
    utimesSync(lockPath, past, past);

    const updated = updateTask(dir, { title: 'Recovered after stale lock' });
    expect(updated.created).toBe(true);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('rejects multi-repo container directories lacking .git, package.json, and .relay (#6)', () => {
    const container = makeTempDir();
    mkdirSync(path.join(container, 'repo-a'));
    mkdirSync(path.join(container, 'repo-b'));

    expect(() => assertRootExists(container)).toThrow(/missing \.git, package\.json, and \.relay/);

    const withPkg = makeTempDir();
    writeFileSync(path.join(withPkg, 'package.json'), '{}');
    expect(() => assertRootExists(withPkg)).not.toThrow();

    const withRelay = makeTempDir();
    mkdirSync(path.join(withRelay, '.relay'));
    expect(() => assertRootExists(withRelay)).not.toThrow();

    const withGit = initGitRepo();
    expect(() => assertRootExists(withGit)).not.toThrow();
  });
});
