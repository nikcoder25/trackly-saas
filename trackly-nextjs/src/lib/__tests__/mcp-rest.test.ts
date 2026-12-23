import { describe, it, expect } from 'vitest';
import { TOOLS } from '../mcp/tools';
import { parseArgs, restCatalog, toRestResponse } from '../mcp/rest';

describe('REST face of the MCP tools', () => {
  it('lists every tool as a POST endpoint', () => {
    const c = restCatalog(TOOLS, 'https://livesov.com');
    expect(c.tools).toHaveLength(TOOLS.length);
    const t = c.tools.find(x => x.name === 'list_brands')!;
    expect(t.path).toBe('/api/v1/tools/list_brands');
    expect(t.readOnly).toBe(true);
    expect(c.tools.find(x => x.name === 'start_scan')!.readOnly).toBe(false);
  });

  it('parses bodies', () => {
    expect(parseArgs('')).toEqual({});
    expect(parseArgs('{"brand_id":"b1"}')).toEqual({ brand_id: 'b1' });
    expect(parseArgs('[1]')).toBeNull();
    expect(parseArgs('nope')).toBeNull();
  });

  it('maps a tool result to data and summary', () => {
    const r = toRestResponse(200, { result: { content: [{ type: 'text', text: 'ok' }], structuredContent: { a: 1 } } });
    expect(r).toEqual({ status: 200, body: { data: { a: 1 }, summary: 'ok' } });
  });

  it('maps a tool error to 422', () => {
    const r = toRestResponse(200, { result: { content: [{ type: 'text', text: 'No brand' }], isError: true } });
    expect(r).toEqual({ status: 422, body: { error: 'No brand' } });
  });

  it('keeps auth and rate limit statuses', () => {
    expect(toRestResponse(401, { error: { code: -32001, message: 'bad key' } })).toEqual({ status: 401, body: { error: 'bad key' } });
    expect(toRestResponse(429, { error: { message: 'slow' } }).status).toBe(429);
    expect(toRestResponse(200, null).status).toBe(500);
  });
});

describe('/api/v1 routes', () => {
  const p = (name: string) => ({ params: Promise.resolve({ name }) });

  it('index is public and lists tools', async () => {
    const { GET } = await import('@/app/api/v1/route');
    const res = GET(new Request('https://livesov.com/api/v1'));
    expect(res.status).toBe(200);
    expect((await res.json()).tools.length).toBe(TOOLS.length);
  });

  it('rejects unknown tools, bad bodies and missing keys', async () => {
    const { POST, GET } = await import('@/app/api/v1/tools/[name]/route');
    const call = (name: string, body?: string) => POST(new Request(`https://livesov.com/api/v1/tools/${name}`, { method: 'POST', body }), p(name));
    expect((await call('nope')).status).toBe(404);
    expect((await call('list_brands', '[]')).status).toBe(400);
    const noKey = await call('list_brands', '{}');
    expect(noKey.status).toBe(401);
    expect(noKey.headers.get('WWW-Authenticate')).toContain('Bearer');
    expect((await noKey.json()).error).toMatch(/API key/);
    expect((await (await GET(new Request('https://livesov.com/api/v1/tools/list_brands'), p('list_brands'))).json()).path).toBe('/api/v1/tools/list_brands');
  });
});
