/**
 * Livesov MCP tools for the Fix Engine: site scans that detect fixes, the
 * fix list, each fix's lifecycle (generate, approve, stage, ship, verify,
 * revert) and the brand's automation settings.
 */

import { ToolError, textResult, type ToolDef } from './protocol';
import { type McpContext, BRAND_ID, apiError, resolveBrandId } from './helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */

const enc = encodeURIComponent;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const FIX_STATUSES = ['detected', 'generating', 'generated', 'preview_ready', 'approved', 'shipping', 'staged', 'shipped', 'verified', 'failed', 'reverted', 'dismissed'];
const FIX_ACTIONS = ['generate', 'approve', 'dismiss', 'restore', 'stage', 'ship', 'publish', 'verify', 'recheck', 'revert'] as const;
const ACTION_ROUTE: Record<string, string> = { restore: 'dismiss' };
const ACTION_DONE: Record<string, string> = {
  generate: 'generated', approve: 'approved', dismiss: 'dismissed', restore: 'restored', stage: 'staged as a preview',
  ship: 'shipped', publish: 'published', verify: 'verified', recheck: 'rechecked', revert: 'reverted',
};

function fixBrief(f: any) {
  return {
    id: f.id, module: f.moduleKey, status: f.status, severity: f.severity, summary: f.summary, page: f.targetUrl || null,
    channel: f.channel, scoreBefore: f.scoreBefore ?? null, scoreAfter: f.scoreAfter ?? null, note: f.note || null,
    assignee: f.assignee || null, previewUrl: f.previewUrl || null, archived: !!f.archivedAt, error: f.error || null, updatedAt: f.updatedAt,
  };
}

