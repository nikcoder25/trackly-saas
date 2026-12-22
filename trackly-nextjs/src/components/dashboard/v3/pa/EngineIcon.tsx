'use client';
// Real marks for the seven AI engines, drawn inline (no image requests, no
// font). The lettered tiles in the design were placeholders.
//
// Before this, tables built their tile from a 5-engine list (ChatGPT,
// Claude, Gemini, Perplexity, Grok). Google AI Overview and Google AI Mode
// fell through to a made-up id with spaces in it ("google ai overview"),
// so the tile got no colour class and drew white letters on white: blank.

import * as React from 'react';

/* Paths from Simple Icons (CC0-1.0, simpleicons.org). */
const P_CLAUDE = 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z';
const P_GEMINI = 'M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81';
const P_PERPLEXITY = 'M22.3977 7.0896h-2.3106V.0676l-7.5094 6.3542V.1577h-1.1554v6.1966L4.4904 0v7.0896H1.6023v10.3976h2.8882V24l6.932-6.3591v6.2005h1.1554v-6.0469l6.9318 6.1807v-6.4879h2.8882V7.0896zm-3.4657-4.531v4.531h-5.355l5.355-4.531zm-13.2862.0676 4.8691 4.4634H5.6458V2.6262zM2.7576 16.332V8.245h7.8476l-6.1149 6.1147v1.9723H2.7576zm2.8882 5.0404v-3.8852h.0001v-2.6488l5.7763-5.7764v7.0111l-5.7764 5.2993zm12.7086.0248-5.7766-5.1509V9.0618l5.7766 5.7766v6.5588zm2.8882-5.0652h-1.733v-1.9723L13.3948 8.245h7.8478v8.087z';
const P_GOOGLE = 'M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z';

export type EngineId = 'chatgpt' | 'claude' | 'gemini' | 'perplexity' | 'grok' | 'aio' | 'aimode' | 'other';

/** Map any stored platform or model name to one of the seven engines. */
export function engineId(name: string | null | undefined): EngineId {
  const n = String(name || '').toLowerCase();
  if (n.includes('overview')) return 'aio';
  if (n.includes('ai mode') || n.includes('aimode') || n === 'ai_mode') return 'aimode';
  if (n.includes('chatgpt') || n.includes('openai') || n.startsWith('gpt')) return 'chatgpt';
  if (n.includes('claude') || n.includes('anthropic')) return 'claude';
  if (n.includes('gemini')) return 'gemini';
  if (n.includes('perplexity') || n.includes('sonar')) return 'perplexity';
  if (n.includes('grok') || n.includes('xai')) return 'grok';
  return 'other';
}

function Mark({ id }: { id: EngineId }) {
  switch (id) {
    case 'chatgpt':
      return (
        <g fill="none" stroke="#0D0D0D" strokeWidth={1.7}>
          <ellipse cx="12" cy="12" rx="4.1" ry="8.6" />
          <ellipse cx="12" cy="12" rx="4.1" ry="8.6" transform="rotate(60 12 12)" />
          <ellipse cx="12" cy="12" rx="4.1" ry="8.6" transform="rotate(120 12 12)" />
        </g>
      );
    case 'claude':
      return <path d={P_CLAUDE} fill="#D97757" />;
    case 'gemini':
      return <path d={P_GEMINI} fill="#3F7BEA" />;
    case 'perplexity':
      return <path d={P_PERPLEXITY} fill="#1F8292" />;
    case 'grok':
      return (
        <g fill="none" stroke="#111" strokeWidth={2} strokeLinecap="round">
          <path d="M16.6 5.6A7.6 7.6 0 0 0 5.4 15.9" />
          <path d="M7.4 18.4A7.6 7.6 0 0 0 18.6 8.1" />
          <path d="M19.5 4.5 4.5 19.5" />
        </g>
      );
    case 'aio':
      return (
        <>
          <path d={P_GOOGLE} fill="#4285F4" transform="translate(1.2 1.2) scale(.82)" />
          <path d="M19.5 1.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" fill="#FBBC04" />
        </>
      );
    case 'aimode':
      return (
        <>
          <circle cx="10.5" cy="10.5" r="6.6" fill="none" stroke="#34A853" strokeWidth={2.2} />
          <path d="M15.4 15.4 20.5 20.5" stroke="#34A853" strokeWidth={2.4} strokeLinecap="round" />
          <path d="M10.5 6.6l1.05 2.85 2.85 1.05-2.85 1.05-1.05 2.85-1.05-2.85-2.85-1.05 2.85-1.05z" fill="#4285F4" />
        </>
      );
    default:
      return <circle cx="12" cy="12" r="6" fill="none" stroke="#6E6E76" strokeWidth={2} />;
  }
}

/** A white tile with the engine's mark. Decorative: pair it with the name. */
/**
 * The one engine icon for every v3 page. With a className, label or muted it
 * is wrapped in a span the page can style (Competitors uses cv3-ei), with the
 * label for screen readers and a muted look for engines that did not answer.
 */
export function EngineIcon({ name, size = 28, label, muted, className }: {
  name: string; size?: number; label?: string; muted?: boolean; className?: string;
}) {
  const id = engineId(name);
  const pad = Math.round(size * 0.14);
  const icon = (
    <span className={`pa-eicon pa-e-${id}`} style={{ width: size, height: size, padding: pad }} aria-hidden="true" data-engine={id}>
      <svg viewBox="0 0 24 24" width={size - pad * 2 - 2} height={size - pad * 2 - 2} focusable="false">
        <Mark id={id} />
      </svg>
    </span>
  );
  if (!className && !label && !muted) return icon;
  return (
    <span className={[className, muted ? 'muted' : ''].filter(Boolean).join(' ')} data-engine-name={name} title={label}>
      {icon}
      {label && <span className="v3-sr">{label}</span>}
    </span>
  );
}
