import Link from 'next/link';

/** Shown where a saved feature is paused because the plan does not include it. */
export function PlanLockNote({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <p role="note" data-testid="plan-lock" style={{ margin: 0, padding: '10px 12px', borderRadius: 8, background: '#fff7ed', border: '1px solid #fed7aa', color: '#9a3412', fontSize: 14, lineHeight: 1.5 }}>
      {text}{' '}
      <Link href="/dashboard/billing" style={{ color: '#9a3412', fontWeight: 600, textDecoration: 'underline' }}>See plans</Link>
    </p>
  );
}
