/**
 * Livesov MCP server (Model Context Protocol, Streamable HTTP, stateless).
 *
 * Clients (Claude, Cursor, VS Code and others) POST JSON-RPC here with
 * either a personal API key (`Authorization: Bearer lsv_...`) or an OAuth
 * access token from /api/oauth/token (`lsva_...`, used by claude.ai and
 * ChatGPT connectors). Cookies are never read, so the route is exempt from
 * the cookie CSRF check in middleware.
 *
 * Tools call the app's own route handlers in-process with a short-lived
 * access token minted for the key's owner. That keeps one source of truth
 * for brand access, plan limits, credits and per-user rate limits.
 */
import { NextRequest } from 'next/server';
import { signAccessToken } from '@/lib/auth';
import { resolveApiKey } from '@/lib/api-keys';
import { resolveAccessToken, issuerFor } from '@/lib/oauth';
import { CORS_HEADERS, preflight } from '@/lib/oauth-http';
import { rateLimit, getClientIp } from '@/lib/rate-limit';
import { handleBody, parseError, SERVER_INFO } from '@/lib/mcp/protocol';
import { TOOLS, type McpContext } from '@/lib/mcp/tools';
import type { HttpMethod } from '@/lib/mcp/helpers';
import * as brandsRoute from '@/app/api/brands/route';
import * as brandRoute from '@/app/api/brands/[id]/route';
import * as recsRoute from '@/app/api/brands/[id]/recommendations/route';
import * as accuracyRoute from '@/app/api/brands/[id]/accuracy/route';
import * as runRoute from '@/app/api/brands/[id]/run/route';
import * as runStatusRoute from '@/app/api/brands/[id]/run-status/[runId]/route';
import * as creditsRoute from '@/app/api/credits/status/route';
import * as rtSummaryRoute from '@/app/api/rank-tracking/summary/route';
import * as rtWebsitesRoute from '@/app/api/rank-tracking/websites/route';
import * as rtWebsiteRoute from '@/app/api/rank-tracking/websites/[id]/route';
import * as rtKeywordsRoute from '@/app/api/rank-tracking/keywords/route';
import * as rtCreditsRoute from '@/app/api/rank-tracking/credits/route';
import * as discoverRoute from '@/app/api/brands/[id]/discover-prompts/route';
import * as factsRoute from '@/app/api/brands/[id]/facts/route';
import * as accIssueRoute from '@/app/api/brands/[id]/accuracy/issues/[issueId]/route';
import * as accReverifyRoute from '@/app/api/brands/[id]/accuracy/reverify/route';
import * as brandAlertsRoute from '@/app/api/brands/[id]/alerts/route';
import * as alertRoute from '@/app/api/alerts/[id]/route';
import * as compAnalysisRoute from '@/app/api/brands/[id]/competitor-analysis/route';
import * as promptRunsRoute from '@/app/api/brands/[id]/prompt-runs/route';
import * as fanoutRoute from '@/app/api/brands/[id]/fanout/route';
import * as reportScheduleRoute from '@/app/api/brands/[id]/report/schedule/route';
import * as automationRoute from '@/app/api/brands/[id]/automation/route';
import * as fixesRoute from '@/app/api/brands/[id]/fixes/route';
import * as fixRoute from '@/app/api/brands/[id]/fixes/[fixId]/route';
import * as fixBatchRoute from '@/app/api/brands/[id]/fixes/batches/[batchId]/route';
import * as fixGenerate from '@/app/api/brands/[id]/fixes/[fixId]/generate/route';
import * as fixApprove from '@/app/api/brands/[id]/fixes/[fixId]/approve/route';
import * as fixDismiss from '@/app/api/brands/[id]/fixes/[fixId]/dismiss/route';
import * as fixStage from '@/app/api/brands/[id]/fixes/[fixId]/stage/route';
import * as fixShip from '@/app/api/brands/[id]/fixes/[fixId]/ship/route';
import * as fixPublish from '@/app/api/brands/[id]/fixes/[fixId]/publish/route';
import * as fixVerify from '@/app/api/brands/[id]/fixes/[fixId]/verify/route';
import * as fixRecheck from '@/app/api/brands/[id]/fixes/[fixId]/recheck/route';
import * as fixRevert from '@/app/api/brands/[id]/fixes/[fixId]/revert/route';
import * as notificationsRoute from '@/app/api/notifications/route';
import * as notificationsReadRoute from '@/app/api/notifications/read/route';
import * as activityRoute from '@/app/api/activity-logs/route';
import * as teamRoute from '@/app/api/team/route';
import * as geoAuditsRoute from '@/app/api/geo-audits/route';
import * as geoAuditRoute from '@/app/api/geo-audits/[id]/route';
import * as napAuditsRoute from '@/app/api/nap-audits/route';
import * as napAuditRoute from '@/app/api/nap-audits/[id]/route';
import * as rtHistoryRoute from '@/app/api/rank-tracking/keywords/[id]/history/route';
import * as rtRecheckRoute from '@/app/api/rank/keywords/recheck/route';
import * as rtLocationsRoute from '@/app/api/rank-tracking/locations/route';
import * as rtAlertsRoute from '@/app/api/rank-tracking/alerts/route';
import * as rtAlertRoute from '@/app/api/rank-tracking/alerts/[id]/route';

