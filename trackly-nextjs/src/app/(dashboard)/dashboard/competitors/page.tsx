'use client';

import { useUiFlag } from '@/contexts/UiFlagContext';
import { RivalsTab } from '@/components/dashboard/v3/competitors/CompetitorsV3';
import CompetitorsClassic from './CompetitorsClassic';

export default function CompetitorsPage() {
  const { isV3 } = useUiFlag();
  return isV3 ? <RivalsTab /> : <CompetitorsClassic />;
}
