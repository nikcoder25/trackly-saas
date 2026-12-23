'use client';
/**
 * Settings > Client details, for the client picked top-left only.
 *
 * Reads GET /api/brands/:id/settings and saves through PUT /api/brands/:id,
 * both scoped to that client. Edits are a draft: the save bar shows only
 * while the draft differs from what is saved. Fix names (rivals saved as
 * web addresses) reuses the Competitors form and saves right away.
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useBrands } from '@/contexts/BrandContext';
import { PLATFORM_COLORS, isGoogleAiEngine } from '@/lib/constants';
import { ALL_ENGINES } from '@/lib/brand-engines';
import { isWebAddress, needsName } from '@/lib/rivals';
import { useScopedJson, useClient, sendJson, Confirm, ErrorCard, useNote } from '../pa/common';
import { FixNamesDialog } from '../competitors/CompetitorsV3';
import { SectionHead, Switch, MoreMenu, SkeletonCards } from './ui';

interface SettingsData {
  brandId: string; name: string; website: string; industry: string; city: string; country: string;
  nearbyAreas: string[]; aliases: string[]; competitors: string[]; competitorNames: Record<string, string>;
  rivals: Array<{ value: string; needsName: boolean }>;
  goal: number | null; platforms: string[];
  engines: { on: string[]; usingPlanDefault: boolean; chatLimit: number; total: number };
  limits: { competitors: number | null };
  canEdit: boolean; canDelete: boolean;
}

interface Draft {
  name: string; website: string; industry: string; aliases: string[]; city: string; nearbyAreas: string[];
  competitors: string[]; goal: string; engines: string[];
}

const TILE: Record<string, string> = {
  ChatGPT: 'GP', Claude: 'CL', Gemini: 'GE', Perplexity: 'PX', Grok: 'GR', 'Google AI Overview': 'AO', 'Google AI Mode': 'AM',
};

function toDraft(d: SettingsData): Draft {
  return {
    name: d.name, website: d.website, industry: d.industry, aliases: d.aliases, city: d.city, nearbyAreas: d.nearbyAreas,
    competitors: d.competitors, goal: d.goal == null ? '' : String(d.goal), engines: d.engines.on,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Other names from the client name and website, as the old Brand Setup made them. */
export function suggestAliases(name: string, website: string, existing: string[]): string[] {
  const auto = new Set<string>();
  const n = name.trim();
  if (!n) return [];
  const words = n.split(/\s+/);
  const lowerWords = n.toLowerCase().split(/\s+/);
  auto.add(n.toLowerCase());
  if (words.length > 1) { auto.add(words.join('')); auto.add(lowerWords.join('')); auto.add(lowerWords.join('-')); }
  const main = words.length >= 2 ? words.slice(0, -1).join(' ') : n;
  if (!main.endsWith("'s") && !main.endsWith("s'")) { auto.add(main + "'s"); if (main.endsWith('s')) auto.add(main + "'"); }
  const domain = website.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  if (domain) { auto.add(domain); auto.add(domain.split('.')[0]); auto.add('www.' + domain); }
  const have = new Set(existing.map(a => a.toLowerCase()));
  return [...auto].filter(a => a.length >= 2 && !have.has(a.toLowerCase()));
}

function ChipList({ items, onRemove, label }: { items: string[]; onRemove?: (i: number) => void; label: string }) {
  return (
    <>
      {items.map((a, i) => (
        <span key={`${a}-${i}`} className="st-chip"><span>{a}</span>
          {onRemove && <button type="button" aria-label={`Remove ${label} ${a}`} onClick={() => onRemove(i)}>×</button>}
        </span>
      ))}
    </>
  );
}

