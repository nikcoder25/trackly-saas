/**
 * POST /api/brands/[id]/connections/cloudflare/deploy
 *
 * A team member given one client could deploy with the account owner's
 * stored Cloudflare token (which reaches every site on the owner's
 * Cloudflare account), and could replace that stored token with their own.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  userId: 'owner',
  role: 'owner' as string,
  getLatest: vi.fn(), upsert: vi.fn(), provision: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ pool: { query: vi.fn(async () => ({ rows: [] })) } }));
vi.mock('@/lib/auth', () => ({ requireVerifiedAuth: async () => ({ id: h.userId }) }));
vi.mock('@/lib/helpers', () => ({
  getBrandWithAccess: async () => ({ brand: { id: 'bx', userId: 'owner', website: 'client-x.com' }, role: h.role }),
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/fix-engine/connections', () => ({
  getLatestUserConnection: (...a: unknown[]) => h.getLatest(...a),
  upsertConnection: (...a: unknown[]) => h.upsert(...a),
}));
vi.mock('@/lib/fix-engine/cloudflare', () => ({ verifyCloudflareToken: async () => ({ ok: true }) }));
vi.mock('@/lib/fix-engine/edge-deploy', () => ({ provisionEdgeForBrand: (...a: unknown[]) => h.provision(...a) }));
vi.mock('@/lib/fix-engine/schema', () => ({ logFixEvent: vi.fn(async () => {}) }));

import { POST } from '@/app/api/brands/[id]/connections/cloudflare/deploy/route';

const call = (body: unknown) => POST(
  new Request('http://t/api/brands/bx/connections/cloudflare/deploy', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }),
  { params: Promise.resolve({ id: 'bx' }) },
);

beforeEach(() => {
  h.userId = 'owner'; h.role = 'owner';
  h.getLatest.mockReset(); h.getLatest.mockResolvedValue({ creds: { apiToken: 'OWNER_TOKEN' } });
  h.upsert.mockReset(); h.upsert.mockResolvedValue(undefined);
  h.provision.mockReset(); h.provision.mockResolvedValue({ ok: true, zone: 'client-x.com', scriptName: 's', routes: [], connected: true });
});

describe('cloudflare deploy and team members', () => {
  it('a team editor cannot deploy with the owner\'s stored token', async () => {
    h.userId = 'member'; h.role = 'editor';
    const res = await call({});
    expect(res.status).toBe(403);
    expect(h.getLatest).not.toHaveBeenCalled();
    expect(h.provision).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it('a team editor\'s own token deploys but is not saved as the owner\'s', async () => {
    h.userId = 'member'; h.role = 'editor';
    const res = await call({ apiToken: 'MEMBER_TOKEN' });
    expect(res.status).toBe(201);
    expect(h.provision).toHaveBeenCalledWith('MEMBER_TOKEN', 'bx', 'owner', 'client-x.com');
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it('the owner still deploys with the stored token and it is kept', async () => {
    const res = await call({});
    expect(res.status).toBe(201);
    expect(h.provision).toHaveBeenCalledWith('OWNER_TOKEN', 'bx', 'owner', 'client-x.com');
    expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({ userId: 'owner', creds: { apiToken: 'OWNER_TOKEN' } }));
  });
});
