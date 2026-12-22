'use client';

import { useUiFlag } from '@/contexts/UiFlagContext';
import { PageCheckTab } from '@/components/dashboard/v3/audits/AuditsV3';
import GeoAuditClassic from '../geo-audit/GeoAuditClassic';

// v3: Audits > Page check. Classic has no such page: it shows the classic GEO Audit page here.
export default function AuditsPage() {
  const { isV3 } = useUiFlag();
  return isV3 ? <PageCheckTab /> : <GeoAuditClassic />;
}
