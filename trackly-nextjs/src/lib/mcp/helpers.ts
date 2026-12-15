/**
 * Shared helpers for the Livesov MCP tools: the context type, brand and
 * website resolution, and small text formatters.
 */

import { ToolError } from './protocol';

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ApiResponse { status: number; data: any }
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface McpContext {
  api: (method: HttpMethod, path: string, body?: unknown) => Promise<ApiResponse>;
}

export const BRAND_ID = {
  type: 'string',
  description: 'Brand id from list_brands. Optional when the account has exactly one brand.',
};

export function apiError(res: ApiResponse, fallback: string): never {
  const msg = (res.data && typeof res.data.error === 'string' && res.data.error) || fallback;
  throw new ToolError(msg);
}

export async function allBrands(ctx: McpContext): Promise<any[]> {
  const res = await ctx.api('GET', '/api/brands');
  if (res.status !== 200) apiError(res, 'Could not load your brands.');
  return [...(res.data.brands || []), ...(res.data.sharedBrands || [])];
}

/** Resolves the brand id argument, defaulting to the only brand. */
export async function resolveBrandId(ctx: McpContext, raw: unknown): Promise<string> {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  const brands = await allBrands(ctx);
  if (brands.length === 1) return String(brands[0].id);
  if (brands.length === 0) throw new ToolError('This account has no brands yet. Add one in the Livesov dashboard first.');
  throw new ToolError(`This account has ${brands.length} brands. Pass brand_id (from list_brands): ${brands.map(b => `${b.name} = ${b.id}`).join('; ')}`);
}

export async function loadBrand(ctx: McpContext, rawId: unknown): Promise<any> {
  const id = await resolveBrandId(ctx, rawId);
  const res = await ctx.api('GET', `/api/brands/${encodeURIComponent(id)}`);
  if (res.status === 404) throw new ToolError(`No brand with id ${id} on this account. Call list_brands to see valid ids.`);
  if (res.status !== 200) apiError(res, 'Could not load that brand.');
  return res.data.brand;
}

export const NOT_SCANNED = (name: string) => `${name} has not been scanned yet. Call start_scan to run the first scan.`;

export const pct = (n: number | null | undefined) => (n == null ? 'n/a' : `${n}%`);
export const pts = (n: number) => `${n} pt${Math.abs(n) === 1 ? '' : 's'}`;
export const signed = (n: number | null | undefined) => (n == null ? 'no earlier scan' : n === 0 ? 'no change' : `${n > 0 ? '+' : '-'}${pts(Math.abs(n))}`);

/* ─── Rank tracking helpers ─── */

export const WEBSITE = {
  type: 'string',
  description: 'Website id or domain (like example.com) from list_rank_websites. Optional when only one website is tracked.',
};

export const bareDomain = (s: string) => s.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];

export async function rankWebsites(ctx: McpContext): Promise<{ id: string; domain: string }[]> {
  const res = await ctx.api('GET', '/api/rank-tracking/websites');
  if (res.status !== 200) apiError(res, 'Could not load your tracked websites.');
  return res.data.websites || [];
}

/** Website id from an id, a domain or nothing (the only website). */
export async function resolveWebsiteId(ctx: McpContext, raw: unknown): Promise<string> {
  const sites = await rankWebsites(ctx);
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (v) {
    const hit = sites.find(s => s.id === v) || sites.find(s => bareDomain(s.domain) === bareDomain(v));
    if (hit) return hit.id;
    throw new ToolError(`No tracked website matches "${v}". Tracked: ${sites.map(s => s.domain).join(', ') || 'none yet'}. Add keywords with add_rank_keywords to start tracking a site.`);
  }
  if (sites.length === 1) return sites[0].id;
  if (!sites.length) throw new ToolError('No websites are tracked yet. Call add_rank_keywords with a domain and keywords to start.');
  throw new ToolError(`This account tracks ${sites.length} websites. Pass website: ${sites.map(s => s.domain).join(', ')}`);
}

export const rankText = (r: number | null | undefined) => (r == null ? 'not in results' : `#${r}`);
export const moveText = (c: number) => (c === 0 ? 'no change' : c > 0 ? `up ${c}` : `down ${-c}`);
