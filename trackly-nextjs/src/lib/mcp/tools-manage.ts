/**
 * Livesov MCP tools for managing brands, tracked questions, brand facts,
 * accuracy issues, alerts, analysis views, reports and the account.
 * Like every tool, these call the app's own routes through `ctx.api`.
 */

import { ToolError, textResult, type ToolDef } from './protocol';
import { ENGINES } from './summarize';
import { type McpContext, BRAND_ID, apiError, loadBrand, resolveBrandId } from './helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */

const enc = encodeURIComponent;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(s => s.trim()).filter(Boolean) : []);
const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

const ALERT_CONDITIONS = ['visibility_drop', 'sov_below', 'brand_disappeared', 'negative_sentiment', 'new_competitor'] as const;
const ALERT_ACTIONS = ['in_app', 'email', 'webhook'] as const;

/** Saves a new question list on the brand and returns the stored list. */
async function saveQuestions(ctx: McpContext, brandId: string, queries: string[]): Promise<string[]> {
  const res = await ctx.api('PUT', `/api/brands/${enc(brandId)}`, { queries });
  if (res.status !== 200) apiError(res, 'Could not save the questions.');
  return Array.isArray(res.data?.brand?.queries) ? res.data.brand.queries : queries;
}

export const MANAGE_TOOLS: ToolDef<McpContext>[] = [
  /* ─── Brands ─── */
  {
    name: 'get_brand',
    title: 'Get brand settings',
    description: 'A brand\'s settings: name, website, industry, location, tracked questions, competitors, AI engines, aliases, goal, scan schedule and webhook.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const b = await loadBrand(ctx, args.brand_id);
      // Engines the brand is really scanned on: the same lib/brand-engines
      // answer the Settings page shows. b.platforms is empty when the plan
      // default applies, which used to come back as engines [].
      const st = await ctx.api('GET', `/api/brands/${encodeURIComponent(String(b.id))}/settings`);
      const eng = st.status === 200 ? st.data?.engines : null;
      const engines: string[] = Array.isArray(eng?.on) ? eng.on : (b.platforms || []);
      const out = {
        id: String(b.id), name: b.name, website: b.website || null, industry: b.industry || null, description: b.description || null,
        city: b.city || null, country: b.country || null, questions: b.queries || [], competitors: b.competitors || [],
        engines, enginesFromPlanDefault: !!eng?.usingPlanDefault, aliases: b.aliases || [], locations: b.locations || [], nearbyAreas: b.nearbyAreas || [],
        goal: b.goal ?? null, scheduleHours: b.schedule ?? null, webhookUrl: b.webhookUrl || null,
      };
      return textResult(
        `${out.name} (id ${out.id})${out.website ? `, ${out.website}` : ''}${out.industry ? `, ${out.industry}` : ''}${out.city ? `, ${out.city}` : ''}.\n` +
          `${out.questions.length} tracked question(s), ${out.competitors.length} competitor(s), engines: ${out.engines.join(', ') || 'none'}${out.enginesFromPlanDefault ? ' (plan default)' : ''}.` +
          (out.goal != null ? ` Goal ${out.goal}%.` : '') + (out.scheduleHours ? ` Scans every ${out.scheduleHours}h.` : ''),
        out,
      );
    },
  },
  {
    name: 'create_brand',
    title: 'Create a brand',
    description: 'Adds a new brand to track. Questions default to three "best <industry> in <city>" questions when none are given. Counts against the plan\'s brand and tracked-question limits. Only call it when the user asks.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Brand name, max 100 characters.' },
        website: { type: 'string', description: 'Brand website, like https://example.com.' },
        industry: { type: 'string', description: 'What the business does, like "plumber" or "CRM software".' },
        city: { type: 'string' },
        country: { type: 'string' },
        questions: { type: 'array', items: { type: 'string' }, description: 'Buyer questions to ask AI engines.' },
        competitors: { type: 'array', items: { type: 'string' }, description: 'Rival brand names.' },
        goal: { type: 'number', minimum: 0, maximum: 100, description: 'Target share of voice in percent.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler(args, ctx) {
      const name = str(args.name);
      if (!name) throw new ToolError('name is required.');
      const body: Record<string, unknown> = { name };
      for (const k of ['website', 'industry', 'city', 'country'] as const) if (str(args[k])) body[k] = str(args[k]);
      if (strList(args.questions).length) body.queries = strList(args.questions);
      if (strList(args.competitors).length) body.competitors = strList(args.competitors);
      if (typeof args.goal === 'number') body.goal = args.goal;
      const res = await ctx.api('POST', '/api/brands', body);
      if (res.status !== 200 && res.status !== 201) apiError(res, 'Could not create the brand.');
      const b = res.data?.brand || {};
      return textResult(
        `Created ${b.name || name} (id ${b.id}) with ${(b.queries || []).length} tracked question(s). Call start_scan to run its first scan.`,
        { id: b.id, name: b.name || name, questions: b.queries || [] },
      );
    },
  },
  {
    name: 'update_brand',
    title: 'Update brand settings',
    description: 'Changes a brand\'s settings. Only the fields given change. competitors, engines, aliases, locations and nearby_areas replace the whole list. Use add_questions / remove_questions to edit tracked questions.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        name: { type: 'string' },
        website: { type: 'string' },
        industry: { type: 'string' },
        description: { type: 'string', description: 'Max 1000 characters.' },
        city: { type: 'string' },
        country: { type: 'string' },
        goal: { type: 'number', minimum: 0, maximum: 100 },
        competitors: { type: 'array', items: { type: 'string' } },
        engines: { type: 'array', items: { type: 'string', enum: [...ENGINES] } },
        aliases: { type: 'array', items: { type: 'string' }, description: 'Other names AI engines may use for the brand.' },
        locations: { type: 'array', items: { type: 'string' } },
        nearby_areas: { type: 'array', items: { type: 'string' } },
        schedule_hours: { type: 'number', minimum: 1, description: 'Hours between automatic scans (plan limits apply).' },
        webhook_url: { type: 'string', description: 'HTTPS URL that receives scan results. Empty string removes it.' },
      },
      additionalProperties: false,
    },
    annotations: WRITE,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const body: Record<string, unknown> = {};
      for (const k of ['name', 'website', 'industry', 'description', 'city', 'country'] as const) if (typeof args[k] === 'string') body[k] = (args[k] as string).trim();
      if (typeof args.goal === 'number') body.goal = args.goal;
      if (Array.isArray(args.competitors)) body.competitors = strList(args.competitors);
      if (Array.isArray(args.engines)) body.platforms = strList(args.engines);
      if (Array.isArray(args.aliases)) body.aliases = strList(args.aliases);
      if (Array.isArray(args.locations)) body.locations = strList(args.locations);
      if (Array.isArray(args.nearby_areas)) body.nearbyAreas = strList(args.nearby_areas);
      if (typeof args.schedule_hours === 'number') body.schedule = args.schedule_hours;
      if (typeof args.webhook_url === 'string') body.webhookUrl = args.webhook_url.trim();
      if (!Object.keys(body).length) throw new ToolError('Pass at least one field to change.');
      const res = await ctx.api('PUT', `/api/brands/${enc(id)}`, body);
      if (res.status !== 200) apiError(res, 'Could not update the brand.');
      return textResult(`Updated ${res.data?.brand?.name || 'the brand'}: ${Object.keys(body).join(', ')}.`, { id, updated: Object.keys(body) });
    },
  },
  {
    name: 'delete_brand',
    title: 'Delete a brand',
    description: 'Permanently deletes a brand you own with all its scans, recommendations, facts and history. Cannot be undone. Only call it when the user clearly asks, and pass confirm: true.',
    inputSchema: {
      type: 'object',
      properties: { brand_id: { type: 'string', description: 'Brand id from list_brands.' }, confirm: { type: 'boolean', description: 'Must be true.' } },
      required: ['brand_id', 'confirm'],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
    async handler(args, ctx) {
      const id = str(args.brand_id);
      if (!id) throw new ToolError('brand_id is required.');
      if (args.confirm !== true) throw new ToolError('Pass confirm: true to delete the brand. This cannot be undone.');
      const res = await ctx.api('DELETE', `/api/brands/${enc(id)}`);
      if (res.status === 404) throw new ToolError('No brand with that id that you own. Only the owner can delete a brand.');
      if (res.status !== 200) apiError(res, 'Could not delete the brand.');
      return textResult(`Deleted brand ${id}.`, { id, deleted: true });
    },
  },

  /* ─── Tracked questions ─── */
  {
    name: 'add_questions',
    title: 'Add tracked questions',
    description: 'Adds buyer questions (prompts) to a brand\'s tracked list. Duplicates are skipped. Counts against the plan\'s tracked-question limit; new questions are answered on the next scan.',
    inputSchema: {
      type: 'object',
      properties: { brand_id: BRAND_ID, questions: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 300 } },
      required: ['questions'],
      additionalProperties: false,
    },
    annotations: WRITE,
    async handler(args, ctx) {
      const add = strList(args.questions);
      if (!add.length) throw new ToolError('Pass at least one question.');
      const brand = await loadBrand(ctx, args.brand_id);
      const current: string[] = Array.isArray(brand.queries) ? brand.queries : [];
      const seen = new Set(current.map(q => q.toLowerCase().trim()));
      const fresh = add.filter(q => { const k = q.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
      if (!fresh.length) return textResult('All of those questions are already tracked.', { added: 0, total: current.length });
      const saved = await saveQuestions(ctx, String(brand.id), [...current, ...fresh]);
      return textResult(`Added ${fresh.length} question(s). ${brand.name} now tracks ${saved.length}. They are asked on the next scan.`, { added: fresh.length, questions: saved });
    },
  },
  {
    name: 'remove_questions',
    title: 'Remove tracked questions',
    description: 'Stops tracking the given questions for a brand (exact text, case ignored). Past scan results are kept.',
    inputSchema: {
      type: 'object',
      properties: { brand_id: BRAND_ID, questions: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      required: ['questions'],
      additionalProperties: false,
    },
    annotations: { ...WRITE, destructiveHint: true },
    async handler(args, ctx) {
      const drop = new Set(strList(args.questions).map(q => q.toLowerCase()));
      if (!drop.size) throw new ToolError('Pass at least one question.');
      const brand = await loadBrand(ctx, args.brand_id);
      const current: string[] = Array.isArray(brand.queries) ? brand.queries : [];
      const next = current.filter(q => !drop.has(q.toLowerCase().trim()));
      const removed = current.length - next.length;
      if (!removed) throw new ToolError(`None of those questions are tracked. Tracked: ${current.map(q => `"${q}"`).join(', ') || 'none'}`);
      const saved = await saveQuestions(ctx, String(brand.id), next);
      return textResult(`Removed ${removed} question(s). ${brand.name} now tracks ${saved.length}.`, { removed, questions: saved });
    },
  },
  {
    name: 'discover_questions',
    title: 'Discover buyer questions',
    description: 'Starts an AI job that finds the buyer questions people ask about the brand\'s industry and location (needs the brand\'s industry set). Returns a job id; read the result with get_discovered_questions, then add the ones you want with add_questions.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID }, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('POST', `/api/brands/${enc(id)}/discover-prompts`, {});
      if (res.status === 429) throw new ToolError('Too many discovery jobs started recently. Wait a few minutes.');
      if (res.status !== 200) apiError(res, 'Could not start question discovery.');
      const job = res.data?.job || {};
      return textResult(`Question discovery started (job ${job.id}). It usually takes a minute; call get_discovered_questions.`, { jobId: job.id, status: job.status });
    },
  },
  {
    name: 'get_discovered_questions',
    title: 'Get discovered questions',
    description: 'Status and results of a question discovery job (the latest one when job_id is left out), with search demand where known.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID, job_id: { type: 'string' } }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const q = str(args.job_id) ? `?job=${enc(str(args.job_id))}` : '';
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/discover-prompts${q}`);
      if (res.status !== 200) apiError(res, 'Could not load the discovery job.');
      const job = res.data?.job;
      if (!job) return textResult('No question discovery has run for this brand yet. Call discover_questions.', { job: null });
      const prompts: string[] = job.prompts || [];
      const head = job.status === 'done' ? `Found ${prompts.length} question(s):` : job.status === 'failed' ? `Discovery failed: ${job.error || 'unknown error'}.` : `Discovery is ${job.status}.`;
      return textResult(`${head}${prompts.length ? '\n' + prompts.map(p => `- ${p}`).join('\n') : ''}`, { jobId: job.id, status: job.status, questions: prompts, demand: job.demand || {}, error: job.error || null });
    },
  },

  /* ─── Facts and accuracy ─── */
  {
    name: 'get_brand_facts',
    title: 'Get brand facts',
    description: 'The true facts saved for the brand (hours, prices, address, phone and so on) that Livesov checks AI answers against.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/facts`);
      if (res.status !== 200) apiError(res, 'Could not load facts.');
      const facts = (res.data?.facts || []).map((f: any) => ({ key: f.fact_key, value: f.fact_value, category: f.category || 'general' }));
      return textResult(facts.length ? `${facts.length} fact(s):\n${facts.map((f: any) => `- ${f.key}: ${f.value} (${f.category})`).join('\n')}` : 'No facts saved yet. Add them with set_brand_facts.', { facts });
    },
  },
  {
    name: 'set_brand_facts',
    title: 'Save brand facts',
    description: 'Adds or updates true facts about the brand (by key, like "phone" or "opening_hours"). Existing keys are overwritten, others are kept. The accuracy monitor checks AI answers against these.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        facts: {
          type: 'array', minItems: 1, maxItems: 100,
          items: {
            type: 'object',
            properties: { key: { type: 'string' }, value: { type: 'string' }, category: { type: 'string', description: 'Like contact, pricing, location, general.' } },
            required: ['key', 'value'],
            additionalProperties: false,
          },
        },
      },
      required: ['facts'],
      additionalProperties: false,
    },
    annotations: WRITE,
    async handler(args, ctx) {
      const facts = (Array.isArray(args.facts) ? args.facts : [])
        .map((f: any) => ({ fact_key: str(f?.key), fact_value: str(f?.value), category: str(f?.category) || 'general' }))
        .filter(f => f.fact_key && f.fact_value);
      if (!facts.length) throw new ToolError('Pass at least one fact with a key and a value.');
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('PUT', `/api/brands/${enc(id)}/facts`, { facts });
      if (res.status !== 200) apiError(res, 'Could not save facts.');
      return textResult(`Saved ${facts.length} fact(s). The brand now has ${(res.data?.facts || []).length}.`, { saved: facts.length, total: (res.data?.facts || []).length });
    },
  },
  {
    name: 'set_accuracy_issue_fixed',
    title: 'Mark an accuracy issue fixed',
    description: 'Marks a wrong-fact issue from get_accuracy as fixed (or open again).',
    inputSchema: {
      type: 'object',
      properties: { brand_id: BRAND_ID, issue_id: { type: 'string', description: 'id from get_accuracy' }, fixed: { type: 'boolean', default: true } },
      required: ['issue_id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    async handler(args, ctx) {
      const issueId = str(args.issue_id);
      if (!issueId) throw new ToolError('issue_id is required.');
      const want = args.fixed !== false;
      const id = await resolveBrandId(ctx, args.brand_id);
      const list = await ctx.api('GET', `/api/brands/${enc(id)}/accuracy`);
      if (list.status !== 200) apiError(list, 'Could not load accuracy issues.');
      const issue = (list.data?.issues || []).find((i: any) => String(i.id) === issueId);
      if (!issue) throw new ToolError('No accuracy issue with that id. Call get_accuracy with include_fixed: true to see ids.');
      if (!!issue.fixed === want) return textResult(`Issue ${issueId} is already ${want ? 'fixed' : 'open'}.`, { id: issueId, fixed: want });
      const res = await ctx.api('PATCH', `/api/brands/${enc(id)}/accuracy/issues/${enc(issueId)}`, {});
      if (res.status !== 200) apiError(res, 'Could not update the issue.');
      return textResult(`Issue ${issueId} is now ${res.data?.fixed ? 'fixed' : 'open'}.`, { id: issueId, fixed: !!res.data?.fixed });
    },
  },
  {
    name: 'recheck_accuracy',
    title: 'Re-check a fact',
    description: 'Re-checks one fact against an AI engine\'s latest answers, to confirm whether a wrong fact is now right.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        engine: { type: 'string', description: 'Engine name as get_accuracy shows it.' },
        fact: { type: 'string', description: 'Fact key as get_accuracy shows it.' },
        question: { type: 'string', description: 'Optional: the question the wrong answer came from.' },
      },
      required: ['engine', 'fact'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('POST', `/api/brands/${enc(id)}/accuracy/reverify`, { platform: str(args.engine), factKey: str(args.fact), query: str(args.question) || undefined });
      if (res.status !== 200) apiError(res, 'Could not re-check that fact.');
      const d = res.data || {};
      return textResult(
        d.stillInaccurate ? `Still wrong: ${str(args.engine)} says "${d.found}".${d.explanation ? ` ${d.explanation}` : ''}` : `${str(args.engine)} now gets ${str(args.fact)} right.`,
        { stillWrong: !!d.stillInaccurate, aiSaid: d.found ?? null, explanation: d.explanation ?? null, severity: d.severity ?? null },
      );
    },
  },

  /* ─── Alerts ─── */
  {
    name: 'list_alerts',
    title: 'List AI visibility alerts',
    description: 'The alert rules set for a brand (visibility drop, SOV below a threshold, brand disappeared, negative sentiment, new competitor).',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/alerts`);
      if (res.status !== 200) apiError(res, 'Could not load alerts.');
      const rules = res.data?.rules || [];
      return textResult(
        rules.length ? `${rules.length} alert(s):\n${rules.map((r: any) => `- ${r.name} (id ${r.id}): ${r.condition}${r.threshold ? ` ${r.threshold}` : ''} -> ${r.action}, ${r.enabled ? 'on' : 'off'}`).join('\n')}` : 'No alerts set.',
        { alerts: rules },
      );
    },
  },
  {
    name: 'create_alert',
    title: 'Create an AI visibility alert',
    description: 'Adds an alert rule for a brand. visibility_drop and sov_below need a threshold (percent).',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        name: { type: 'string' },
        condition: { type: 'string', enum: [...ALERT_CONDITIONS] },
        threshold: { type: 'number', minimum: 0, maximum: 100 },
        action: { type: 'string', enum: [...ALERT_ACTIONS], default: 'email' },
        webhook_url: { type: 'string', description: 'Needed when action is webhook.' },
        cooldown_hours: { type: 'integer', minimum: 1, maximum: 720, default: 24 },
      },
      required: ['name', 'condition'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async handler(args, ctx) {
      const name = str(args.name);
      const condition = str(args.condition);
      if (!name || !(ALERT_CONDITIONS as readonly string[]).includes(condition)) throw new ToolError(`name and condition (${ALERT_CONDITIONS.join(', ')}) are required.`);
      const action = (ALERT_ACTIONS as readonly string[]).includes(str(args.action)) ? str(args.action) : 'email';
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('POST', `/api/brands/${enc(id)}/alerts`, {
        name, condition_type: condition, threshold: typeof args.threshold === 'number' ? args.threshold : undefined,
        action_type: action, action_params: str(args.webhook_url) ? { url: str(args.webhook_url) } : {},
        cooldown_hours: typeof args.cooldown_hours === 'number' ? args.cooldown_hours : 24,
      });
      if (res.status !== 200) apiError(res, 'Could not create the alert.');
      const a = res.data?.alert || {};
      return textResult(`Alert "${name}" created (id ${a.id}). It is off: turn it on with update_alert (enabled: true) to get messages.`, { alert: a });
    },
  },
  {
    name: 'update_alert',
    title: 'Update an alert',
    description: 'Turns an AI visibility alert on or off, renames it, or changes its threshold or cooldown.',
    inputSchema: {
      type: 'object',
      properties: {
        alert_id: { type: 'string', description: 'id from list_alerts' },
        name: { type: 'string' },
        enabled: { type: 'boolean' },
        threshold: { type: 'number', minimum: 0, maximum: 100 },
        cooldown_hours: { type: 'integer', minimum: 1, maximum: 720 },
      },
      required: ['alert_id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    async handler(args, ctx) {
      const alertId = str(args.alert_id);
      if (!alertId) throw new ToolError('alert_id is required.');
      const body: Record<string, unknown> = {};
      if (str(args.name)) body.name = str(args.name);
      if (typeof args.enabled === 'boolean') body.enabled = args.enabled;
      if (typeof args.threshold === 'number') body.condition_params = { threshold: args.threshold };
      if (typeof args.cooldown_hours === 'number') body.cooldown_hours = args.cooldown_hours;
      if (!Object.keys(body).length) throw new ToolError('Pass at least one field to change.');
      const res = await ctx.api('PUT', `/api/alerts/${enc(alertId)}`, body);
      if (res.status !== 200) apiError(res, 'Could not update the alert.');
      return textResult(`Alert ${alertId} updated.`, { id: alertId, updated: Object.keys(body) });
    },
  },
  {
    name: 'delete_alert',
    title: 'Delete an alert',
    description: 'Deletes an AI visibility alert rule.',
    inputSchema: { type: 'object', properties: { alert_id: { type: 'string', description: 'id from list_alerts' } }, required: ['alert_id'], additionalProperties: false },
    annotations: DESTRUCTIVE,
    async handler(args, ctx) {
      const alertId = str(args.alert_id);
      if (!alertId) throw new ToolError('alert_id is required.');
      const res = await ctx.api('DELETE', `/api/alerts/${enc(alertId)}`);
      if (res.status !== 200) apiError(res, 'Could not delete the alert.');
      return textResult(`Alert ${alertId} deleted.`, { id: alertId, deleted: true });
    },
  },

  /* ─── Analysis ─── */
  {
    name: 'get_competitor_analysis',
    title: 'Get competitor analysis by engine',
    description: 'All-time view of which rivals each AI engine names alongside the brand: appearances, average list position and when last seen.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID, limit: { type: 'integer', minimum: 1, maximum: 200, default: 30 } }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/competitor-analysis`);
      if (res.status !== 200) apiError(res, 'Could not load competitor analysis.');
      const rows = (res.data?.competitors || []).slice(0, Number(args.limit) || 30).map((r: any) => ({
        competitor: r.competitor_name, engine: r.platform, appearances: Number(r.total_appearances) || 0,
        averagePosition: r.avg_position == null ? null : Math.round(Number(r.avg_position) * 10) / 10, lastSeen: r.last_seen,
      }));
      return textResult(
        rows.length ? rows.map((r: any) => `- ${r.competitor} on ${r.engine}: ${r.appearances} appearance(s)${r.averagePosition ? `, avg position ${r.averagePosition}` : ''}`).join('\n') : 'No competitor data yet.',
        { competitors: rows },
      );
    },
  },
  {
    name: 'get_question_history',
    title: 'Get question run history',
    description: 'Past individual answers across scans (newest first): question, engine, whether the brand was named, tone and list position. Good for trends on one engine.',
    inputSchema: {
      type: 'object',
      properties: {
        brand_id: BRAND_ID,
        engine: { type: 'string', description: 'Only this engine (platform name as stored, like ChatGPT).' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
        offset: { type: 'integer', minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
    annotations: READ,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const p = new URLSearchParams({ limit: String(Number(args.limit) || 30), offset: String(Number(args.offset) || 0) });
      if (str(args.engine)) p.set('platform', str(args.engine));
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/prompt-runs?${p}`);
      if (res.status !== 200) apiError(res, 'Could not load question history.');
      const runs = (res.data?.promptRuns || []).map((r: any) => ({
        question: r.prompt, engine: r.platform, named: !!r.mentioned, sentiment: r.sentiment || null, position: r.list_position ?? null,
        ok: r.success !== false, error: r.error_message || null, at: r.created_at,
      }));
      return textResult(
        runs.length ? runs.map((r: any) => `- ${r.at} ${r.engine} "${r.question}": ${r.ok ? (r.named ? `named${r.position ? ` #${r.position}` : ''}` : 'not named') : `error ${r.error}`}`).join('\n') : 'No history yet.',
        { runs },
      );
    },
  },
  {
    name: 'get_fanout',
    title: 'Get AI search fan-out',
    description: 'The sub-searches AI engines ran behind the scenes when answering the brand\'s questions (query fan-out), most seen first. Shows which pages to create or optimise.',
    inputSchema: {
      type: 'object',
      properties: { brand_id: BRAND_ID, days: { type: 'integer', minimum: 1, maximum: 365, default: 30 }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 30 } },
      additionalProperties: false,
    },
    annotations: READ,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const days = Number(args.days) || 30;
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/fanout?days=${days}&limit=${Number(args.limit) || 30}`);
      if (res.status !== 200) apiError(res, 'Could not load fan-out data.');
      const d = res.data || {};
      const rows = (d.aggregates || []).map((a: any) => ({ query: a.query, timesSeen: a.timesSeen, engines: a.platforms, fromQuestions: a.prompts, lastSeen: a.lastSeen }));
      return textResult(
        rows.length ? `${d.distinctQueries} sub-searches seen ${d.totalObservations} times in ${days} days:\n${rows.map((r: any) => `- "${r.query}" x${r.timesSeen} (${(r.engines || []).join(', ')})`).join('\n')}` : `No fan-out seen in the last ${days} days.`,
        { days, totalObservations: d.totalObservations || 0, distinctQueries: d.distinctQueries || 0, engines: d.reportingPlatforms || [], subSearches: rows },
      );
    },
  },

  /* ─── Reports ─── */
  {
    name: 'get_report_schedule',
    title: 'Get report schedule',
    description: 'Whether the brand\'s PDF visibility report is emailed automatically, and how often.',
    inputSchema: { type: 'object', properties: { brand_id: BRAND_ID }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('GET', `/api/brands/${enc(id)}/report/schedule`);
      if (res.status !== 200) apiError(res, 'Could not load the report schedule.');
      const d = res.data || {};
      return textResult(`Report schedule: ${d.frequency || 'off'}${d.lastRunAt ? `, last sent ${d.lastRunAt}` : ''}.`, { frequency: d.frequency || 'off', lastRunAt: d.lastRunAt || null });
    },
  },
  {
    name: 'set_report_schedule',
    title: 'Set report schedule',
    description: 'Turns the automatic PDF visibility report on (weekly or monthly) or off. Pro plan and above.',
    inputSchema: {
      type: 'object',
      properties: { brand_id: BRAND_ID, frequency: { type: 'string', enum: ['off', 'weekly', 'monthly'] } },
      required: ['frequency'],
      additionalProperties: false,
    },
    annotations: WRITE,
    async handler(args, ctx) {
      const frequency = str(args.frequency);
      if (!['off', 'weekly', 'monthly'].includes(frequency)) throw new ToolError('frequency must be off, weekly or monthly.');
      const id = await resolveBrandId(ctx, args.brand_id);
      const res = await ctx.api('PUT', `/api/brands/${enc(id)}/report/schedule`, { frequency });
      if (res.status !== 200) apiError(res, 'Could not save the report schedule.');
      return textResult(`Report schedule set to ${frequency}.`, { frequency, lastRunAt: res.data?.lastRunAt || null });
    },
  },

  /* ─── Account ─── */
  {
    name: 'get_notifications',
    title: 'Get notifications',
    description: 'The account\'s latest in-app notifications (alerts fired, scans finished and so on).',
    inputSchema: { type: 'object', properties: { unread_only: { type: 'boolean', default: false } }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const res = await ctx.api('GET', '/api/notifications');
      if (res.status !== 200) apiError(res, 'Could not load notifications.');
      const list = (res.data?.notifications || [])
        .filter((n: any) => args.unread_only !== true || !n.read)
        .map((n: any) => ({ id: n.id, type: n.type, title: n.title, message: n.message, read: !!n.read, at: n.created_at }));
      return textResult(
        list.length ? list.map((n: any) => `- ${n.read ? '' : '[new] '}${n.title || n.type}: ${n.message || ''} (id ${n.id}, ${n.at})`).join('\n') : 'No notifications.',
        { notifications: list },
      );
    },
  },
  {
    name: 'mark_notifications_read',
    title: 'Mark notifications read',
    description: 'Marks the given notifications as read, or all of them when ids is left out.',
    inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'integer' } } }, additionalProperties: false },
    annotations: WRITE,
    async handler(args, ctx) {
      const ids = Array.isArray(args.ids) ? args.ids.map(Number).filter(n => Number.isInteger(n) && n > 0) : [];
      const res = await ctx.api('POST', '/api/notifications/read', ids.length ? { ids } : {});
      if (res.status !== 200) apiError(res, 'Could not update notifications.');
      return textResult(ids.length ? `Marked ${ids.length} notification(s) read.` : 'Marked all notifications read.', { ids, all: !ids.length });
    },
  },
  {
    name: 'get_activity_log',
    title: 'Get account activity log',
    description: 'The latest 100 actions taken on this account (sign-ins, brand changes, key changes and so on).',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 } }, additionalProperties: false },
    annotations: READ,
    async handler(args, ctx) {
      const res = await ctx.api('GET', '/api/activity-logs');
      if (res.status !== 200) apiError(res, 'Could not load the activity log.');
      const logs = (res.data?.logs || []).slice(0, Number(args.limit) || 30).map((l: any) => ({ action: l.action, target: l.target_type ? `${l.target_type}${l.target_id ? ` ${l.target_id}` : ''}` : null, at: l.created_at }));
      return textResult(logs.length ? logs.map((l: any) => `- ${l.at}: ${l.action}${l.target ? ` (${l.target})` : ''}`).join('\n') : 'No activity yet.', { logs });
    },
  },
  {
    name: 'list_team',
    title: 'List team members',
    description: 'People this account has invited to its team, with their role.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    async handler(_args, ctx) {
      const res = await ctx.api('GET', '/api/team');
      if (res.status !== 200) apiError(res, 'Could not load the team.');
      const members = (res.data?.members || []).map((m: any) => ({ id: m.id, name: m.name || m.username || null, email: m.email, role: m.role, since: m.created_at }));
      return textResult(members.length ? members.map((m: any) => `- ${m.name || m.email} (${m.email}): ${m.role}`).join('\n') : 'No team members yet.', { members });
    },
  },
];
