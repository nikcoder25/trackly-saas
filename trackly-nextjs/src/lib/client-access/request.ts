/**
 * The client a client login is tied to, for the current request.
 *
 * The edge middleware removes this header from every incoming request and
 * sets it only after verifying a client login's token, so it cannot be
 * forged from outside. Brand access helpers read it and (1) refuse any
 * other client's id and (2) answer with the read-only 'viewer' role, so
 * handlers hide and refuse edits the same way they do for a team viewer.
 */
import { CLIENT_BRAND_HEADER } from './guard';

export async function requestClientBrand(): Promise<string | null> {
  try {
    const { headers } = await import('next/headers');
    return (await headers()).get(CLIENT_BRAND_HEADER) || null;
  } catch {
    // Not inside a request (a worker, a script, a unit test): no client login.
    return null;
  }
}
