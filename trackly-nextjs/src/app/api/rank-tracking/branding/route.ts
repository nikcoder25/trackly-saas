/**
 * GET /api/rank-tracking/branding - logo, colors, custom domain, Slack webhook (set or not).
 * PUT /api/rank-tracking/branding - save them.
 */
import { rankCaller, jsonBody, noStore, str } from '@/lib/rank-tracking/http';
import { getSavedBranding, logoSrc } from '@/lib/rank-tracking/reports';
import { featureRefusal, planHasFeature, planLock } from '@/lib/plan-features';
import { getSlackWebhook, saveBranding } from '@/lib/rank-tracking/clients';

export async function GET(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  // The form shows what is saved, even on a plan where it is not in use.
  const b = await getSavedBranding(c.accountId);
  const slack = await getSlackWebhook(c.accountId);
  return Response.json({ ...b, logoSrc: logoSrc(c.accountId, b.logoUrl), slackConnected: !!slack, planLock: planLock(c.plan, 'whiteLabel') }, noStore);
}

export async function PUT(request: Request): Promise<Response> {
  const c = await rankCaller(request);
  if (c instanceof Response) return c;
  const b = await jsonBody(request);
  if (!b) return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  // Removing the Slack webhook is always allowed; everything else here is white-label.
  if (!planHasFeature(c.plan, 'whiteLabel')) {
    if (b.slackWebhook !== 'remove') return featureRefusal('whiteLabel');
    await saveBranding(c.accountId, { ...(await getSavedBranding(c.accountId)), slackWebhook: '' });
    return Response.json({ ok: true });
  }
  const current = await getSlackWebhook(c.accountId);
  await saveBranding(c.accountId, {
    agencyName: str(b.agencyName, 80), logoUrl: str(b.logoUrl, 500), primaryColor: str(b.primaryColor, 7), customDomain: str(b.customDomain, 200),
    // Blank keeps the saved webhook; "remove" clears it.
    slackWebhook: b.slackWebhook === 'remove' ? '' : str(b.slackWebhook, 500) || current,
  });
  return Response.json({ ok: true });
}
