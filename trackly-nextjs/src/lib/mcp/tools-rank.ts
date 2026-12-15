/**
 * More Livesov MCP tools for Google rank tracking: keyword history,
 * editing, removing and rechecking keywords, rank alerts, locations and
 * removing a tracked website. Keywords can be named by id or by text.
 */

import { ToolError, textResult, type ToolDef } from './protocol';
import { type McpContext, WEBSITE, apiError, resolveWebsiteId, rankText } from './helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */

const enc = encodeURIComponent;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(s => s.trim()).filter(Boolean) : []);

const KEYWORD_PICK = {
  website: WEBSITE,
  keyword_ids: { type: 'array', items: { type: 'string' }, description: 'Keyword ids from get_rank_positions.' },
  keywords: { type: 'array', items: { type: 'string' }, description: 'Or the keyword texts (exact, case ignored) on the website.' },
};

const RULE_TYPES = ['changes_by', 'enters_top', 'leaves_top', 'gains', 'loses', 'new_best', 'new_worst', 'ai_mentioned'];

/** Keyword ids from ids or texts; texts are matched on one website. */
async function pickKeywords(ctx: McpContext, args: Record<string, unknown>): Promise<{ ids: string[]; websiteId: string | null }> {
  const ids = strList(args.keyword_ids);
  const texts = strList(args.keywords).map(t => t.toLowerCase());
  if (!ids.length && !texts.length) throw new ToolError('Pass keyword_ids or keywords.');
  if (!texts.length) return { ids, websiteId: null };
  const websiteId = await resolveWebsiteId(ctx, args.website);
  const res = await ctx.api('GET', `/api/rank-tracking/websites/${enc(websiteId)}`);
  if (res.status !== 200) apiError(res, 'Could not load the website\'s keywords.');
  const rows: any[] = res.data?.keywords || [];
  const found = rows.filter(k => texts.includes(String(k.keyword).toLowerCase()));
  const missing = texts.filter(t => !found.some(k => String(k.keyword).toLowerCase() === t));
  if (missing.length && !found.length) throw new ToolError(`Not tracked on ${res.data?.website?.domain || 'that website'}: ${missing.join(', ')}.`);
  return { ids: [...new Set([...ids, ...found.map(k => String(k.id))])], websiteId };
}

