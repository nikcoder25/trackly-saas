import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { resolveUiVersion, UI_FLAG_KEY } from '@/lib/ui-flag';
import { CLASSIC_SETTINGS_FALLBACK } from '@/lib/dashboard-nav-v3';

function query(sp: Record<string, string | string[] | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (Array.isArray(v)) v.forEach(x => q.append(k, x));
    else if (v != null) q.append(k, v);
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

// /dashboard/settings opens the first section (v3) or Brand Setup (classic).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const store = await cookies();
  const param = typeof sp.ui === 'string' ? sp.ui : null;
  const v3 = resolveUiVersion({ param, cookie: store.get(UI_FLAG_KEY)?.value }) === 'v3';
  redirect((v3 ? '/dashboard/settings/client' : CLASSIC_SETTINGS_FALLBACK.client) + query(sp));
}
