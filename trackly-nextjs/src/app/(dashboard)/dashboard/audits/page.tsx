'use client';

import { useUiFlag } from '@/contexts/UiFlagContext';
import { SiteAuditTab } from '@/components/dashboard/v3/audits/SiteAudit';
import GeoAuditClassic from '../geo-audit/GeoAuditClassic';

// v3: Audits > Site audit (the first tab). Classic has no such page: it shows the classic GEO Audit page here.
export default function AuditsPage() {
  const { isV3 } = useUiFlag();
  return isV3 ? <SiteAuditTab /> : <GeoAuditClassic />;
}
