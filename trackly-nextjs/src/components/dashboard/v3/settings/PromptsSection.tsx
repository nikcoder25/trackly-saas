'use client';
/**
 * Settings > Prompts, for the client picked top-left only.
 *
 * Uses the brand-scoped endpoints of Prompts & answers:
 *   /api/brands/:id/tracked-prompts   list, add, remove (no scan, no credits)
 *   /api/brands/:id/discover-prompts  "Suggest for me" (AI calls, uses credits)
 *
 * One primary button, "Add prompts", with two ways in:
 *   Type or paste    (was: Bulk add, the single add box)
 *   Suggest for me   (was: Suggest, AI generate, Find prompts for me)
 * "Clear all" lives in the "..." menu and asks first.
 */

import * as React from 'react';
import { cleanPrompts, promptKey } from '@/lib/prompts-answers';
import {
  useScopedJson, useClient, sendJson, SearchBox, usePaging, Pager, Dialog, Confirm, ErrorCard, useNote,
} from '../pa/common';
import { V3Icon } from '../icons';
import { SectionHead, MoreMenu, SkeletonCards } from './ui';

interface Tracked { brandId: string; prompts: string[]; used: number; limit: number | null; canEdit: boolean }
interface Job { id: string; status: 'queued' | 'running' | 'done' | 'failed'; prompts: string[]; error: string | null; stages?: Array<{ key: string; label: string; status: string }> }

/**
 * Most AI scan credits one "Suggest for me" can use: up to 2 tries to write
 * prompts, 1 intent check (skipped when the keyword data service is set
 * up) and 1 topic sort (lib/prompt-discovery, lib/prompt-map). Each AI call
 * is logged as one credit in tenant_cost_events.
 */
export const SUGGEST_MAX_CREDITS = 4;

