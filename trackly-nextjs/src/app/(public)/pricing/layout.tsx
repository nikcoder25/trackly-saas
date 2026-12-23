import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Pricing | Rank Tracking + AI Visibility from $19/mo | Livesov',
  description: 'Google rank tracking by city plus AI brand monitoring on 7 engines: ChatGPT, Claude, Gemini, Perplexity, Grok and Google AI. From $19/mo, 7-day free trial.',
  alternates: { canonical: '/pricing' },
  openGraph: {
    title: 'Pricing | Rank Tracking + AI Visibility from $19/mo | Livesov',
    description: 'Google rank tracking by city plus AI brand monitoring on 7 engines: ChatGPT, Claude, Gemini, Perplexity, Grok and Google AI. From $19/mo, 7-day free trial.',
    url: 'https://livesov.com/pricing',
    siteName: 'Livesov',
    type: 'website',
    images: [{ url: 'https://livesov.com/og-image.png', width: 1200, height: 630, alt: 'Livesov pricing: generative engine optimization tools and plans' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Pricing | Rank Tracking + AI Visibility from $19/mo | Livesov',
    description: 'Google rank tracking by city plus AI brand monitoring on 7 engines: ChatGPT, Claude, Gemini, Perplexity, Grok and Google AI. From $19/mo, 7-day free trial.',
    images: ['https://livesov.com/og-image.png'],
  },
};

export default function PricingLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
