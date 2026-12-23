/**
 * Livesov REST API index: the public catalog of endpoints. No key needed to
 * read it; calling a tool needs one (see tools/[name]/route.ts).
 */
import { corsJson, preflight } from '@/lib/oauth-http';
import { issuerFor } from '@/lib/oauth';
import { TOOLS } from '@/lib/mcp/tools';
import { restCatalog } from '@/lib/mcp/rest';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return corsJson(restCatalog(TOOLS, issuerFor(request)), 200, { 'Cache-Control': 'public, max-age=300' });
}

export function OPTIONS() { return preflight(); }
