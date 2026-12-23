/**
 * Livesov REST API: one endpoint per tool.
 *
 *   POST /api/v1/tools/<name>   body = the tool's arguments as JSON
 *   GET  /api/v1/tools/<name>   the tool's description and input schema
 *
 * Authenticates like the MCP server (`Authorization: Bearer lsv_...` or
 * `X-Api-Key`) and never reads cookies. The call is handed to the MCP route
 * in-process, so there is one place for keys, limits and credits.
 */
import { corsJson, preflight } from '@/lib/oauth-http';
import { TOOLS } from '@/lib/mcp/tools';
import { parseArgs, restTool, toRestResponse } from '@/lib/mcp/rest';
import { POST as mcpPost } from '@/app/api/mcp/route';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { params: Promise<{ name: string }> };

const PASS_HEADERS = ['WWW-Authenticate', 'Retry-After'];

export async function GET(_request: Request, { params }: Ctx) {
  const { name } = await params;
  const tool = TOOLS.find(t => t.name === name);
  if (!tool) return corsJson({ error: `Unknown tool: ${name}. See /api/v1 for the list.` }, 404);
  return corsJson(restTool(tool));
}

export async function POST(request: Request, { params }: Ctx) {
  const { name } = await params;
  if (!TOOLS.some(t => t.name === name)) return corsJson({ error: `Unknown tool: ${name}. See /api/v1 for the list.` }, 404);

  const args = parseArgs(await request.text().catch(() => ''));
  if (!args) return corsJson({ error: 'Body must be a JSON object with the tool arguments.' }, 400);

  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  const res = await mcpPost(new Request(request.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }));

  const out = toRestResponse(res.status, await res.json().catch(() => null));
  const extra: Record<string, string> = {};
  for (const h of PASS_HEADERS) { const v = res.headers.get(h); if (v) extra[h] = v; }
  return corsJson(out.body, out.status, extra);
}

export function OPTIONS() { return preflight(); }
