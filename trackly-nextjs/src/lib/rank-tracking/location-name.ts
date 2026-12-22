/**
 * DataForSEO names some places with the town repeated as its own district:
 * "Chesham,Chesham,England,United Kingdom". Google, Serper and people say
 * "Chesham, England, United Kingdom". A location name is stored and shown
 * with adjacent repeats collapsed. Matching never depends on the name: the
 * keyword's unique key and DataForSEO use location_code, which is kept.
 */
export function cleanLocationName(name: string | null | undefined): string {
  const out: string[] = [];
  for (const p of String(name || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!out.length || out[out.length - 1].toLowerCase() !== p.toLowerCase()) out.push(p);
  }
  return out.join(',');
}