export const FIX_TOOLS: ToolDef<McpContext>[] = [
  {
    name: 'list_fixes',
    title: 'List website fixes',
    description: 'The Fix Engine\'s list of website changes that help AI engines and Google understand the brand (titles, meta, schema, llms.txt, FAQ and so on), with status, severity and page. Also returns the available scan modules and the site\'s GEO health score.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        status: { type: 'string', enum: FIX_STATUSES },
        module: { type: 'string', description: 'Module key from the catalog, like title or schema.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 40 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const p = new URLSearchParams();
      if (str(args.status)) p.set('status', str(args.status));
      if (str(args.module)) p.set('module', str(args.module));
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/fixes${p.toString() ? `?${p}` : ''}`);
      if (res.status !== 200) apiError(res, 'Could not load fixes.');
      const d = res.data || {};
      const all = (d.fixes || []).map(fixBrief);
      const fixes = all.slice(0, Number(args.limit) || 40);
      const modules = (d.catalog || []).map((m: any) => ({ key: m.key, title: m.title, available: !!m.available, costCredits: m.cost }));
      const health = d.health && typeof d.health === 'object' ? d.health.score ?? null : d.health ?? null;
      const head = d.enabled === false ? 'The Fix Engine is not on this plan (Starter and above). ' : '';
      return textResult(
        `${head}${all.length} fix(es)${health != null ? `, GEO health ${health}` : ''}.` +
          (fixes.length ? '\n' + fixes.map((f: any) => `- [${f.severity}] ${f.summary} (id ${f.id}, ${f.module}, ${f.status})${f.page ? ` ${f.page}` : ''}`).join('\n') : ' Run scan_for_fixes to find some.') +
          (all.length > fixes.length ? `\n(${all.length - fixes.length} more not shown.)` : ''),
        { enabled: d.enabled !== false, plan: d.plan || null, health, total: all.length, fixes, modules },
      );
    },
  },
  {
    name: 'get_fix',
    title: 'Get a fix',
    description: 'One fix in full: what was detected, the generated change, a before/after preview and its event history.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID, fix_id: { type: 'string' } }, required: ['fix_id'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const fixId = str(args.fix_id);
      if (!fixId) throw new ToolError('fix_id is required.');
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/fixes/${enc(fixId)}`);
      if (res.status === 404) throw new ToolError('No fix with that id for this brand. Call list_fixes.');
      if (res.status !== 200) apiError(res, 'Could not load the fix.');
      const f = res.data?.fix || {};
      const out = {
        ...fixBrief(f), detected: f.detected || null, generated: f.generated || null, liveCheck: f.liveCheck || null,
        preview: res.data?.preview || null,
        events: (res.data?.events || []).slice(0, 20).map((e: any) => ({ type: e.type || e.event, at: e.createdAt || e.created_at, detail: e.detail || e.message || null })),
      };
      return textResult(
        `${out.summary} (${out.module}, ${out.status}, ${out.severity})${out.page ? ` on ${out.page}` : ''}.\n` +
          (out.generated ? `Generated change: ${JSON.stringify(out.generated).slice(0, 800)}` : 'No change generated yet. Use fix_action with action generate.'),
        out,
      );
    },
  },
  {
    name: 'scan_for_fixes',
    title: 'Scan the website for fixes',
    description: 'Crawls the brand\'s website and detects fixes. Optionally limit to some module keys (from list_fixes). Returns a batch id; check it with get_fix_scan_status.',
    inputSchema: {
      type: 'object',
      properties: { brand_id: BRAND_ID, modules: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const modules = Array.isArray(args.modules) ? args.modules.filter((m): m is string => typeof m === 'string') : undefined;
      const res = await ctx.api('POST', `/api/brands/${enc(id)}/fixes`, modules?.length ? { modules } : {});
      if (res.status !== 200 && res.status !== 202) apiError(res, 'Could not start the scan.');
      const d = res.data || {};
      return textResult(`Fix scan queued (batch ${d.batchId}) for ${(d.modules || []).length} module(s). Check it with get_fix_scan_status.`, { batchId: d.batchId, modules: d.modules || [] });
    },
  },
  {
    name: 'get_fix_scan_status',
    title: 'Get fix scan status',
    description: 'Progress of a website fix scan started with scan_for_fixes.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID, batch_id: { type: 'string' } }, required: ['batch_id'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const batchId = str(args.batch_id);
      if (!batchId) throw new ToolError('batch_id is required.');
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/fixes/batches/${enc(batchId)}`);
      if (res.status === 404) throw new ToolError('No scan with that batch id for this brand.');
      if (res.status !== 200) apiError(res, 'Could not load the scan.');
      const b = res.data?.batch || {};
      const out = { batchId, status: b.status, received: b.received ?? 0, expected: b.totalExpected ?? null, error: b.error || null, completedAt: b.completedAt || null };
      return textResult(
        b.status === 'done' ? 'Fix scan finished. Call list_fixes.' : b.status === 'failed' ? `Fix scan failed: ${out.error}.` : `Fix scan ${b.status}: ${out.received}${out.expected ? ` of ${out.expected}` : ''} checks done.`,
        out,
      );
    },
  },
  {
    name: 'fix_action',
    title: 'Act on a fix',
    description: 'Moves a fix through its lifecycle. generate: write the change (optional instruction; uses quota credits for AI modules). approve: accept it. stage: push it as a draft preview to the connected site. ship / publish: make it live on the connected site. verify: check the live page shows it. recheck: re-measure its effect. revert: undo a shipped fix. dismiss / restore: hide or bring back a fix. ship, publish and revert change the live website, so only do them when the user asks.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        fix_id: { type: 'string' },
        action: { type: 'string', enum: [...FIX_ACTIONS] },
        instruction: { type: 'string', description: 'For generate: extra guidance, like "mention free quotes".' },
      },
      required: ['fix_id', 'action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const fixId = str(args.fix_id);
      const action = str(args.action);
      if (!fixId) throw new ToolError('fix_id is required.');
      if (!(FIX_ACTIONS as readonly string[]).includes(action)) throw new ToolError(`action must be one of ${FIX_ACTIONS.join(', ')}.`);
      const id = await resolveBrandId(ctx, args.brand_id);
      const body: Record<string, unknown> = {};
      if (action === 'generate' && str(args.instruction)) body.instruction = str(args.instruction);
      if (action === 'restore') body.restore = true;
      const res = await ctx.api('POST', `/api/brands/${enc(id)}/fixes/${enc(fixId)}/${ACTION_ROUTE[action] || action}`, body);
      if (res.status === 404) throw new ToolError('No fix with that id for this brand. Call list_fixes.');
      if (res.status !== 200) apiError(res, `Could not ${action} the fix.`);
      const f = res.data?.fix || {};
      return textResult(`Fix ${fixId} ${ACTION_DONE[action]}. Status now ${f.status || 'updated'}.${f.previewUrl ? ` Preview: ${f.previewUrl}` : ''}`, fixBrief(f));
    },
  },
  {
    name: 'update_fix',
    title: 'Update a fix',
    description: 'Adds a note, sets an assignee, or archives / unarchives a live fix.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        fix_id: { type: 'string' },
        note: { type: 'string' },
        assignee: { type: 'string' },
        archived: { type: 'boolean', description: 'Only for shipped or verified fixes.' },
      },
      required: ['fix_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const fixId = str(args.fix_id);
      if (!fixId) throw new ToolError('fix_id is required.');
      const body: Record<string, unknown> = {};
      if (typeof args.note === 'string') body.note = args.note;
      if (typeof args.assignee === 'string') body.assignee = args.assignee;
      if (typeof args.archived === 'boolean') body.archived = args.archived;
      if (!Object.keys(body).length) throw new ToolError('Pass note, assignee or archived.');
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('PATCH', `/api/brands/${enc(id)}/fixes/${enc(fixId)}`, body);
      if (res.status !== 200) apiError(res, 'Could not update the fix.');
      return textResult(`Fix ${fixId} updated: ${Object.keys(body).join(', ')}.`, fixBrief(res.data?.fix || { id: fixId }));
    },
  },
  {
    name: 'get_automation',
    title: 'Get Fix Engine automation',
    description: 'The brand\'s Fix Engine automation: scheduled site scans, auto-generate, auto-stage previews, scan digests, measured auto-revert and writing rules, plus recent automation activity.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/automation`);
      if (res.status !== 200) apiError(res, 'Could not load automation settings.');
      const a = res.data?.automation || {};
      return textResult(
        `Scheduled scans ${a.scanEnabled ? `on (${a.scanFrequency})` : 'off'}, auto-generate ${a.autopilotGenerate ? 'on' : 'off'}, auto-stage ${a.autopilotStage ? 'on' : 'off'}, digest ${a.notifyOnScan ? 'on' : 'off'}, measured revert ${a.measuredRevert ? 'on' : 'off'}.`,
        { automation: a, activity: res.data?.activity || [] },
      );
    },
  },
  {
    name: 'update_automation',
    title: 'Update Fix Engine automation',
    description: 'Changes the brand\'s Fix Engine automation. Only the fields given change. Starter plan and above.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        scan_enabled: { type: 'boolean' },
        scan_frequency: { type: 'string', enum: ['daily', 'weekly'] },
        scan_modules: { type: 'array', items: { type: 'string' }, description: 'Module keys; empty means all.' },
        auto_generate: { type: 'boolean' },
        auto_stage: { type: 'boolean', description: 'Stage generated fixes as draft previews (never live).' },
        notify_on_scan: { type: 'boolean' },
        measured_revert: { type: 'boolean', description: 'Undo fixes whose measured click-through dropped sharply.' },
        rules: {
          type: 'object',
          properties: {
            titleSuffix: { type: 'string' }, titleMaxLen: { type: 'integer', minimum: 20, maximum: 120 },
            metaMaxLen: { type: 'integer', minimum: 50, maximum: 400 }, bannedPhrases: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async handler(args, ctx) {
      const map: Record<string, string> = {
        scan_enabled: 'scanEnabled', scan_frequency: 'scanFrequency', scan_modules: 'scanModules', auto_generate: 'autopilotGenerate',
        auto_stage: 'autopilotStage', notify_on_scan: 'notifyOnScan', measured_revert: 'measuredRevert', rules: 'rules',
      };
      const body: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(map)) if (args[k] !== undefined) body[v] = args[k];
      if (!Object.keys(body).length) throw new ToolError('Pass at least one setting to change.');
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('PUT', `/api/brands/${enc(id)}/automation`, body);
      if (res.status !== 200) apiError(res, 'Could not save automation settings.');
      return textResult(`Automation updated: ${Object.keys(body).join(', ')}.`, { automation: res.data?.automation || null });
    },
  },
];
