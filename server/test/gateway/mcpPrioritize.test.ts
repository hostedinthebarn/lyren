// prioritize_record_choice saves the answer and then reads the next pair: two requests, so each can fail alone.

import { describe, expect, it } from 'vitest';
import { serveMcp, type McpDeps } from '../../src/gateway/mcp';

async function record(status: { post: number; get: number }) {
  const calls: string[] = [];
  const deps: McpDeps = {
    tokenSpaces: async () => [],
    callSpace: async (_space, method, path) => {
      calls.push(`${method} ${path}`);
      const ok = method === 'POST' ? status.post : status.get;
      return Response.json(ok < 300 ? { pair: null, done: true, answered: 1 } : { error: { message: 'down' } }, { status: ok });
    },
  };
  const params = { name: 'prioritize_record_choice', arguments: { space: 'x', setId: 7, a: 1, b: 2, winner: 1 } };
  const res = await serveMcp(
    new Request('https://example.org/api/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) }),
    deps,
  );
  const { result } = (await res.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
  return { calls, isError: result.isError, data: JSON.parse(result.content[0]!.text) };
}

describe('prioritize_record_choice', () => {
  it('returns the next pair after saving', async () => {
    const r = await record({ post: 200, get: 200 });
    expect(r.calls).toEqual(['POST /api/prioritize/sets/7/choices', 'GET /api/prioritize/sets/7/next']);
    expect(r).toMatchObject({ isError: false, data: { done: true } });
  });

  it('says the answer was saved when only the next pair could not be read', async () => {
    const r = await record({ post: 200, get: 500 });
    expect(r).toMatchObject({ isError: false, data: { recorded: true } });
  });

  it('is an error, and asks nothing more, when the answer was not saved', async () => {
    const r = await record({ post: 403, get: 200 });
    expect(r.isError).toBe(true);
    expect(r.calls).toHaveLength(1);
  });
});
