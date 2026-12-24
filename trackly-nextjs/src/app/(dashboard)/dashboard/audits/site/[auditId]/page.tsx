'use client';

import { useParams } from 'next/navigation';
import { SiteAuditTab } from '@/components/dashboard/v3/audits/SiteAudit';

// One past site audit, opened from "Past audits".
export default function PastSiteAuditPage() {
  const params = useParams<{ auditId: string }>();
  return <SiteAuditTab auditId={String(params?.auditId || '')} />;
}
