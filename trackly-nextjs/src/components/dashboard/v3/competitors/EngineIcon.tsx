'use client';
// Engine marks come from the one shared v3 icon (pa/EngineIcon, real marks
// for all seven engines). This wrapper only adds a text label for screen
// readers and a muted look for engines that did not answer.

import * as React from 'react';
import { EngineIcon as SharedEngineIcon } from '../pa/EngineIcon';

export function EngineIcon({ name, size = 28, label, muted }: { name: string; size?: number; label?: string; muted?: boolean }) {
  return (
    <span className={'cv3-ei' + (muted ? ' muted' : '')} data-engine-name={name} title={label}>
      <SharedEngineIcon name={name} size={size} />
      {label && <span className="v3-sr">{label}</span>}
    </span>
  );
}
