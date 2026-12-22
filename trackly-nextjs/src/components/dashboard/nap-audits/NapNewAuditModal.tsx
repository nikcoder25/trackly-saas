'use client';

// The "New NAP audit" form dialog, shared by the classic NAP Audits page and
// the v3 Audits > Listings tab (moved here unchanged from the classic page).

import React, { useEffect, useState } from 'react';
import NapAuditForm, { type NapAuditFormValues } from '@/components/dashboard/NapAuditForm';
import { extractUrlsFromText } from '@/lib/nap-verify';
import { splitCityRegion } from '@/lib/brand-location';

export interface NewAuditModalProps {
  brandId: string;
  brandName: string | null;
  brandCity: string | null;
  onClose: () => void;
  onCreated: (msg?: string) => void;
}

// Mirrors NAP_MAX_URLS in lib/nap-audit-run.ts. Hard-coded here so the
// chunker can run without importing the server-only fetcher into the
// client bundle.
const NEW_AUDIT_CHUNK_SIZE = 500;
// Mirrors NAP_PASTE_CAP in NapAuditForm - the ceiling the form itself allows.
const NEW_AUDIT_PASTE_CAP = 5_000;

export default function NewAuditModal({ brandId, brandName, brandCity, onClose, onCreated }: NewAuditModalProps) {
  const [submitProgress, setSubmitProgress] = useState<string | undefined>();
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function postOne(values: NapAuditFormValues): Promise<void> {
    const res = await fetch('/api/nap-audits', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...values, brandId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((typeof data?.error === 'string' && data.error) || `Failed (HTTP ${res.status})`);
  }

  /**
   * Submit handler for the new-audit form. If the user pasted/imported
   * more than NEW_AUDIT_CHUNK_SIZE URLs we slice the list into
   * NEW_AUDIT_CHUNK_SIZE-sized batches and create one audit per batch,
   * appending " (i/N)" to the label so the dashboard list shows them as
   * a coherent set. We post sequentially: the worker behind each audit
   * already runs in `after()`, so back-to-back POSTs don't pile up
   * synchronous work - and on a partial failure the user keeps the
   * audits that did succeed instead of losing the whole batch.
   */
  async function create(values: NapAuditFormValues) {
    // Same tokenizer the form uses for its count/preview and the server uses
    // on ingest, so "we'll create N audits" and what actually lands agree -
    // scheme-less domains and comma-separated CSV cells included.
    const urlList = extractUrlsFromText(values.urls, NEW_AUDIT_PASTE_CAP);
    if (urlList.length <= NEW_AUDIT_CHUNK_SIZE) {
      await postOne(values);
      onCreated();
      onClose();
      return;
    }
    const chunks: string[][] = [];
    for (let i = 0; i < urlList.length; i += NEW_AUDIT_CHUNK_SIZE) {
      chunks.push(urlList.slice(i, i + NEW_AUDIT_CHUNK_SIZE));
    }
    const base = values.label;
    let created = 0;
    try {
      for (let i = 0; i < chunks.length; i++) {
        setSubmitProgress(`Creating ${i + 1}/${chunks.length}…`);
        await postOne({
          ...values,
          label: `${base} (${i + 1}/${chunks.length})`,
          urls: chunks[i].join('\n'),
        });
        created++;
      }
      onCreated(`Created ${created} audits - watch the live progress below.`);
      onClose();
    } catch (err) {
      // Surface partial-success so the user knows what landed before the
      // failure - the form's error renderer will show this message and
      // leave the modal open so they can retry with the remaining URLs.
      if (created > 0) {
        onCreated(
          `Created ${created} of ${chunks.length} audits before "${(err as Error).message}". Remove the imported URLs that already ran and try again for the rest.`,
        );
      }
      throw err;
    } finally {
      setSubmitProgress(undefined);
    }
  }

  // Pre-fill the Pull-from-Google query with the selected brand so the
  // button is immediately useful - falls back to just the name if no
  // city is on the brand record. Pre-seeding the form's label/canonical
  // with the brand name saves the user from retyping context they
  // already chose in the top-bar dropdown.
  const gbpQuery = [brandName, brandCity].filter((s): s is string => !!s && s.trim().length > 0).join(' ');
  // The brand location is free text like "Hatfield, England": only the
  // first part is the city, the second is the state / region.
  const loc = splitCityRegion(brandCity);
  const formInitial = brandName
    ? {
        label: `${brandName} - NAP audit`,
        canonical: { name: brandName, city: loc.city || undefined, region: loc.region || undefined },
      }
    : undefined;

  return (
    <div role="dialog" aria-modal="true" aria-label="New NAP audit" onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} className="card" style={{ width: '100%', maxWidth: 520, padding: 20, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)', margin: 0 }}>New NAP audit</h2>
          <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: 20, cursor: 'pointer', lineHeight: 1, padding: 0, minWidth: 44, minHeight: 44 }}>×</button>
        </div>
        <NapAuditForm
          initial={formInitial}
          defaultGbpQuery={gbpQuery}
          submitLabel="Create & run"
          submitProgressLabel={submitProgress}
          allowAutoSplit
          onSubmit={create}
          onCancel={onClose}
        />
      </div>
    </div>
  );
}

