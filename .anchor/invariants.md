# Invariants

## Keep stdout clean in MCP server and core modules
- **paths**: `src/types.ts`, `src/git.ts`, `src/store.ts`, `src/render.ts`, `src/server.ts`
- **forbid**: `/console\.log\(/`
- **reason**: MCP stdio transport uses stdout for JSON-RPC frames; never write console.log from core or server modules.
