/**
 * REST face of the MCP tools (/api/v1). Every tool is one endpoint:
 * POST /api/v1/tools/<name> with the tool's arguments as the JSON body.
 * The REST routes run the call through the MCP route, so keys, plan limits,
 * credits and rate limits stay in one place. This module is the pure part:
 * the public catalog and the JSON-RPC to REST response mapping.
 */
import type { ToolDef, ToolResult } from './protocol';

export const API_VERSION = 'v1';

export interface RestTool {
  name: string;
  title: string;
  description: string;
  method: 'POST';
  path: string;
  readOnly: boolean;
  inputSchema: Record<string, unknown>;
}

export function restTool<Ctx>(t: ToolDef<Ctx>): RestTool {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    method: 'POST',
    path: `/api/${API_VERSION}/tools/${t.name}`,
    readOnly: !!t.annotations?.readOnlyHint,
    inputSchema: t.inputSchema,
  };
}

export function restCatalog<Ctx>(tools: ToolDef<Ctx>[], origin: string) {
  return {
    name: 'Livesov API',
    version: API_VERSION,
    baseUrl: `${origin}/api/${API_VERSION}`,
    auth: 'Send "Authorization: Bearer <API key>". Create a key in Livesov under Settings, Apps.',
    usage: `POST ${origin}/api/${API_VERSION}/tools/<name> with the tool's arguments as a JSON body. Success: { data, summary }. Failure: { error }.`,
    mcp: `${origin}/api/mcp`,
    tools: tools.map(restTool),
  };
}

/** Parses a REST call body into tool arguments. Empty body means no arguments. */
export function parseArgs(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** Maps the MCP route's answer for one tools/call onto a plain REST answer. */
export function toRestResponse(status: number, rpc: unknown): { status: number; body: Record<string, unknown> } {
  const r = (rpc && typeof rpc === 'object' ? rpc : {}) as { result?: ToolResult; error?: { message?: string } };
  if (r.error || !r.result) {
    return { status: status >= 400 ? status : 500, body: { error: r.error?.message || 'Something went wrong on the Livesov side. Try again in a moment.' } };
  }
  const summary = (r.result.content || []).map(c => c.text).join('\n');
  if (r.result.isError) return { status: 422, body: { error: summary } };
  return { status: 200, body: { data: r.result.structuredContent ?? null, summary } };
}
