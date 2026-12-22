import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { waitForRedisReady } from '@/lib/redis-ready';

// The health probe's Redis client runs with the offline queue off and is
// created on the first request, so its first ping used to race the connect
// and fail ("Stream isn't writeable"): a fresh pod reported degraded once.
function fakeClient(status: string) {
  const e = new EventEmitter() as EventEmitter & { status: string };
  e.status = status;
  return e;
}

describe('waitForRedisReady', () => {
  it('resolves at once when already ready', async () => {
    await expect(waitForRedisReady(fakeClient('ready') as never, 50)).resolves.toBeUndefined();
  });

  it('waits for the ready event while connecting', async () => {
    const c = fakeClient('connecting');
    const p = waitForRedisReady(c as never, 500);
    setTimeout(() => { c.status = 'ready'; c.emit('ready'); }, 10);
    await expect(p).resolves.toBeUndefined();
    expect(c.listenerCount('ready')).toBe(0);
  });

  it('rejects after the budget and leaves no listener behind', async () => {
    const c = fakeClient('connecting');
    await expect(waitForRedisReady(c as never, 20)).rejects.toThrow(/timed out/);
    expect(c.listenerCount('ready')).toBe(0);
  });
});

describe('health route waits for Redis before pinging', () => {
  it('calls waitForRedisReady before client.ping()', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/app/api/health/route.ts', 'utf8');
    expect(src.indexOf('waitForRedisReady(client')).toBeGreaterThan(-1);
    expect(src.indexOf('waitForRedisReady(client')).toBeLessThan(src.indexOf('client.ping()'));
  });
});