const CHUNK = 100;
function chunks<T>(a: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

function TypeOrPaste({ brandName, existing, room, onClose, onAdd }: {
  brandName: string; existing: string[]; room: number | null; onClose: () => void; onAdd: (p: string[]) => Promise<string | null>;
}) {
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const { add, skipped } = cleanPrompts(text.split('\n'), existing);
  const over = room != null && add.length > room;
  return (
    <Dialog title={`Add prompts for ${brandName}`} onClose={onClose}>
      <div className="pa-dialog-body">
        <label className="pa-field">
          <span>One prompt per line</span>
          <textarea rows={7} value={text} onChange={e => setText(e.target.value)} placeholder="best hvac company near me" />
        </label>
        <p className="pa-dim">
          {add.length} new prompt{add.length === 1 ? '' : 's'}{skipped.length ? `, ${skipped.length} skipped (already tracked, too short or too long)` : ''}.
          {room != null && ` Room for ${room} more on your plan.`} Nothing is scanned now: the next scan picks them up.
        </p>
      </div>
      {(err || over) && <p className="pa-err" role="alert">{err || `Only ${room} more fit on your plan.`}</p>}
      <div className="pa-dialog-actions">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary pa-dialog-primary" disabled={busy || !add.length || over}
          onClick={async () => { setBusy(true); setErr(null); const e = await onAdd(add); setBusy(false); if (e) setErr(e); }}>
          {busy ? 'Adding' : add.length ? `Add ${add.length} prompt${add.length === 1 ? '' : 's'}` : 'Add prompts'}
        </button>
      </div>
    </Dialog>
  );
}

function SuggestFlow({ brandId, brandName, existing, onClose, onAdd }: {
  brandId: string; brandName: string; existing: string[]; onClose: () => void; onAdd: (p: string[]) => Promise<string | null>;
}) {
  const enc = encodeURIComponent(brandId);
  const [phase, setPhase] = React.useState<'confirm' | 'working' | 'pick' | 'failed'>('confirm');
  const [job, setJob] = React.useState<Job | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [pick, setPick] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const alive = React.useRef(true);
  React.useEffect(() => () => { alive.current = false; }, []);

  const consume = (id: string) => { fetch(`/api/brands/${enc}/discover-prompts?job=${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }).catch(() => {}); };

  const start = async () => {
    setPhase('working'); setErr(null);
    try {
      const d = await sendJson<{ job: Job }>(`/api/brands/${enc}/discover-prompts`, 'POST', {});
      let j = d.job;
      while (alive.current && (j.status === 'queued' || j.status === 'running')) {
        await new Promise(r => setTimeout(r, 2000));
        const g = await sendJson<{ job: Job }>(`/api/brands/${enc}/discover-prompts?job=${encodeURIComponent(j.id)}`, 'GET');
        j = g.job;
        if (alive.current) setJob(j);
      }
      if (!alive.current) return;
      setJob(j);
      if (j.status === 'failed') { setErr(j.error || 'Could not suggest prompts.'); setPhase('failed'); consume(j.id); return; }
      const have = new Set(existing.map(promptKey));
      const fresh = (j.prompts || []).filter(p => !have.has(promptKey(p)));
      setPick(new Set(fresh));
      setJob({ ...j, prompts: fresh });
      setPhase('pick');
    } catch (e) {
      if (!alive.current) return;
      setErr((e as Error).message); setPhase('failed');
    }
  };

  const close = () => { if (job && phase === 'pick') consume(job.id); onClose(); };

  if (phase === 'confirm') {
    return (
      <Confirm title={`Suggest prompts for ${brandName}?`} confirmLabel="Suggest prompts" onClose={onClose} onConfirm={start}
        body={<>
          <p>Livesov asks AI to write buyer prompts for this client, keeps the ones with buying intent and sorts them by topic.</p>
          <p><b>Uses up to {SUGGEST_MAX_CREDITS} AI scan credits</b> from your monthly credits. No scan runs. You pick which prompts to add.</p>
        </>} />
    );
  }
  if (phase === 'working') {
    const running = job?.stages?.find(s => s.status === 'running');
    return (
      <Dialog title={`Suggesting prompts for ${brandName}`} onClose={close}>
        <div className="pa-dialog-body" role="status">
          <p>{running ? `${running.label}…` : 'Starting…'} This takes about a minute. You can close this and come back later.</p>
        </div>
        <div className="pa-dialog-actions"><button type="button" className="v3-btn v3-btn-secondary" onClick={close}>Close</button></div>
      </Dialog>
    );
  }
  if (phase === 'failed') {
    return (
      <Dialog title="Could not suggest prompts" onClose={onClose}>
        <p className="pa-err" role="alert">{err}</p>
        <div className="pa-dialog-actions"><button type="button" className="v3-btn v3-btn-secondary" onClick={onClose}>Close</button></div>
      </Dialog>
    );
  }
  const list = job?.prompts || [];
  const chosen = list.filter(p => pick.has(p));
  return (
    <Dialog title={`Suggested prompts for ${brandName}`} onClose={close}>
      <div className="pa-dialog-body">
        {list.length === 0 ? <p>No new prompts this time. Everything suggested is already tracked.</p> : (
          <>
            <p className="pa-dim">Untick any you do not want. Nothing is scanned now.</p>
            <div className="st-checks">
              {list.map(p => (
                <label key={p} className="st-check">
                  <input type="checkbox" checked={pick.has(p)} onChange={e => setPick(s => { const n = new Set(s); if (e.target.checked) n.add(p); else n.delete(p); return n; })} />
                  <span>{p}</span>
                </label>
              ))}
            </div>
          </>
        )}
      </div>
      {err && <p className="pa-err" role="alert">{err}</p>}
      <div className="pa-dialog-actions">
        <button type="button" className="v3-btn v3-btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="v3-btn v3-btn-primary pa-dialog-primary" disabled={busy || !chosen.length}
          onClick={async () => {
            setBusy(true); setErr(null);
            const e = await onAdd(chosen);
            setBusy(false);
            if (e) setErr(e); else if (job) consume(job.id);
          }}>
          {busy ? 'Adding' : `Add ${chosen.length} prompt${chosen.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </Dialog>
  );
}

export default function PromptsSection() {
  const client = useClient();
  const enc = client.id ? encodeURIComponent(client.id) : null;
  const tracked = useScopedJson<Tracked>(enc ? `/api/brands/${enc}/tracked-prompts` : null);
  const [query, setQuery] = React.useState('');
  const [addOpen, setAddOpen] = React.useState(false);
  const [mode, setMode] = React.useState<null | 'type' | 'suggest'>(null);
  const [removing, setRemoving] = React.useState<string | null>(null);
  const [clearing, setClearing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [actErr, setActErr] = React.useState<string | null>(null);
  const note = useNote();
  const menuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!addOpen) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setAddOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setAddOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [addOpen]);

  const data = tracked.data;
  const prompts = React.useMemo(() => data?.prompts || [], [data]);
  const shown = React.useMemo(() => {
    const k = query.trim().toLowerCase();
    return k ? prompts.filter(p => p.toLowerCase().includes(k)) : prompts;
  }, [prompts, query]);
  const paging = usePaging(shown.length, `${client.id}|${query}`);
  const name = client.name || 'this client';

  const head = <SectionHead title="Prompts" lede="The prompts Livesov asks the AI engines for this client." client={client.name} />;
  if (tracked.error) return <>{head}<ErrorCard message={tracked.error} onRetry={tracked.reload} /></>;
  if (!data || !enc) return <>{head}<SkeletonCards label="Loading prompts" n={2} /></>;

  const room = data.limit == null ? null : Math.max(0, data.limit - data.used);
  const add = async (list: string[]): Promise<string | null> => {
    try {
      let added = 0;
      for (const part of chunks(list, CHUNK)) {
        const r = await sendJson<{ added: string[] }>(`/api/brands/${enc}/tracked-prompts`, 'POST', { prompts: part });
        added += r.added.length;
      }
      tracked.reload();
      setMode(null);
      note.show(`${added} prompt${added === 1 ? '' : 's'} added. The next scan asks them.`);
      return null;
    } catch (e) { return (e as Error).message; }
  };
  const remove = async (list: string[]) => {
    setBusy(true); setActErr(null);
    try {
      for (const part of chunks(list, CHUNK)) await sendJson(`/api/brands/${enc}/tracked-prompts`, 'DELETE', { prompts: part });
      tracked.reload();
      setRemoving(null); setClearing(false);
      note.show(list.length === 1 ? 'Prompt removed.' : `${list.length} prompts removed.`);
    } catch (e) { setActErr((e as Error).message); }
    setBusy(false);
  };

  return (
    <>
      {head}
      <section className="st-card" aria-label="Prompts list">
        <div className="st-tools">
          <SearchBox label="Search prompts" value={query} onChange={setQuery} />
          <span className="st-count" data-testid="st-prompt-count">{prompts.length} prompt{prompts.length === 1 ? '' : 's'}</span>
          {data.canEdit && (
            <div className="st-tools-r">
              <div className="st-menu-wrap" ref={menuRef}>
                <button type="button" className="v3-btn v3-btn-primary st-btn-sm" aria-haspopup="menu" aria-expanded={addOpen}
                  onClick={() => setAddOpen(o => !o)} disabled={room === 0}>
                  <V3Icon name="plus" size={16} />Add prompts
                </button>
                {addOpen && (
                  <div className="st-menu" role="menu">
                    <button type="button" role="menuitem" onClick={() => { setAddOpen(false); setMode('type'); }}>
                      Type or paste<small>One per line. No credits.</small>
                    </button>
                    <button type="button" role="menuitem" onClick={() => { setAddOpen(false); setMode('suggest'); }}>
                      Suggest for me<small>Uses up to {SUGGEST_MAX_CREDITS} AI scan credits</small>
                    </button>
                  </div>
                )}
              </div>
              <MoreMenu label="More prompt actions" items={[
                { label: 'Clear all', danger: true, disabled: !prompts.length, onSelect: () => { setActErr(null); setClearing(true); } },
              ]} />
            </div>
          )}
        </div>
        {data.limit != null && (
          <p className="st-help">{data.used} of {data.limit} prompts used on your plan, across all clients.{room === 0 ? ' Remove some to add more.' : ''}</p>
        )}
        {prompts.length === 0 ? (
          <div className="st-empty">
            <p className="st-empty-t">No prompts yet.</p>
            <p className="st-help">Add the questions buyers ask AI about this kind of business.</p>
          </div>
        ) : shown.length === 0 ? (
          <p className="st-help">No prompt matches “{query}”.</p>
        ) : (
          <>
            <ul className="st-plist" data-testid="st-prompt-list">
              {shown.slice(paging.from, paging.to).map(p => (
                <li key={p}>
                  <span>{p}</span>
                  {data.canEdit && <MoreMenu label={`More for ${p}`} items={[{ label: 'Remove', danger: true, onSelect: () => { setActErr(null); setRemoving(p); } }]} />}
                </li>
              ))}
            </ul>
            <Pager total={shown.length} p={paging} noun="prompts" />
          </>
        )}
      </section>

      {mode === 'type' && <TypeOrPaste brandName={name} existing={prompts} room={room} onClose={() => setMode(null)} onAdd={add} />}
      {mode === 'suggest' && client.id && <SuggestFlow brandId={client.id} brandName={name} existing={prompts} onClose={() => setMode(null)} onAdd={add} />}
      {removing && (
        <Confirm title="Remove this prompt?" danger confirmLabel="Remove" busy={busy} error={actErr}
          body={<p>“{removing}” stops being asked for {name}. Past answers stay.</p>}
          onConfirm={() => remove([removing])} onClose={() => setRemoving(null)} />
      )}
      {clearing && (
        <Confirm title={`Clear all ${prompts.length} prompts for ${name}?`} danger confirmLabel="Clear all" busy={busy} error={actErr}
          body={<p>They stop being asked from the next scan. Past answers stay. Other clients are not changed.</p>}
          onConfirm={() => remove(prompts)} onClose={() => setClearing(false)} />
      )}
      {note.el}
    </>
  );
}
