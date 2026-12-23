'use client';

import { useEffect } from 'react';

/* Fades and slides `[data-reveal]` blocks in once, the first time each one
   scrolls into view. Content is visible without JavaScript and for anyone
   who prefers reduced motion: the hidden start state only applies once this
   runs and adds `lf-js` to the page wrapper, and blocks already on screen
   are marked shown before that, so the first screen never flickers. */
export default function RevealOnScroll({ root = '.lf' }: { root?: string }) {
  useEffect(() => {
    const wrap = document.querySelector<HTMLElement>(root);
    if (!wrap) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
    const els = Array.from(wrap.querySelectorAll<HTMLElement>('[data-reveal]'));
    const vh = window.innerHeight;
    for (const el of els) {
      if (el.getBoundingClientRect().top < vh) el.classList.add('in');
    }
    wrap.classList.add('lf-js');
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    for (const el of els) if (!el.classList.contains('in')) io.observe(el);
    return () => io.disconnect();
  }, [root]);
  return null;
}
