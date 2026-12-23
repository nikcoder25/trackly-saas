// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }));

import { BrandProvider, useBrands } from '../src/contexts/BrandContext';

/**
 * A 429 from /api/brands is a short burst limit, not "this account has no
 * brands". The shell used to show an empty switcher and the add-brand flow.
 */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let seen: ReturnType<typeof useBrands> | null = null;
function Probe() { seen = useBrands(); return null; }

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); seen = null; });

describe('BrandProvider on 429', () => {
  it('waits as asked and loads the brands instead of showing none', async () => {
    vi.useFakeTimers();
    const ok = { brands: [{ id: 'b1', name: 'Cool Breeze HVAC' }], sharedBrands: [], plan: 'pro', brandLimit: 5 };
    const brandsMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":"Too many requests"}', { status: 429, headers: { 'Retry-After': '3' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(ok), { status: 200 }));
    // The provider also asks for the account's own websites; only the
    // /api/brands calls are counted here.
    const fetchMock = vi.fn(async (url: string) => (String(url).includes('/api/brands') ? brandsMock() : new Response('{"sites":[]}', { status: 200 })));
    const brandCalls = () => fetchMock.mock.calls.filter(c => String(c[0]).includes('/api/brands')).length;
    vi.stubGlobal('fetch', fetchMock);
    const el = document.createElement('div');
    const root = createRoot(el);
    await act(async () => { root.render(React.createElement(BrandProvider, null, React.createElement(Probe))); });
    expect(brandCalls()).toBe(1);
    expect(seen!.loading).toBe(true);
    expect(seen!.brands).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(brandCalls()).toBe(2);
    expect(seen!.loading).toBe(false);
    expect(seen!.error).toBeNull();
    expect(seen!.brands.map(b => b.id)).toEqual(['b1']);
    expect(seen!.selectedBrand?.id).toBe('b1');
    await act(async () => { root.unmount(); });
  });

  it('gives up after three tries and says so, without pretending there are no brands', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response('{}', { status: 429, headers: { 'Retry-After': '1' } }));
    vi.stubGlobal('fetch', fetchMock);
    const el = document.createElement('div');
    const root = createRoot(el);
    await act(async () => { root.render(React.createElement(BrandProvider, null, React.createElement(Probe))); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(seen!.loading).toBe(false);
    expect(seen!.error).toBe('Unable to load brands. Please retry.');
    await act(async () => { root.unmount(); });
  });
});
