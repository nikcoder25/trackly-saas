import { pool } from '@/lib/db';
import { requireVerifiedAuth } from '@/lib/auth';
import { getBrandWithAccess } from '@/lib/helpers';
import { getDefaultModel, MODEL_PRICING } from '@/lib/ai-platforms';
import { GOOGLE_AI_ENGINES, isGoogleAiEngine } from '@/lib/constants';
import { perplexityRequestFeeUsd } from '@/lib/cost-tracker';
import { litescrapeConfigured, LITESCRAPE_CALL_USD } from '@/lib/litescrape';

const PLATFORMS = ['ChatGPT', 'Perplexity', 'Claude', 'Gemini', 'Grok', ...GOOGLE_AI_ENGINES];
const AVG_INPUT_TOKENS = 150;
const AVG_OUTPUT_TOKENS = 250;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireVerifiedAuth(request, pool);
  if (authResult instanceof Response) return authResult;
  const user = authResult;
  const { id } = await params;

  const access = await getBrandWithAccess(id, user.id);
  if (!access) return Response.json({ error: 'Brand not found' }, { status: 404 });

  const brand = access.brand;
  const queryCount = brand.queries?.length || 0;
  let totalCost = 0;
  const breakdown: Record<string, number> = {};

  const viaLitescrape = litescrapeConfigured() && process.env.GEMINI_VIA_LITESCRAPE !== 'false';
  for (const platform of PLATFORMS) {
    // Google AI engines, and Gemini visibility answers when Litescrape is on,
    // are a flat per-call fee rather than tokens.
    if (isGoogleAiEngine(platform) || (platform === 'Gemini' && viaLitescrape)) {
      const cost = queryCount * LITESCRAPE_CALL_USD;
      breakdown[platform] = Math.round(cost * 10000) / 10000;
      totalCost += cost;
      continue;
    }
    const model = getDefaultModel(platform);
    const pricing = MODEL_PRICING[model];
    if (!pricing) continue;
    const fee = platform === 'Perplexity' ? perplexityRequestFeeUsd(model) : 0;
    const cost = queryCount * ((AVG_INPUT_TOKENS * pricing.input + AVG_OUTPUT_TOKENS * pricing.output) / 1_000_000 + fee);
    breakdown[platform] = Math.round(cost * 10000) / 10000;
    totalCost += cost;
  }

  return Response.json({ queryCount, platforms: PLATFORMS.length, estimatedCost: Math.round(totalCost * 10000) / 10000, breakdown });
}
