import { describe, expect, it, vi } from 'vitest';

// The suite-wide email guard (tests/setup-email-guard.ts): any attempt to
// enqueue or send an email throws, before the outbox or provider is touched.
const { query } = vi.hoisted(() => ({ query: vi.fn(async () => ({ rows: [] })) }));
vi.mock('../src/lib/db', () => ({ pool: { query } }));
const fetchSpy = vi.spyOn(globalThis, 'fetch');

import { enqueueEmail } from '../src/lib/email';

describe('email guard', () => {
  it('is on for every unit test', () => {
    expect(process.env.LIVESOV_EMAIL_GUARD).toBe('fail');
  });

  it('enqueueEmail throws and writes nothing', async () => {
    await expect(enqueueEmail({
      to: 'nobody@example.invalid', subject: 's', html: '<p>x</p>', text: 'x', templateKey: 'ai_alert', idempotencyKey: 'k',
    } as Parameters<typeof enqueueEmail>[0])).rejects.toThrow(/LIVESOV_EMAIL_GUARD/);
    expect(query).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
