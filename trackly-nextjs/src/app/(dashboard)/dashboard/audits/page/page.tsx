'use client';

import { useUiFlag } from '@/contexts/UiFlagContext';
import { PageCheckTab } from '@/components/dashboard/v3/audits/AuditsV3';
import GeoAuditClassic from '../../geo-audit/GeoAuditClassic';

// v3: Audits > Page check (one page at a time). It was the first Audits tab
// before the Site audit; saved page checks still open at /dashboard/audits/page/:id.
export default function PageCheckPage() {
  const { isV3 } = useUiFlag();
  return isV3 ? <PageCheckTab /> : <GeoAuditClassic />;
}
