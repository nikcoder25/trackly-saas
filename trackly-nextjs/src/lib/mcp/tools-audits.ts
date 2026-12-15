/**
 * Livesov MCP tools for Regional (GEO) audits, which ask AI engines the
 * brand's questions from several regions, and NAP citation audits, which
 * check a business's name, address and phone across listing sites.
 */

import { ToolError, textResult, type ToolDef } from './protocol';
import { type McpContext, BRAND_ID, apiError, resolveBrandId } from './helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */

const enc = encodeURIComponent;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(s => s.trim()).filter(Boolean) : []);
const READ = { readOnlyHint: true, openWorldHint: false } as const;
const AUDIT_ID = { type: 'string', description: 'Audit id from the list tool.' };

export const AUDIT_TOOLS: ToolDef<McpContext>[] = [
  /* ─── Regional (GEO) audits ─── */
  {
    name: 'list_regional_audits',
    title: 'List regional AI audits',
    description: 'Regional audits on this account: which regions and questions were asked, status and how often the brand was named.',
    inputSchema: { type: 'object', properties: { brand_id: { type: 'string', description: 'Only audits for this brand.' } }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const res = await ctx.api('GET', '/api/geo-audits');
      if (res.status !== 200) apiError(res, 'Could not load regional audits.');
      const audits = (res.data?.audits || [])
        .filter((a: any) => !str(args.brand_id) || a.brandId === str(args.brand_id))
        .map((a: any) => ({ id: a.id, brandId: a.brandId, regions: a.regions, questions: a.promptsCount, status: a.status, mentionRate: a.mentionRate, answersIn: a.received, answersExpected: a.totalExpected, createdAt: a.createdAt }));
      return textResult(
        audits.length ? audits.map((a: any) => `- ${a.id}: ${a.regions.join(', ')}, ${a.questions} question(s), ${a.status}${a.mentionRate != null ? `, named in ${a.mentionRate}%` : ''} (${a.createdAt})`).join('\n') : 'No regional audits yet.',
        { audits },
      );
    },
  },
  {
    name: 'start_regional_audit',
    title: 'Start a regional AI audit',
    description: 'Asks AI engines the given questions as if from each region (like "Austin, Texas" or "Germany") to see where the brand is named. Spends scan credits (regions x questions x engines) and the plan\'s monthly audit allowance, so only call it when the user asks.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        regions: { type: 'array', items: { type: 'string' }, minItems: 1 },
        questions: { type: 'array', items: { type: 'string' }, description: 'Questions to ask. Defaults to the brand\'s first 5 tracked questions.' },
      },
      required: ['regions'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const regions = strList(args.regions);
      if (!regions.length) throw new ToolError('Pass at least one region.');
      const id = await resolveBrandId(ctx, args.brand_id);
      let prompts = strList(args.questions);
      if (!prompts.length) {
        const b = await ctx.api('GET', `/api/brands/${enc(id)}`);
        if (b.status !== 200) apiError(b, 'Could not load the brand.');
        prompts = (b.data?.brand?.queries || []).slice(0, 5);
        if (!prompts.length) throw new ToolError('The brand has no tracked questions. Pass questions.');
      }
      const res = await ctx.api('POST', '/api/geo-audits', { brandId: id, regions, prompts });
      if (res.status !== 201 && res.status !== 200) apiError(res, 'Could not start the audit.');
      const d = res.data || {};
      return textResult(`Regional audit ${d.id} queued: ${regions.length} region(s), ${d.promptsCount} question(s), ${d.totalExpected} answers. Check it with get_regional_audit.`, { auditId: d.id, regions, questions: prompts, expectedAnswers: d.totalExpected });
    },
  },
  {
    name: 'get_regional_audit',
    title: 'Get a regional AI audit',
    description: 'Status and results of a regional audit: per region, how many answers named the brand, plus the answers themselves.',
    inputSchema: {
      type: 'object',
      properties: { audit_id: AUDIT_ID, include_answers: { type: 'boolean', default: false, description: 'Include answer excerpts.' } },
      required: ['audit_id'],
      additionalProperties: false,
    },
    annotations: READ,
    async handler(args, ctx) {
      const auditId = str(args.audit_id);
      if (!auditId) throw new ToolError('audit_id is required.');
      const res = await ctx.api('GET', `/api/geo-audits/${enc(auditId)}`);
      if (res.status === 404) throw new ToolError('No regional audit with that id on this account.');
      if (res.status !== 200) apiError(res, 'Could not load the audit.');
      const a = res.data?.audit || {};
      const results: any[] = res.data?.results || [];
      const byRegion = new Map<string, { answers: number; named: number }>();
      for (const r of results) {
        if (r.error) continue;
        const e = byRegion.get(r.region) || { answers: 0, named: 0 };
        e.answers++; if (r.mentioned) e.named++;
        byRegion.set(r.region, e);
      }
      const regions = [...byRegion.entries()].map(([region, e]) => ({ region, answers: e.answers, named: e.named, rate: e.answers ? Math.round((e.named / e.answers) * 100) : 0 }));
      const answers = args.include_answers === true
        ? results.slice(0, 60).map(r => ({ region: r.region, question: r.promptText, engine: r.platform, named: !!r.mentioned, excerpt: String(r.response || '').slice(0, 300), error: r.error || null }))
        : undefined;
      return textResult(
        `Audit ${auditId}: ${a.status}, ${a.received ?? 0} of ${a.totalExpected ?? '?'} answers, named ${a.mentionsCount ?? 0} time(s).` +
          (regions.length ? '\n' + regions.map(r => `- ${r.region}: named in ${r.named} of ${r.answers} (${r.rate}%)`).join('\n') : '') +
          (a.error ? `\nError: ${a.error}` : ''),
        { audit: a, regions, ...(answers ? { answers } : {}) },
      );
    },
  },
  {
    name: 'cancel_regional_audit',
    title: 'Cancel a regional AI audit',
    description: 'Stops a queued or running regional audit.',
    inputSchema: { type: 'object', properties: { audit_id: AUDIT_ID }, required: ['audit_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const auditId = str(args.audit_id);
      if (!auditId) throw new ToolError('audit_id is required.');
      const res = await ctx.api('POST', `/api/geo-audits/${enc(auditId)}?action=cancel`, {});
      if (res.status !== 200) apiError(res, 'Could not cancel the audit.');
      return textResult(`Regional audit ${auditId} cancelled.`, { id: auditId, status: 'cancelled' });
    },
  },

  /* ─── NAP citation audits ─── */
  {
    name: 'list_nap_audits',
    title: 'List NAP citation audits',
    description: 'A brand\'s NAP (name, address, phone) citation audits with score, status and schedule.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('GET', `/api/nap-audits?brandId=${enc(id)}`);
      if (res.status !== 200) apiError(res, 'Could not load NAP audits.');
      const audits = (res.data?.audits || []).map((a: any) => ({ id: a.id, brandId: a.brandId, label: a.label, business: a.canonical?.name, status: a.status, score: a.score, schedule: a.schedule, summary: a.summary, lastRunAt: a.lastRunAt }));
      return textResult(
        audits.length ? audits.map((a: any) => `- ${a.label} (id ${a.id}): ${a.status}${a.score != null ? `, score ${a.score}` : ''}${a.summary ? `, ${a.summary.withIssues} with issues of ${a.summary.total}` : ''}, schedule ${a.schedule}`).join('\n') : 'No NAP audits yet.',
        { audits },
      );
    },
  },
  {
    name: 'start_nap_audit',
    title: 'Start a NAP citation audit',
    description: 'Checks the business\'s name, address, phone and website link on each listing URL given (Yelp, directories and so on) against the true details, and flags mismatches, dead links and duplicates.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        label: { type: 'string', description: 'Client or audit name.' },
        business: {
          type: 'object',
          properties: {
            name: { type: 'string' }, phone: { type: 'string' }, street: { type: 'string' }, suite: { type: 'string' },
            city: { type: 'string' }, region: { type: 'string' }, postcode: { type: 'string' },
            country: { type: 'string', description: 'Two-letter code, like US.' }, website: { type: 'string' },
          },
          required: ['name'],
          additionalProperties: false,
        },
        urls: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Citation / listing URLs to check.' },
      },
      required: ['business', 'urls'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const business = (args.business && typeof args.business === 'object' ? args.business : {}) as Record<string, unknown>;
      if (!str(business.name)) throw new ToolError('business.name is required.');
      const urls = strList(args.urls);
      if (!urls.length) throw new ToolError('Pass at least one citation URL.');
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('POST', '/api/nap-audits', { brandId: id, label: str(args.label) || str(business.name), canonical: business, urls });
      if (res.status !== 201 && res.status !== 200) apiError(res, 'Could not start the NAP audit.');
      const a = res.data?.audit || {};
      return textResult(`NAP audit ${a.id} started for ${urls.length} URL(s). Check it with get_nap_audit.`, { auditId: a.id, status: a.status, urls: urls.length });
    },
  },
  {
    name: 'get_nap_audit',
    title: 'Get a NAP citation audit',
    description: 'Results of a NAP audit: overall score, per-URL mismatches (wrong phone, wrong address and so on), dead links, missing website links and duplicate listings.',
    inputSchema: {
      type: 'object',
      properties: { audit_id: AUDIT_ID, issues_only: { type: 'boolean', default: true } },
      required: ['audit_id'],
      additionalProperties: false,
    },
    annotations: READ,
    async handler(args, ctx) {
      const auditId = str(args.audit_id);
      if (!auditId) throw new ToolError('audit_id is required.');
      const res = await ctx.api('GET', `/api/nap-audits/${enc(auditId)}`);
      if (res.status === 404) throw new ToolError('No NAP audit with that id on this account.');
      if (res.status !== 200) apiError(res, 'Could not load the NAP audit.');
      const a = res.data?.audit || {};
      const all = (a.results || []).map((r: any) => ({
        url: r.url, reachable: !!r.reachable, matchScore: r.matchScore ?? null, issues: r.tags || [], error: r.error || null,
        linksToWebsite: r.backlink ? !!r.backlink.found : null,
      }));
      const rows = args.issues_only === false ? all : all.filter((r: any) => !r.reachable || r.issues.length);
      const s = a.summary || {};
      return textResult(
        `${a.label}: ${a.status}${a.score != null ? `, score ${a.score}` : ''}. ${s.total ?? all.length} URL(s): ${s.clean ?? '?'} clean, ${s.withIssues ?? '?'} with issues, ${s.deadLinks ?? 0} dead, ${s.duplicateListings ?? 0} duplicate(s).` +
          (rows.length ? '\n' + rows.slice(0, 50).map((r: any) => `- ${r.url}: ${r.reachable ? r.issues.join(', ') || 'ok' : `unreachable${r.error ? ` (${r.error})` : ''}`}`).join('\n') : ''),
        { id: a.id, label: a.label, status: a.status, score: a.score ?? null, schedule: a.schedule, summary: a.summary || null, duplicates: a.duplicates || [], results: rows },
      );
    },
  },
  {
    name: 'rerun_nap_audit',
    title: 'Re-run a NAP audit',
    description: 'Runs a NAP audit again on the same URLs, for example after listings were corrected.',
    inputSchema: { type: 'object', properties: { audit_id: AUDIT_ID }, required: ['audit_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const auditId = str(args.audit_id);
      if (!auditId) throw new ToolError('audit_id is required.');
      const res = await ctx.api('POST', `/api/nap-audits/${enc(auditId)}`, {});
      if (res.status !== 200) apiError(res, 'Could not re-run the audit.');
      return textResult(`NAP audit ${auditId} is running again. Check it with get_nap_audit.`, { id: auditId, status: res.data?.audit?.status || 'running' });
    },
  },
  {
    name: 'set_nap_audit_schedule',
    title: 'Schedule a NAP audit',
    description: 'Re-runs a NAP audit automatically weekly or monthly, or turns that off.',
    inputSchema: {
      type: 'object',
      properties: { audit_id: AUDIT_ID, schedule: { type: 'string', enum: ['off', 'weekly', 'monthly'] } },
      required: ['audit_id', 'schedule'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const auditId = str(args.audit_id);
      const schedule = str(args.schedule);
      if (!auditId || !['off', 'weekly', 'monthly'].includes(schedule)) throw new ToolError('audit_id and schedule (off, weekly, monthly) are required.');
      const res = await ctx.api('PATCH', `/api/nap-audits/${enc(auditId)}`, { schedule });
      if (res.status !== 200) apiError(res, 'Could not update the schedule.');
      return textResult(`NAP audit ${auditId} schedule set to ${schedule}.`, { id: auditId, schedule });
    },
  },
];
