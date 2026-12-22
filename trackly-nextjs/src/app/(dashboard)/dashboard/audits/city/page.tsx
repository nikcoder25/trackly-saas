'use client';

import { useUiFlag } from '@/contexts/UiFlagContext';
import { CityTab } from '@/components/dashboard/v3/audits/AuditsV3';
import GeoAuditsClassic from '../../geo-audits/GeoAuditsClassic';

// v3: Audits > By city. Classic shows the classic Regional Audits page here.
export default function AuditsCityPage() {
  const { isV3 } = useUiFlag();
  return isV3 ? <CityTab /> : <GeoAuditsClassic />;
}
