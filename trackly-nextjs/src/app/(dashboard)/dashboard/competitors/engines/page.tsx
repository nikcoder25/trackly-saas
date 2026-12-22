'use client';

import { useUiFlag } from '@/contexts/UiFlagContext';
import { EngineHealthTab } from '@/components/dashboard/v3/competitors/CompetitorsV3';
import PlatformsClassic from '../../platforms/PlatformsClassic';

// v3: Engine health tab (was Platform Status). Classic shows Platform Status.
export default function CompetitorsEnginesPage() {
  const { isV3 } = useUiFlag();
  return isV3 ? <EngineHealthTab /> : <PlatformsClassic />;
}
