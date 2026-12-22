'use client';

import { useUiFlag } from '@/contexts/UiFlagContext';
import { TrendTab } from '@/components/dashboard/v3/competitors/CompetitorsV3';
import TrendsClassic from '../../trends/TrendsClassic';

// v3: Trend tab (SOV Trends + AI Volatility). Classic has no such page, so it
// shows the classic SOV Trends page here.
export default function CompetitorsTrendPage() {
  const { isV3 } = useUiFlag();
  return isV3 ? <TrendTab /> : <TrendsClassic />;
}
