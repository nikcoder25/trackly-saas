/**
 * Competitors in use, for the billing meter. The plan limit is per client
 * (see PUT /api/brands/[id]), so the meter shows the client with the most
 * competitors against that limit, not the total across clients.
 */
export function competitorsUsed(brands: ReadonlyArray<unknown> | null | undefined): number {
  let most = 0;
  for (const b of brands ?? []) {
    const list = (b as { competitors?: unknown } | null)?.competitors;
    if (Array.isArray(list) && list.length > most) most = list.length;
  }
  return most;
}
