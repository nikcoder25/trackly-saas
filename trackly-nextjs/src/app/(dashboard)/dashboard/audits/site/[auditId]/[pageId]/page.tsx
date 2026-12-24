'use client';

import { useParams } from 'next/navigation';
import { SiteAuditPageReport } from '@/components/dashboard/v3/audits/SiteAudit';

// The report of one page of a site audit ("Open page report").
export default function SiteAuditPageReportPage() {
  const params = useParams<{ auditId: string; pageId: string }>();
  return <SiteAuditPageReport auditId={String(params?.auditId || '')} pageId={String(params?.pageId || '')} />;
}