export const RANK_TOOLS: ToolDef<McpContext>[] = [
  {
    name: 'get_rank_history',
    title: 'Get keyword rank history',
    description: 'Every Google position check for one keyword over a range, with best and worst rank.',
    inputSchema: {
      type: 'object',
      properties: {
        website: WEBSITE,
        keyword_id: { type: 'string', description: 'Keyword id from get_rank_positions.' },
        keyword: { type: 'string', description: 'Or the keyword text on the website.' },
        range: { type: 'string', enum: ['30', '90', '365', 'all'], default: '30', description: 'Days.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const { ids } = await pickKeywords(ctx, { website: args.website, keyword_ids: str(args.keyword_id) ? [str(args.keyword_id)] : [], keywords: str(args.keyword) ? [str(args.keyword)] : [] });
      const range = ['30', '90', '365'].includes(str(args.range)) ? str(args.range) : str(args.range) === 'all' ? 'all' : '30';
      const res = await ctx.api('GET', `/api/rank-tracking/keywords/${enc(ids[0])}/history?range=${range}`);
      if (res.status === 404) throw new ToolError('That keyword is not tracked on this account.');
      if (res.status !== 200) apiError(res, 'Could not load rank history.');
      const d = res.data || {};
      const points = (d.points || []).map((p: any) => ({ at: p.at, rank: p.rank }));
      return textResult(
        `${points.length} check(s), best ${rankText(d.best)}, worst ${d.worst == null ? 'not ranking at some point' : `#${d.worst}`} (top ${d.depth} checked).` +
          (points.length ? '\n' + points.slice(-40).map((p: any) => `- ${p.at.slice(0, 10)}: ${rankText(p.rank)}`).join('\n') : ''),
        { keywordId: ids[0], best: d.best ?? null, worst: d.worst ?? null, depth: d.depth ?? null, points },
      );
    },
  },
  {
    name: 'update_rank_keywords',
    title: 'Change tracked keywords',
    description: 'Changes settings of tracked keywords: star them, move them to a group, change location, device, frequency or depth. A location or device change queues a fresh check.',
    inputSchema: {
      type: 'object',
      properties: {
        ...KEYWORD_PICK,
        starred: { type: 'boolean' },
        group: { type: 'string', description: 'Group name to put them in (created if new).' },
        location: { type: 'string', description: 'Like "Bristol, England, United Kingdom" (see search_rank_locations).' },
        device: { type: 'string', enum: ['desktop', 'mobile'] },
        frequency: { type: 'string', enum: ['weekly', 'daily'] },
        depth: { type: 'integer', enum: [30, 100] },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async handler(args, ctx) {
      const body: Record<string, unknown> = {};
      if (typeof args.starred === 'boolean') body.starred = args.starred;
      if (str(args.group)) body.groupName = str(args.group);
      if (str(args.location)) body.locationName = str(args.location);
      if (args.device === 'desktop' || args.device === 'mobile') body.device = args.device;
      if (args.frequency === 'weekly' || args.frequency === 'daily') body.frequency = args.frequency;
      if (Number(args.depth) === 30 || Number(args.depth) === 100) body.depth = Number(args.depth);
      if (!Object.keys(body).length) throw new ToolError('Pass at least one setting to change.');
      const { ids } = await pickKeywords(ctx, args);
      const res = await ctx.api('PATCH', '/api/rank-tracking/keywords', { ids, ...body });
      if (res.status !== 200) apiError(res, 'Could not update the keywords.');
      return textResult(`Updated ${ids.length} keyword(s): ${Object.keys(body).join(', ')}.`, { ids, updated: Object.keys(body) });
    },
  },
  {
    name: 'remove_rank_keywords',
    title: 'Stop tracking keywords',
    description: 'Stops tracking keywords on Google and deletes their rank history. Cannot be undone.',
    inputSchema: { type: 'object', properties: { ...KEYWORD_PICK }, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const { ids } = await pickKeywords(ctx, args);
      const res = await ctx.api('DELETE', '/api/rank-tracking/keywords', { ids });
      if (res.status !== 200) apiError(res, 'Could not remove the keywords.');
      return textResult(`Removed ${res.data?.deleted ?? ids.length} keyword(s).`, { removed: res.data?.deleted ?? ids.length });
    },
  },
  {
    name: 'recheck_rank_keywords',
    title: 'Recheck keyword positions now',
    description: 'Queues an immediate Google check for keywords (for example ones that show an error). Uses rank tracking credits.',
    inputSchema: { type: 'object', properties: { ...KEYWORD_PICK }, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const { ids } = await pickKeywords(ctx, args);
      const res = await ctx.api('POST', '/api/rank/keywords/recheck', { ids });
      if (res.status === 429) throw new ToolError('Too many rechecks this hour. Try again later.');
      if (res.status !== 200) apiError(res, 'Could not queue the recheck.');
      return textResult(`Queued ${res.data?.queued ?? 0} keyword(s) for a fresh check. Results arrive within about 10 minutes.`, { queued: res.data?.queued ?? 0 });
    },
  },
  {
    name: 'search_rank_locations',
    title: 'Search rank tracking locations',
    description: 'Finds Google locations (cities, regions, countries) to track keywords from.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 2 } }, required: ['query'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const q = str(args.query);
      if (q.length < 2) throw new ToolError('query needs at least 2 characters.');
      const res = await ctx.api('GET', `/api/rank-tracking/locations?q=${enc(q)}`);
      if (res.status !== 200) apiError(res, 'Could not search locations.');
      const locations = (res.data?.locations || []).map((l: any) => ({ name: l.name, type: l.type, code: l.code }));
      return textResult(locations.length ? locations.map((l: any) => `- ${l.name} (${l.type})`).join('\n') : 'No matching locations.', { locations });
    },
  },
  {
    name: 'list_rank_alerts',
    title: 'List rank alerts',
    description: 'Google rank alert rules and the latest alerts they sent.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(_args, ctx) {
      const res = await ctx.api('GET', '/api/rank-tracking/alerts');
      if (res.status !== 200) apiError(res, 'Could not load rank alerts.');
      const rules = (res.data?.rules || []).map((r: any) => ({ id: r.id, rule: r.label, type: r.type, threshold: r.threshold, website: r.domain || 'all websites', group: r.groupName || null, starredOnly: !!r.starredOnly, channels: r.channels }));
      const log = (res.data?.log || []).slice(0, 15).map((l: any) => ({ message: l.message, at: l.createdAt }));
      return textResult(
        (rules.length ? `${rules.length} rule(s):\n${rules.map((r: any) => `- ${r.rule} on ${r.website} -> ${(r.channels || []).join(', ')} (id ${r.id})`).join('\n')}` : 'No rank alert rules.') +
          (log.length ? `\nRecent alerts:\n${log.map((l: any) => `- ${l.at}: ${l.message}`).join('\n')}` : ''),
        { rules, recentAlerts: log, slackConnected: !!res.data?.slackConnected },
      );
    },
  },
  {
    name: 'create_rank_alert',
    title: 'Create a rank alert',
    description: 'Adds a Google rank alert. Types: changes_by N places, enters_top N, leaves_top N, gains N, loses N (all need threshold 1-100), new_best, new_worst, ai_mentioned. Sent by email, Slack or to the client.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: RULE_TYPES },
        threshold: { type: 'integer', minimum: 1, maximum: 100 },
        website: { type: 'string', description: 'Only this website (id or domain). Default all websites.' },
        starred_only: { type: 'boolean', default: false },
        channels: { type: 'array', items: { type: 'string', enum: ['email', 'slack', 'client'] }, default: ['email'] },
      },
      required: ['type'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler(args, ctx) {
      const type = str(args.type);
      if (!RULE_TYPES.includes(type)) throw new ToolError(`type must be one of ${RULE_TYPES.join(', ')}.`);
      const websiteId = str(args.website) ? await resolveWebsiteId(ctx, args.website) : null;
      const channels = strList(args.channels).length ? strList(args.channels) : ['email'];
      const res = await ctx.api('POST', '/api/rank-tracking/alerts', { type, threshold: args.threshold, websiteId, starredOnly: args.starred_only === true, channels });
      if (res.status !== 200) apiError(res, 'Could not create the rank alert.');
      return textResult(`Rank alert created: ${res.data?.label} (id ${res.data?.id}).`, { id: res.data?.id, rule: res.data?.label });
    },
  },
  {
    name: 'delete_rank_alert',
    title: 'Delete a rank alert',
    description: 'Deletes a Google rank alert rule.',
    inputSchema: { type: 'object', properties: { alert_id: { type: 'string', description: 'id from list_rank_alerts' } }, required: ['alert_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const id = str(args.alert_id);
      if (!id) throw new ToolError('alert_id is required.');
      const res = await ctx.api('DELETE', `/api/rank-tracking/alerts/${enc(id)}`);
      if (res.status !== 200) apiError(res, 'Could not delete the rank alert.');
      return textResult(`Rank alert ${id} deleted.`, { id, deleted: true });
    },
  },
  {
    name: 'remove_rank_website',
    title: 'Stop tracking a website',
    description: 'Stops Google rank tracking for a whole website and deletes its keywords and history. Cannot be undone. Pass confirm: true.',
    inputSchema: {
      type: 'object',
      properties: { website: WEBSITE, confirm: { type: 'boolean', description: 'Must be true.' } },
      required: ['website', 'confirm'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler(args, ctx) {
      if (args.confirm !== true) throw new ToolError('Pass confirm: true to remove the website. This cannot be undone.');
      const id = await resolveWebsiteId(ctx, args.website);
      const res = await ctx.api('DELETE', `/api/rank-tracking/websites/${enc(id)}`);
      if (res.status !== 200) apiError(res, 'Could not remove the website.');
      return textResult(`Stopped tracking ${str(args.website)}.`, { websiteId: id, removed: true });
    },
  },
];