export const dynamic = 'force-dynamic';
// Scans can take a while to dispatch; give tool calls the same room as the run route.
export const maxDuration = 60;

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** The only API routes a key can reach, matched to their handlers. */
const ROUTES: { method: HttpMethod; pattern: RegExp; keys: string[]; handler: Handler }[] = [
  { method: 'GET', pattern: /^\/api\/brands$/, keys: [], handler: brandsRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)$/, keys: ['id'], handler: brandRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/recommendations$/, keys: ['id'], handler: recsRoute.GET as unknown as Handler },
  { method: 'PUT', pattern: /^\/api\/brands\/([^/]+)\/recommendations$/, keys: ['id'], handler: recsRoute.PUT as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/accuracy$/, keys: ['id'], handler: accuracyRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/run$/, keys: ['id'], handler: runRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/run-status\/([^/]+)$/, keys: ['id', 'runId'], handler: runStatusRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/credits\/status$/, keys: [], handler: creditsRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/rank-tracking\/summary$/, keys: [], handler: rtSummaryRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/rank-tracking\/websites$/, keys: [], handler: rtWebsitesRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/rank-tracking\/websites\/([^/]+)$/, keys: ['id'], handler: rtWebsiteRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/rank-tracking\/keywords$/, keys: [], handler: rtKeywordsRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/rank-tracking\/credits$/, keys: [], handler: rtCreditsRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands$/, keys: [], handler: brandsRoute.POST as unknown as Handler },
  { method: 'PUT', pattern: /^\/api\/brands\/([^/]+)$/, keys: ['id'], handler: brandRoute.PUT as unknown as Handler },
  { method: 'DELETE', pattern: /^\/api\/brands\/([^/]+)$/, keys: ['id'], handler: brandRoute.DELETE as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/discover-prompts$/, keys: ['id'], handler: discoverRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/discover-prompts$/, keys: ['id'], handler: discoverRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/facts$/, keys: ['id'], handler: factsRoute.GET as unknown as Handler },
  { method: 'PUT', pattern: /^\/api\/brands\/([^/]+)\/facts$/, keys: ['id'], handler: factsRoute.PUT as unknown as Handler },
  { method: 'PATCH', pattern: /^\/api\/brands\/([^/]+)\/accuracy\/issues\/([^/]+)$/, keys: ['id', 'issueId'], handler: accIssueRoute.PATCH as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/accuracy\/reverify$/, keys: ['id'], handler: accReverifyRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/alerts$/, keys: ['id'], handler: brandAlertsRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/alerts$/, keys: ['id'], handler: brandAlertsRoute.POST as unknown as Handler },
  { method: 'PUT', pattern: /^\/api\/alerts\/([^/]+)$/, keys: ['id'], handler: alertRoute.PUT as unknown as Handler },
  { method: 'DELETE', pattern: /^\/api\/alerts\/([^/]+)$/, keys: ['id'], handler: alertRoute.DELETE as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/competitor-analysis$/, keys: ['id'], handler: compAnalysisRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/prompt-runs$/, keys: ['id'], handler: promptRunsRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/fanout$/, keys: ['id'], handler: fanoutRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/report\/schedule$/, keys: ['id'], handler: reportScheduleRoute.GET as unknown as Handler },
  { method: 'PUT', pattern: /^\/api\/brands\/([^/]+)\/report\/schedule$/, keys: ['id'], handler: reportScheduleRoute.PUT as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/automation$/, keys: ['id'], handler: automationRoute.GET as unknown as Handler },
  { method: 'PUT', pattern: /^\/api\/brands\/([^/]+)\/automation$/, keys: ['id'], handler: automationRoute.PUT as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/fixes$/, keys: ['id'], handler: fixesRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes$/, keys: ['id'], handler: fixesRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/fixes\/batches\/([^/]+)$/, keys: ['id', 'batchId'], handler: fixBatchRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)$/, keys: ['id', 'fixId'], handler: fixRoute.GET as unknown as Handler },
  { method: 'PATCH', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)$/, keys: ['id', 'fixId'], handler: fixRoute.PATCH as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/generate$/, keys: ['id', 'fixId'], handler: fixGenerate.POST as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/approve$/, keys: ['id', 'fixId'], handler: fixApprove.POST as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/dismiss$/, keys: ['id', 'fixId'], handler: fixDismiss.POST as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/stage$/, keys: ['id', 'fixId'], handler: fixStage.POST as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/ship$/, keys: ['id', 'fixId'], handler: fixShip.POST as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/publish$/, keys: ['id', 'fixId'], handler: fixPublish.POST as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/verify$/, keys: ['id', 'fixId'], handler: fixVerify.POST as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/recheck$/, keys: ['id', 'fixId'], handler: fixRecheck.POST as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/brands\/([^/]+)\/fixes\/([^/]+)\/revert$/, keys: ['id', 'fixId'], handler: fixRevert.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/notifications$/, keys: [], handler: notificationsRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/notifications\/read$/, keys: [], handler: notificationsReadRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/activity-logs$/, keys: [], handler: activityRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/team$/, keys: [], handler: teamRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/geo-audits$/, keys: [], handler: geoAuditsRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/geo-audits$/, keys: [], handler: geoAuditsRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/geo-audits\/([^/]+)$/, keys: ['id'], handler: geoAuditRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/geo-audits\/([^/]+)$/, keys: ['id'], handler: geoAuditRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/nap-audits$/, keys: [], handler: napAuditsRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/nap-audits$/, keys: [], handler: napAuditsRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/nap-audits\/([^/]+)$/, keys: ['id'], handler: napAuditRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/nap-audits\/([^/]+)$/, keys: ['id'], handler: napAuditRoute.POST as unknown as Handler },
  { method: 'PATCH', pattern: /^\/api\/nap-audits\/([^/]+)$/, keys: ['id'], handler: napAuditRoute.PATCH as unknown as Handler },
  { method: 'PATCH', pattern: /^\/api\/rank-tracking\/keywords$/, keys: [], handler: rtKeywordsRoute.PATCH as unknown as Handler },
  { method: 'DELETE', pattern: /^\/api\/rank-tracking\/keywords$/, keys: [], handler: rtKeywordsRoute.DELETE as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/rank-tracking\/keywords\/([^/]+)\/history$/, keys: ['id'], handler: rtHistoryRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/rank\/keywords\/recheck$/, keys: [], handler: rtRecheckRoute.POST as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/rank-tracking\/locations$/, keys: [], handler: rtLocationsRoute.GET as unknown as Handler },
  { method: 'GET', pattern: /^\/api\/rank-tracking\/alerts$/, keys: [], handler: rtAlertsRoute.GET as unknown as Handler },
  { method: 'POST', pattern: /^\/api\/rank-tracking\/alerts$/, keys: [], handler: rtAlertsRoute.POST as unknown as Handler },
  { method: 'DELETE', pattern: /^\/api\/rank-tracking\/alerts\/([^/]+)$/, keys: ['id'], handler: rtAlertRoute.DELETE as unknown as Handler },
  { method: 'DELETE', pattern: /^\/api\/rank-tracking\/websites\/([^/]+)$/, keys: ['id'], handler: rtWebsiteRoute.DELETE as unknown as Handler },
];

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS_HEADERS, ...headers } });
}

