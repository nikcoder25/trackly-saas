'use client';

import { useUiFlag } from '@/contexts/UiFlagContext';
import { ListingsTab } from '@/components/dashboard/v3/audits/AuditsV3';
import NapAuditsClassic from '../../nap-audits/NapAuditsClassic';

// v3: Audits > Listings. Classic shows the classic NAP Audits page here.
export default function AuditsListingsPage() {
  const { isV3 } = useUiFlag();
  return isV3 ? <ListingsTab /> : <NapAuditsClassic />;
}