function AddInline({ label, placeholder, onAdd, disabled }: { label: string; placeholder: string; onAdd: (v: string) => string | null; disabled?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [v, setV] = React.useState('');
  const [err, setErr] = React.useState<string | null>(null);
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => { if (open) ref.current?.focus(); }, [open]);
  if (!open) {
    return <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={() => setOpen(true)} disabled={disabled}>+ {label}</button>;
  }
  const submit = () => {
    const e = onAdd(v.trim());
    if (e) { setErr(e); return; }
    setV(''); setErr(null); setOpen(false);
  };
  return (
    <span className="st-row">
      <input ref={ref} className="st-in" style={{ width: 220 }} aria-label={label} placeholder={placeholder} value={v} maxLength={120}
        onChange={e => setV(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } if (e.key === 'Escape') setOpen(false); }} />
      <button type="button" className="v3-btn v3-btn-secondary st-btn-sm" onClick={submit} disabled={!v.trim()}>Add</button>
      <button type="button" className="st-linkbtn" onClick={() => { setOpen(false); setErr(null); }}>Cancel</button>
      {err && <span className="pa-err" role="alert" style={{ margin: 0 }}>{err}</span>}
    </span>
  );
}

export default function ClientDetails() {
  const router = useRouter();
  const { refreshBrands, brands, selectBrandById } = useBrands();
  const client = useClient();
  const enc = client.id ? encodeURIComponent(client.id) : null;
  const q = useScopedJson<SettingsData>(enc ? `/api/brands/${enc}/settings` : null);
  const data = q.data;
  // The draft belongs to one client: a different client never shows it.
  const [draftState, setDraftState] = React.useState<{ id: string; d: Draft } | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [saveErr, setSaveErr] = React.useState<string | null>(null);
  const [fixing, setFixing] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [delBusy, setDelBusy] = React.useState(false);
  const [delErr, setDelErr] = React.useState<string | null>(null);
  const [nearbyBusy, setNearbyBusy] = React.useState(false);
  const note = useNote();

  React.useEffect(() => { if (data) { setDraftState({ id: data.brandId, d: toDraft(data) }); setSaveErr(null); } }, [data]);
  const draft: Draft | null = data ? (draftState && draftState.id === data.brandId ? draftState.d : toDraft(data)) : null;
  const setDraft = (fn: Draft | ((d: Draft) => Draft)) => {
    if (!data || !draft) return;
    setDraftState({ id: data.brandId, d: typeof fn === 'function' ? fn(draft) : fn });
  };

  if (q.error) return <><SectionHead title="Client details" lede="What Livesov tracks for this client." /><ErrorCard message={q.error} onRetry={q.reload} /></>;
  if (!data || !draft) {
    return <><SectionHead title="Client details" lede="What Livesov tracks for this client." client={client.name} /><SkeletonCards label="Loading client details" n={4} /></>;
  }

  const saved = toDraft(data);
  const dirty = !same(saved, draft);
  const ro = !data.canEdit;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft(d => ({ ...d, [k]: v }));

  const chatOn = draft.engines.filter(e => !isGoogleAiEngine(e)).length;
  const chatLimit = data.engines.chatLimit;
  const toggleEngine = (e: string, on: boolean) => {
    const next = new Set(draft.engines);
    if (on) next.add(e); else next.delete(e);
    set('engines', ALL_ENGINES.filter(x => next.has(x)));
  };

  const goalNum = draft.goal.trim() === '' ? null : Number(draft.goal);
  const goalBad = goalNum != null && (!Number.isFinite(goalNum) || goalNum < 0 || goalNum > 100);
  const rivalLimit = data.limits.competitors;
  const names = data.competitorNames;
  const savedNeedName = data.rivals.filter(r => r.needsName);
  const anyNeedName = draft.competitors.some(c => needsName(c, names));

  const save = async () => {
    if (goalBad) { setSaveErr('Goal must be a number from 0 to 100.'); return; }
    if (!draft.name.trim()) { setSaveErr('Client name cannot be empty.'); return; }
    setSaving(true); setSaveErr(null);
    const body: Record<string, unknown> = {};
    if (draft.name !== saved.name) body.name = draft.name.trim();
    if (draft.website !== saved.website) body.website = draft.website.trim();
    if (draft.industry !== saved.industry) body.industry = draft.industry.trim();
    if (!same(draft.aliases, saved.aliases)) body.aliases = draft.aliases;
    if (draft.city !== saved.city) body.city = draft.city.trim();
    if (!same(draft.nearbyAreas, saved.nearbyAreas)) body.nearbyAreas = draft.nearbyAreas;
    if (!same(draft.competitors, saved.competitors)) body.competitors = draft.competitors;
    if (draft.goal !== saved.goal) body.goal = goalNum ?? 0;
    // Engines: only saved when changed, so a client on the plan default
    // keeps following it until someone picks engines.
    if (!same(draft.engines, saved.engines)) body.platforms = draft.engines;
    try {
      await sendJson(`/api/brands/${enc}`, 'PUT', body);
      q.reload();
      if (body.name) refreshBrands();
      note.show('Saved. The next scan uses these settings.');
    } catch (e) {
      setSaveErr((e as Error).message);
    } finally { setSaving(false); }
  };

  const findNearby = async () => {
    if (!draft.city.trim()) { note.show('Add the main city first.', true); return; }
    setNearbyBusy(true);
    try {
      const d = await sendJson<{ areas?: string[] }>('/api/nearby-areas', 'POST', { city: draft.city.trim() });
      const have = new Set(draft.nearbyAreas.map(a => a.toLowerCase()));
      const fresh = (d.areas || []).filter(a => !have.has(a.toLowerCase()));
      if (!fresh.length) note.show('No new nearby areas found.');
      else set('nearbyAreas', [...draft.nearbyAreas, ...fresh]);
    } catch (e) { note.show((e as Error).message, true); }
    setNearbyBusy(false);
  };

  const doDelete = async () => {
    setDelBusy(true); setDelErr(null);
    try {
      await sendJson(`/api/brands/${enc}`, 'DELETE');
      const next = brands.find(b => b.id !== data.brandId);
      if (next) selectBrandById(next.id);
      await refreshBrands();
      setDeleting(false);
      router.replace(next ? `/dashboard/settings/client?brand=${encodeURIComponent(next.id)}` : '/dashboard');
    } catch (e) { setDelErr((e as Error).message); }
    setDelBusy(false);
  };

  return (
    <>
      {dirty && (
        <div className="st-save" role="status" data-testid="st-save-bar">
          <span className="st-save-dot" aria-hidden="true" />
          <span className="st-save-t">Unsaved changes</span>
          <span className="st-save-acts">
            <button type="button" className="v3-btn st-discard" onClick={() => { setDraft(saved); setSaveErr(null); }} disabled={saving}>Discard</button>
            <button type="button" className="v3-btn v3-btn-primary" onClick={save} disabled={saving || ro}>{saving ? 'Saving' : 'Save changes'}</button>
          </span>
          {saveErr && <p className="st-save-err" role="alert">{saveErr}</p>}
        </div>
      )}

      <SectionHead title="Client details" lede="What Livesov tracks for this client." client={data.name} />
      {ro && <p className="st-note">You can view this client but not change it.</p>}

      <section className="st-card" aria-label="Name and website">
        <h3>Name and website</h3>
        <div className="st-grid2">
          <label className="st-field">Client name
            <input className="st-in" value={draft.name} maxLength={100} disabled={ro} onChange={e => set('name', e.target.value)} />
          </label>
          <label className="st-field">Website
            <input className="st-in" value={draft.website} maxLength={500} disabled={ro} placeholder="example.com" onChange={e => set('website', e.target.value)} />
          </label>
          <label className="st-field">What the business does
            <input className="st-in" value={draft.industry} maxLength={100} disabled={ro} placeholder="HVAC company" onChange={e => set('industry', e.target.value)} />
          </label>
        </div>
        <div className="st-field" role="group" aria-label="Other names">
          <span>Other names AI may use</span>
          <div className="st-chips">
            <ChipList items={draft.aliases} label="name" onRemove={ro ? undefined : i => set('aliases', draft.aliases.filter((_, j) => j !== i))} />
            {!ro && (
              <AddInline label="Add name" placeholder="Other name" onAdd={v => {
                if (!v) return 'Type a name.';
                if (draft.aliases.some(a => a.toLowerCase() === v.toLowerCase())) return 'Already added.';
                set('aliases', [...draft.aliases, v]); return null;
              }} />
            )}
            {!ro && (
              <button type="button" className="st-linkbtn" onClick={() => {
                const more = suggestAliases(draft.name, draft.website, draft.aliases);
                if (!more.length) note.show('No new names to suggest.');
                else set('aliases', [...draft.aliases, ...more]);
              }}>Suggest from name and website</button>
            )}
          </div>
        </div>
      </section>

      <section className="st-card" aria-label="Service area">
        <h3>Service area</h3>
        <label className="st-field" style={{ maxWidth: 320 }}>Main city
          <input className="st-in" value={draft.city} maxLength={100} disabled={ro} placeholder="Billings, MT" onChange={e => set('city', e.target.value)} />
        </label>
        <div className="st-field" role="group" aria-label="Nearby cities">
          <span>Nearby cities</span>
          <div className="st-chips">
            <ChipList items={draft.nearbyAreas} label="city" onRemove={ro ? undefined : i => set('nearbyAreas', draft.nearbyAreas.filter((_, j) => j !== i))} />
            {!ro && (
              <AddInline label="Add city" placeholder="City" onAdd={v => {
                if (!v) return 'Type a city.';
                if (draft.nearbyAreas.some(a => a.toLowerCase() === v.toLowerCase())) return 'Already added.';
                set('nearbyAreas', [...draft.nearbyAreas, v]); return null;
              }} />
            )}
            {!ro && <button type="button" className="st-linkbtn" onClick={findNearby} disabled={nearbyBusy || !draft.city.trim()}>{nearbyBusy ? 'Finding' : 'Find nearby cities'}</button>}
          </div>
        </div>
      </section>

      <section className="st-card" aria-label="Rivals">
        <div className="st-card-head">
          <h3>Rivals</h3>
          {rivalLimit != null && <span className="st-help st-right">{draft.competitors.length} of {rivalLimit} on this plan</span>}
        </div>
        {anyNeedName && (
          <p className="st-warn">Some are saved as web addresses. Type the business name so AI answers can match it.
            {' '}{savedNeedName.length > 0 && !ro && (
              <button type="button" className="st-linkbtn" onClick={() => setFixing(true)} disabled={!same(draft.competitors, saved.competitors)}
                title={!same(draft.competitors, saved.competitors) ? 'Save or discard your rival changes first' : undefined}>Fix names</button>
            )}
          </p>
        )}
        {draft.competitors.length === 0 && <p className="st-help">No rivals yet.</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {draft.competitors.map((c, i) => (
            <div key={i} className="st-rival">
              <input className="st-in" aria-label={`Rival ${i + 1}`} value={c} maxLength={200} disabled={ro}
                onChange={e => set('competitors', draft.competitors.map((x, j) => (j === i ? e.target.value : x)))} />
              {needsName(c, names) && <span className="st-badge warn">Name needs fixing</span>}
              {!needsName(c, names) && isWebAddress(c) && names[c] && <span className="st-help">{names[c]}</span>}
              {!ro && (
                <MoreMenu label={`More for rival ${i + 1}`} items={[
                  ...(needsName(c, names) && data.competitors.includes(c) ? [{ label: 'Fix name', onSelect: () => setFixing(true), disabled: !same(draft.competitors, saved.competitors) }] : []),
                  { label: 'Remove', danger: true, onSelect: () => set('competitors', draft.competitors.filter((_, j) => j !== i)) },
                ]} />
              )}
            </div>
          ))}
        </div>
        {!ro && (
          <AddInline label="Add rival" placeholder="Business name" disabled={rivalLimit != null && draft.competitors.length >= rivalLimit} onAdd={v => {
            if (!v) return 'Type a name.';
            if (draft.competitors.some(x => x.toLowerCase() === v.toLowerCase())) return 'Already added.';
            set('competitors', [...draft.competitors, v]); return null;
          }} />
        )}
      </section>

      <section className="st-card" aria-label="AI engines">
        <div className="st-card-head">
          <h3>AI engines</h3>
          <span className="st-badge good" data-testid="st-engines-count">{draft.engines.length} of {data.engines.total} on</span>
        </div>
        <div className="st-engines">
          {ALL_ENGINES.map(e => {
            const on = draft.engines.includes(e);
            const chat = !isGoogleAiEngine(e);
            const blocked = !on && chat && chatOn >= chatLimit;
            return (
              <div key={e} className="st-engine">
                <span className="st-engine-tile" aria-hidden="true" style={{ background: PLATFORM_COLORS[e] }}>{TILE[e]}</span>
                <span className="st-engine-n">{e}</span>
                <Switch checked={on} label={e} disabled={ro || blocked} onChange={v => toggleEngine(e, v)} />
              </div>
            );
          })}
        </div>
        <p className="st-help" data-testid="st-engines-note">
          Your plan scans up to {chatLimit} chat engines ({chatOn} on now). Google AI Overview and Google AI Mode do not count toward it.
          {data.engines.usingPlanDefault && same(draft.engines, saved.engines) ? ' These are your plan’s default engines.' : ''}
        </p>
      </section>

      <section className="st-card" aria-label="Goal">
        <h3>Goal</h3>
        <div className="st-goal">
          <label>Named in
            <span className="st-row" style={{ gap: 4 }}>
              <input className="st-in short" inputMode="numeric" aria-label="Goal percent" value={draft.goal} disabled={ro} placeholder="0"
                onChange={e => set('goal', e.target.value.replace(/[^0-9]/g, '').slice(0, 3))} />%
            </span>
            of answers
          </label>
          <div className={'st-goal-bar' + (goalBad ? ' warn' : '')} role="img" aria-label={goalNum != null && !goalBad ? `Goal ${goalNum} percent` : 'No goal set'}>
            <i style={{ width: `${goalNum != null && !goalBad ? goalNum : 0}%` }} />
          </div>
        </div>
        {draft.goal === '' && <p className="st-help">No goal set.</p>}
        {goalBad && <p className="pa-err" role="alert">Use a number from 0 to 100.</p>}
      </section>

      {data.canDelete && (
        <section className="st-card st-danger" aria-label="Danger zone">
          <h3>Danger zone</h3>
          <div className="st-danger-row">
            <div className="st-danger-t">
              <b>Delete client</b>
              <span>Removes {data.name} from your account.</span>
            </div>
            <button type="button" className="v3-btn st-btn-danger" onClick={() => { setDelErr(null); setDeleting(true); }}>Delete client</button>
          </div>
        </section>
      )}

      {deleting && (
        <Confirm title={`Delete ${data.name}?`} danger confirmLabel="Delete client" busy={delBusy} error={delErr}
          body={<p>This cannot be undone.</p>}
          onConfirm={doDelete} onClose={() => setDeleting(false)} />
      )}
      {fixing && (
        <FixNamesDialog
          data={{ brandId: data.brandId, competitorNames: data.competitorNames, rows: data.rivals.map(r => ({ value: r.value, needsName: r.needsName })) }}
          onClose={() => setFixing(false)}
          onSaved={async () => { q.reload(); }} />
      )}
      {note.el}
    </>
  );
}
