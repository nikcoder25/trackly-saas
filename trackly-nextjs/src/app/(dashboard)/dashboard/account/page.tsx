import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { resolveUiVersion, UI_FLAG_KEY } from '@/lib/ui-flag';
import { v3RedirectFor } from '@/lib/dashboard-nav-v3';
import AccountClassic from './AccountClassic';

// v3 moves this page into Settings: redirect there and keep the query
// (?brand= and the rest). Classic keeps the page as it was. next.config
// does the same redirect first; this covers ?ui=v3.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const store = await cookies();
  const param = typeof sp.ui === 'string' ? sp.ui : null;
  if (resolveUiVersion({ param, cookie: store.get(UI_FLAG_KEY)?.value }) === 'v3') {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) {
      if (Array.isArray(v)) v.forEach(x => q.append(k, x));
      else if (v != null) q.append(k, v);
    }
    redirect(v3RedirectFor('/dashboard/account', q.toString())!);
  }
  return <AccountClassic />;
}
