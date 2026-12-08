import { existsSync, readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getHandoff, saveHandoff, updateTask } from './store.js';

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string };
    return typeof pkg.version === 'string' && pkg.version.length > 0 ? pkg.version : '0.1.0';
  } catch {
    return '0.1.0';
  }
}

const PKG_VERSION = readPackageVersion();

const TaskStatusSchema = z.enum(['open', 'in_progress', 'done', 'blocked']);

function assertRootExists(rootDir: string): void {
  if (!existsSync(rootDir)) {
    throw new Error(`Repository root does not exist: ${rootDir}`);
  }
}

function errorResult(err: unknown) {
  const text = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text }],
  };
}

/**
 * Create a relay MCP server bound to a default repository root.
 */
export function createRelayServer(defaultRoot = process.cwd()): McpServer {
  const server = new McpServer({
    name: 'relay',
    version: PKG_VERSION,
  });

  server.registerTool(
    'get_handoff',
    {
      title: 'Get Relay Handoff & Git Drift',
      description:
        'Load the repo-local Relay State (.relay/state.json), open tasks, and live Git Drift (branch, HEAD, dirty files, and commits since the last Handoff).',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
      },
    },
    async ({ rootDir }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const result = getHandoff(root);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'save_handoff',
    {
      title: 'Save Session Handoff',
      description:
        'Archive the previous Handoff into rolling Session History (max 10), save a new session summary/nextSteps/blockers/decisions with live git branch and HEAD, and auto-render .relay/HANDOFF.md.',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
        summary: z
          .string()
          .min(1)
          .describe('Concise summary of what was accomplished and where the session stands.'),
        nextSteps: z
          .array(z.string())
          .optional()
          .describe('Ordered list of concrete next steps for the resuming agent.'),
        blockers: z
          .array(z.string())
          .optional()
          .describe('Open blockers, failing checks, or questions waiting on input.'),
        decisions: z
          .array(z.string())
          .optional()
          .describe('Key architectural or implementation decisions made in this session.'),
        tasks: z
          .array(
            z.object({
              id: z.string().optional(),
              title: z.string().min(1),
              status: TaskStatusSchema.optional(),
              ref: z.string().optional(),
              note: z.string().optional(),
            }),
          )
          .optional()
          .describe('Optional tasks to merge (or replace when replaceTasks is true).'),
        replaceTasks: z
          .boolean()
          .default(false)
          .describe('When true, replace existing tasks instead of merging by ID.'),
      },
    },
    async ({ rootDir, summary, nextSteps, blockers, decisions, tasks, replaceTasks }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const result = saveHandoff(root, {
          summary,
          nextSteps,
          blockers,
          decisions,
          tasks,
          replaceTasks,
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'update_task',
    {
      title: 'Add or Update Relay Task',
      description:
        'Atomically add a new Relay Task (auto-generating R-01, R-02, ... if id is omitted) or update an existing task status/title/ref/note, then re-render .relay/HANDOFF.md.',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
        id: z
          .string()
          .optional()
          .describe('Existing task ID to update (e.g. "R-01"). Omit to auto-generate a new ID.'),
        title: z
          .string()
          .optional()
          .describe('Task title (required when creating a new task).'),
        status: TaskStatusSchema.optional().describe(
          'Task status: open | in_progress | done | blocked.',
        ),
        ref: z
          .string()
          .optional()
          .describe('Optional external reference (issue/PR/work-item ID, e.g. "T-01").'),
        note: z
          .string()
          .optional()
          .describe('Optional short note or blocker context for this task.'),
      },
    },
    async ({ rootDir, id, title, status, ref, note }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const result = updateTask(root, { id, title, status, ref, note });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
