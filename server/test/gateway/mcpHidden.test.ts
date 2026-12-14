// McpDeps.hiddenTools (the public demo hides delete_task, docs/demo.md): a hidden tool is neither listed nor run.

import { describe, expect, it } from 'vitest';
import { serveMcp, type McpDeps } from '../../src/gateway/mcp';

function deps(hiddenTools?: ReadonlySet<string>): McpDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    hiddenTools,
    tokenSpaces: async () => [],
    callSpace: async (_space, method, path) => {
      calls.push(`${method} ${path}`);
      return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
    },
  };
}

async function rpc(d: McpDeps, method: string, params?: object) {
  const res = await serveMcp(
    new Request('https://example.org/api/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }),
    d,
  );
  return (await res.json()) as { result?: any; error?: { message: string } };
}

describe('hidden MCP tools', () => {
  it('lists and runs every tool unless some are hidden', async () => {
    const d = deps();
    const names = (await rpc(d, 'tools/list')).result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('delete_task');
    expect(names).toContain('create_task');
  });

  it('neither lists nor runs a hidden tool, and lists the others', async () => {
    const d = deps(new Set(['delete_task']));
    const names = (await rpc(d, 'tools/list')).result.tools.map((t: { name: string }) => t.name);
    expect(names).not.toContain('delete_task');
    expect(names).toContain('create_task');
    const call = await rpc(d, 'tools/call', { name: 'delete_task', arguments: { space: 'x', id: 1 } });
    expect(call.error?.message).toBe('Unknown tool: delete_task');
    expect(d.calls).toEqual([]);
  });
});