/** 401 that points OAuth clients at our metadata (RFC 9728) so they can start the login flow. */
function unauthorized(request: Request, message: string, invalidToken: boolean) {
  const meta = `${issuerFor(request)}/.well-known/oauth-protected-resource`;
  return json(
    { jsonrpc: '2.0', id: null, error: { code: -32001, message } },
    401,
    { 'WWW-Authenticate': `Bearer realm="livesov", resource_metadata="${meta}"${invalidToken ? ', error="invalid_token"' : ''}` },
  );
}

function readKey(request: Request): string {
  const auth = request.headers.get('authorization') || '';
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return (request.headers.get('x-api-key') || '').trim();
}

function makeContext(request: Request, owner: { userId: string; email: string; role: string | null; plan: string | null }): McpContext {
  const origin = new URL(request.url).origin;
  const token = signAccessToken({ id: owner.userId, email: owner.email, role: owner.role || undefined, plan: owner.plan || undefined });
  const forwarded = request.headers.get('x-forwarded-for') || getClientIp(request);
  return {
    async api(method, path, body) {
      const [pathname, search = ''] = path.split('?');
      const route = ROUTES.find(r => r.method === method && r.pattern.test(pathname));
      if (!route) return { status: 404, data: { error: 'Not available over MCP' } };
      const m = pathname.match(route.pattern)!;
      const params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      // NextRequest, so handlers that read request.nextUrl work too.
      const req = new NextRequest(`${origin}${pathname}${search ? `?${search}` : ''}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-forwarded-for': forwarded,
          'x-livesov-client': 'mcp',
        },
        body: method === 'GET' || (method === 'DELETE' && body === undefined) ? undefined : JSON.stringify(body ?? {}),
      });
      const res = await route.handler(req, { params: Promise.resolve(params) });
      let data: unknown = null;
      try { data = await res.json(); } catch { /* empty body */ }
      return { status: res.status, data };
    },
  };
}

export async function POST(request: Request) {
  const key = readKey(request);
  if (!key) return unauthorized(request, 'Sign in required. Connect Livesov from your AI app, or send a personal API key as "Authorization: Bearer <key>" (create one under Account & Plan).', false);
  const owner = key.startsWith('lsva_')
    ? await resolveAccessToken(key).then(o => o && { ...o, keyId: `oauth:${o.tokenId}` }).catch(() => null)
    : await resolveApiKey(key).catch(() => null);
  if (!owner) return unauthorized(request, 'This key or sign-in is not valid any more. Reconnect Livesov, or create a new API key under Account & Plan.', true);
  if (!owner.emailVerified) return unauthorized(request, 'Verify your email address in Livesov before using the API.', true);

  const rl = await rateLimit(`mcp:${owner.keyId}`, 60_000, 120).catch(() => ({ allowed: true, retryAfter: 0 }));
  if (!rl.allowed) {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many requests. Slow down and retry shortly.' } }, 429, { 'Retry-After': String(rl.retryAfter) });
  }

  let body: unknown;
  try { body = await request.json(); } catch { return json(parseError(), 400); }

  const out = await handleBody(body, TOOLS, makeContext(request, owner));
  if (out == null) return new Response(null, { status: 202, headers: CORS_HEADERS });
  return json(out);
}

/** No server-initiated stream: this server answers every request inline. */
export async function GET() {
  return json({ name: SERVER_INFO.title, transport: 'streamable-http', docs: 'POST JSON-RPC with Authorization: Bearer <Livesov API key>' }, 405, { Allow: 'POST' });
}

/** Stateless: there is no session to end. */
export async function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', ...CORS_HEADERS } });
}

export function OPTIONS() { return preflight(); }
