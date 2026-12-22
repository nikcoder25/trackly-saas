/**
 * The "Your facts" list on Facts AI gets wrong: human labels in place of
 * raw keys, four groups, and duplicate facts shown once.
 *
 * Read time only. Stored facts are never renamed, merged or deleted here:
 * a shown row keeps every stored key it stands for, so an edit or delete the
 * user asks for reaches all of them.
 */

export interface StoredFact { key: string; value: string; category?: string | null }

export type FactGroup = 'Contact' | 'Hours' | 'Service area' | 'Company';
export const FACT_GROUPS: FactGroup[] = ['Contact', 'Hours', 'Service area', 'Company'];

export interface FactRow {
  /** Stable id for the row: its first stored key. */
  id: string;
  label: string;
  value: string;
  /** What to show: "true" reads as "Yes". */
  display: string;
  group: FactGroup;
  /** Every stored key this row stands for (2+ when duplicates were merged). */
  keys: string[];
  category: string;
}

const LABELS: Record<string, string> = {
  address: 'Address',
  headquarters_address: 'Headquarters address',
  headquarters_city: 'City',
  phone: 'Phone',
  phone_number: 'Phone',
  email: 'Email',
  email_address: 'Email',
  website: 'Website',
  company_name: 'Company name',
  owner_name: 'Owner',
  company_type: 'Company type',
  ownership_type: 'Ownership',
  bbb_accreditation_date: 'BBB accredited since',
  bbb_rating: 'BBB rating',
  google_rating: 'Google rating',
  google_rating_platform: 'Rating site',
  certifications: 'Certifications',
  hours: 'Opening hours',
  opening_hours: 'Opening hours',
  operating_hours: 'Opening hours',
  availability: 'Availability',
  emergency_service_availability: 'Emergency service hours',
  emergency_service_available: 'Emergency service',
  cooling_services: 'Cooling services',
  heating_services: 'Heating services',
  ductwork_iaq_services: 'Ductwork and air quality services',
  other_services: 'Other services',
  full_service_area_cities: 'Towns served',
  service_area_towns: 'Towns served',
  primary_service_city: 'Main city',
  service_area_general: 'Service region',
  service_area_region: 'Service region',
  financing_available: 'Financing',
  founded: 'Founded',
  year_founded: 'Founded',
};

const UPPER = new Set(['bbb', 'hvac', 'iaq', 'ac', 'url', 'faq', 'llc', 'id', 'seo', 'gbp']);

/** "bbb_accreditation_date" reads as "BBB accredited since"; unknown keys as "Sentence case". */
export function factLabel(key: string): string {
  const k = normKey(key);
  if (LABELS[k]) return LABELS[k];
  const words = k.split('_').filter(Boolean).map(w => (UPPER.has(w) ? w.toUpperCase() : w));
  if (words.length === 0) return key;
  const first = words[0];
  words[0] = first === first.toUpperCase() ? first : first.charAt(0).toUpperCase() + first.slice(1);
  return words.join(' ');
}

export function normKey(key: string): string {
  return String(key || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function factGroup(key: string, category?: string | null): FactGroup {
  const k = normKey(key);
  const c = String(category || '').toLowerCase();
  if (/hours|availability|open_|opening|closing|schedule/.test(k) || /emergency_service/.test(k) || c === 'hours') return 'Hours';
  if (/service_area|_cities$|_towns$|service_city|counties|zip_codes|regions?_served|areas_served/.test(k) || c === 'service area' || c === 'service_area') return 'Service area';
  if (/address|phone|email|website|headquarters_city|^city$|contact/.test(k) || c === 'contact') return 'Contact';
  return 'Company';
}

/** "true" and "false" read as Yes and No. Nothing else changes. */
export function factDisplay(value: string): string {
  const v = String(value ?? '').trim();
  if (/^true$/i.test(v)) return 'Yes';
  if (/^false$/i.test(v)) return 'No';
  return v;
}

/**
 * Keys that mean the same thing. Two stored facts in one of these sets are
 * one fact when their values match (case, spacing and punctuation aside);
 * when the values differ both rows stay, so nothing true is hidden.
 */
export const SAME_FACT: string[][] = [
  ['address', 'headquarters_address'],
  ['company_type', 'ownership_type'],
  ['operating_hours', 'availability', 'hours', 'opening_hours'],
  ['phone', 'phone_number'],
  ['email', 'email_address'],
  ['full_service_area_cities', 'service_area_towns'],
  ['service_area_general', 'service_area_region'],
];

function sameValue(a: string, b: string): boolean {
  const n = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return n(a) === n(b);
}

/** The shown rows: labelled, grouped (in FACT_GROUPS order) and duplicates shown once. */
export function factRows(facts: StoredFact[]): FactRow[] {
  const rows: FactRow[] = [];
  const used = new Set<number>();
  facts.forEach((f, i) => {
    if (used.has(i)) return;
    used.add(i);
    const k = normKey(f.key);
    const set = SAME_FACT.find(s => s.includes(k));
    const keys = [f.key];
    if (set) {
      facts.forEach((g, j) => {
        if (used.has(j)) return;
        if (set.includes(normKey(g.key)) && sameValue(g.value, f.value)) { keys.push(g.key); used.add(j); }
      });
    }
    // Label after the set's first key that is present, so "Address" wins over
    // "Headquarters address" whichever was stored first.
    const labelKey = set && keys.length > 1 ? set.find(s => keys.some(x => normKey(x) === s)) || f.key : f.key;
    rows.push({
      id: f.key,
      label: factLabel(labelKey),
      value: f.value,
      display: factDisplay(f.value),
      group: factGroup(labelKey, f.category),
      keys,
      category: f.category || 'general',
    });
  });
  return FACT_GROUPS.flatMap(g => rows.filter(r => r.group === g));
}
