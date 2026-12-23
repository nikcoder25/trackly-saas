// The app ships without @types/react-dom; this covers the one call it makes
// (the v3 client switcher's portal).
declare module 'react-dom' {
  import type { ReactNode, ReactPortal } from 'react';
  export function createPortal(children: ReactNode, container: Element | DocumentFragment, key?: string | null): ReactPortal;
}
