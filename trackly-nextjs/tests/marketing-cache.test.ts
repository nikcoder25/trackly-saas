import { describe, it, expect } from 'vitest';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isCacheableMarketingPath, MARKETING_CACHE_CONTROL } from '@/middleware';

// The marketing pages used to go out as `no-store`, so Cloudflare answered
// every request with BYPASS and each visit paid a full server render. The
// middleware now marks them cacheable at the edge. This pins which paths get
// that header: every public page, and nothing that is per-user.

const PUBLIC_DIR = join(process.cwd(), 'src/app/(public)');
const publicSegments = readdirSync(PUBLIC_DIR).filter((e) => statSync(join(PUBLIC_DIR, e)).isDirectory());

describe('edge caching for marketing pages', () => {
  it('lets the CDN cache but keeps browsers revalidating', () => {
    expect(MARKETING_CACHE_CONTROL).toMatch(/\bpublic\b/);
    expect(MARKETING_CACHE_CONTROL).toMatch(/\bmax-age=0\b/);
    expect(MARKETING_CACHE_CONTROL).toMatch(/\bs-maxage=\d+/);
    expect(MARKETING_CACHE_CONTROL).not.toMatch(/no-store|private/);
  });

  it('covers the homepage and every folder under (public)', () => {
    expect(isCacheableMarketingPath('/')).toBe(true);
    // `home` 301s to `/` and `offer` is the time-boxed promo page.
    const skip = new Set(['home', 'offer']);
    for (const seg of publicSegments) {
      if (skip.has(seg)) continue;
      expect(isCacheableMarketingPath(`/${seg}`), `/${seg} is public but not edge-cacheable`).toBe(true);
    }
  });

  it('covers nested and programmatic marketing pages', () => {
    for (const p of [
      '/uses/rank-tracker-for-local-businesses',
      '/blog/how-to-rank-on-chatgpt',
      '/tools/nap-verification',
      '/profound-alternative',
      '/chatgpt-rank-tracker',
    ]) {
      expect(isCacheableMarketingPath(p), p).toBe(true);
    }
  });

  it('never caches per-user, auth or API paths', () => {
    for (const p of [
      '/dashboard',
      '/dashboard/billing',
      '/dashboard-v2',
      '/onboarding',
      '/admin-backend',
      '/api/auth/me',
      '/api/geo-audit',
      '/login',
      '/signup',
      '/reset-password',
      '/email-verified',
      '/oauth/authorize',
      '/connect/connector',
      '/client/abc123',
      '/offer',
      '/llms.txt',
    ]) {
      expect(isCacheableMarketingPath(p), `${p} must not be edge-cached`).toBe(false);
    }
  });
});
