import type IORedis from 'ioredis';

type ReadyClient = Pick<IORedis, 'status' | 'once' | 'off'>;

/**
 * Resolves once an ioredis client is connected, or rejects after `ms`.
 *
 * A client built with `enableOfflineQueue: false` fails any command sent
 * before its socket is ready with "Stream isn't writeable". The health probe
 * creates its client on the first request, so without this wait every fresh
 * pod (and every reconnect) reported Redis as down once.
 */
export function waitForRedisReady(client: ReadyClient, ms: number): Promise<void> {
  if (client.status === 'ready') return Promise.resolve();
  let onReady: () => void = () => {};
  let timer: NodeJS.Timeout | undefined;
  return new Promise<void>((resolve, reject) => {
    onReady = () => resolve();
    client.once('ready', onReady);
    timer = setTimeout(() => reject(new Error(`redis connect timed out after ${ms}ms`)), ms);
  }).finally(() => {
    if (timer) clearTimeout(timer);
    client.off('ready', onReady);
  });
}
