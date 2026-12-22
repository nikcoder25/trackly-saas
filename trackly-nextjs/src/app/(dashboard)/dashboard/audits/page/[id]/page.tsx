'use client';

import { useParams } from 'next/navigation';
import { PageCheckDetail } from '@/components/dashboard/v3/audits/AuditsV3';

// One saved page check (opened from View or "What to fix"). The selected
// client must own it, or it must be linked to it (or to no client).
export default function PageCheckDetailPage() {
  const params = useParams<{ id: string }>();
  return <PageCheckDetail id={String(params?.id || '')} />;
}
