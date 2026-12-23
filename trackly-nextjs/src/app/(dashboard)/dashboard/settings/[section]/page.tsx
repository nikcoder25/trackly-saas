import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { resolveUiVersion, UI_FLAG_KEY } from '@/lib/ui-flag';
import { CLASSIC_SETTINGS_FALLBACK } from '@/lib/dashboard-nav-v3';
import SettingsV3, { type SettingsSectionId } from '@/components/dashboard/v3/settings/SettingsV3';

function query(sp: Record<string, string | string[] | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (Array.isArray(v)) v.forEach(x => q.append(k, x));
    else if (v != null) q.append(k, v);
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

// Settings sections are v3 only. Classic opens the classic page that holds
// the same things, so a shared link works in both designs.
export default async function Page({ params, searchParams }: {
  params: Promise<{ section: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { section } = await params;
  const sp = await searchParams;
  const fallback = CLASSIC_SETTINGS_FALLBACK[section];
  if (!fallback) notFound();
  const store = await cookies();
  const param = typeof sp.ui === 'string' ? sp.ui : null;
  if (resolveUiVersion({ param, cookie: store.get(UI_FLAG_KEY)?.value }) !== 'v3') {
    redirect(fallback + query(sp));
  }
  return <Suspense fallback={null}><SettingsV3 section={section as SettingsSectionId} /></Suspense>;
}
