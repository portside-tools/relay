#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseGetArgs, parseSaveArgs, parseTaskArgs } from './cli.js';
import { createRelayServer } from './server.js';
import { deleteTask, getHandoff, pruneDoneTasks, saveHandoff, updateTask } from './store.js';

const USAGE = `relay - Lightweight repo-local agent session handoff & task state CLI and MCP server

Usage:
  relay                   Start the MCP server over stdio
  relay mcp               Start the MCP server over stdio
  relay get [--dir <path>] [--json]
                          Read .relay/state.json and display live Git Drift
  relay save --summary "<text>" [--next "a"] [--blocker "b"] [--decision "d"] [--replace-tasks] [--dir <path>] [--json]
                          Archive prior Handoff, save new session state, and render .relay/HANDOFF.md
  relay task add "<title>" [--ref T-01] [--note "..."] [--status open] [--dir <path>] [--json]
                          Add a new Relay Task (auto-assigns R-01, R-02, ...)
  relay task set <id> [<status>] [--status <s>] [--title "..."] [--ref T-01] [--note "..."] [--dir <path>] [--json]
                          Update an existing Relay Task status/details (open|in_progress|done|blocked)
  relay task delete <id> [--dir <path>] [--json]
                          Delete a Relay Task by ID and re-render .relay/HANDOFF.md
  relay task prune [--dir <path>] [--json]
                          Remove all done Relay Tasks and re-render .relay/HANDOFF.md`;

async function main(): Promise<void> {
  const [, , command, ...args] = process.argv;
  const defaultRoot = process.cwd();

  if (command === '--help' || command === '-h') {
    console.log(USAGE);
    return;
  }

  if (command === 'get') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      return;
    }
    const parsed = parseGetArgs(args);
    const result = getHandoff(parsed.rootDir ?? defaultRoot);
    console.log(parsed.json ? JSON.stringify(result, null, 2) : result.markdown);
    return;
  }

  if (command === 'save') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      return;
    }
    const parsed = parseSaveArgs(args);
    const result = saveHandoff(parsed.rootDir ?? defaultRoot, {
      summary: parsed.summary,
      nextSteps: parsed.nextSteps,
      blockers: parsed.blockers,
      decisions: parsed.decisions,
      replaceTasks: parsed.replaceTasks,
    });
    console.log(parsed.json ? JSON.stringify(result, null, 2) : result.markdown);
    return;
  }

  if (command === 'task') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      return;
    }
    const parsed = parseTaskArgs(args);
    const rootDir = parsed.rootDir ?? defaultRoot;
    if (parsed.action === 'delete') {
      const result = deleteTask(rootDir, parsed.id!);
      console.log(parsed.json ? JSON.stringify(result, null, 2) : result.markdown);
      return;
    }
    if (parsed.action === 'prune') {
      const result = pruneDoneTasks(rootDir);
      console.log(
        parsed.json
          ? JSON.stringify(result, null, 2)
          : `Pruned ${result.removedCount} done task(s) (${result.remainingCount} remaining).\n\n${result.markdown}`,
      );
      return;
    }
    const result = updateTask(rootDir, {
      id: parsed.id,
      title: parsed.title,
      status: parsed.status,
      ref: parsed.ref,
      note: parsed.note,
    });
    console.log(parsed.json ? JSON.stringify(result, null, 2) : result.markdown);
    return;
  }

  if (!command || command === 'mcp') {
    const server = createRelayServer(defaultRoot);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return;
  }

  console.error(`Unknown command: ${command}\nRun "relay --help" for usage.`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
