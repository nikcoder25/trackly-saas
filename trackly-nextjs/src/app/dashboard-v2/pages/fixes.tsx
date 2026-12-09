'use client';
/* eslint-disable @typescript-eslint/no-explicit-any */
// Fix Engine — neo-brutalist "Maximal" design (from Claude Design handoff),
// wired to the real Fix Engine API. Visuals are the .mx design system; all
// data/actions go through /api/brands/[id]/fixes/* and /connections,
// /seo-brain. The dashboard shell already provides the .lvx token root, so
// this only adds the .mx layer + scoped styles.

import * as React from 'react';
import { useBrandData } from '@/hooks/useBrandData';
import { buildEdgeWorkerScript } from '@/lib/fix-engine/edge-worker';
import { CONNECTOR_PLUGIN_VERSION, isConnectorOutdated } from '@/lib/connector-version';

// ── types mirrored from the API ──
interface CatalogItem {
  key: string; title: string; description: string;
  channel: 'A' | 'B'; trigger: string; minPlan: string; phase: number; available: boolean;
  cost: number; revertable: boolean; impact?: 1 | 2 | 3; diagnostic?: boolean;
}
interface FixEvent { id: string; event: string; detail: any; userId: string | null; createdAt: string }
interface FixRow {
  id: string; moduleKey: string; channel: 'A' | 'B'; targetUrl: string | null;
  status: string; severity: string; summary: string;
  generated: any; scoreAfter: number | null; error: string | null; createdAt: string;
  detected?: any; beforeSnapshot?: any;
  aiBefore?: { sov?: number; at?: string } | null; aiAfter?: { sov?: number; at?: string } | null;
  note?: string | null; assignee?: string | null;
  shipMode?: 'live' | 'draft'; previewUrl?: string | null;
  shipResult?: { op?: string } | null;
  pageImpressions?: number;
  /** Learned ranking multiplier from measured outcomes (1 = neutral). */
  learnedWeight?: number;
  /** Evidence pool behind learnedWeight: brand | industry | global | none. */
  learnedBasis?: string;
  learnedSamples?: number;
  gscBefore?: { ctr?: number; impressions?: number } | null;
  gscAfter?: { ctr?: number; impressions?: number; unavailable?: boolean } | null;
  /** Early 14-day read vs the 28-day baseline (see runCheck14Pass). */
  gscCheck14?: {
    unavailable?: boolean; verdict?: 'up' | 'down' | 'flat' | 'thin';
    clicksPerDayDelta?: number | null; positionDelta?: number | null;
  } | null;
  /** Set when the user explicitly moved this live fix to the Archive tab. */
  archivedAt?: string | null;
  /** Last live-page verification. See LiveCheck / live-check.ts. */
  liveCheck?: LiveCheck | null;
  /** When your site's Connector actually applied a Channel-B fix. Null = queued. */
  connectorDeliveredAt?: string | null;
}

/** One thing we looked for on the live page, and whether it was there. */
interface LiveCheckItem { label: string; kind: string; expected: string; found: boolean; actual: string | null; url?: string }
interface LiveCheck {
  state: 'confirmed' | 'partial' | 'missing' | 'unreachable' | 'not_applicable' | 'unsupported';
  checkedAt: string;
  url: string | null;
  source: 'html' | 'rendered' | null;
  status: number | null;
  cache?: { age: string | null; cacheControl: string | null; cacheStatus: string | null } | null;
  checks: LiveCheckItem[];
  note: string;
}
interface PreviewBlock { kind: string; label: string; before?: string; after?: string; addNote?: string; language?: string }
// Result of creating a targeted passage rewrite, returned to the
// Optimize-a-Passage card so it can show the before/after inline.
// The free-text assistant either creates + drafts a fix, answers with a
// clarifying question, or reports an error.
type AssistantResult =
  | { ok: true; fix: FixRow; preview: PreviewBlock | null; taskSummary?: string; moduleKey?: string }
  | { ok: true; clarify: string }
  | { ok: false; error: string };
interface Connection { id: string; provider: string; cmsType: string | null; siteUrl: string | null; status: string; lastSeenAt?: string | null; meta?: Record<string, unknown> }

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, { credentials: 'include', cache: 'no-store', ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

/**
 * Persistent "scan in progress" banner: a spinner, a live running count, and
 * an indeterminate progress bar so the user can tell the bots are still
 * working (a scan can take a minute or two). Renders nothing when idle.
 */
function ScanBanner({ progress }: { progress: { received: number; status: string } | null }) {
  if (!progress) return null;
  const label = progress.status === 'queued' || progress.status === 'running' && progress.received === 0
    ? 'Starting scan — checking your site…'
    : `Scanning your site — ${progress.received} ${progress.received === 1 ? 'check' : 'checks'} found so far…`;
  return (
    <div className="nb-sm" role="status" aria-live="polite" style={{ padding: '12px 15px', boxShadow: 'none', background: 'var(--primary-50)', borderColor: 'var(--primary)', display: 'grid', gap: 9 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12.5, fontWeight: 700, color: 'var(--primary)' }}>
        <span className="spin" />{label}
      </div>
      <div className="scanbar"><i /></div>
      <span style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 500 }}>This can take a minute or two — you can keep working; the results appear below the moment it finishes.</span>
    </div>
  );
}

// ── design system (scoped under .mx) ──
// Copy-paste endpoint templates for the "custom-coded site" connection.
// Full contract in docs/CUSTOM-SITE-CONNECT.md.
const CUSTOM_ENDPOINT_NODE = `// livesov-fix endpoint (Node/Express) — mount at https://yoursite.com/livesov-fix
// npm i express  ·  set LIVESOV_SECRET to the same secret you pasted in Livesov
const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const SECRET = process.env.LIVESOV_SECRET;

router.post('/livesov-fix', express.raw({ type: '*/*' }), (req, res) => {
  const sig = (req.get('x-livesov-signature') || '').replace('sha256=', '');
  const want = crypto.createHmac('sha256', SECRET).update(req.body).digest('hex');
  const authed = req.get('authorization') === 'Bearer ' + SECRET
    && sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  if (!authed) return res.status(401).json({ ok: false });
  const p = JSON.parse(req.body);
  if (Math.abs(Date.now() - p.ts) > 300000) return res.status(401).json({ ok: false });

  switch (p.op) {
    case 'ping':
      return res.json({ ok: true });
    case 'update_title':
      // TODO: save p.value as the <title> of the page at p.url in YOUR database, e.g.
      // await db.pages.update({ where: { url: p.url }, data: { title: p.value } });
      return res.json({ ok: true });
    case 'update_meta_description':
      // TODO: save p.value as the meta description of the page at p.url
      return res.json({ ok: true });
    // Optional, add as you go: update_body (p.value, p.mode), inject_schema (p.value),
    // update_canonical (p.value), create_page (p.page), set_indexable, replace_in_body (p.find, p.replace)
    default:
      return res.json({ ok: false, unsupported: true }); // Livesov hands these fixes to you instead of failing
  }
});
module.exports = router;
`;

const CUSTOM_ENDPOINT_PHP = `<?php
// livesov-fix.php — upload to your site, endpoint URL = https://yoursite.com/livesov-fix.php
$SECRET = 'PASTE_THE_SAME_SECRET_HERE';

$raw = file_get_contents('php://input');
$sig = str_replace('sha256=', '', $_SERVER['HTTP_X_LIVESOV_SIGNATURE'] ?? '');
$authed = ($_SERVER['HTTP_AUTHORIZATION'] ?? '') === "Bearer $SECRET"
  && hash_equals(hash_hmac('sha256', $raw, $SECRET), $sig);
header('Content-Type: application/json');
if (!$authed) { http_response_code(401); exit(json_encode(['ok' => false])); }
$p = json_decode($raw, true);
if (abs(round(microtime(true) * 1000) - ($p['ts'] ?? 0)) > 300000) { http_response_code(401); exit(json_encode(['ok' => false])); }

switch ($p['op']) {
  case 'ping':
    exit(json_encode(['ok' => true]));
  case 'update_title':
    // TODO: save $p['value'] as the <title> of the page at $p['url'] in YOUR database
    exit(json_encode(['ok' => true]));
  case 'update_meta_description':
    // TODO: save $p['value'] as the meta description of the page at $p['url']
    exit(json_encode(['ok' => true]));
  // Optional, add as you go: update_body, inject_schema, update_canonical, create_page, set_indexable, replace_in_body
  default:
    exit(json_encode(['ok' => false, 'unsupported' => true])); // Livesov hands these fixes to you instead of failing
}
`;

// Google Apps Script template for the Spreadsheet hand-off.
// Sheet → Extensions → Apps Script → paste → Deploy as Web app (Execute as Me, access: Anyone).
const SHEET_APPS_SCRIPT = `function doPost(e) {
  var SECRET = 'PASTE_THE_SAME_SECRET_HERE'; // must match the secret in Livesov
  var out = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  try {
    var p = JSON.parse(e.postData.contents);
    if (p.secret !== SECRET) return out({ ok: false, error: 'bad secret' });
    if (p.ping) return out({ ok: true });
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    if (sheet.getLastRow() === 0) sheet.appendRow(['Date', 'Fix', 'Details', 'Link']);
    sheet.appendRow([new Date(), p.title || '', p.description || '', p.link || '']);
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}
`;

const MX_CSS = `
@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@500;600;700&display=swap');
@keyframes xspin { to { transform: rotate(360deg); } }
@keyframes xtoast { from { opacity: 0; transform: translate(-50%, 14px) rotate(-1deg); } to { opacity: 1; transform: translate(-50%, 0) rotate(-1deg); } }
.mx { --ink: var(--text); --xr: 16px; }
.mx, .mx button, .mx input, .mx textarea, .mx select { font-family: 'Inter', sans-serif; }
.mx .disp { font-family: 'Space Grotesk', sans-serif; }
.mx .nb { border: 2.5px solid var(--ink); border-radius: var(--xr); box-shadow: 5px 5px 0 var(--ink); background: var(--surface); }
.mx .nb-sm { border: 2px solid var(--ink); border-radius: 12px; box-shadow: 3px 3px 0 var(--ink); background: var(--surface); }
.mx .xlbl { font-family: 'JetBrains Mono', monospace; font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; font-weight: 700; }
.mx .chip { display: inline-flex; align-items: center; gap: 5px; border: 2px solid var(--ink); border-radius: 999px; padding: 3px 10px; font-family: 'JetBrains Mono', monospace; font-size: 10px; font-weight: 700; letter-spacing: 0.06em; background: var(--surface); color: var(--text); white-space: nowrap; }
.mx .xbtn { font-family: 'Space Grotesk', sans-serif; font-weight: 700; font-size: 13px; background: var(--primary); color: #fff; border: 2.5px solid var(--ink); border-radius: 11px; padding: 9px 17px; box-shadow: 3px 3px 0 var(--ink); cursor: pointer; transition: transform .1s, box-shadow .1s; display: inline-flex; align-items: center; gap: 8px; }
.mx .xbtn:hover { transform: translate(-1px,-1px); box-shadow: 4px 4px 0 var(--ink); }
.mx .xbtn:active { transform: translate(2px,2px); box-shadow: 1px 1px 0 var(--ink); }
.mx .xbtn[disabled] { opacity: .4; box-shadow: 2px 2px 0 var(--ink); cursor: not-allowed; transform: none; }
.mx .gbtn { font-family: 'Space Grotesk', sans-serif; font-weight: 700; font-size: 13px; background: var(--surface); color: var(--text); border: 2.5px solid var(--ink); border-radius: 11px; padding: 9px 17px; box-shadow: 3px 3px 0 var(--ink); cursor: pointer; transition: transform .1s, box-shadow .1s; display:inline-flex; align-items:center; gap:7px; }
.mx .gbtn:hover { transform: translate(-1px,-1px); box-shadow: 4px 4px 0 var(--ink); }
.mx .gbtn:active { transform: translate(2px,2px); box-shadow: 1px 1px 0 var(--ink); }
.mx .gbtn[disabled] { opacity:.4; cursor:not-allowed; transform:none; }
.mx .tbtn { font-family: 'Space Grotesk', sans-serif; font-weight: 600; font-size: 13px; background: none; border: 0; color: var(--text-2); cursor: pointer; padding: 6px 2px; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 3px; text-decoration-color: var(--line-3); }
.mx .tbtn:hover { color: var(--text); text-decoration-color: var(--primary); }
.mx .xin { width: 100%; font-family: 'JetBrains Mono', monospace; font-size: 13px; color: var(--text); background: var(--surface); border: 2.5px solid var(--ink); border-radius: 10px; padding: 10px 13px; outline: none; box-shadow: 3px 3px 0 var(--ink); }
.mx .xin:focus { border-color: var(--primary); }
.mx textarea.xin { resize: vertical; line-height: 1.6; }
.mx .stripes { background-image: repeating-linear-gradient(45deg, var(--ink) 0 2px, transparent 2px 9px); }
/* Safety net: long generated content (HTML drafts, URLs, tokens) must wrap
   instead of forcing the card wider than its column and burying the right
   edge — including action buttons. Elements that intentionally scroll (the
   worker script block) opt out with an inline white-space + overflow. */
.mx pre { min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
.mx .nb, .mx .nb-sm { max-width: 100%; min-width: 0; }
/* Responsive safety net: the page must never scroll horizontally. Chips keep
   their one-line look but clip instead of inflating their row; the page
   clips any residual overflow (cards already keep their own shadows inside
   the 1080px column). */
.mx { min-width: 0; overflow-x: clip; }
.mx .chip { max-width: 100%; overflow: hidden; }
`;

// ── status / severity / grouping helpers ──
/**
 * `diagnostic` relabels the shipped state. A diagnostic module writes
 * nothing to the site by design, so "SHIPPED" tells the user their page
 * changed when it did not - and they then go looking for a change that was
 * never made. Same colour, honest word.
 */
function statusMeta(s: string, diagnostic = false, queuedOnConnector = false): { label: string; color: string; bg: string } {
  const m: Record<string, { label: string; color: string; bg: string }> = {
    detected: { label: 'Detected', color: 'var(--text-3)', bg: 'var(--surface-2)' },
    generating: { label: 'Generating', color: 'var(--primary)', bg: 'var(--primary-50)' },
    generated: { label: 'In review', color: 'var(--primary)', bg: 'var(--primary-50)' },
    preview_ready: { label: 'In review', color: 'var(--primary)', bg: 'var(--primary-50)' },
    approved: { label: 'Approved', color: 'var(--info)', bg: 'var(--info-50)' },
    shipping: { label: 'Shipping', color: 'var(--info)', bg: 'var(--info-50)' },
    staged: { label: 'Staged draft', color: 'var(--info)', bg: 'var(--info-50)' },
    shipped: queuedOnConnector
      ? { label: 'Queued', color: 'var(--info)', bg: 'var(--info-50)' }
      : { label: diagnostic ? 'DIAGNOSED' : 'SHIPPED', color: 'var(--success)', bg: 'var(--success-50)' },
    verified: queuedOnConnector
      ? { label: 'Queued', color: 'var(--info)', bg: 'var(--info-50)' }
      : { label: diagnostic ? 'DIAGNOSED' : 'VERIFIED', color: 'var(--success)', bg: 'var(--success-50)' },
    failed: { label: 'Attention', color: 'var(--danger)', bg: 'var(--danger-50)' },
    reverted: { label: 'Reverted', color: 'var(--warn)', bg: 'var(--warn-50)' },
    dismissed: { label: 'Ignored', color: 'var(--text-3)', bg: 'var(--surface-2)' },
  };
  return m[s] || m.detected;
}
function sevMeta(s: string): { label: string; glyph: string; color: string; bg: string } {
  const m: Record<string, { label: string; glyph: string; color: string; bg: string }> = {
    critical: { label: 'Critical', glyph: '✕', color: 'var(--danger)', bg: 'var(--danger-50)' },
    high: { label: 'High', glyph: '▲', color: 'var(--warn)', bg: 'var(--warn-50)' },
    medium: { label: 'Medium', glyph: '●', color: 'var(--info)', bg: 'var(--info-50)' },
    low: { label: 'Low', glyph: '▽', color: 'var(--text-3)', bg: 'var(--surface-2)' },
  };
  return m[s] || m.medium;
}
const SEV_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
function bucketOf(s: string): string {
  if (s === 'detected' || s === 'generating') return 'detected';
  if (s === 'generated' || s === 'preview_ready') return 'review';
  if (s === 'approved' || s === 'shipping' || s === 'staged') return 'approved';
  if (s === 'shipped' || s === 'verified') return 'shipped';
  if (s === 'failed' || s === 'reverted') return 'attention';
  if (s === 'dismissed') return 'dismissed';
  return 'detected';
}
const TRIG_DOT: Record<string, string> = { crawl: 'var(--info)', gsc: 'var(--success)', manual: 'var(--warn)' };
const chanFill = (c: string) => c === 'A'
  ? { chBg: 'var(--primary-50)', chFg: 'var(--primary)' }
  : { chBg: 'var(--surface-2)', chFg: 'var(--text-2)' };

const MODULE_GROUP: Record<string, string> = {
  'schema-markup': 'Structured data & schema', 'faq-schema': 'Structured data & schema',
  'llms-txt': 'AI crawler access', 'robots-ai-access': 'AI crawler access',
  'title-rewrite': 'Content optimization', 'meta-rewrite': 'Content optimization',
  'geo-page-rewrite': 'Content optimization', 'passage-rewrite': 'Content optimization',
  'internal-linking': 'Content optimization', 'citable-passages': 'Content optimization',
  'content-freshness': 'Content optimization', 'keyword-opportunities': 'Content optimization',
  'image-alt': 'Technical & rankings',
  'external-citations': 'Authority & citations', 'comparison-pages': 'Authority & citations',
  'hallucination-correction': 'Accuracy & corrections',
  'striking-distance': 'Technical & rankings', 'ctr-rescue': 'Technical & rankings',
  'indexing-repair': 'Technical & rankings', 'canonical-fix': 'Technical & rankings',
  'noindex-removal': 'Technical & rankings', 'og-cards': 'Technical & rankings',
  // Diagnostics report findings rather than editing, so they get their own
  // group instead of sitting among modules that write to the site.
  'search-decay': 'Diagnose & investigate', 'cannibalization': 'Diagnose & investigate',
  'content-gap': 'Diagnose & investigate',
};
const GROUP_ORDER = ['Diagnose & investigate', 'Structured data & schema', 'AI crawler access', 'Content optimization', 'Authority & citations', 'Accuracy & corrections', 'Technical & rankings', 'Other'];
/**
 * What /connections/cms/detect returns. `needsConnector` is the one that
 * changes the advice: it marks a WordPress site whose front end is rendered
 * by a builder that ignores post_content, so the Application Password route
 * would write edits nowhere visible.
 */
type CmsDetected = {
  cms: string; confidence: string; hasAdapter: boolean;
  builder?: string; builderLabel?: string; needsConnector?: boolean;
};

// Modules whose change can be staged as a Connector draft revision
// (mirrors the modules that implement contentPatch() server-side).
const STAGEABLE_MODULES = new Set(['title-rewrite', 'meta-rewrite', 'geo-page-rewrite', 'faq-schema', 'canonical-fix', 'passage-rewrite', 'citable-passages', 'content-freshness', 'keyword-opportunities']);
// Draft field a reviewer can edit inline before approving (mirrors each
// module's generated shape — only clean single-text drafts are editable).
const EDITABLE_FIELD: Record<string, string> = {
  'title-rewrite': 'title', 'meta-rewrite': 'description', 'ctr-rescue': 'title',
  'passage-rewrite': 'rewritten', 'content-freshness': 'update', 'llms-txt': 'content',
};

// The current ("before") value of a detected issue, read from the snapshot
// the module captured at detect time. Lets the card show what's live NOW —
// before you generate the rewrite — so the change is clear from the start.
// Returns { label, value, missing } for the text-style modules where a
// before/after makes sense; null when there's no meaningful current value.
function currentValue(fix: FixRow): { label: string; value: string; missing: boolean } | null {
  const b = (fix.beforeSnapshot || {}) as Record<string, any>;
  const d = (fix.detected || {}) as Record<string, any>;
  const mk = (label: string, raw: unknown, emptyAs = ''): { label: string; value: string; missing: boolean } => {
    const value = typeof raw === 'string' ? raw.trim() : raw != null ? String(raw) : '';
    return { label, value: value || emptyAs, missing: !value };
  };
  switch (fix.moduleKey) {
    case 'title-rewrite': return mk('Current title', b.title ?? d.currentTitle, '(no title — currently missing)');
    case 'meta-rewrite': return mk('Current meta description', b.description, '(no meta description — currently missing)');
    case 'ctr-rescue': return mk('Current title', b.title);
    case 'passage-rewrite': return mk('Current passage', b.passage ?? d.passage);
    case 'canonical-fix': return mk('Current canonical', b.googleCanonical, '(none set)');
    case 'noindex-removal': return mk('Current robots directive', b.metaRobots, 'noindex');
    case 'content-freshness': return mk('Currently', typeof b.lastModified === 'string' && b.lastModified ? `Last updated ${String(b.lastModified).slice(0, 10)}` : d.daysOld != null ? `Last updated ~${d.daysOld} days ago` : '');
    default: return null;
  }
}

// Rotating chevron used in every collapsible section header (points down
// when open, rotates to point right when collapsed — a drop-down / drop-up
// affordance). Matches the existing Connections header.
function Chevron({ open, dark }: { open: boolean; dark?: boolean }) {
  return (
    <span className="disp" aria-hidden style={{ fontSize: 15, fontWeight: 700, display: 'inline-block', transition: 'transform .15s', transform: open ? 'none' : 'rotate(-90deg)', color: dark ? 'var(--bg)' : 'inherit' }}>▾</span>
  );
}

// Collapsible section header: the title (+ chevron) is a button that
// toggles the body; optional `right` holds controls that must stay
// independently clickable (so they're kept outside the toggle button to
// avoid nesting interactive elements). `dark` styles it for the dark
// header bar used across the page.
function SectionHeader({ title, open, onToggle, right, dark, bg }: {
  title: string; open: boolean; onToggle: () => void;
  right?: React.ReactNode; dark?: boolean; bg?: string;
}) {
  const fg = dark ? 'var(--bg)' : '#fff';
  return (
    <div className="mx-sec-h" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 20px', background: bg || 'var(--text)', color: fg, flexWrap: 'wrap', gap: 10 }}>
      <button
        onClick={onToggle}
        aria-expanded={open}
        title={open ? `Hide ${title}` : `Show ${title}`}
        style={{ display: 'flex', alignItems: 'center', gap: 12, background: 'none', border: 'none', cursor: 'pointer', padding: 0, margin: 0, color: 'inherit', font: 'inherit' }}
      >
        <Chevron open={open} dark={dark} />
        <span className="disp" style={{ fontSize: 17, fontWeight: 700, color: fg }}>{title}</span>
      </button>
      {right && <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>{right}</div>}
    </div>
  );
}

export function PageFixes() {
  const { brand, loading: brandLoading } = useBrandData({ fullData: true });
  const brandId = (brand as any)?.id as string | undefined;
  const brandName = (brand as any)?.name || 'this brand';

  const [fixes, setFixes] = React.useState<FixRow[]>([]);
  const [catalog, setCatalog] = React.useState<CatalogItem[]>([]);
  const [enabled, setEnabled] = React.useState(true);
  const [plan, setPlan] = React.useState<string>('');
  const [attention, setAttention] = React.useState<{ failed: number; stuckConnector: number; regressed?: number } | null>(null);
  const [aiVis, setAiVis] = React.useState<{ sov: number; at: string } | null>(null);
  const [health, setHealth] = React.useState<{ score: number; openIssues: number } | null>(null);
  const [monthlyShips, setMonthlyShips] = React.useState<{ used: number; cap: number } | null>(null);
  const [activity, setActivity] = React.useState<{ id: string; event: string; detail: any; createdAt: string }[]>([]);
  const [wizSite, setWizSite] = React.useState('');
  const [wizDetected, setWizDetected] = React.useState<CmsDetected | null>(null);
  const [wizBusy, setWizBusy] = React.useState(false);
  const [wizDismissed, setWizDismissed] = React.useState(false);
  // Lets the wizard (or the "connect this way" hints) open the Connections
  // CMS form with a specific platform preselected. Bumping `nonce` re-fires
  // even if the same platform is requested twice.
  const [connectRequest, setConnectRequest] = React.useState<{ platform: string; nonce: number } | null>(null);
  const requestConnect = React.useCallback((platform: string) => setConnectRequest((r) => ({ platform, nonce: (r?.nonce ?? 0) + 1 })), []);
  const [expandedGroups, setExpandedGroups] = React.useState<Set<string>>(new Set());
  // Section-level collapse for the two inline cards (the component sections
  // manage their own). All default collapsed so the page opens clean and
  // scannable; the user expands each section as needed.
  const [modulesOpen, setModulesOpen] = React.useState(false);
  const [fixesOpen, setFixesOpen] = React.useState(false);
  // The FIXES section lives far below the attention banner, and it starts
  // collapsed. Jumping to a filter (e.g. the banner's "View") has to expand
  // the section AND scroll it into view, or nothing appears to happen.
  const fixesRef = React.useRef<HTMLDivElement | null>(null);
  // Guards the long-running poll loop from calling setState after unmount.
  const mountedRef = React.useRef(true);
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const jumpToFilter = React.useCallback((key: string) => {
    setFilter(key);
    setFixesOpen(true);
    // Wait a frame so the section is expanded before we scroll to it.
    requestAnimationFrame(() => fixesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, []);
  // Cards start collapsed (one line each) so long queues stay scannable;
  // clicking a row opens the full card. Expand/collapse-all lives in the
  // queue toolbar.
  const [openCards, setOpenCards] = React.useState<Set<string>>(new Set());
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState<string>('all');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState<Record<string, boolean>>({});
  const [armed, setArmed] = React.useState<Record<string, boolean>>({});
  const [previews, setPreviews] = React.useState<Record<string, PreviewBlock | null>>({});
  const [scanning, setScanning] = React.useState(false);
  // Live scan progress so the UI can show a persistent "in progress" state
  // (spinner + running count) instead of only a transient toast.
  const [scanProgress, setScanProgress] = React.useState<{ received: number; status: string } | null>(null);
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [events, setEvents] = React.useState<Record<string, FixEvent[]>>({});
  const [quickWins, setQuickWins] = React.useState(false);
  const [groupByPage, setGroupByPage] = React.useState(false);
  const [bulkBusy, setBulkBusy] = React.useState(false);
  // "Publish all live" — arm/confirm (a live, hard-to-reverse push gets a
  // second click) + running progress counter.
  const [publishArmed, setPublishArmed] = React.useState(false);
  const [publishProgress, setPublishProgress] = React.useState<{ done: number; total: number } | null>(null);
  const [connections, setConnections] = React.useState<Connection[]>([]);
  const [supportedCms, setSupportedCms] = React.useState<string[]>([]);
  const [toast, setToast] = React.useState<string | null>(null);
  const [brain, setBrain] = React.useState<{ content: string; isCustom: boolean; base: string; presets: { key: string; title: string; description: string; content: string }[]; maxChars?: number } | null>(null);
  const [pairing, setPairing] = React.useState<{ token: string; hmacSecret: string; pullUrl: string } | null>(null);
  const [automation, setAutomation] = React.useState<any>(null);

  const saveAutomation = async (patch: any) => {
    if (!brandId) return; setError(null);
    try { const d = await api(`/api/brands/${brandId}/automation`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }); setAutomation(d.automation); flash('Automation updated'); }
    catch (e) { setError((e as Error).message); }
  };

  const flash = React.useCallback((msg: string) => { setToast(msg); }, []);
  React.useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 2600); return () => clearTimeout(t); }, [toast]);

  const load = React.useCallback(async (id: string) => {
    setLoading(true); setError(null);
    try {
      const d = await api(`/api/brands/${id}/fixes`);
      setFixes(d.fixes || []);
      setCatalog(d.catalog || []);
      setEnabled(!!d.enabled);
      setPlan(d.plan || '');
      setAttention(d.attention || null);
      setAiVis(d.aiVisibility || null);
      setHealth(d.health || null);
      setMonthlyShips(d.monthlyShips || null);
      setSelected(new Set((d.catalog || []).filter((c: CatalogItem) => c.available).map((c: CatalogItem) => c.key)));
    } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
    try { const c = await api(`/api/brands/${id}/connections`); setConnections(c.connections || []); setSupportedCms(c.supportedCms || []); } catch { /* non-fatal */ }
    try { const b = await api(`/api/brands/${id}/seo-brain`); setBrain(b); } catch { /* non-fatal */ }
    try { const a = await api(`/api/brands/${id}/automation`); setAutomation(a.automation); setActivity(a.activity || []); } catch { /* non-fatal */ }
  }, []);

  React.useEffect(() => { if (!brandId) { setFixes([]); setCatalog([]); return; } load(brandId); }, [brandId, load]);

  // Surface the GSC OAuth round-trip result (?gsc=connected|denied|error).
  React.useEffect(() => {
    const g = new URLSearchParams(window.location.search).get('gsc');
    if (!g) return;
    const msg: Record<string, string> = {
      connected: 'Google Search Console connected', denied: 'GSC connection denied',
      invalid: 'Connection link expired — retry', error: 'GSC connection failed — retry',
    };
    if (msg[g]) setToast(msg[g]);
    const u = new URL(window.location.href); u.searchParams.delete('gsc'); window.history.replaceState({}, '', u.toString());
  }, []);

  // Surface the one-click Google Sheet OAuth round-trip result (?sheet=...).
  React.useEffect(() => {
    const s = new URLSearchParams(window.location.search).get('sheet');
    if (!s) return;
    const msg: Record<string, string> = {
      connected: 'Google Sheet created & connected', denied: 'Google connection denied',
      invalid: 'Connection link expired — retry', error: 'Could not create the sheet — retry',
    };
    if (msg[s]) setToast(msg[s]);
    if (s === 'connected' && brandId) load(brandId);
    const u = new URL(window.location.href); u.searchParams.delete('sheet'); window.history.replaceState({}, '', u.toString());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandId]);

  // Surface the no-plugin WordPress connect result (?wp=connected|rejected|…).
  React.useEffect(() => {
    const w = new URLSearchParams(window.location.search).get('wp');
    if (!w) return;
    const msg: Record<string, string> = {
      connected: 'WordPress connected — no plugin needed', rejected: 'WordPress connection was declined',
      invalid: 'Connection link expired — retry', verifyfailed: 'Could not verify the WordPress credentials — retry',
      error: 'WordPress connection failed — retry',
    };
    if (msg[w]) setToast(msg[w]);
    const u = new URL(window.location.href); u.searchParams.delete('wp'); window.history.replaceState({}, '', u.toString());
  }, []);

  // Auto-load previews for fixes that already have generated content.
  React.useEffect(() => {
    fixes.forEach((f) => { if (f.generated && previews[f.id] === undefined) loadPreview(f.id); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixes]);

  const gscConn = connections.find((c) => c.provider === 'gsc' && c.status === 'active');
  const cmsConn = connections.find((c) => c.provider === 'cms' && c.status === 'active');
  const connectorConn = connections.find((c) => c.provider === 'connector' && c.status === 'active');
  const linearConn = connections.find((c) => c.provider === 'linear' && c.status === 'active');
  const sheetConn = connections.find((c) => c.provider === 'sheet' && c.status === 'active');
  const jiraConn = connections.find((c) => c.provider === 'jira' && c.status === 'active');
  const kweConn = connections.find((c) => c.provider === 'kwe' && c.status === 'active');
  const canShip = !!cmsConn || !!connectorConn;
  // Diagnostic modules (search-decay, cannibalization, content-gap) report
  // findings and write nothing to the site, so the CMS/Connector gate does
  // not apply to them and "ship" means "accept this finding".
  const isDiagnosticModule = React.useCallback(
    (moduleKey: string) => !!catalog.find((c) => c.key === moduleKey)?.diagnostic,
    [catalog],
  );
  const canShipFix = React.useCallback(
    (f: FixRow) => canShip || isDiagnosticModule(f.moduleKey),
    [canShip, isDiagnosticModule],
  );
  const hasConnector = !!connectorConn;
  const hasTracker = !!linearConn || !!jiraConn || !!sheetConn;

  // ── actions (real API) ──
  const pollBatch = React.useCallback(async (id: string, batchId: string) => {
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      if (!mountedRef.current) return; // component unmounted — stop polling
      try {
        const d = await api(`/api/brands/${id}/fixes/batches/${batchId}`);
        if (!mountedRef.current) return;
        const b = d.batch;
        setScanProgress({ received: b.received ?? 0, status: b.status });
        setToast(`Scanning… ${b.received} found (${b.status})`);
        if (b.status === 'done' || b.status === 'failed') {
          setToast(b.status === 'failed' ? `Scan failed: ${b.error || 'unknown'}` : `Scan complete — ${b.received} found`);
          return;
        }
      } catch { /* keep polling */ }
    }
  }, []);

  const runScan = async () => {
    if (!brandId) return;
    setScanning(true); setScanProgress({ received: 0, status: 'queued' }); setToast('Scan started…');
    try {
      const d = await api(`/api/brands/${brandId}/fixes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modules: Array.from(selected) }) });
      await pollBatch(brandId, d.batchId);
      await load(brandId);
    } catch (e) { setError((e as Error).message); } finally { setScanning(false); setScanProgress(null); }
  };

  // Run one module across the whole site (used by the "do this site-wide"
  // shortcut in the Ask-for-a-fix box). Same dispatch as a normal scan, but
  // scoped to a single module so it's fast and focused.
  const runModuleScan = async (moduleKey: string) => {
    if (!brandId) return;
    setFixesOpen(true);
    setScanning(true); setScanProgress({ received: 0, status: 'queued' }); setToast('Scanning your whole site…');
    try {
      const d = await api(`/api/brands/${brandId}/fixes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modules: [moduleKey] }) });
      await pollBatch(brandId, d.batchId);
      await load(brandId);
      requestAnimationFrame(() => fixesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch (e) { setError((e as Error).message); } finally { setScanning(false); setScanProgress(null); }
  };

  const act = async (fixId: string, action: 'generate' | 'approve' | 'ship' | 'stage' | 'publish' | 'recheck' | 'revert' | 'ticket' | 'request-review') => {
    if (!brandId) return;
    setBusy((b) => ({ ...b, [fixId]: true }));
    try {
      const d = await api(`/api/brands/${brandId}/fixes/${fixId}/${action}`, { method: 'POST' });
      if (d.fix) setFixes((rows) => rows.map((r) => (r.id === fixId ? { ...r, ...d.fix } : r)));
      if (action === 'generate') { await loadPreview(fixId); flash('Fix ready to review'); }
      if (action === 'approve') flash('Approved — ready to ship');
      if (action === 'ship') {
        // Report what the row actually says, not what was hoped for. The
        // ship route returns 200 with the fix even when the write failed,
        // so the old `d.ok === false` check never fired and a failed ship
        // still flashed "Shipped to live site" while the card went red.
        const shipped = d.fix as FixRow | undefined;
        if (!shipped || shipped.status === 'failed') {
          setError(shipped?.error || d.error || 'The change could not be written to your site.');
        } else if (shipped.status === 'approved') {
          setError('Nothing was shipped — the fix is still waiting. Reload and try again.');
        } else if (isDiagnosticModule(shipped.moduleKey)) {
          flash('Finding accepted — nothing was written to your site');
        } else if (shipped.channel === 'B' && !shipped.connectorDeliveredAt) {
          flash('Queued — your site’s Connector applies it within a few minutes');
        } else {
          flash('Shipped to live site — it stays in this list until you archive it');
        }
      }
      if (action === 'stage') { if (d.ok === false) setError(d.error || 'Staging failed'); else flash('Staged as a draft — the Connector will create a preview shortly'); }
      if (action === 'publish') flash('Publishing the staged draft…');
      if (action === 'recheck') flash('Re-check complete');
      if (action === 'revert') { if (d.ok === false) setError(d.error || 'Revert failed'); else flash('Reverted'); }
      if (action === 'ticket') flash(d.url ? `Ticket created in ${d.channel}` : `Sent to ${d.channel}`);
      if (action === 'request-review') flash(d.notified ? 'Review requested — reviewer notified' : 'Review requested');
    } catch (e) { setError((e as Error).message); } finally { setBusy((b) => ({ ...b, [fixId]: false })); }
  };
  const shipConfirm = async (fixId: string) => {
    const target = fixes.find((f) => f.id === fixId);
    if (!canShip && !(target && isDiagnosticModule(target.moduleKey))) {
      flash('Connect a CMS or the Connector first'); return;
    }
    setArmed((a) => ({ ...a, [fixId]: false }));
    await act(fixId, 'ship');
  };

  // Ignore ("this AI suggestion is wrong / I don't want it") and restore. The
  // fix is kept, not deleted, so it can be brought back from the Ignored tab.
  const dismissFix = async (fixId: string, restore = false) => {
    if (!brandId) return;
    setBusy((b) => ({ ...b, [fixId]: true }));
    try {
      const d = await api(`/api/brands/${brandId}/fixes/${fixId}/dismiss`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ restore }),
      });
      if (d.fix) setFixes((rows) => rows.map((r) => (r.id === fixId ? { ...r, ...d.fix } : r)));
      flash(restore ? 'Fix restored' : 'Ignored — moved to the Ignored tab');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy((b) => ({ ...b, [fixId]: false })); }
  };

  // Restore ignored fixes in one click — a scoped selection (`ids`) or, when
  // omitted, every dismissed fix on the brand. One server round-trip, so
  // restoring hundreds is instant. Used by "Restore all" on the Ignored tab.
  const restoreAll = async (ids?: string[]) => {
    if (!brandId) return;
    setBulkBusy(true);
    flash(ids && ids.length ? `Restoring ${ids.length}…` : 'Restoring all ignored fixes…');
    try {
      const d = await api(`/api/brands/${brandId}/fixes/restore-all`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ids && ids.length ? { ids } : {}),
      });
      await load(brandId);
      setPicked(new Set());
      // Jump to ALL so the restored fixes are visible (the Ignored tab they
      // came from is now empty and disappears).
      if (!ids || !ids.length) setFilter('all');
      flash(`Restored ${d.restored} fix${d.restored === 1 ? '' : 'es'} — back in the workflow`);
    } catch (e) { setError((e as Error).message); }
    finally { setBulkBusy(false); }
  };

  const loadPreview = async (fixId: string) => {
    if (!brandId) return;
    try {
      const d = await api(`/api/brands/${brandId}/fixes/${fixId}`);
      setPreviews((p) => ({ ...p, [fixId]: d.preview || null }));
      if (d.events) setEvents((e) => ({ ...e, [fixId]: d.events }));
    } catch { setPreviews((p) => ({ ...p, [fixId]: null })); }
  };

  // Bulk: run an action over the picked fixes that are eligible for it.
  const eligibleFor = (f: FixRow, action: 'generate' | 'approve' | 'ship' | 'dismiss'): boolean => {
    if (action === 'generate') return f.status === 'detected' || f.status === 'failed';
    if (action === 'approve') return f.status === 'generated' || f.status === 'preview_ready';
    if (action === 'ship') return f.status === 'approved';
    // Ignorable = anything not yet applied to the site (and not already ignored).
    if (action === 'dismiss') return !['shipped', 'verified', 'staged', 'shipping', 'dismissed'].includes(f.status);
    return false;
  };
  const runBulk = async (action: 'generate' | 'approve' | 'ship') => {
    if (!brandId || picked.size === 0) return;
    if (action === 'ship' && !canShip) { flash('Connect a CMS or the Connector first'); return; }
    const ids = fixes.filter((f) => picked.has(f.id) && eligibleFor(f, action)).map((f) => f.id);
    if (ids.length === 0) { flash(`No picked fixes are ready to ${action}`); return; }
    setBulkBusy(true); flash(`${action[0].toUpperCase()}${action.slice(1)}ing ${ids.length}…`);
    for (const id of ids) { await act(id, action); } // sequential = safe ordering + clear progress
    setBulkBusy(false); setPicked(new Set());
  };
  const togglePick = (id: string) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  // One-click bulk over a module group ("47 pages missing meta → Ship all").
  const runGroupBulk = async (list: FixRow[], action: 'generate' | 'approve' | 'ship' | 'dismiss') => {
    if (!brandId) return;
    if (action === 'ship' && !canShip) { flash('Connect a CMS or the Connector first'); return; }
    const ids = list.filter((f) => eligibleFor(f, action)).map((f) => f.id);
    if (ids.length === 0) { flash(action === 'dismiss' ? 'Nothing in this group to ignore' : `No fixes in this group are ready to ${action}`); return; }
    setBulkBusy(true);
    flash(action === 'dismiss' ? `Ignoring ${ids.length} in group…` : `${action[0].toUpperCase()}${action.slice(1)}ing ${ids.length} in group…`);
    for (const id of ids) { if (action === 'dismiss') await dismissFix(id); else await act(id, action); }
    setBulkBusy(false);
    if (action === 'dismiss') flash(`Ignored ${ids.length} — see the Ignored tab`);
  };

  // "Safe" = deterministic, no-LLM fixes (cost 0) that aren't live yet — the
  // ones auto-pilot would ship. One button drives each from wherever it is
  // (detected → generate → approve → ship). These are low-risk standard SEO
  // best practices (canonical alignment, AI-crawler allow, noindex cleanup).
  const safeFixes = React.useMemo(() =>
    fixes.filter((f) => (catalog.find((c) => c.key === f.moduleKey)?.cost ?? 1) === 0 && !['shipped', 'verified', 'staged'].includes(f.status)),
    [fixes, catalog]);
  const applyAllSafe = async () => {
    if (!brandId) return;
    if (!canShip) { flash('Connect a CMS or the Connector first'); return; }
    if (safeFixes.length === 0) { flash('No safe fixes ready to apply'); return; }
    setBulkBusy(true);
    flash(`Applying ${safeFixes.length} safe fix${safeFixes.length === 1 ? '' : 'es'}…`);
    const post = (id: string, action: string) => api(`/api/brands/${brandId}/fixes/${id}/${action}`, { method: 'POST' });
    let ok = 0, fail = 0;
    // Advance each fix from wherever it actually is — only call the steps it
    // needs, so an already-approved fix doesn't hit a spurious error.
    for (const f of safeFixes) {
      try {
        let status = f.status;
        if (status === 'detected' || status === 'failed') { await post(f.id, 'generate'); status = 'generated'; }
        if (status === 'generated' || status === 'preview_ready') { await post(f.id, 'approve'); status = 'approved'; }
        if (status === 'approved') {
          const d = await post(f.id, 'ship');
          d.ok === false ? fail++ : ok++;
        }
      } catch { fail++; }
    }
    setBulkBusy(false);
    await load(brandId);
    flash(`Applied ${ok} fix${ok === 1 ? '' : 'es'}${fail ? ` · ${fail} need attention` : ''}`);
  };
  const toggleAutoStage = async () => {
    const next = !automation?.autopilotStage;
    await saveAutomation({ autopilotStage: next, ...(next && !automation?.scanEnabled ? { scanEnabled: true } : {}) });
  };

  // ── Publish everything live in one click ─────────────────────────
  // The single button the user wants: take the whole backlog of pending
  // fixes live. "Pending" = anything not already live, in-flight, or ignored.
  // Each fix is walked from wherever it sits (detected → generate → approve →
  // ship; a staged draft → publish) so one click covers the full pipeline.
  // Nothing is destructive — every shipped fix stays individually undoable.
  const PUBLISHABLE = ['detected', 'failed', 'generated', 'preview_ready', 'approved', 'staged'];
  const publishable = React.useMemo(
    () => fixes.filter((f) => PUBLISHABLE.includes(f.status)),
    [fixes],
  );
  // Credits are only spent (re)generating drafts that don't exist yet; fixes
  // that already have a draft/approval ship for free.
  const publishCost = React.useMemo(
    () => publishable.reduce(
      (sum, f) => sum + (['detected', 'failed'].includes(f.status) ? (catalog.find((c) => c.key === f.moduleKey)?.cost ?? 0) : 0),
      0,
    ),
    [publishable, catalog],
  );
  const publishAllLive = async () => {
    if (!brandId) return;
    if (!canShip) { flash('Connect a CMS or the Connector first'); return; }
    const targets = publishable;
    if (targets.length === 0) { flash('Everything is already live — nothing to publish'); return; }
    setPublishArmed(false);
    setBulkBusy(true);
    setPublishProgress({ done: 0, total: targets.length });
    const post = (id: string, action: string) => api(`/api/brands/${brandId}/fixes/${id}/${action}`, { method: 'POST' });
    let ok = 0, fail = 0;
    // Sequential = predictable ordering, one clear failure point, and no
    // thundering herd against the CMS / Connector. Advance each fix only
    // through the steps it still needs so an already-approved fix doesn't
    // hit a spurious "cannot generate" error.
    for (let i = 0; i < targets.length; i++) {
      const f = targets[i];
      try {
        let status: string = f.status;
        if (status === 'staged') {
          await post(f.id, 'publish'); // promote the staged draft to live
          ok++;
        } else {
          if (status === 'detected' || status === 'failed') { await post(f.id, 'generate'); status = 'generated'; }
          if (status === 'generated' || status === 'preview_ready') { await post(f.id, 'approve'); status = 'approved'; }
          if (status === 'approved') {
            const d = await post(f.id, 'ship');
            d.ok === false ? fail++ : ok++;
          }
        }
      } catch { fail++; }
      setPublishProgress({ done: i + 1, total: targets.length });
      flash(`Publishing live — ${i + 1}/${targets.length}…`);
    }
    setBulkBusy(false);
    setPublishProgress(null);
    await load(brandId);
    flash(`Published ${ok} fix${ok === 1 ? '' : 'es'} live${fail ? ` · ${fail} need attention` : ''}`);
  };

  const exportCsv = () => {
    if (!brandId) return;
    const qs = filter === 'all' ? '' : `?status=${encodeURIComponent(filter)}`;
    window.open(`/api/brands/${brandId}/fixes/export${qs}`, '_blank');
  };
  const pdfReport = () => { if (brandId) window.open(`/api/brands/${brandId}/fixes/report`, '_blank'); };
  const notify = async () => {
    if (!brandId) return;
    try { await api(`/api/brands/${brandId}/fixes/notify`, { method: 'POST' }); flash('Summary sent to webhook'); }
    catch (e) { setError((e as Error).message); }
  };
  // Inline draft editing: merge edited text fields into the draft, then
  // refresh the card + preview (server re-applies brand rules). Takes a
  // patch rather than one field because picking a CTR option swaps the
  // title and the meta description together, and two PATCHes would leave
  // the draft briefly holding one option's title with another's meta.
  const editDraft = async (fixId: string, patch: Record<string, string>) => {
    if (!brandId) return;
    setBusy((b) => ({ ...b, [fixId]: true }));
    try {
      const d = await api(`/api/brands/${brandId}/fixes/${fixId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ generated: patch }) });
      if (d.fix) setFixes((rows) => rows.map((r) => (r.id === fixId ? { ...r, ...d.fix } : r)));
      await loadPreview(fixId);
      flash('Draft updated');
    } catch (e) { setError((e as Error).message); } finally { setBusy((b) => ({ ...b, [fixId]: false })); }
  };

  // Run the module a diagnosis recommends, on the page it diagnosed. This is
  // what turns "your page decayed because of X" into an actual change - the
  // recommendation used to be text with nowhere to go.
  const runRecommended = async (moduleKey: string, url: string | null) => {
    if (!brandId) return;
    setFixesOpen(true);
    setToast(`Creating the ${moduleKey.replace(/-/g, ' ')} fix…`);
    try {
      const d = await api(`/api/brands/${brandId}/fixes/targeted`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moduleKey, url: url ?? '' }),
      });
      await load(brandId);
      flash('Created — generate the draft to see the change before it ships');
      requestAnimationFrame(() => fixesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch (e) { setError((e as Error).message); }
  };

  // Fetch the live page and confirm the shipped value is really on it.
  // Separate from recheck: recheck runs the module's own success measure
  // (for the GSC modules, a metric that takes weeks), this answers "did the
  // publish land" right now.
  const verifyLive = async (fixId: string) => {
    if (!brandId) return;
    setBusy((b) => ({ ...b, [fixId]: true }));
    try {
      const d = await api(`/api/brands/${brandId}/fixes/${fixId}/verify`, { method: 'POST' });
      if (d.fix) setFixes((rows) => rows.map((r) => (r.id === fixId ? { ...r, ...d.fix } : r)));
      const st = d.fix?.liveCheck?.state;
      flash(st === 'confirmed' ? 'Confirmed on your live page'
        : st === 'missing' ? 'Not found on your live page — see the details on the card'
        : 'Checked your live page');
    } catch (e) { setError((e as Error).message); } finally { setBusy((b) => ({ ...b, [fixId]: false })); }
  };

  // Regenerate a draft, optionally steered by reviewer guidance ("keep it under
  // 55 chars", "lead with the keyword"). An empty instruction clears any prior
  // guidance and just tries again; the AI won't get it right every time.
  const regenerate = async (fixId: string, instruction?: string) => {
    if (!brandId) return;
    setBusy((b) => ({ ...b, [fixId]: true }));
    try {
      const d = await api(`/api/brands/${brandId}/fixes/${fixId}/generate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(instruction !== undefined ? { instruction } : {}),
      });
      if (d.fix) setFixes((rows) => rows.map((r) => (r.id === fixId ? { ...r, ...d.fix } : r)));
      await loadPreview(fixId);
      flash(instruction && instruction.trim() ? 'Regenerated with your guidance' : 'Regenerated a fresh draft');
    } catch (e) { setError((e as Error).message); } finally { setBusy((b) => ({ ...b, [fixId]: false })); }
  };

  const saveMeta = async (fixId: string, patch: { note?: string; assignee?: string }) => {
    if (!brandId) return;
    try {
      const d = await api(`/api/brands/${brandId}/fixes/${fixId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      if (d.fix) setFixes((rows) => rows.map((r) => (r.id === fixId ? { ...r, ...d.fix } : r)));
      flash('Saved');
    } catch (e) { setError((e as Error).message); }
  };

  // Explicit archive/unarchive: shipping keeps a fix in the main list; only
  // this action moves it to (or back out of) the Archive tab.
  const archiveFix = async (fixId: string, archived: boolean) => {
    if (!brandId) return;
    setBusy((b) => ({ ...b, [fixId]: true }));
    try {
      const d = await api(`/api/brands/${brandId}/fixes/${fixId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived }) });
      if (d.fix) setFixes((rows) => rows.map((r) => (r.id === fixId ? { ...r, ...d.fix } : r)));
      flash(archived ? 'Moved to Archive' : 'Restored from Archive — back in the main list');
    } catch (e) { setError((e as Error).message); } finally { setBusy((b) => ({ ...b, [fixId]: false })); }
  };

  const toggleModule = (k: string) => setSelected((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const availableKeys = catalog.filter((c) => c.available).map((c) => c.key);
  const allSelected = availableKeys.length > 0 && availableKeys.every((k) => selected.has(k));
  const toggleSelectAll = () => setSelected(allSelected ? new Set() : new Set(availableKeys));

  const saveBrain = async (content: string) => {
    if (!brandId) return; setError(null);
    try { const b = await api(`/api/brands/${brandId}/seo-brain`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }) }); setBrain((prev) => (prev ? { ...prev, ...b } : b)); flash('SEO brain saved'); }
    catch (e) { setError((e as Error).message); }
  };
  const resetBrain = async () => {
    if (!brandId) return; setError(null);
    try { const b = await api(`/api/brands/${brandId}/seo-brain`, { method: 'DELETE' }); setBrain((prev) => (prev ? { ...prev, ...b } : b)); flash('SEO brain reset'); }
    catch (e) { setError((e as Error).message); }
  };
  const connectGsc = async () => { if (!brandId) return; try { const d = await api(`/api/brands/${brandId}/connections/gsc/start`); window.location.href = d.url; } catch (e) { setError((e as Error).message); } };
  // One-click Google Sheet: link Google (if needed) → we auto-create the sheet
  // in the OAuth callback. Falls back to a clear error if the server has no
  // Google credentials, so the manual Apps Script flow stays usable.
  const createSheetAuto = async () => { if (!brandId) { flash('Select a brand first'); return; } try { const d = await api(`/api/brands/${brandId}/connections/sheet/start`); window.location.href = d.url; } catch (e) { setError((e as Error).message); } };
  const connectCms = async (form: { cmsType: string; siteUrl: string; username: string; appPassword: string }) => {
    if (!brandId) return; setError(null);
    try { await api(`/api/brands/${brandId}/connections`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'cms', cmsType: form.cmsType, siteUrl: form.siteUrl, creds: { username: form.username, appPassword: form.appPassword } }) }); flash('CMS connected'); await load(brandId); }
    catch (e) { setError((e as Error).message); }
  };
  // No-plugin one-click WordPress connect (WP core Application Passwords).
  const connectWp = async (site: string) => {
    if (!brandId) return; setError(null);
    try { const d = await api(`/api/brands/${brandId}/connections/cms/wp-authorize/start${site ? `?site=${encodeURIComponent(site)}` : ''}`); window.location.href = d.url; }
    catch (e) { setError((e as Error).message); }
  };
  // Generic CMS connect (Shopify / Ghost / Webflow) + platform detection.
  const connectCmsGeneric = async (cmsType: string, siteUrl: string, creds: Record<string, string>) => {
    if (!brandId) return; setError(null);
    try { await api(`/api/brands/${brandId}/connections`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'cms', cmsType, siteUrl, creds }) }); flash(`${cmsType} connected`); await load(brandId); }
    catch (e) { setError((e as Error).message); }
  };
  const detectCms = async (site: string): Promise<CmsDetected | null> => {
    if (!brandId || !site) return null;
    try { const d = await api(`/api/brands/${brandId}/connections/cms/detect?site=${encodeURIComponent(site)}`); return d.detection; }
    catch { return null; }
  };
  const pairConnector = async () => { if (!brandId) return; try { const d = await api(`/api/brands/${brandId}/connections/connector/pair`, { method: 'POST' }); setPairing({ token: d.token, hmacSecret: d.hmacSecret, pullUrl: d.pullUrl }); await load(brandId); flash('Connector paired'); } catch (e) { setError((e as Error).message); } };
  // One-click Cloudflare deploy: uploads + routes the edge Worker via the CF
  // API (token entered once per account, reused for every site after).
  const deployCloudflare = async (apiToken: string) => {
    if (!brandId) return; setError(null);
    try {
      const d = await api(`/api/brands/${brandId}/connections/cloudflare/deploy`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(apiToken ? { apiToken } : {}) });
      flash(d.connected ? `Edge live on ${d.zone} — Ship publishes to this site now` : `Worker deployed to ${d.zone} — finish with Connect once DNS is proxied`);
      await load(brandId);
    } catch (e) { setError((e as Error).message); }
  };
  const revokeConnector = async () => { if (!brandId) return; try { await api(`/api/brands/${brandId}/connections/connector/revoke`, { method: 'POST' }); setPairing(null); await load(brandId); flash('Connector token revoked'); } catch (e) { setError((e as Error).message); } };
  const connectTracker = async (provider: 'linear' | 'jira' | 'sheet', creds: Record<string, string>) => {
    if (!brandId) return; setError(null);
    try { await api(`/api/brands/${brandId}/connections`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider, creds }) }); flash(`${provider === 'linear' ? 'Linear' : provider === 'jira' ? 'Jira' : 'Spreadsheet'} connected`); await load(brandId); }
    catch (e) { setError((e as Error).message); }
  };
  const connectKwe = async (apiKey: string) => {
    if (!brandId) return; setError(null);
    try { await api(`/api/brands/${brandId}/connections`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'kwe', creds: { apiKey } }) }); flash('Keywords Everywhere connected'); await load(brandId); }
    catch (e) { setError((e as Error).message); }
  };
  // Create + generate a targeted passage rewrite and return the produced
  // Generate a just-created targeted fix and pull its before/after preview so
  // the box can show the result inline (otherwise the draft only appears far
  // down in THE FIXES queue and the click looks like it did nothing).
  const finishTargetedFix = async (fix0: FixRow): Promise<{ fix: FixRow; preview: PreviewBlock | null }> => {
    const bid = brandId!; // callers guard brandId before invoking
    let fix = fix0;
    const g = await api(`/api/brands/${bid}/fixes/${fix.id}/generate`, { method: 'POST' });
    if (g.fix) fix = { ...fix, ...g.fix } as FixRow;
    let preview: PreviewBlock | null = null;
    try {
      const p = await api(`/api/brands/${bid}/fixes/${fix.id}`);
      preview = p.preview || null;
      setPreviews((prev) => ({ ...prev, [fix.id]: preview }));
    } catch { /* preview is best-effort */ }
    const created = fix;
    setFixes((rows) => (rows.some((r) => r.id === created.id) ? rows.map((r) => (r.id === created.id ? { ...r, ...created } : r)) : [created, ...rows]));
    await load(bid);
    flash('Ready — added to The Fixes below');
    return { fix: created, preview };
  };

  // Free-text agent: describe anything, we classify → create → draft it. May
  // instead come back with a clarifying question when info is missing.
  const askAssistant = async (reqText: string, url: string): Promise<AssistantResult> => {
    if (!brandId) return { ok: false, error: 'Pick a brand first' };
    setError(null);
    try {
      const d = await api(`/api/brands/${brandId}/fixes/assistant`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request: reqText, url }) });
      if (d.clarify) return { ok: true, clarify: d.clarify as string };
      if (!d.fix?.id) return { ok: true, clarify: 'I couldn’t turn that into a task — try adding the page URL or a bit more detail.' };
      const { fix, preview } = await finishTargetedFix(d.fix as FixRow);
      return { ok: true, fix, preview, taskSummary: d.taskSummary as string | undefined, moduleKey: d.moduleKey as string | undefined };
    } catch (e) {
      const msg = (e as Error).message;
      return { ok: false, error: msg };
    }
  };

  // ── derived ──
  const counts = React.useMemo(() => { const c: Record<string, number> = {}; for (const f of fixes) c[bucketOf(f.status)] = (c[bucketOf(f.status)] || 0) + 1; return c; }, [fixes]);
  // A live fix only leaves the main list when the user explicitly archives it.
  const archivedCount = React.useMemo(() => fixes.filter((f) => bucketOf(f.status) === 'shipped' && f.archivedAt).length, [fixes]);
  const sevCount = React.useMemo(() => { const c: Record<string, number> = {}; for (const f of fixes) c[f.severity] = (c[f.severity] || 0) + 1; return c; }, [fixes]);
  const statusCount = React.useMemo(() => { const c: Record<string, number> = {}; for (const f of fixes) c[f.status] = (c[f.status] || 0) + 1; return c; }, [fixes]);
  const moduleMeta = React.useCallback((k: string) => catalog.find((c) => c.key === k), [catalog]);
  const moduleTitle = (k: string) => moduleMeta(k)?.title || k;
  const scanCost = React.useMemo(() => catalog.filter((c) => selected.has(c.key)).reduce((s, c) => s + (c.cost || 0), 0), [catalog, selected]);

  const shown = React.useMemo(() => {
    // 'all' is the to-do view: it hides ignored fixes (Ignored tab) and
    // explicitly ARCHIVED ones (Archive tab). A freshly shipped fix stays
    // right here, marked live, until the user clicks Archive on it.
    let list = filter === 'all'
      ? fixes.filter((f) => f.status !== 'dismissed' && !(bucketOf(f.status) === 'shipped' && f.archivedAt))
      : filter === 'shipped'
        ? fixes.filter((f) => bucketOf(f.status) === 'shipped' && !!f.archivedAt)
        : fixes.filter((f) => bucketOf(f.status) === filter);
    if (quickWins) list = list.filter((f) => (moduleMeta(f.moduleKey)?.cost ?? 1) === 0 || f.severity === 'critical' || f.severity === 'high');
    // Rank by severity, then by estimated value: module impact weighted by
    // the target page's real 28-day GSC impressions (log-scaled so a huge
    // page doesn't drown everything), then by what this module has actually
    // achieved once shipped. The learned term is 1 until there is enough
    // measured history to say anything, and is capped at ±50% — enough to
    // reorder a list, never enough to bury something the customer asked for.
    const value = (f: FixRow) =>
      (moduleMeta(f.moduleKey)?.impact ?? 2)
      * Math.log10((f.pageImpressions ?? 0) + 10)
      * (f.learnedWeight ?? 1);
    return [...list].sort((a, b) => {
      const sev = (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9);
      if (sev !== 0) return sev;
      return value(b) - value(a);
    });
  }, [fixes, filter, quickWins, moduleMeta]);

  // Group the shown fixes by target URL for the "by page" view.
  const groupedByPage = React.useMemo(() => {
    const by = new Map<string, FixRow[]>();
    for (const f of shown) { const k = f.targetUrl || '(site-wide)'; (by.get(k) || by.set(k, []).get(k))!.push(f); }
    return Array.from(by.entries());
  }, [shown]);

  const moduleGroups = React.useMemo(() => {
    const by: Record<string, CatalogItem[]> = {};
    for (const m of catalog) { const g = MODULE_GROUP[m.key] || 'Other'; (by[g] ||= []).push(m); }
    return GROUP_ORDER.filter((g) => by[g]?.length).map((g) => ({ name: g, items: by[g] }));
  }, [catalog]);

  const Style = <style>{MX_CSS}</style>;
  const wrap = (children: React.ReactNode) => (
    <div className="mx" style={{ fontFamily: "'Inter',sans-serif" }}>{Style}
      <div style={{ maxWidth: 1080, margin: '0 auto', padding: '6px 0 90px', display: 'flex', flexDirection: 'column', gap: 28, minWidth: 0, width: '100%', boxSizing: 'border-box' }}>{children}</div>
    </div>
  );

  if (brandLoading) return wrap(<div className="nb disp" style={{ padding: 48, textAlign: 'center', fontWeight: 700, color: 'var(--text-2)' }}>Loading…</div>);
  if (!brandId) return wrap(
    <div className="nb" style={{ padding: 64, textAlign: 'center' }}>
      <div className="disp" style={{ fontSize: 30, fontWeight: 700, color: 'var(--text)' }}>Pick a brand ☝</div>
      <p style={{ margin: '12px auto 0', fontSize: 14, color: 'var(--text-2)', maxWidth: '42ch', lineHeight: 1.6, fontWeight: 500 }}>Fixes are scoped to a brand&apos;s site, CMS &amp; tracked answers.</p>
    </div>,
  );

  const kpis = [
    { value: health ? String(health.score) : '—', label: 'GEO health', bg: health && health.score < 50 ? 'var(--danger-50)' : 'var(--success-50)', fg: health && health.score < 50 ? 'var(--danger)' : 'var(--success)' },
    { value: aiVis ? `${Math.round(aiVis.sov)}%` : '—', label: aiVis ? `AI visibility · ${aiVis.at}` : 'AI visibility', bg: 'var(--text)', fg: 'var(--bg)' },
    { value: String(counts.detected || 0), label: 'Detected', bg: 'var(--primary-50)', fg: 'var(--primary)' },
    { value: String(counts.review || 0), label: 'In review', bg: 'var(--primary-50)', fg: 'var(--primary)' },
    { value: String(counts.approved || 0), label: 'Approved', bg: 'var(--info-50)', fg: 'var(--info)' },
    { value: String(archivedCount), label: 'Archived', bg: 'var(--success-50)', fg: 'var(--success)' },
    { value: String(counts.attention || 0), label: 'Attention', bg: 'var(--danger-50)', fg: 'var(--danger)' },
    ...(monthlyShips && monthlyShips.cap > 0 ? [{
      value: `${monthlyShips.used}/${monthlyShips.cap}`,
      label: 'Live changes this month',
      bg: monthlyShips.used >= monthlyShips.cap ? 'var(--danger-50)' : 'var(--surface)',
      fg: monthlyShips.used >= monthlyShips.cap ? 'var(--danger)' : 'var(--text)',
    }] : []),
  ];
  const pipeline = [
    { n: '1', label: 'detect', color: 'var(--text-2)', bg: 'var(--surface)' },
    { n: '2', label: 'generate', color: 'var(--primary)', bg: 'var(--primary-50)' },
    { n: '3', label: 'preview', color: 'var(--primary)', bg: 'var(--primary-50)' },
    { n: '4', label: 'approve', color: 'var(--info)', bg: 'var(--info-50)' },
    { n: '5', label: 'ship', color: 'var(--success)', bg: 'var(--success-50)' },
    { n: '6', label: 're-check', color: 'var(--info)', bg: 'var(--info-50)' },
  ];
  const filterDefs = [
    // ALL is the to-do + live view: total minus what's been explicitly
    // archived or ignored. Shipped fixes stay here until archived.
    { key: 'all', label: 'All', count: fixes.length - (counts.dismissed || 0) - archivedCount },
    { key: 'detected', label: 'Detected', count: counts.detected || 0 },
    { key: 'review', label: 'Review', count: counts.review || 0 },
    { key: 'approved', label: 'Approved', count: counts.approved || 0 },
    { key: 'attention', label: 'Attention', count: counts.attention || 0 },
    // Only fixes the user explicitly archived land here — still re-checkable/undoable.
    { key: 'shipped', label: 'Archive', count: archivedCount },
    ...((counts.dismissed || 0) > 0 ? [{ key: 'dismissed', label: 'Ignored', count: counts.dismissed || 0 }] : []),
  ];

  return wrap(<>
    {/* HERO */}
    <header className="nb" style={{ position: 'relative', overflow: 'hidden', background: 'var(--primary-50)', padding: '32px 30px' }}>
      <div className="stripes" style={{ position: 'absolute', top: 0, right: 0, width: 180, height: '100%', opacity: 0.08 }} />
      <div style={{ position: 'relative', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 24, flexWrap: 'wrap' }}>
        <div style={{ maxWidth: '32ch' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="chip" style={{ background: 'var(--primary)', color: '#fff' }}>⚡ Fix engine</span>
            <span className="chip">v2</span>
          </div>
          <h1 className="disp" style={{ margin: '16px 0 0', fontSize: 42, lineHeight: 0.98, fontWeight: 700, letterSpacing: '-0.03em', color: 'var(--text)' }}>Find it.<br />Fix it.<br /><span style={{ color: 'var(--primary)', WebkitTextStroke: '1.5px var(--ink)' }}>Ship it.</span></h1>
          <p style={{ margin: '16px 0 0', fontSize: 14, lineHeight: 1.6, color: 'var(--text-2)', fontWeight: 500 }}>What&apos;s hurting <b style={{ color: 'var(--text)' }}>{brandName}</b> in AI answers — detected, drafted and shipped on your say-so.</p>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-end' }}>
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="gbtn" onClick={() => load(brandId)} disabled={loading}>↻ Refresh</button>
            <button className="xbtn" onClick={runScan} disabled={scanning || !enabled || selected.size === 0}>
              {scanning ? <><span className="spin" style={{ marginRight: 7 }} />Scanning…</> : '▶ RUN SCAN'}
            </button>
          </div>
          {scanning && <div style={{ width: 320, maxWidth: '100%' }}><ScanBanner progress={scanProgress} /></div>}
          <div className="nb-sm disp" style={{ background: 'var(--text)', color: 'var(--bg)', padding: '14px 18px', textAlign: 'right', transform: 'rotate(1.5deg)' }}>
            <div style={{ fontSize: 32, fontWeight: 700, lineHeight: 1 }}>{catalog.length || 19}</div>
            <div className="xlbl" style={{ marginTop: 4, color: 'var(--bg)', opacity: 0.7 }}>fix modules</div>
          </div>
        </div>
      </div>
      <div style={{ position: 'relative', marginTop: 24, display: 'flex', alignItems: 'center', flexWrap: 'wrap', border: '2.5px solid var(--ink)', borderRadius: 11, overflow: 'hidden', background: 'var(--surface)' }}>
        {pipeline.map((st) => (
          <div key={st.n} className="disp" style={{ flex: 1, minWidth: 90, padding: '10px 8px', textAlign: 'center', fontWeight: 700, fontSize: 12, color: st.color, background: st.bg, borderRight: '2px solid var(--ink)', textTransform: 'uppercase' }}>{st.n} {st.label}</div>
        ))}
      </div>
    </header>

    {!enabled && (
      <div className="nb" style={{ padding: 24, background: 'var(--warn-50)', borderColor: 'var(--warn)', boxShadow: '5px 5px 0 var(--warn)' }}>
        <div className="disp" style={{ fontSize: 18, fontWeight: 700, color: 'var(--warn)' }}>Upgrade required</div>
        <p style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--text-2)', fontWeight: 500 }}>The Fix Engine is available on Starter plans and above{plan ? ` (your plan: ${plan})` : ''}.</p>
      </div>
    )}
    {error && (
      <div className="nb-sm" style={{ padding: '14px 18px', background: 'var(--danger-50)', borderColor: 'var(--danger)', boxShadow: '3px 3px 0 var(--danger)', display: 'flex', gap: 11, alignItems: 'center' }}>
        <span className="disp" style={{ color: 'var(--danger)', fontSize: 16, fontWeight: 700 }}>✕</span>
        <span style={{ flex: 1, fontSize: 13, fontWeight: 500, color: 'var(--text)' }}>{error}</span>
        <button className="tbtn" onClick={() => setError(null)}>Dismiss</button>
      </div>
    )}

    {attention && (attention.failed > 0 || attention.stuckConnector > 0 || (attention.regressed || 0) > 0) && (
      <div className="nb-sm" style={{ padding: '12px 18px', background: 'var(--warn-50)', borderColor: 'var(--warn)', boxShadow: '3px 3px 0 var(--warn)', display: 'flex', gap: 11, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="disp" style={{ color: 'var(--warn)', fontSize: 16, fontWeight: 700 }}>⚠</span>
        <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
          Needs attention:
          {[
            attention.failed > 0 ? `${attention.failed} failed fix${attention.failed === 1 ? '' : 'es'}` : null,
            attention.stuckConnector > 0 ? `${attention.stuckConnector} not applied by your site yet (connector offline?)` : null,
            (attention.regressed || 0) > 0 ? `${attention.regressed} fix${attention.regressed === 1 ? '' : 'es'} regressed (overwritten on your site — re-ship)` : null,
          ].filter(Boolean).join(' · ')}
        </span>
        {attention.failed > 0 && <button className="tbtn" onClick={() => jumpToFilter('attention')}>View</button>}
      </div>
    )}

    {/* FIRST-RUN WIZARD */}
    {enabled && !wizDismissed && !cmsConn && !gscConn && !connectorConn && (
      <section className="nb" style={{ padding: 0, overflow: 'hidden', boxShadow: '6px 6px 0 var(--primary)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 22px', background: 'var(--primary)', color: '#fff' }}>
          <div className="disp" style={{ fontSize: 17, fontWeight: 700 }}>Get started — 3 steps</div>
          <button className="tbtn" onClick={() => setWizDismissed(true)} style={{ color: '#fff', textDecorationColor: '#fff' }}>Dismiss</button>
        </div>
        <div style={{ padding: '18px 22px', display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <span className="disp nb-sm" style={{ width: 34, height: 34, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, background: 'var(--surface-2)', flexShrink: 0 }}>1</span>
            <div style={{ flex: 1, minWidth: 200 }}><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Your site</div><input className="xin" value={wizSite || (brand as any)?.website || ''} onChange={(e) => setWizSite(e.target.value)} placeholder="https://acme.com" /></div>
            <button className="gbtn" onClick={async () => { const s = wizSite || (brand as any)?.website || ''; setWizSite(s); setWizBusy(true); setWizDetected(await detectCms(s)); setWizBusy(false); }} disabled={wizBusy} style={{ padding: '9px 14px' }}>{wizBusy ? 'Detecting…' : 'Detect platform'}</button>
          </div>
          {(() => {
            // What did detection find, and where should we steer them?
            //   wordpress + builder   → the Connector plugin (see below)
            //   wordpress             → one-click WP (no plugin)
            //   shopify/ghost/webflow → open Connections with that platform
            //   anything else/unknown → custom-coded endpoint path
            const d = wizDetected;
            const isWp = d?.cms === 'wordpress';
            // The one-click route authenticates with an Application Password
            // and edits through the REST API — which means it edits
            // post_content. Elementor, Beaver Builder, Bricks and Oxygen
            // render from their own storage and never read that field, so
            // sending those sites down this path produces fixes that report
            // success and change nothing on the page. Steer them to the
            // plugin, which writes to the builder's own data.
            const needsPlugin = isWp && !!d?.needsConnector;
            const builderName = d?.builderLabel || d?.builder || 'a page builder';
            const adapterPlatform = d && d.hasAdapter && d.cms !== 'wordpress' && d.cms !== 'unknown' ? d.cms : null;
            const isCustom = !!d && !isWp && !adapterPlatform;
            const site = wizSite || (brand as any)?.website || '';
            return (<>
              {d && (
                <span className="nb-sm" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text)', padding: '9px 13px', boxShadow: 'none', background: needsPlugin ? 'var(--warn-50)' : isWp ? 'var(--success-50)' : 'var(--warn-50)', borderColor: needsPlugin ? 'var(--warn)' : isWp ? 'var(--success)' : 'var(--warn)', marginLeft: 46, display: 'block' }}>
                  {needsPlugin ? `✓ Detected WordPress + ${builderName}. This site needs the Connector plugin — ${builderName} renders its own content, so the one-click route would save edits where the page never reads them.`
                    : isWp ? `✓ Detected WordPress${d.builderLabel ? ` + ${d.builderLabel}` : ''} — use the one-click connect below.`
                    : adapterPlatform ? `✓ Detected ${adapterPlatform}. Click “Connect ${adapterPlatform}” below to enter your API token.`
                    : `This looks like a custom-coded site (no CMS we recognize). No problem — connect it with a small endpoint your developer drops in once. Click “Connect custom-coded site” below.`}
                </span>
              )}
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="disp nb-sm" style={{ width: 34, height: 34, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, background: 'var(--surface-2)', flexShrink: 0 }}>2</span>
                {needsPlugin ? (
                  <a className="xbtn" href="/integrations/wordpress" target="_blank" rel="noopener" style={{ background: 'var(--primary)', textDecoration: 'none', display: 'inline-block' }}>Get the connector plugin →</a>
                ) : isCustom ? (
                  <button className="xbtn" onClick={() => { setWizSite(site); requestConnect('custom'); }} style={{ background: 'var(--warn)' }}>Connect custom-coded site →</button>
                ) : adapterPlatform ? (
                  <button className="xbtn" onClick={() => { setWizSite(site); requestConnect(adapterPlatform); }} style={{ background: 'var(--primary)' }}>CONNECT {adapterPlatform.toUpperCase()} →</button>
                ) : (
                  <button className="xbtn" onClick={() => connectWp(site)} disabled={!site} style={{ background: 'var(--primary)' }}>Connect wordpress — one click →</button>
                )}
                <span style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>
                  {needsPlugin ? 'Install it once, then Connect with Livesov from WordPress — it writes into your builder’s own content.'
                    : isCustom ? 'Any stack (React, Next.js, PHP, Django…). Ticket hand-off & scan work with zero setup too.'
                    : 'No plugin. Not WordPress? Hit Detect platform, or use Connections below.'}
                </span>
              </div>
            </>);
          })()}
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="disp nb-sm" style={{ width: 34, height: 34, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, background: 'var(--surface-2)', flexShrink: 0 }}>3</span>
            <button className="xbtn" onClick={runScan} disabled={scanning || selected.size === 0} style={{ background: 'var(--text)' }}>
              {scanning ? <><span className="spin" style={{ marginRight: 7 }} />Scanning…</> : '▶ RUN YOUR FIRST SCAN'}
            </button>
            <span style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>Scans {selected.size} checks against your site — you can do this before connecting.</span>
          </div>
          {scanning && <div style={{ marginTop: 12 }}><ScanBanner progress={scanProgress} /></div>}
        </div>
      </section>
    )}

    {/* KPI TILES */}
    <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 14 }}>
      {kpis.map((k) => (
        <div key={k.label} className="nb-sm mx-kpi" style={{ padding: 16, background: k.bg }}>
          <div className="disp" style={{ fontSize: 32, fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1, color: k.fg }}>{k.value}</div>
          <div className="xlbl" style={{ marginTop: 10, color: 'var(--text-2)' }}>{k.label}</div>
        </div>
      ))}
    </section>

    {/* ASK FOR A FIX — the free-text agent, full-width and front-and-centre
        so it's never buried in a side column. */}
    <AssistantSection disabled={!enabled} onAsk={askAssistant} onWholeSite={runModuleScan} scanning={scanning} />

    {/* CONNECTIONS */}
    <ConnectionsSection
      cms={!!cmsConn} cmsMeta={cmsConn ? `${cmsConn.cmsType} · ${cmsConn.siteUrl}` : 'Required to ship on-site fixes'}
      gsc={!!gscConn} gscSite={gscConn?.siteUrl ?? null}
      connector={!!connectorConn} connectorLastSeen={connectorConn?.lastSeenAt ?? null}
      connectorVersion={typeof connectorConn?.meta?.pluginVersion === 'string' ? connectorConn.meta.pluginVersion : null}
      pairing={pairing}
      supportedCms={supportedCms} defaultSite={(brand as any)?.website || ''} disabled={!enabled}
      linear={!!linearConn} jira={!!jiraConn} sheet={!!sheetConn} kwe={!!kweConn} onConnectTracker={connectTracker} onConnectKwe={connectKwe}
      sheetUrl={(sheetConn?.meta as { spreadsheetUrl?: string } | undefined)?.spreadsheetUrl ?? null}
      onConnectCms={connectCms} onConnectWp={connectWp} onConnectCmsGeneric={connectCmsGeneric} onDetectCms={detectCms} onDeployCloudflare={deployCloudflare}
      onConnectGsc={connectGsc} onCreateSheet={createSheetAuto} onPairConnector={pairConnector} onRevokeConnector={revokeConnector} onCopy={(label) => flash(`${label} copied`)}
      openRequest={connectRequest}
    />

    {/* SEO BRAIN */}
    <SeoBrainSection brain={brain} disabled={!enabled} onSave={saveBrain} onReset={resetBrain} />

    {/* AUTOMATION */}
    <AutomationSection automation={automation} activity={activity} canShip={canShip} disabled={!enabled} onSave={saveAutomation} />

    {/* MODULES */}
    <section className="nb" style={{ padding: 0, overflow: 'hidden' }}>
        <SectionHeader
          title="Scan modules" dark open={modulesOpen} onToggle={() => setModulesOpen((o) => !o)}
          right={<>
            <span className="chip" style={{ background: 'var(--primary)', color: '#fff', borderColor: 'var(--bg)' }}>{selected.size} SELECTED</span>
            <button className="tbtn" onClick={toggleSelectAll} style={{ color: 'var(--bg)', textDecorationColor: 'var(--bg)' }}>{allSelected ? 'Clear all' : 'Select all'}</button>
          </>}
        />
        {modulesOpen && (
        <div style={{ padding: '6px 20px 16px' }}>
          {moduleGroups.map((grp) => (
            <div key={grp.name}>
              <div className="xlbl" style={{ padding: '16px 0 4px', color: 'var(--primary)' }}>▸ {grp.name}</div>
              {grp.items.map((m) => {
                const cf = chanFill(m.channel);
                return (
                  <label key={m.key} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 0', borderBottom: '2px dashed var(--line)', cursor: m.available ? 'pointer' : 'not-allowed', opacity: m.available ? 1 : 0.5 }}>
                    <input type="checkbox" checked={selected.has(m.key)} disabled={!m.available} onChange={() => m.available && toggleModule(m.key)} style={{ accentColor: 'var(--primary)', width: 16, height: 16, flexShrink: 0 }} />
                    <span className="disp" style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--text)' }}>{m.title}</span>
                    <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-2)', display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: "'JetBrains Mono',monospace" }}><span style={{ width: 6, height: 6, borderRadius: '50%', background: TRIG_DOT[m.trigger] || 'var(--text-3)' }} />{m.trigger}</span>
                    <span className="chip" style={{ background: cf.chBg, color: cf.chFg, borderColor: cf.chFg }}>CH {m.channel}</span>
                    <span className="chip" title="generation cost" style={{ color: m.cost === 0 ? 'var(--success)' : 'var(--text-2)', borderColor: m.cost === 0 ? 'var(--success)' : 'var(--ink)' }}>{m.cost === 0 ? 'FREE' : `${m.cost}c`}</span>
                    {!m.available && <span className="chip" style={{ background: 'var(--warn-50)', color: 'var(--warn)', borderColor: 'var(--warn)' }}>{m.minPlan.toUpperCase()}</span>}
                  </label>
                );
              })}
            </div>
          ))}
          {catalog.length === 0 && !loading && <p style={{ fontSize: 13, color: 'var(--text-2)' }}>No modules available.</p>}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, flexWrap: 'wrap', gap: 10 }}>
            <span className="xlbl" style={{ color: 'var(--text-2)' }}>{selected.size}/{catalog.length || 19} selected · est {scanCost} credits</span>
            <button className="xbtn" onClick={runScan} disabled={scanning || !enabled || selected.size === 0}>
              {scanning ? <><span className="spin" style={{ marginRight: 7 }} />Scanning…</> : '▶ RUN ON SELECTION'}
            </button>
          </div>
          {scanning && <div style={{ marginTop: 12 }}><ScanBanner progress={scanProgress} /></div>}
        </div>
        )}
      </section>

    {/* FIXES */}
    <section ref={fixesRef} style={{ scrollMarginTop: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 14, marginBottom: 12 }}>
        <button onClick={() => setFixesOpen((o) => !o)} aria-expanded={fixesOpen} title={fixesOpen ? 'Hide the fixes' : 'Show the fixes'} style={{ display: 'flex', alignItems: 'center', gap: 12, background: 'none', border: 'none', cursor: 'pointer', padding: 0, margin: 0, color: 'var(--text)' }}>
          <span className="disp" aria-hidden style={{ fontSize: 22, fontWeight: 700, display: 'inline-block', transition: 'transform .15s', transform: fixesOpen ? 'none' : 'rotate(-90deg)' }}>▾</span>
          <h2 className="disp" style={{ margin: 0, fontSize: 28, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text)' }}>The fixes</h2>
        </button>
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', alignItems: 'center' }}>
          {filterDefs.map((d) => {
            const on = filter === d.key;
            return <button key={d.key} className="chip" onClick={() => { setFilter(d.key); setFixesOpen(true); }} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px', background: on ? 'var(--text)' : 'var(--surface)', color: on ? 'var(--bg)' : 'var(--text-2)', boxShadow: on ? '3px 3px 0 var(--primary)' : 'none' }}>{d.label} · {d.count}</button>;
          })}
        </div>
      </div>
      {fixesOpen && (<>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 9, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
        <button className="chip" onClick={() => { setOpenCards(new Set(shown.map((f) => f.id))); setExpandedGroups(new Set(shown.map((f) => f.moduleKey))); }} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px' }}>▾ Expand all</button>
        <button className="chip" onClick={() => { setOpenCards(new Set()); setExpandedGroups(new Set()); }} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px' }}>▴ Collapse all</button>
        {shown.length > 0 && (() => {
          const allPicked = shown.every((f) => picked.has(f.id));
          return <button className="chip" onClick={() => setPicked(allPicked ? new Set() : new Set(shown.map((f) => f.id)))} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px', background: allPicked ? 'var(--primary-50)' : 'var(--surface)', color: allPicked ? 'var(--primary)' : 'var(--text-2)', borderColor: allPicked ? 'var(--primary)' : 'var(--ink)' }}>{allPicked ? '☑ SELECT NONE' : `☐ SELECT ALL · ${shown.length}`}</button>;
        })()}
        <button className="chip" onClick={() => setQuickWins((q) => !q)} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px', background: quickWins ? 'var(--success-50)' : 'var(--surface)', color: quickWins ? 'var(--success)' : 'var(--text-2)', borderColor: quickWins ? 'var(--success)' : 'var(--ink)' }}>⚡ Quick wins</button>
        <button className="chip" onClick={() => setGroupByPage((g) => !g)} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px', background: groupByPage ? 'var(--text)' : 'var(--surface)', color: groupByPage ? 'var(--bg)' : 'var(--text-2)' }}>▦ By page</button>
        <button className="chip" onClick={exportCsv} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px' }}>⤓ Export CSV</button>
        <button className="chip" onClick={pdfReport} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px' }}>📄 PDF report</button>
        <button className="chip" onClick={notify} style={{ cursor: 'pointer', fontSize: 11, padding: '6px 12px' }}>🔔 Notify</button>
      </div>

      {/* Ignored tab — one-click "Restore all" (and "Restore selected" when a
          subset is picked). Restoring hundreds of ignored fixes is a single
          server round-trip. */}
      {filter === 'dismissed' && shown.length > 0 && (
        <div className="nb-sm" style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '13px 18px', marginBottom: 16, background: 'var(--primary-50)', borderColor: 'var(--primary)', boxShadow: '4px 4px 0 var(--primary)', flexWrap: 'wrap' }}>
          <span className="disp" style={{ fontSize: 20 }}>↩</span>
          <div style={{ flex: 1, minWidth: 180 }}>
            <div className="disp" style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{shown.length} ignored fix{shown.length === 1 ? '' : 'es'}</div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>Changed your mind? Bring them all back into the workflow — or tick a few and restore just those. Drafts are kept.</div>
          </div>
          {picked.size > 0 && (
            <button className="gbtn" onClick={() => restoreAll(shown.filter((f) => picked.has(f.id)).map((f) => f.id))} disabled={bulkBusy} style={{ padding: '9px 15px', fontSize: 12.5 }}>
              ↩ Restore selected ({shown.filter((f) => picked.has(f.id)).length})
            </button>
          )}
          <button className="xbtn" onClick={() => restoreAll()} disabled={bulkBusy} style={{ background: 'var(--primary)' }}>
            {bulkBusy ? 'RESTORING…' : `↩ RESTORE ALL ${shown.length}`}
          </button>
        </div>
      )}

      {/* Publish everything live — the one-click control. Generates any
          missing drafts, approves them, and ships every pending fix to the
          live site in a single action. A live push is hard to reverse, so the
          button arms a confirm on first click; every fix stays undoable after. */}
      {publishable.length > 0 && (
        <div className="nb-sm" style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '14px 18px', marginBottom: 16, background: 'var(--primary-50)', borderColor: 'var(--primary)', boxShadow: '4px 4px 0 var(--primary)', flexWrap: 'wrap' }}>
          <span className="disp" style={{ fontSize: 22 }}>🚀</span>
          <div style={{ flex: 1, minWidth: 200 }}>
            <div className="disp" style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Publish everything live</div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>
              {publishArmed
                ? `Generates any missing drafts, approves them, and ships all ${publishable.length} pending fix${publishable.length === 1 ? '' : 'es'} straight to your live site${publishCost > 0 ? ` (~${publishCost} credit${publishCost === 1 ? '' : 's'})` : ''}. Every fix stays individually undoable.`
                : `One click takes all ${publishable.length} pending fix${publishable.length === 1 ? '' : 'es'} live — generate, approve, and ship in one go. Review any of them individually first if you like; every fix is undoable afterwards.`}
            </div>
          </div>
          {publishProgress ? (
            <span className="chip" style={{ background: 'var(--primary)', color: '#fff', borderColor: 'var(--primary)', fontSize: 12 }}>{publishProgress.done}/{publishProgress.total} live…</span>
          ) : publishArmed ? (
            <>
              <button className="tbtn" onClick={() => setPublishArmed(false)} disabled={bulkBusy} style={{ fontSize: 12, color: 'var(--text-3)' }}>Cancel</button>
              <button className="xbtn" onClick={publishAllLive} disabled={bulkBusy || !canShip} style={{ background: 'var(--primary)' }}>{`✓ CONFIRM — PUBLISH ${publishable.length} LIVE`}</button>
            </>
          ) : (
            <button className="xbtn" onClick={() => (canShip ? setPublishArmed(true) : flash('Connect a CMS or the Connector first'))} disabled={bulkBusy || !canShip} style={{ background: 'var(--primary)' }}>{bulkBusy ? 'PUBLISHING…' : `🚀 PUBLISH ALL ${publishable.length} LIVE`}</button>
          )}
        </div>
      )}

      {(safeFixes.length > 0 || automation) && (
        <div className="nb-sm" style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '13px 18px', marginBottom: 16, background: 'var(--success-50)', borderColor: 'var(--success)', boxShadow: '4px 4px 0 var(--success)', flexWrap: 'wrap' }}>
          <span className="disp" style={{ fontSize: 20 }}>✨</span>
          <div style={{ flex: 1, minWidth: 180 }}>
            <div className="disp" style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{safeFixes.length > 0 ? `${safeFixes.length} safe fix${safeFixes.length === 1 ? '' : 'es'} ready` : 'No safe fixes pending'}</div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>Deterministic, no-AI technical fixes (canonical, AI-crawler access, accidental-noindex) — safe, standard SEO best practices. Reviewed and applied by you, in one click.</div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 600, color: 'var(--text-2)', cursor: 'pointer' }}>
            <input type="checkbox" checked={!!automation?.autopilotStage} onChange={toggleAutoStage} disabled={!canShip} style={{ accentColor: 'var(--success)', width: 15, height: 15 }} />
            Auto-prepare
          </label>
          <button className="xbtn" onClick={applyAllSafe} disabled={bulkBusy || safeFixes.length === 0 || !canShip} style={{ background: 'var(--success)' }}>{bulkBusy ? 'APPLYING…' : `APPLY ${safeFixes.length} SAFE FIX${safeFixes.length === 1 ? '' : 'ES'}`}</button>
        </div>
      )}

      {picked.size > 0 && (
        <div className="nb-sm" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', marginBottom: 16, background: 'var(--primary-50)', boxShadow: '3px 3px 0 var(--primary)', flexWrap: 'wrap' }}>
          <span className="disp" style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>{picked.size} selected</span>
          <span style={{ flex: 1 }} />
          <button className="gbtn" style={{ padding: '7px 13px', fontSize: 12 }} disabled={bulkBusy} onClick={() => runBulk('generate')}>✦ Generate</button>
          <button className="xbtn" style={{ padding: '7px 13px', fontSize: 12, background: 'var(--success)' }} disabled={bulkBusy} onClick={() => runBulk('approve')}>✓ Approve</button>
          <button className="xbtn" style={{ padding: '7px 13px', fontSize: 12, background: 'var(--success)' }} disabled={bulkBusy || !canShip} onClick={() => runBulk('ship')}>⬢ Ship</button>
          <button className="tbtn" onClick={() => setPicked(new Set())}>Clear</button>
        </div>
      )}

      {enabled && !canShip && (
        <div className="nb-sm" style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '14px 18px', marginBottom: 16, background: 'var(--warn-50)', borderColor: 'var(--warn)', boxShadow: '4px 4px 0 var(--warn)' }}>
          <span className="disp" style={{ fontSize: 22 }}>⚠</span>
          <span style={{ flex: 1, fontSize: 13, fontWeight: 500, color: 'var(--text)' }}>Connect a CMS or the Connector to <b className="disp">Ship</b> — detect, generate &amp; preview all work without it.</span>
        </div>
      )}

      {loading && fixes.length === 0 && (
        <div style={{ display: 'grid', gap: 16 }}>{[1, 2, 3].map((s) => (
          <div key={s} className="nb" style={{ padding: 22, display: 'grid', gap: 14 }}>
            <div className="stripes" style={{ width: 200, height: 22, borderRadius: 6, opacity: 0.12 }} />
            <div className="stripes" style={{ width: '100%', height: 48, borderRadius: 6, opacity: 0.08 }} />
          </div>
        ))}</div>
      )}

      {/* Empty-list state. When a specific filter is active the generic
          "run a scan" copy is misleading (e.g. the attention banner says
          "2 failed" but this tab is empty because the rows aren't loaded, or
          quick-wins filtered them out) — so we tailor the message per filter
          and offer Refresh instead of Run scan. */}
      {!loading && shown.length === 0 && filter !== 'all' && (
        <div className="nb" style={{ padding: 48, textAlign: 'center', background: 'var(--surface)' }}>
          <div className="disp" style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text)' }}>
            {filter === 'attention' ? 'NOTHING NEEDS ATTENTION HERE' : filter === 'dismissed' ? 'NOTHING IGNORED' : `NOTHING IN ${(filterDefs.find((d) => d.key === filter)?.label || filter).toUpperCase()}`}
          </div>
          <p style={{ margin: '12px auto 22px', fontSize: 13.5, color: 'var(--text-2)', maxWidth: '46ch', lineHeight: 1.6, fontWeight: 500 }}>
            {filter === 'attention'
              ? (attention && attention.failed > 0
                  ? 'The failed fixes aren’t loaded in this view yet. Hit Refresh — or turn off Quick Wins if it’s on, since it hides medium/low fixes.'
                  : 'No failed or reverted fixes right now. Anything that breaks while shipping will show up here.')
              : quickWins
                ? 'Quick Wins is on — it only shows zero-credit and high/critical fixes. Turn it off to see everything in this tab.'
                : 'Nothing here yet. Switch to ALL to see every fix, or run a fresh scan.'}
          </p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button className="gbtn" onClick={() => load(brandId)} disabled={loading}>↻ Refresh</button>
            {quickWins && <button className="chip" onClick={() => setQuickWins(false)} style={{ cursor: 'pointer', fontSize: 12, padding: '8px 14px' }}>⚡ Turn off Quick Wins</button>}
            <button className="chip" onClick={() => setFilter('all')} style={{ cursor: 'pointer', fontSize: 12, padding: '8px 14px' }}>Show ALL</button>
          </div>
        </div>
      )}

      {!loading && shown.length === 0 && filter === 'all' && (
        (counts.shipped || 0) > 0 ? (
          // To-do list is clear but published fixes are parked in the Archive —
          // celebrate the clean queue and point to where the done work lives.
          <div className="nb" style={{ padding: 56, textAlign: 'center', background: 'var(--success-50)' }}>
            <div className="disp" style={{ fontSize: 28, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text)' }}>All caught up ✓</div>
            <p style={{ margin: '12px auto 22px', fontSize: 14, color: 'var(--text-2)', maxWidth: '46ch', lineHeight: 1.6, fontWeight: 500 }}>
              Nothing needs you right now. {counts.shipped} published fix{counts.shipped === 1 ? '' : 'es'} {counts.shipped === 1 ? 'is' : 'are'} in the Archive — re-check or undo any of them there. Run a fresh scan to look for more.
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button className="xbtn" onClick={() => setFilter('shipped')}>🗄 View Archive ({counts.shipped})</button>
              <button className="gbtn" onClick={runScan} disabled={scanning || !enabled || selected.size === 0}>{scanning ? 'SCANNING…' : '▶ Run scan'}</button>
            </div>
            {scanning && <div style={{ maxWidth: 420, margin: '16px auto 0', textAlign: 'left' }}><ScanBanner progress={scanProgress} /></div>}
          </div>
        ) : (
          <div className="nb" style={{ padding: 56, textAlign: 'center', background: 'var(--primary-50)' }}>
            <div className="disp" style={{ fontSize: 28, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text)' }}>Nothing to fix… yet</div>
            <p style={{ margin: '12px auto 22px', fontSize: 14, color: 'var(--text-2)', maxWidth: '44ch', lineHeight: 1.6, fontWeight: 500 }}>Run a scan to check {brandName} against {selected.size} modules, ranked by severity.</p>
            <button className="xbtn" onClick={runScan} disabled={scanning || !enabled || selected.size === 0} style={{ margin: '0 auto' }}>
              {scanning ? <><span className="spin" style={{ marginRight: 7 }} />Scanning…</> : '▶ RUN SCAN'}
            </button>
            {scanning && <div style={{ maxWidth: 420, margin: '16px auto 0', textAlign: 'left' }}><ScanBanner progress={scanProgress} /></div>}
          </div>
        )
      )}

      {shown.length > 0 && (() => {
        const renderCard = (f: FixRow) => (
          <FixCard
            key={f.id} fix={f} title={moduleTitle(f.moduleKey)} preview={previews[f.id]}
            open={openCards.has(f.id)}
            onToggleOpen={() => setOpenCards((s) => { const n = new Set(s); if (n.has(f.id)) n.delete(f.id); else n.add(f.id); return n; })}
            cost={moduleMeta(f.moduleKey)?.cost ?? 1} revertable={!!moduleMeta(f.moduleKey)?.revertable} impact={moduleMeta(f.moduleKey)?.impact ?? 2}
            events={events[f.id]} busy={!!busy[f.id]} armed={!!armed[f.id]} canShip={canShipFix(f)}
            diagnostic={isDiagnosticModule(f.moduleKey)}
            picked={picked.has(f.id)} onTogglePick={() => togglePick(f.id)}
            onGenerate={() => act(f.id, 'generate')} onApprove={() => act(f.id, 'approve')}
            onArm={() => setArmed((a) => ({ ...a, [f.id]: true }))} onCancelArm={() => setArmed((a) => ({ ...a, [f.id]: false }))}
            onShipConfirm={() => shipConfirm(f.id)} onRecheck={() => act(f.id, 'recheck')} onRetry={() => act(f.id, 'generate')}
            onRegenerate={(instruction) => regenerate(f.id, instruction)}
            onRevert={() => act(f.id, 'revert')} onLoadHistory={() => loadPreview(f.id)}
            onSaveMeta={(patch) => saveMeta(f.id, patch)}
            hasConnector={hasConnector} hasTracker={hasTracker}
            onStage={() => act(f.id, 'stage')} onPublish={() => act(f.id, 'publish')} onTicket={() => act(f.id, 'ticket')}
            onRequestReview={() => act(f.id, 'request-review')}
            onDismiss={() => dismissFix(f.id)} onRestore={() => dismissFix(f.id, true)}
            onArchive={(archived) => archiveFix(f.id, archived)}
            editableField={EDITABLE_FIELD[f.moduleKey]}
            onEditDraft={(patch) => editDraft(f.id, patch)}
            onVerifyLive={() => verifyLive(f.id)}
            onRunRecommended={(moduleKey) => runRecommended(moduleKey, f.targetUrl)}
            onRunScan={runModuleScan}
            downloadHref={f.channel === 'B' ? `/api/brands/${brandId}/fixes/${f.id}/file` : undefined}
          />
        );
        return groupByPage ? (
          <div style={{ display: 'grid', gap: 26 }}>
            {groupedByPage.map(([url, list]) => (
              <div key={url}>
                <div className="xlbl" style={{ color: 'var(--primary)', marginBottom: 10, wordBreak: 'break-all' }}>▸ {url.replace(/^https?:\/\//, '')} · {list.length}</div>
                <div style={{ display: 'grid', gap: 18 }}>{list.map(renderCard)}</div>
              </div>
            ))}
          </div>
        ) : (
          // Group runs of ≥4 same-module fixes into one bulk card so large
          // sites (e.g. "meta missing on 47 pages") stay manageable.
          <div style={{ display: 'grid', gap: 18 }}>
            {(() => {
              const byModule = new Map<string, FixRow[]>();
              for (const f of shown) (byModule.get(f.moduleKey) || byModule.set(f.moduleKey, []).get(f.moduleKey))!.push(f);
              const out: React.ReactNode[] = [];
              const groupedKeys = new Set([...byModule.entries()].filter(([, l]) => l.length >= 4).map(([k]) => k));
              const rendered = new Set<string>();
              for (const f of shown) {
                if (!groupedKeys.has(f.moduleKey)) { out.push(renderCard(f)); continue; }
                if (rendered.has(f.moduleKey)) continue;
                rendered.add(f.moduleKey);
                const list = byModule.get(f.moduleKey)!;
                out.push(
                  <GroupCard
                    key={`grp-${f.moduleKey}`} moduleKey={f.moduleKey} title={moduleTitle(f.moduleKey)}
                    fixes={list} expanded={expandedGroups.has(f.moduleKey)} busy={bulkBusy} canShip={canShip}
                    onToggle={() => setExpandedGroups((s) => { const n = new Set(s); n.has(f.moduleKey) ? n.delete(f.moduleKey) : n.add(f.moduleKey); return n; })}
                    onBulk={(action) => runGroupBulk(list, action)}
                    renderCard={renderCard}
                  />,
                );
              }
              return out;
            })()}
          </div>
        );
      })()}
      {/* keep lint happy about unused maps */}
      <span style={{ display: 'none' }}>{sevCount.low}{statusCount.detected}</span>
      </>)}
    </section>

    {toast && (
      <div className="nb-sm disp" style={{ position: 'fixed', left: '50%', bottom: 30, transform: 'translateX(-50%) rotate(-1deg)', zIndex: 9000, padding: '13px 20px', background: 'var(--text)', color: 'var(--bg)', fontWeight: 700, fontSize: 13.5, boxShadow: '5px 5px 0 var(--primary)', animation: 'xtoast .2s ease' }}>{toast}</div>
    )}
  </>);
}

// ── Connections ──
function ConnectionsSection({ cms, cmsMeta, gsc, gscSite, connector, connectorLastSeen, connectorVersion, pairing, supportedCms, defaultSite, disabled, linear, jira, sheet, kwe, sheetUrl, onConnectTracker, onConnectKwe, onConnectCms, onConnectWp, onConnectCmsGeneric, onDetectCms, onDeployCloudflare, onConnectGsc, onCreateSheet, onPairConnector, onRevokeConnector, onCopy, openRequest }: {
  cms: boolean; cmsMeta: string; gsc: boolean; gscSite: string | null; connector: boolean; connectorLastSeen: string | null;
  connectorVersion: string | null;
  pairing: { token: string; hmacSecret: string; pullUrl: string } | null;
  supportedCms: string[]; defaultSite: string; disabled: boolean;
  linear: boolean; jira: boolean; sheet: boolean; kwe: boolean; sheetUrl: string | null;
  onConnectTracker: (provider: 'linear' | 'jira' | 'sheet', creds: Record<string, string>) => void;
  onConnectKwe: (apiKey: string) => void;
  onConnectCms: (f: { cmsType: string; siteUrl: string; username: string; appPassword: string }) => void;
  onConnectWp: (site: string) => void;
  onConnectCmsGeneric: (cmsType: string, siteUrl: string, creds: Record<string, string>) => void;
  onDetectCms: (site: string) => Promise<CmsDetected | null>;
  onDeployCloudflare: (apiToken: string) => Promise<void> | void;
  onConnectGsc: () => void; onCreateSheet: () => void; onPairConnector: () => void; onRevokeConnector: () => void; onCopy: (label: string) => void;
  openRequest?: { platform: string; nonce: number } | null;
}) {
  const [collapsed, setCollapsed] = React.useState(true);
  const [showForm, setShowForm] = React.useState(false);
  const [reveal, setReveal] = React.useState(false);
  // Reveal toggle for the custom-connect "Shared secret" field so it can be
  // read and copied into the developer's endpoint (it renders masked).
  const [secretShown, setSecretShown] = React.useState(false);
  const [cmsType, setCmsType] = React.useState('wordpress');
  const [siteUrl, setSiteUrl] = React.useState(defaultSite);
  const [username, setUsername] = React.useState('');
  const [appPassword, setAppPassword] = React.useState('');
  const [cc, setCc] = React.useState<Record<string, string>>({}); // generic CMS creds
  const ccSet = (k: string, v: string) => setCc((p) => ({ ...p, [k]: v }));
  const [detected, setDetected] = React.useState<CmsDetected | null>(null);
  const [detecting, setDetecting] = React.useState(false);
  const runDetect = async () => { if (!siteUrl) return; setDetecting(true); const d = await onDetectCms(siteUrl); setDetected(d); if (d?.hasAdapter && d.cms !== 'unknown') setCmsType(d.cms); else if (d && (d.cms === 'unknown' || !d.hasAdapter)) setCmsType('custom'); setDetecting(false); };
  const [tracker, setTracker] = React.useState<'' | 'linear' | 'jira' | 'sheet'>('');
  const [tk, setTk] = React.useState<Record<string, string>>({});
  const [kweOpen, setKweOpen] = React.useState(false);
  const [kweKey, setKweKey] = React.useState('');
  const tkSet = (k: string, v: string) => setTk((p) => ({ ...p, [k]: v }));
  React.useEffect(() => { if (defaultSite && !siteUrl) setSiteUrl(defaultSite); }, [defaultSite, siteUrl]);
  // A "connect this way" request from the wizard: expand the panel, open the
  // CMS form with the requested platform preselected, and scroll it into view.
  React.useEffect(() => {
    if (!openRequest) return;
    setCollapsed(false);
    setCmsType(openRequest.platform);
    setShowForm(true);
    const t = setTimeout(() => document.getElementById('fix-connections')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    return () => clearTimeout(t);
  }, [openRequest]);
  const connectedCount = (cms ? 1 : 0) + (gsc ? 1 : 0) + (connector ? 1 : 0);
  const copy = (text: string, label: string) => { try { navigator.clipboard?.writeText(text); } catch { /* ignore */ } onCopy(label); };

  const Row = ({ badge, title, meta, children }: { badge: React.ReactNode; title: string; meta: string; children: React.ReactNode }) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '16px 0', borderBottom: '2px dashed var(--line-2)' }}>
      <span className="disp nb-sm" style={{ width: 46, height: 46, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 12, background: 'var(--surface-2)', flexShrink: 0 }}>{badge}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="disp" style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{title}</div>
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2, fontWeight: 500 }}>{meta}</div>
      </div>
      {children}
    </div>
  );
  const okChip = (label: string) => <span className="chip" style={{ background: 'var(--success-50)', color: 'var(--success)', borderColor: 'var(--success)' }}>● {label}</span>;
  const offChip = <span className="chip" style={{ color: 'var(--text-3)' }}>○ Not connected</span>;

  return (
    <section id="fix-connections" className="nb" style={{ padding: 0, overflow: 'hidden' }}>
      <button
        onClick={() => setCollapsed((c) => !c)}
        aria-expanded={!collapsed}
        title={collapsed ? 'Show connections' : 'Hide connections'}
        className="mx-sec-h"
        style={{ width: '100%', border: 'none', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '16px 22px', background: 'var(--text)', color: 'var(--bg)', fontFamily: 'inherit' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span className="disp" aria-hidden style={{ fontSize: 15, fontWeight: 700, transition: 'transform .15s', transform: collapsed ? 'rotate(-90deg)' : 'none' }}>▾</span>
          <span className="disp" style={{ fontSize: 18, fontWeight: 700 }}>Connections</span>
        </div>
        <span className="chip" style={{ background: 'var(--bg)', color: 'var(--text)' }}>{connectedCount} OF 3{collapsed ? ' · SHOW' : ''}</span>
      </button>
      {!collapsed && (
      <div style={{ padding: '8px 22px 18px' }}>
        <Row badge="CMS" title="WordPress" meta={cmsMeta}>
          {cms ? okChip('CONNECTED') : offChip}
          <button className={cms ? 'tbtn' : 'xbtn'} onClick={() => setShowForm((s) => !s)} disabled={disabled}>{cms ? 'Reconnect' : 'CONNECT'}</button>
        </Row>
        {showForm && (
          <div className="nb-sm" style={{ padding: 18, margin: '6px 0 14px', background: 'var(--surface-2)', display: 'grid', gap: 16 }}>
            {/* Platform picker + auto-detect */}
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 180 }}><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Site URL</div><input className="xin" value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} placeholder="https://acme.com" /></div>
              <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Platform</div>
                <select className="xin" style={{ width: 'auto' }} value={cmsType} onChange={(e) => setCmsType(e.target.value)}>
                  {['wordpress', 'shopify', 'ghost', 'webflow', 'custom', 'edge'].filter((c) => supportedCms.includes(c) || c === 'wordpress').map((c) => <option key={c} value={c}>{c === 'wordpress' ? c : c === 'custom' ? 'custom-coded site (any stack)' : c === 'edge' ? 'edge — Cloudflare Worker (no plugin, any stack)' : `${c} (beta)`}</option>)}
                </select>
              </div>
              <button className="gbtn" onClick={runDetect} disabled={!siteUrl || detecting} style={{ padding: '9px 13px' }}>{detecting ? 'Detecting…' : 'Detect'}</button>
            </div>
            {detected && (
              <span style={{ fontSize: 12, fontWeight: 600, color: detected.hasAdapter && detected.cms !== 'unknown' ? 'var(--success)' : 'var(--warn)' }}>
                {detected.cms === 'unknown' || !detected.hasAdapter
                  ? '↓ Looks like a custom-coded site — we selected “custom-coded site (any stack)” for you below. Your developer adds one ~40-line endpoint (template provided) and every fix ships automatically.'
                  : `✓ Detected ${detected.cms} — selected below.`}
              </span>
            )}

            {/* WordPress: one-click (no plugin) + manual app password */}
            {cmsType === 'wordpress' && (<>
              <div style={{ display: 'grid', gap: 8 }}>
                <button className="xbtn" onClick={() => onConnectWp(siteUrl)} disabled={!siteUrl} style={{ background: 'var(--primary)', justifySelf: 'start' }}>Connect wordpress — one click →</button>
                <span style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>Approve once in your WP admin (Application Passwords — built into WP, no plugin). You&apos;ll come straight back, connected.</span>
              </div>
              <div style={{ borderTop: '2px dashed var(--line-2)', paddingTop: 14, display: 'grid', gap: 12 }}>
                <div className="disp" style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)' }}>Or enter an Application Password manually</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 14 }}>
                  <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>WP username</div><input className="xin" value={username} onChange={(e) => setUsername(e.target.value)} /></div>
                  <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Application password</div><input className="xin" type="password" value={appPassword} onChange={(e) => setAppPassword(e.target.value)} placeholder="xxxx xxxx xxxx" /></div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button className="gbtn" onClick={() => setShowForm(false)}>Cancel</button>
                  <button className="xbtn" onClick={() => onConnectCms({ cmsType, siteUrl, username, appPassword })} disabled={!siteUrl || !username || !appPassword}>Connect WP</button>
                </div>
              </div>
            </>)}

            {/* Shopify / Ghost / Webflow / custom: token creds */}
            {cmsType !== 'wordpress' && (() => {
              const fields: Record<string, Array<{ k: string; label: string; ph?: string; pw?: boolean }>> = {
                shopify: [{ k: 'shop', label: 'Store domain', ph: 'acme.myshopify.com' }, { k: 'accessToken', label: 'Admin API access token', ph: 'shpat_…', pw: true }],
                ghost: [{ k: 'adminApiUrl', label: 'Ghost URL', ph: 'https://blog.acme.com' }, { k: 'adminApiKey', label: 'Admin API key', ph: 'id:secret', pw: true }],
                webflow: [{ k: 'apiToken', label: 'API token', ph: '…', pw: true }, { k: 'siteId', label: 'Site ID', ph: '…' }],
                custom: [{ k: 'endpoint', label: 'Your fix endpoint URL', ph: 'https://yoursite.com/livesov-fix' }, { k: 'secret', label: 'Shared secret (16+ chars)', ph: 'paste, or click Generate →', pw: true }],
                edge: [], // no credentials — the Worker (paired token) is the integration
              };
              const fs = fields[cmsType] || [];
              const ready = fs.every((f) => (cc[f.k] || '').trim().length > 0) && (cmsType !== 'edge' || !!siteUrl.trim());
              const genSecret = () => { const b = new Uint8Array(24); crypto.getRandomValues(b); ccSet('secret', Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')); };
              return (
                <div style={{ display: 'grid', gap: 12 }}>
                  {cmsType === 'custom' && (<>
                    {/* Which path is fastest — two clear choices, ranked by effort. */}
                    <div className="nb-sm" style={{ padding: '12px 15px', boxShadow: 'none', background: 'var(--success-50)', borderColor: 'var(--success)', display: 'grid', gap: 5 }}>
                      <div className="disp" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--success)' }}>⚡ Fastest — no code, start now</div>
                      <span style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text)', fontWeight: 500 }}>
                        You can skip this form entirely. <b>Run a scan</b> to see every fix, then hand them to your team as a to-do list via <b>Spreadsheet</b>, <b>Linear</b> or <b>Jira</b> (rows below). Nothing to install.
                      </span>
                    </div>
                    <div className="nb-sm" style={{ padding: '12px 15px', boxShadow: 'none', background: 'var(--info-50)', borderColor: 'var(--info)', display: 'grid', gap: 9 }}>
                      <div className="disp" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--info)' }}>🔧 Full autopilot — one-time ~10-min dev setup</div>
                      <span style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text)', fontWeight: 500 }}>Want fixes applied to your live site automatically? Your developer adds one small endpoint, <b>once</b> — then every approved fix ships itself. Three steps:</span>
                      <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.75, color: 'var(--text)', fontWeight: 500, display: 'grid', gap: 2 }}>
                        <li><b>Copy</b> a template below → send it to your developer to add to the site.</li>
                        <li><b>Generate</b> a secret (button on the “Shared secret” field) → put the same one in the endpoint.</li>
                        <li><b>Paste</b> the endpoint URL + secret below → Connect. Done.</li>
                      </ol>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button className="gbtn" style={{ padding: '7px 12px', fontSize: 12 }} onClick={() => copy(CUSTOM_ENDPOINT_NODE, 'Node/Express template')}>⧉ Copy Node/Express template</button>
                        <button className="gbtn" style={{ padding: '7px 12px', fontSize: 12 }} onClick={() => copy(CUSTOM_ENDPOINT_PHP, 'PHP template')}>⧉ Copy PHP template</button>
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 500 }}>Tip: start with just <b>update_title</b> + <b>update_meta_description</b> — that alone unlocks the highest-impact fixes. Any fix your endpoint can’t handle yet is handed off to you, never failed.</span>
                    </div>
                  </>)}
                  {cmsType === 'edge' && (<>
                    <div className="nb-sm" style={{ padding: '12px 15px', boxShadow: 'none', background: 'var(--success-50)', borderColor: 'var(--success)', display: 'grid', gap: 9 }}>
                      <div className="disp" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--success)' }}>⚡ One-click deploy — nothing installed on your site, any stack</div>
                      <span style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text)', fontWeight: 500 }}>
                        Paste a Cloudflare API token <b>once</b> and Livesov does everything itself: uploads the Worker, routes it to this domain, verifies it&apos;s live, and activates the connection. Every website you add after this connects <b>automatically within minutes</b> — no clicks, no setup, nothing to visit; the saved token is reused behind the scenes.
                      </span>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <input className="xin" style={{ flex: 1, minWidth: 220 }} type="password" placeholder="Cloudflare API token (blank = reuse saved token)" value={cc.cfToken || ''} onChange={(e) => ccSet('cfToken', e.target.value)} />
                        <button className="xbtn" onClick={() => onDeployCloudflare(cc.cfToken || '')} disabled={disabled || !siteUrl.trim()} style={{ whiteSpace: 'nowrap' }}>Deploy automatically</button>
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 500 }}>Token scopes: Account → Workers Scripts: Edit · Zone → Workers Routes: Edit · Zone → Zone: Read. Stored encrypted; create it at Cloudflare → My Profile → API Tokens.</span>
                    </div>
                    <div className="nb-sm" style={{ padding: '12px 15px', boxShadow: 'none', background: 'var(--info-50)', borderColor: 'var(--info)', display: 'grid', gap: 9 }}>
                      <div className="disp" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--info)' }}>☁ OR SET IT UP MANUALLY (NO API TOKEN)</div>
                      <span style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text)', fontWeight: 500 }}>Your shipped head-level fixes — title, meta description, canonical, JSON-LD schema, OG/Twitter cards, noindex removal — are applied by a tiny Cloudflare Worker as pages are served — WordPress, custom-coded, anything. Three steps:</span>
                      <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.75, color: 'var(--text)', fontWeight: 500, display: 'grid', gap: 2 }}>
                        <li><b>Pair</b> the Connector below (just to mint the token — you won&apos;t install the plugin).</li>
                        <li><b>Copy the Worker</b> shown after pairing → paste it into a Cloudflare Worker and route it to your domain.</li>
                        <li>Come back and hit <b>Connect</b> — we verify the Worker is live on your site before saving.</li>
                      </ol>
                      <span style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 500 }}>Requires the domain to be on Cloudflare (free tier is fine). Body/content edits still need a CMS or endpoint — those fixes hand off to your team instead of failing.</span>
                    </div>
                  </>)}
                  {fs.map((f) => (
                    <div key={f.k}>
                      <div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>{f.label}</div>
                      {f.k === 'secret' ? (
                        <>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <input className="xin" style={{ flex: 1, minWidth: 0 }} type={f.pw && !secretShown ? 'password' : 'text'} value={cc[f.k] || ''} placeholder={f.ph} onChange={(e) => ccSet(f.k, e.target.value)} />
                            <button className="gbtn" type="button" onClick={() => setSecretShown((s) => !s)} title={secretShown ? 'Hide secret' : 'Reveal secret'} aria-label={secretShown ? 'Hide secret' : 'Reveal secret'} style={{ padding: '9px 13px', whiteSpace: 'nowrap', flexShrink: 0 }}>{secretShown ? '🙈 Hide' : '👁 Reveal'}</button>
                            <button className="gbtn" type="button" onClick={() => copy(cc[f.k] || '', 'Shared secret')} disabled={!(cc[f.k] || '').trim()} title="Copy secret to clipboard" aria-label="Copy secret to clipboard" style={{ padding: '9px 13px', whiteSpace: 'nowrap', flexShrink: 0 }}>⧉ Copy</button>
                            <button className="gbtn" type="button" onClick={genSecret} title="Generate a secure 48-character secret" style={{ padding: '9px 13px', whiteSpace: 'nowrap', flexShrink: 0 }}>⚄ Generate</button>
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--text-2)', marginTop: 5, fontWeight: 500 }}>Paste the <b>same</b> secret into your endpoint&rsquo;s <code>Livesov_secret</code>. Reveal or Copy to grab the exact value.</div>
                        </>
                      ) : (
                        <input className="xin" type={f.pw ? 'password' : 'text'} value={cc[f.k] || ''} placeholder={f.ph} onChange={(e) => ccSet(f.k, e.target.value)} />
                      )}
                    </div>
                  ))}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, color: 'var(--warning, #b45309)', fontWeight: 600 }}>
                      {cmsType === 'custom'
                        ? 'Connect verifies with a signed ping to your endpoint; the secret is encrypted at rest. Ship your first fix to a low-traffic page and re-check.'
                        : cmsType === 'edge'
                          ? 'Connect checks your site for the Worker’s x-livesov-edge header — route the Worker first, then connect. Every ship re-checks the live page.'
                          : 'BETA — verified against your store, then encrypted at rest. Ship your first fix to a low-traffic page and re-check before turning on autopilot.'}
                    </span>
                    <div style={{ display: 'flex', gap: 10 }}>
                      <button className="gbtn" onClick={() => setShowForm(false)}>Cancel</button>
                      <button className="xbtn" onClick={() => onConnectCmsGeneric(cmsType, siteUrl, cc)} disabled={!ready}>CONNECT {cmsType.toUpperCase()}</button>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        <Row badge="GSC" title="Google Search Console" meta={gsc ? `${gscSite} · powers crawl & query triggers` : 'Powers striking-distance, CTR & indexing fixes'}>
          {gsc ? okChip('CONNECTED') : offChip}
          <button className={gsc ? 'tbtn' : 'xbtn'} onClick={onConnectGsc} disabled={disabled}>{gsc ? 'Re-sync' : 'CONNECT'}</button>
        </Row>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '16px 0' }}>
          <span className="disp nb-sm" style={{ width: 46, height: 46, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 18, background: 'var(--primary)', color: '#fff', flexShrink: 0 }}>⤓</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="disp" style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Connector plugin</div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2, fontWeight: 500 }}>
            {(() => {
              if (!connector) return 'Easiest: install the plugin & click “Connect with Livesov” (one-click, no copy-paste). Or Pair here for manual setup.';
              if (!connectorLastSeen) return 'Paired · waiting for the plugin’s first poll (within 5 min)…';
              const online = Date.now() - Date.parse(connectorLastSeen) <= 12 * 60_000;
              const mins = Math.max(0, Math.round((Date.now() - Date.parse(connectorLastSeen)) / 60_000));
              const ver = connectorVersion ? ` · plugin v${connectorVersion}` : '';
              return online ? `● Online · last polled ${mins}m ago${ver}` : `○ Offline · last seen ${mins}m ago (check the plugin)${ver}`;
            })()}
          </div>
          {/* The plugin ships as a zip, so an old install never hears about a
              new version on its own — this row is where the user finds out.
              Only warn on a version the plugin actually reported; null just
              means no poll has landed since version recording shipped. */}
          {connector && connectorVersion && isConnectorOutdated(connectorVersion) && (
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warn)', marginTop: 4 }}>
              ⚠ Plugin v{connectorVersion} is outdated — current is v{CONNECTOR_PLUGIN_VERSION}. Update it from
              wp-admin (Plugins → Update) or re-upload the{' '}
              <a href="/integrations/wordpress" target="_blank" rel="noopener" style={{ color: 'var(--warn)' }}>latest zip</a>.
            </div>
          )}
          </div>
          {connector
            ? (connectorLastSeen && Date.now() - Date.parse(connectorLastSeen) <= 12 * 60_000
                ? okChip('ONLINE')
                : <span className="chip" style={{ background: 'var(--warn-50)', color: 'var(--warn)', borderColor: 'var(--warn)' }}>{connectorLastSeen ? '○ OFFLINE' : '● PAIRED'}</span>)
            : <span className="chip" style={{ color: 'var(--text-3)' }}>○ Not paired</span>}
          <button className="gbtn" onClick={() => { onPairConnector(); setReveal(true); }} disabled={disabled} style={{ padding: '7px 13px', fontSize: 12 }}>{connector ? 'Re-pair' : 'Pair'}</button>
          {connector && <button className="tbtn" onClick={onRevokeConnector} disabled={disabled} style={{ color: 'var(--danger)', textDecorationColor: 'var(--danger)' }}>Revoke</button>}
        </div>

        {pairing && reveal && (
          <div className="nb-sm" style={{ padding: 18, background: 'var(--warn-50)', borderColor: 'var(--warn)', boxShadow: '4px 4px 0 var(--warn)', display: 'grid', gap: 12 }}>
            <div className="disp" style={{ fontSize: 13, fontWeight: 700, color: 'var(--warn)', display: 'flex', gap: 8, alignItems: 'center' }}>⚠ SHOWN ONCE — COPY &amp; STORE THE SECRET NOW</div>
            {[{ k: 'Pull URL', v: pairing.pullUrl }, { k: 'Token', v: pairing.token }, { k: 'Secret', v: pairing.hmacSecret }].map((r) => (
              <div key={r.k} style={{ display: 'grid', gridTemplateColumns: '80px 1fr auto', gap: 12, alignItems: 'center' }}>
                <span className="xlbl" style={{ color: 'var(--text-2)' }}>{r.k}</span>
                <code className="xin" style={{ boxShadow: 'none', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.v}</code>
                <button className="gbtn" onClick={() => copy(r.v, r.k)} style={{ padding: '7px 12px' }} aria-label={`Copy ${r.k}`}>⧉</button>
              </div>
            ))}
            {(() => {
              const edgeBase = pairing.pullUrl.replace(/\/api\/connector\/instructions\/?$/, '/api/edge/serve');
              const worker = buildEdgeWorkerScript(pairing.token, edgeBase);
              return (
                <details style={{ borderTop: '2px dashed var(--warn)', paddingTop: 10 }}>
                  <summary className="disp" style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', cursor: 'pointer' }}>No plugin, any stack? Publish at the edge (Cloudflare) →</summary>
                  <p style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500, margin: '8px 0' }}>Paste this into a Cloudflare Worker and route it to your domain — nothing is installed on the website itself, so it works for WordPress <em>and</em> custom-coded sites alike. It serves your latest <code>/llms.txt</code>, appends AI-crawler rules to <code>/robots.txt</code>, and applies your shipped fixes to every page: title, meta description, canonical, JSON-LD schema, OG/Twitter cards, and noindex removal. Then connect the CMS as platform <code>edge</code> (Connections) so Ship uses this path.</p>
                  <pre className="mono nb-sm" style={{ margin: 0, fontSize: 10.5, lineHeight: 1.5, padding: 12, background: 'var(--surface-3)', boxShadow: 'none', overflow: 'auto', maxHeight: 200, color: 'var(--text)', whiteSpace: 'pre' }}>{worker}</pre>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
                    <button className="gbtn" onClick={() => copy(worker, 'Cloudflare Worker')} style={{ padding: '7px 12px' }}>Copy Worker</button>
                  </div>
                </details>
              );
            })()}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="gbtn" onClick={() => setReveal(false)} style={{ padding: '7px 13px' }}>I&apos;ve stored these — hide</button>
            </div>
          </div>
        )}

        {/* Issue trackers — turn fixes into native Linear/Jira tickets */}
        <Row badge="↗" title="Linear" meta={linear ? 'Connected · hand fixes off as Linear issues' : 'Turn a fix into a Linear issue (API key)'}>
          {linear ? okChip('CONNECTED') : offChip}
          <button className={linear ? 'tbtn' : 'xbtn'} onClick={() => setTracker((t) => (t === 'linear' ? '' : 'linear'))} disabled={disabled}>{linear ? 'Reconnect' : 'CONNECT'}</button>
        </Row>
        {tracker === 'linear' && (
          <div className="nb-sm" style={{ padding: 18, margin: '6px 0 14px', background: 'var(--surface-2)', display: 'grid', gap: 14 }}>
            <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>API key</div><input className="xin" type="password" placeholder="lin_api_…" onChange={(e) => tkSet('apiKey', e.target.value)} /></div>
            <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Team ID</div><input className="xin" placeholder="Linear team UUID" onChange={(e) => tkSet('teamId', e.target.value)} /></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>Personal API key from Linear → Settings → API. Verified, then encrypted.</span>
              <div style={{ display: 'flex', gap: 10 }}>
                <button className="gbtn" onClick={() => setTracker('')}>Cancel</button>
                <button className="xbtn" onClick={() => onConnectTracker('linear', tk)} disabled={!tk.apiKey || !tk.teamId}>Connect linear</button>
              </div>
            </div>
          </div>
        )}
        <Row badge="↗" title="Jira" meta={jira ? 'Connected · hand fixes off as Jira issues' : 'Turn a fix into a Jira issue (API token)'}>
          {jira ? okChip('CONNECTED') : offChip}
          <button className={jira ? 'tbtn' : 'xbtn'} onClick={() => setTracker((t) => (t === 'jira' ? '' : 'jira'))} disabled={disabled}>{jira ? 'Reconnect' : 'CONNECT'}</button>
        </Row>
        {tracker === 'jira' && (
          <div className="nb-sm" style={{ padding: 18, margin: '6px 0 14px', background: 'var(--surface-2)', display: 'grid', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 14 }}>
              <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Account email</div><input className="xin" placeholder="you@acme.com" onChange={(e) => tkSet('email', e.target.value)} /></div>
              <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Site domain</div><input className="xin" placeholder="acme (→ acme.atlassian.net)" onChange={(e) => tkSet('domain', e.target.value)} /></div>
            </div>
            <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>API token</div><input className="xin" type="password" placeholder="Atlassian API token" onChange={(e) => tkSet('apiToken', e.target.value)} /></div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 14 }}>
              <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Project key</div><input className="xin" placeholder="SEO" onChange={(e) => tkSet('projectKey', e.target.value)} /></div>
              <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Issue type</div><input className="xin" placeholder="Task" onChange={(e) => tkSet('issueType', e.target.value)} /></div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>API token from id.atlassian.com → Security. Verified, then encrypted.</span>
              <div style={{ display: 'flex', gap: 10 }}>
                <button className="gbtn" onClick={() => setTracker('')}>Cancel</button>
                <button className="xbtn" onClick={() => onConnectTracker('jira', tk)} disabled={!tk.email || !tk.apiToken || !tk.domain || !tk.projectKey}>Connect jira</button>
              </div>
            </div>
          </div>
        )}

        <Row badge="▤" title="Spreadsheet" meta={sheet ? 'Connected · handed-off fixes append rows to your sheet' : 'No Jira/Linear? Hand fixes off as rows in a Google Sheet'}>
          {sheet ? okChip('CONNECTED') : offChip}
          {sheet && sheetUrl && <a className="tbtn" href={sheetUrl} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'none' }}>Open sheet ↗</a>}
          <button className={sheet ? 'tbtn' : 'xbtn'} onClick={() => setTracker((t) => (t === 'sheet' ? '' : 'sheet'))} disabled={disabled}>{sheet ? 'Reconnect' : 'CONNECT'}</button>
        </Row>
        {tracker === 'sheet' && (
          <div className="nb-sm" style={{ padding: 18, margin: '6px 0 14px', background: 'var(--surface-2)', display: 'grid', gap: 14 }}>
            {/* Fastest path: one click — we create the sheet on the user's Drive. */}
            <div className="nb-sm" style={{ padding: '12px 15px', boxShadow: 'none', background: 'var(--success-50)', borderColor: 'var(--success)', display: 'grid', gap: 8 }}>
              <div className="disp" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--success)' }}>⚡ Fastest — one click, we create the sheet</div>
              <span style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text)', fontWeight: 500 }}>Connect your Google account and Livesov creates a new spreadsheet for you automatically — handed-off fixes append as rows, no script to paste. We only get access to the one sheet we create.</span>
              <div>
                <button className="xbtn" onClick={onCreateSheet} disabled={disabled} style={{ background: 'var(--success)' }}>⚡ Create &amp; connect Google Sheet →</button>
              </div>
              <span style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 500 }}>If Google isn&rsquo;t linked yet, you&rsquo;ll be asked to sign in and approve first.</span>
            </div>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-2)', letterSpacing: '0.04em', textAlign: 'center' }}>— OR SET UP MANUALLY (NO GOOGLE LOGIN) —</div>
            <div className="nb-sm" style={{ padding: '11px 14px', boxShadow: 'none', background: 'var(--info-50)', borderColor: 'var(--info)', display: 'grid', gap: 7 }}>
              <div className="disp" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--info)' }}>2-minute setup, no API key needed</div>
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.6, color: 'var(--text)', fontWeight: 500, display: 'grid', gap: 3 }}>
                <li>Open (or create) your Google Sheet → Extensions → <b>Apps Script</b>.</li>
                <li>Paste the script (copy below), set the secret inside it, then <b>Deploy → New deployment → Web app</b> — Execute as <b>Me</b>, access <b>Anyone</b>.</li>
                <li>Paste the deployment&apos;s <code>/exec</code> URL and the same secret here.</li>
              </ol>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="gbtn" style={{ padding: '7px 12px', fontSize: 12 }} onClick={() => copy(SHEET_APPS_SCRIPT, 'Apps Script template')}>⧉ Copy Apps Script</button>
                <button className="gbtn" style={{ padding: '7px 12px', fontSize: 12 }} onClick={() => { const b = new Uint8Array(16); crypto.getRandomValues(b); tkSet('secret', Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')); }}>⚄ Generate secret</button>
              </div>
            </div>
            <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Web app URL</div><input className="xin" placeholder="https://script.google.com/macros/s/…/exec" value={tk.url || ''} onChange={(e) => tkSet('url', e.target.value)} /></div>
            <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Secret (same as in the script)</div><input className="xin" type="password" value={tk.secret || ''} placeholder="8+ characters" onChange={(e) => tkSet('secret', e.target.value)} /></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>Verified with a test ping, then encrypted. Each handed-off fix appends one row: date · fix · details · link. Zapier/Make webhooks work too.</span>
              <div style={{ display: 'flex', gap: 10 }}>
                <button className="gbtn" onClick={() => setTracker('')}>Cancel</button>
                <button className="xbtn" onClick={() => onConnectTracker('sheet', tk)} disabled={!(tk.url || '').startsWith('https://') || (tk.secret || '').length < 8}>Connect sheet</button>
              </div>
            </div>
          </div>
        )}

        {/* Keyword data — powers the keyword-opportunities module */}
        <Row badge="KW" title="Keywords Everywhere" meta={kwe ? 'Connected · powers low-competition keyword targeting' : 'Search volume + competition for keyword targeting (API key)'}>
          {kwe ? okChip('CONNECTED') : offChip}
          <button className={kwe ? 'tbtn' : 'xbtn'} onClick={() => setKweOpen((o) => !o)} disabled={disabled}>{kwe ? 'Reconnect' : 'CONNECT'}</button>
        </Row>
        {kweOpen && (
          <div className="nb-sm" style={{ padding: 18, margin: '6px 0 14px', background: 'var(--surface-2)', display: 'grid', gap: 14 }}>
            <div><div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>API key</div><input className="xin" type="password" value={kweKey} placeholder="Keywords Everywhere API key" onChange={(e) => setKweKey(e.target.value)} /></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>From keywordseverywhere.com → API. Verified (uses 1 credit), then encrypted. Volume lookups are cached 7 days to save credits.</span>
              <div style={{ display: 'flex', gap: 10 }}>
                <button className="gbtn" onClick={() => setKweOpen(false)}>Cancel</button>
                <button className="xbtn" onClick={() => { onConnectKwe(kweKey.trim()); setKweOpen(false); }} disabled={!kweKey.trim()}>Connect</button>
              </div>
            </div>
          </div>
        )}
      </div>
      )}
    </section>
  );
}

// ── SEO brain ──
function SeoBrainSection({ brain, disabled, onSave, onReset }: {
  brain: { content: string; isCustom: boolean; base: string; presets: { key: string; title: string; description: string; content: string }[]; maxChars?: number } | null;
  disabled: boolean; onSave: (content: string) => void; onReset: () => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState('');
  const [preset, setPreset] = React.useState('');
  React.useEffect(() => { if (brain && !text) setText(brain.content); }, [brain, text]);
  const presets = brain?.presets ?? [];
  return (
    <section className="nb" style={{ padding: 0, overflow: 'hidden' }}>
      <SectionHeader
        title="SEO brain" dark open={expanded} onToggle={() => setExpanded((e) => !e)}
        right={<>
          <span className="chip" style={{ background: brain?.isCustom ? 'var(--success-50)' : 'var(--bg)', color: brain?.isCustom ? 'var(--success)' : 'var(--text)', borderColor: brain?.isCustom ? 'var(--success)' : 'var(--bg)' }}>{brain?.isCustom ? 'CUSTOM' : 'DEFAULT'}</span>
          {expanded && <button className="tbtn" onClick={() => setOpen((o) => !o)} disabled={disabled} style={{ color: 'var(--bg)', textDecorationColor: 'var(--bg)' }}>{open ? 'Close' : 'Edit'}</button>}
        </>}
      />
      {expanded && (
      <div style={{ padding: '14px 20px 18px' }}>
        {!open ? (
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: 'var(--text-2)', fontWeight: 500 }}>
            The playbook every fix is generated to. {brain?.isCustom ? 'Using your custom brain.' : 'Using the default — Edit to paste your own (e.g. Growth Atlas) or load the Matt Diggity preset.'}
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="xlbl" style={{ color: 'var(--text-2)' }}>Load preset</span>
              <select className="xin" style={{ width: 'auto', boxShadow: 'none' }} value={preset} onChange={(e) => { const p = presets.find((x) => x.key === e.target.value); setPreset(e.target.value); if (p) setText(p.content); }}>
                <option value="">— choose —</option>
                {presets.map((p) => <option key={p.key} value={p.key}>{p.title}</option>)}
              </select>
              {preset && <span style={{ fontSize: 11, color: 'var(--text-2)' }}>{presets.find((p) => p.key === preset)?.description}</span>}
            </div>
            <textarea className="xin" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste your SEO/GEO playbook (Growth Atlas brain, agency methodology, brand voice, linking & citation rules…)" />
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <button className="xbtn" onClick={() => onSave(text)} disabled={!text.trim()}>✓ Save brain</button>
              {brain?.isCustom && <button className="gbtn" onClick={onReset}>Reset to default</button>}
              <span className="xlbl" style={{ color: 'var(--text-2)', marginLeft: 'auto' }}>{text.length}{brain?.maxChars ? ` / ${brain.maxChars}` : ''}</span>
            </div>
          </div>
        )}
      </div>
      )}
    </section>
  );
}

// ── Automation (scheduled scans + auto-pilot) ──
function AutomationSection({ automation, activity, canShip, disabled, onSave }: {
  automation: any; activity: { id: string; event: string; detail: any; createdAt: string }[];
  canShip: boolean; disabled: boolean; onSave: (patch: any) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const [showRules, setShowRules] = React.useState(false);
  const [rules, setRules] = React.useState<{ titleSuffix: string; titleMaxLen: string; metaMaxLen: string; bannedPhrases: string }>({ titleSuffix: '', titleMaxLen: '', metaMaxLen: '', bannedPhrases: '' });
  React.useEffect(() => {
    const r = automation?.rules || {};
    setRules({
      titleSuffix: r.titleSuffix || '', titleMaxLen: r.titleMaxLen ? String(r.titleMaxLen) : '',
      metaMaxLen: r.metaMaxLen ? String(r.metaMaxLen) : '', bannedPhrases: (r.bannedPhrases || []).join(', '),
    });
  }, [automation?.rules]);
  const saveRules = () => onSave({
    rules: {
      titleSuffix: rules.titleSuffix || undefined,
      titleMaxLen: rules.titleMaxLen ? Number(rules.titleMaxLen) : undefined,
      metaMaxLen: rules.metaMaxLen ? Number(rules.metaMaxLen) : undefined,
      bannedPhrases: rules.bannedPhrases.split(',').map((p) => p.trim()).filter(Boolean),
    },
  });
  const EVENT_LABEL: Record<string, string> = {
    'scan.done': 'Scan finished', generated: 'Draft generated', approved: 'Approved', shipped: 'Shipped',
    rechecked: 'Re-checked', 'rules.applied': 'Guardrails applied', 'regression.detected': 'Regression detected',
    'outcome.measured': 'Outcome measured', 'trigger.new_pages': 'New pages detected', 'approval.requested': 'Review requested',
    'connector.applied': 'Applied by your site', 'connector.stuck': 'Delivery stuck', 'ticket.created': 'Ticket created',
    live_checked: 'Checked on your live page',
  };
  const a = automation || {};
  const Toggle = ({ on, onClick, children, dim }: { on: boolean; onClick: () => void; children: React.ReactNode; dim?: boolean }) => (
    <button className="chip" onClick={onClick} disabled={disabled || dim} style={{ cursor: disabled || dim ? 'not-allowed' : 'pointer', fontSize: 11, padding: '6px 12px', opacity: dim ? 0.5 : 1, background: on ? 'var(--success-50)' : 'var(--surface)', color: on ? 'var(--success)' : 'var(--text-2)', borderColor: on ? 'var(--success)' : 'var(--ink)' }}>{on ? '● ' : '○ '}{children}</button>
  );
  const nextRun = a.scanEnabled && a.nextScanAt ? new Date(a.nextScanAt).toLocaleString() : null;
  return (
    <section className="nb" style={{ padding: 0, overflow: 'hidden' }}>
      <SectionHeader
        title="Automation" dark open={expanded} onToggle={() => setExpanded((e) => !e)}
        right={a.scanEnabled ? <span className="chip" style={{ background: 'var(--success-50)', color: 'var(--success)', borderColor: 'var(--success)' }}>Scheduled</span> : undefined}
      />
      {expanded && (
      <div style={{ padding: '16px 20px', display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong className="disp" style={{ fontSize: 14, minWidth: 150 }}>Scheduled scans</strong>
          <Toggle on={!!a.scanEnabled} onClick={() => onSave({ scanEnabled: !a.scanEnabled })}>{a.scanEnabled ? 'ON' : 'OFF'}</Toggle>
          {a.scanEnabled && (
            <select className="xin" style={{ width: 'auto', boxShadow: 'none', padding: '6px 10px' }} value={a.scanFrequency || 'weekly'} onChange={(e) => onSave({ scanFrequency: e.target.value })} disabled={disabled}>
              <option value="weekly">Weekly</option><option value="daily">Daily</option>
            </select>
          )}
          {nextRun && <span className="quiet mono" style={{ fontSize: 11, color: 'var(--text-2)' }}>next: {nextRun}</span>}
          <span className="quiet" style={{ fontSize: 12, color: 'var(--text-2)', marginLeft: 'auto' }}>Re-scan this brand automatically.</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 12, borderTop: '2px dashed var(--line)' }}>
          <strong className="disp" style={{ fontSize: 14, minWidth: 150 }}>Auto-pilot</strong>
          <Toggle on={!!a.autopilotGenerate} onClick={() => onSave({ autopilotGenerate: !a.autopilotGenerate })} dim={!a.scanEnabled}>Auto-generate</Toggle>
          <Toggle on={!!a.autopilotStage} onClick={() => onSave({ autopilotStage: !a.autopilotStage })} dim={!a.scanEnabled || !canShip}>Auto-prepare previews</Toggle>
          <Toggle on={!!a.measuredRevert} onClick={() => onSave({ measuredRevert: !a.measuredRevert })}>Measured mode</Toggle>
          <span className="quiet" style={{ fontSize: 12, color: 'var(--text-2)', marginLeft: 'auto' }}>
            After each scheduled scan, draft fixes{a.autopilotStage ? ' and stage them as previews you can open' : ''}. Nothing is ever published automatically — every live change needs your approval.
            {a.measuredRevert ? ' Measured mode is the one exception, and it only ever restores: a title/meta fix whose CTR drops ≥20% over 28 days (300+ impressions both windows, adjusted for the site-wide trend) is put back to the previous version.' : ''}
          </span>
        </div>
        {!canShip && a.autopilotStage && <p className="quiet" style={{ margin: 0, fontSize: 11, color: 'var(--warn)' }}>Connect the Connector plugin to enable previews.</p>}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 12, borderTop: '2px dashed var(--line)' }}>
          <strong className="disp" style={{ fontSize: 14, minWidth: 150 }}>Digest</strong>
          <Toggle on={!!a.notifyOnScan} onClick={() => onSave({ notifyOnScan: !a.notifyOnScan })} dim={!a.scanEnabled}>Notify me after each scan</Toggle>
          <span className="quiet" style={{ fontSize: 12, color: 'var(--text-2)', marginLeft: 'auto' }}>
            Sends a summary to your connected Linear/Jira or webhook (Slack) — no need to log in to see progress.
          </span>
        </div>

        {/* Brand rules — deterministic guardrails on every AI draft */}
        <div style={{ display: 'grid', gap: 10, paddingTop: 12, borderTop: '2px dashed var(--line)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <strong className="disp" style={{ fontSize: 14, minWidth: 150 }}>Brand rules</strong>
            <Toggle on={showRules} onClick={() => setShowRules((s) => !s)}>{showRules ? 'Editing' : 'Edit rules'}</Toggle>
            <span className="quiet" style={{ fontSize: 12, color: 'var(--text-2)', marginLeft: 'auto' }}>
              Hard guardrails enforced on every AI draft: title suffix, length caps, banned phrases.
            </span>
          </div>
          {showRules && (
            <div className="nb-sm" style={{ padding: 14, background: 'var(--surface-2)', display: 'grid', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 12 }}>
                <div><div className="xlbl" style={{ marginBottom: 6, color: 'var(--text-2)' }}>Title suffix</div><input className="xin" value={rules.titleSuffix} placeholder="| Acme" onChange={(e) => setRules((r) => ({ ...r, titleSuffix: e.target.value }))} /></div>
                <div><div className="xlbl" style={{ marginBottom: 6, color: 'var(--text-2)' }}>Title max</div><input className="xin" value={rules.titleMaxLen} placeholder="60" onChange={(e) => setRules((r) => ({ ...r, titleMaxLen: e.target.value.replace(/\D/g, '') }))} /></div>
                <div><div className="xlbl" style={{ marginBottom: 6, color: 'var(--text-2)' }}>Meta max</div><input className="xin" value={rules.metaMaxLen} placeholder="155" onChange={(e) => setRules((r) => ({ ...r, metaMaxLen: e.target.value.replace(/\D/g, '') }))} /></div>
              </div>
              <div><div className="xlbl" style={{ marginBottom: 6, color: 'var(--text-2)' }}>Banned phrases (comma-separated)</div><input className="xin" value={rules.bannedPhrases} placeholder="world-class, game-changing, revolutionary" onChange={(e) => setRules((r) => ({ ...r, bannedPhrases: e.target.value }))} /></div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button className="xbtn" onClick={saveRules} disabled={disabled} style={{ padding: '8px 14px' }}>Save rules</button></div>
            </div>
          )}
        </div>

        {/* Automation activity — what the engine did on its own */}
        {activity.length > 0 && (
          <div style={{ display: 'grid', gap: 8, paddingTop: 12, borderTop: '2px dashed var(--line)' }}>
            <strong className="disp" style={{ fontSize: 14 }}>Recent activity</strong>
            <div style={{ display: 'grid', gap: 5, maxHeight: 180, overflow: 'auto' }}>
              {activity.slice(0, 12).map((ev) => (
                <div key={ev.id} style={{ display: 'flex', gap: 10, alignItems: 'baseline', fontSize: 12 }}>
                  <span className="mono quiet" style={{ color: 'var(--text-3)', flexShrink: 0, fontSize: 10.5 }}>{new Date(ev.createdAt).toLocaleString()}</span>
                  <span style={{ fontWeight: 600, color: 'var(--text)' }}>{EVENT_LABEL[ev.event] || ev.event}</span>
                  {ev.event === 'trigger.new_pages' && ev.detail?.count && <span className="quiet" style={{ color: 'var(--text-2)' }}>{ev.detail.count} new page{ev.detail.count === 1 ? '' : 's'}</span>}
                  {ev.event === 'outcome.measured' && typeof ev.detail?.ctrDelta === 'number' && <span style={{ color: ev.detail.ctrDelta >= 0 ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}>CTR {ev.detail.ctrDelta >= 0 ? '+' : ''}{Math.round(ev.detail.ctrDelta * 100)}%</span>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      )}
    </section>
  );
}

// ── Ask for a fix (free-text agent) ──
// One box: the user describes anything they want to improve — on one page or
// the whole site — in plain language; the server classifies it into one of the
// fix capabilities (every module that can run on demand), extracts the inputs,
// and creates + drafts the task — or asks one clarifying question.
// Modules that also run in a scan can then be swept across the whole site.
// Examples are seeds for the user's own words, so they must stay generic:
// a product-specific keyword here reads as the app recommending it, and one
// click + submit would create that exact (irrelevant) fix on their brand.
// The two open-ended ones deliberately name no keyword/anchor - the
// assistant asks for it, which is the right outcome for an unedited click.
const ASSISTANT_EXAMPLES = [
  'Rewrite the title on /pricing to be punchier',
  'Add internal links from my blog posts to my most important page',
  'Help one of my pages rank higher for a keyword I care about',
  'Write a meta description for my homepage',
  'Add an FAQ section to /pricing',
  'Optimise /product for AI answers',
  'Add alt text to the images on my homepage',
  'Add Product schema to /product',
  'Create a comparison page against my top competitor',
  'Let AI crawlers like GPTBot access my site',
  'Create an llms.txt for my site',
  'ChatGPT says we have no free plan — we do. Fix that.',
];

function AssistantSection({ disabled, onAsk, onWholeSite, scanning }: {
  disabled: boolean;
  onAsk: (request: string, url: string) => Promise<AssistantResult>;
  onWholeSite: (moduleKey: string) => void;
  scanning: boolean;
}) {
  // Open by default — this is the page's front door, not a settings drawer.
  const [open, setOpen] = React.useState(true);
  const [request, setRequest] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [phase, setPhase] = React.useState<'idle' | 'working' | 'done' | 'clarify' | 'error'>('idle');
  const [result, setResult] = React.useState<{ taskSummary?: string; moduleKey?: string; before?: string; after: string; rationale?: string } | null>(null);
  const [clarify, setClarify] = React.useState<string | null>(null);
  const [errMsg, setErrMsg] = React.useState<string | null>(null);

  const missing = disabled ? 'Fix Engine is not enabled on your plan'
    : request.trim().length < 3 ? 'Describe what you’d like to fix or improve'
    : null;
  const working = phase === 'working';

  const run = async () => {
    if (missing) return;
    setPhase('working'); setErrMsg(null); setResult(null); setClarify(null);
    const r = await onAsk(request, url);
    if (!r.ok) { setPhase('error'); setErrMsg(r.error); return; }
    if ('clarify' in r) { setPhase('clarify'); setClarify(r.clarify); return; }
    const gen = (r.fix?.generated || {}) as { rationale?: string };
    const after = r.preview?.after ?? '';
    if (!after.trim()) { setPhase('error'); setErrMsg('It came back empty — try rephrasing, or add the page URL and a bit more detail.'); return; }
    setResult({ taskSummary: r.taskSummary, moduleKey: r.moduleKey, before: r.preview?.before, after, rationale: gen.rationale });
    setPhase('done');
  };

  const startAnother = () => { setPhase('idle'); setResult(null); setClarify(null); setErrMsg(null); setRequest(''); };

  const spinner = <span aria-hidden style={{ display: 'inline-block', width: 14, height: 14, border: '2.5px solid rgba(255,255,255,.5)', borderTopColor: '#fff', borderRadius: '50%', animation: 'xspin .7s linear infinite' }} />;
  // Most modules also run in a scan → can go site-wide. Not the ones that are
  // inherently one-off (a pasted passage) or site-level already (llms.txt,
  // robots.txt, the site-wide OG head block).
  const NO_SWEEP = ['passage-rewrite', 'llms-txt', 'robots-ai-access', 'og-cards'];
  const canSweep = !!result?.moduleKey && !NO_SWEEP.includes(result.moduleKey);

  return (
    <section className="nb" style={{ padding: 0, overflow: 'hidden', background: 'var(--info-50)' }}>
      <SectionHeader title="Ask for a fix — describe it, we build it" open={open} onToggle={() => setOpen((o) => !o)} bg="var(--info)" />
      {open && (
      <div style={{ padding: '18px 20px', display: 'grid', gap: 14 }}>
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-2)', fontWeight: 500, lineHeight: 1.55 }}>
          Tell us what you want to fix or improve — in your own words, on one page or across the whole site. We figure out what needs to change, create the task, draft it, and add it to <strong>The Fixes</strong>{' '}ready to ship to your site. Titles, meta descriptions, page content &amp; passages, internal links &amp; anchors, keyword targeting, FAQ &amp; structured-data schema, image alt text, citations, content refreshes, social share cards, comparison pages, llms.txt, robots.txt AI access, noindex removal, or correcting false AI claims about you.
        </p>

        <div>
          <div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>What do you want to do?</div>
          <textarea className="xin" rows={3} value={request} onChange={(e) => setRequest(e.target.value)}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') run(); }}
            style={{ width: '100%', boxSizing: 'border-box' }}
            placeholder="e.g. My pricing page title is too long and boring — make it punchy and mention AI visibility." disabled={working} />
        </div>

        {/* Example chips to seed the box */}
        {phase === 'idle' && !request && (
          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
            {ASSISTANT_EXAMPLES.map((ex) => (
              <button key={ex} className="chip" onClick={() => setRequest(ex)} disabled={working}
                style={{ cursor: 'pointer', fontSize: 11, padding: '5px 10px', color: 'var(--text-2)', maxWidth: '100%', whiteSpace: 'normal', textAlign: 'left' }}>{ex}</button>
            ))}
          </div>
        )}

        {/* Page URL + go button share a row on wide screens, wrap on narrow. */}
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 280px', minWidth: 0 }}>
            <div className="xlbl" style={{ marginBottom: 7, color: 'var(--text-2)' }}>Which page? <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 600, color: 'var(--text-3)' }}>(optional — or just include it above)</span></div>
            <input className="xin" value={url} onChange={(e) => setUrl(e.target.value)} style={{ width: '100%', boxSizing: 'border-box' }} placeholder="https://yoursite.com/pricing" disabled={working} />
          </div>
          <button className="xbtn" onClick={run} disabled={!!missing || working} style={{ background: 'var(--info)', justifyContent: 'center', flex: '1 1 220px' }}>
            {working ? <>{spinner} Understanding your request…</> : phase === 'done' ? '✦ Ask for another' : '✦ Do it'}
          </button>
        </div>
        {!working && missing && <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-2)', textAlign: 'center' }}>{missing}</span>}
        {!working && !missing && phase === 'idle' && <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-3)', textAlign: 'center' }}>You’ll see the result here before anything ships — ask for as many as you like.</span>}

        {/* Clarifying question — the agent needs a bit more to proceed. */}
        {phase === 'clarify' && clarify && (
          <div className="nb-sm" style={{ padding: '12px 14px', background: 'var(--warn-50)', borderColor: 'var(--warn)', boxShadow: '3px 3px 0 var(--warn)', display: 'flex', gap: 10, alignItems: 'flex-start' }}>
            <span style={{ fontSize: 15, flexShrink: 0 }}>💬</span>
            <div>
              <div className="disp" style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 3 }}>Quick question</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-2)', fontWeight: 500, lineHeight: 1.5 }}>{clarify}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 500, marginTop: 6 }}>Add the detail above and hit <strong>Do it</strong> again.</div>
            </div>
          </div>
        )}

        {/* Error — shown right in the card so the click never looks dead. */}
        {phase === 'error' && errMsg && (
          <div className="nb-sm" style={{ padding: '12px 14px', background: 'var(--danger-50)', borderColor: 'var(--danger)', boxShadow: '3px 3px 0 var(--danger)' }}>
            <div className="disp" style={{ fontSize: 13, fontWeight: 700, color: 'var(--danger)', marginBottom: 3 }}>✕ Couldn’t do that</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-2)', fontWeight: 500, lineHeight: 1.5 }}>{errMsg}</div>
          </div>
        )}

        {/* Inline result — SEE what the agent produced. */}
        {phase === 'done' && result && (
          <div className="nb-sm" style={{ padding: 0, overflow: 'hidden', boxShadow: '4px 4px 0 var(--success)', borderColor: 'var(--success)' }}>
            <div className="disp" style={{ padding: '10px 14px', background: 'var(--success)', color: '#fff', fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
              ✓ {result.taskSummary || 'Done — here’s the draft'}
            </div>
            {result.before ? (<>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '11px 14px', background: 'var(--danger-50)', borderBottom: '2px solid var(--ink)' }}>
                <span className="disp" style={{ color: 'var(--danger)', fontWeight: 700, fontSize: 11, flexShrink: 0 }}>− Now</span>
                <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, color: 'var(--text-2)', textDecoration: 'line-through', textDecorationColor: 'var(--danger-200)', lineHeight: 1.5, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{result.before}</span>
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '11px 14px', background: 'var(--success-50)' }}>
                <span className="disp" style={{ color: 'var(--success)', fontWeight: 700, fontSize: 11, flexShrink: 0 }}>+ New</span>
                <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, color: 'var(--text)', lineHeight: 1.5, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{result.after}</span>
              </div>
            </>) : (
              <div style={{ padding: '12px 14px', background: 'var(--success-50)' }}>
                <pre style={{ margin: 0, fontFamily: "'JetBrains Mono',monospace", fontSize: 12, color: 'var(--text)', lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{result.after}</pre>
              </div>
            )}
            {result.rationale && (
              <div style={{ padding: '10px 14px', borderTop: '2px dashed var(--line)', background: 'var(--surface)' }}>
                <div className="xlbl" style={{ color: 'var(--text-3)', marginBottom: 4 }}>Why this helps</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-2)', fontWeight: 500, lineHeight: 1.5 }}>{result.rationale}</div>
              </div>
            )}
            <div style={{ padding: '11px 14px', borderTop: '2px solid var(--ink)', background: 'var(--surface)', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', flex: 1, minWidth: 150 }}>Saved to <strong>The Fixes</strong>{' '}below — review, then approve &amp; ship.</span>
              {canSweep && (
                <button className="gbtn" onClick={() => onWholeSite(result.moduleKey!)} disabled={scanning} style={{ padding: '7px 12px', fontSize: 12 }}>
                  {scanning ? 'Scanning…' : '↻ Do this on every page'}
                </button>
              )}
              <button className="gbtn" onClick={startAnother} style={{ padding: '7px 13px', fontSize: 12 }}>Ask for another</button>
            </div>
          </div>
        )}
      </div>
      )}
    </section>
  );
}

// ── Grouped module card (bulk over N same-module fixes) ──
function GroupCard({ moduleKey, title, fixes, expanded, busy, canShip, onToggle, onBulk, renderCard }: {
  moduleKey: string; title: string; fixes: FixRow[]; expanded: boolean; busy: boolean; canShip: boolean;
  onToggle: () => void; onBulk: (action: 'generate' | 'approve' | 'ship' | 'dismiss') => void;
  renderCard: (f: FixRow) => React.ReactNode;
}) {
  const count = (s: (f: FixRow) => boolean) => fixes.filter(s).length;
  const detected = count((f) => f.status === 'detected' || f.status === 'failed');
  const review = count((f) => f.status === 'generated' || f.status === 'preview_ready');
  const approved = count((f) => f.status === 'approved');
  const live = count((f) => f.status === 'shipped' || f.status === 'verified');
  const ignorable = count((f) => !['shipped', 'verified', 'staged', 'shipping', 'dismissed'].includes(f.status));
  const hosts = [...new Set(fixes.map((f) => (f.targetUrl || '').replace(/^https?:\/\/[^/]+/, '') || '/'))].slice(0, 3);
  return (
    <article className="nb" style={{ padding: 0, overflow: 'hidden', boxShadow: '5px 5px 0 var(--primary)' }} data-group={moduleKey}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 18px', background: 'var(--primary-50)', borderBottom: '2.5px solid var(--ink)', flexWrap: 'wrap' }}>
        <span className="disp nb-sm" style={{ padding: '4px 10px', fontWeight: 700, fontSize: 13, background: 'var(--primary)', color: '#fff' }}>{fixes.length}×</span>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div className="disp" style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>{title} — {fixes.length} pages</div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>{hosts.join(' · ')}{fixes.length > hosts.length ? ' · …' : ''}</div>
        </div>
        <span className="chip" style={{ fontSize: 10.5, whiteSpace: 'normal' }}>{detected} to draft · {review} in review · {approved} ready · {live} live</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px', flexWrap: 'wrap' }}>
        {detected > 0 && <button className="gbtn" disabled={busy} onClick={() => onBulk('generate')} style={{ padding: '7px 13px', fontSize: 12 }}>✦ Generate all ({detected})</button>}
        {review > 0 && <button className="xbtn" disabled={busy} onClick={() => onBulk('approve')} style={{ padding: '7px 13px', fontSize: 12, background: 'var(--success)' }}>✓ Approve all ({review})</button>}
        {approved > 0 && <button className="xbtn" disabled={busy || !canShip} onClick={() => onBulk('ship')} style={{ padding: '7px 13px', fontSize: 12, background: 'var(--success)' }}>⬢ Ship all ({approved})</button>}
        {ignorable > 0 && <button className="tbtn" disabled={busy} onClick={() => onBulk('dismiss')} title="Ignore every not-yet-applied fix in this module (the AI may be wrong). Restore from the Ignored tab." style={{ fontSize: 12, color: 'var(--text-3)' }}>✕ Ignore all ({ignorable})</button>}
        <span style={{ flex: 1 }} />
        <button className="tbtn" onClick={onToggle}>{expanded ? 'Collapse' : `Review individually (${fixes.length})`}</button>
      </div>
      {expanded && <div style={{ display: 'grid', gap: 18, padding: '0 18px 18px' }}>{fixes.map((f) => renderCard(f))}</div>}
    </article>
  );
}

// A Google-result-style snippet, used to preview how a title/meta change
// will actually look in search results and AI answers.
function SerpCard({ label, host, title, desc, color }: { label: string; host: string; title: string; desc: string; color: string }) {
  return (
    <div className="nb-sm" style={{ padding: '10px 12px', boxShadow: 'none', background: 'var(--surface)', borderColor: color }}>
      <div className="disp" style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '0.06em', color, marginBottom: 5 }}>{label}</div>
      <div style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{host}</div>
      <div style={{ fontSize: 14, color: '#1a0dab', fontWeight: 600, lineHeight: 1.25, margin: '1px 0 3px', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' as any }}>{title}</div>
      <div style={{ fontSize: 11.5, color: 'var(--text-2)', lineHeight: 1.4, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' as any }}>{desc}</div>
    </div>
  );
}

// A universal NOW → FIX block so every generated fix — not just title/meta —
// shows a before and an after. `before` is the current on-page state; when a
// fix adds brand-new content (schema, FAQ, citations…) there's nothing there
// today, so we show an explicit "adds it" note instead of a blank.
function BeforeAfter({ before, after, label, addNote }: { before?: string; after?: string; label?: string; addNote?: string }) {
  const now = (before ?? '').trim();
  const cell = (bg: string) => ({ display: 'flex' as const, gap: 10, alignItems: 'flex-start' as const, padding: '11px 14px', background: bg });
  const tag = (color: string) => ({ fontWeight: 700, fontSize: 11, flexShrink: 0, color });
  const pre = { margin: 0, fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap' as const, flex: 1, minWidth: 0, overflowWrap: 'anywhere' as const, wordBreak: 'break-word' as const };
  return (
    <div className="nb-sm" style={{ overflow: 'hidden', boxShadow: 'none' }}>
      {label && <div className="xlbl" style={{ color: 'var(--primary)', padding: '10px 14px 4px' }}>{label}</div>}
      <div style={{ ...cell('var(--danger-50)'), borderBottom: '2px solid var(--ink)' }}>
        <span className="disp" style={tag('var(--danger)')}>− Now</span>
        {now
          ? <pre className="mono" style={{ ...pre, color: 'var(--text-2)' }}>{now}</pre>
          : <span style={{ ...pre, fontSize: 12, color: 'var(--text-3)', fontStyle: 'italic', fontFamily: "'Space Grotesk'" }}>{addNote || 'Nothing on the page today — this fix adds it.'}</span>}
      </div>
      <div style={cell('var(--success-50)')}>
        <span className="disp" style={tag('var(--success)')}>+ Fix</span>
        <pre className="mono" style={{ ...pre, color: 'var(--text)' }}>{after}</pre>
      </div>
    </div>
  );
}

// ── Fix card ──
/**
 * Option picker for the CTR rescue module.
 *
 * Renders nothing for every other module, and nothing for an older draft
 * generated before options existed — a fix already in review must keep
 * working rather than break on a missing field.
 */
/**
 * The next step after a diagnosis, as a button.
 *
 * A diagnostic module ends by naming what should happen next - "this page
 * decayed because of cannibalisation, run Cannibalisation" - and until now
 * that was where the product stopped. The recommendation was stored, shown
 * in the preview note, and the user was left to find the module themselves.
 * Accepting a finding therefore looked like shipping a fix while changing
 * nothing, which reads as the tool being broken.
 *
 * The wording follows `kind`, and it matters that it is honest:
 *   fix      - one click and the page changes.
 *   analysis - the next pass is another diagnostic. It narrows the problem
 *              down and still publishes nothing, so promising a fix here
 *              would just move the same disappointment one step along.
 *   manual   - no module ships it; say so and stop.
 */
function NextStepPanel({ fix, diagnostic, busy, onRunTargeted, onRunScan }: {
  fix: FixRow;
  diagnostic: boolean;
  busy: boolean;
  onRunTargeted: (moduleKey: string) => void;
  onRunScan: (moduleKey: string) => void;
}) {
  const g = (fix.generated ?? null) as {
    routeTo?: { module?: string | null; label?: string; kind?: string; outcome?: string };
  } | null;
  const route = g?.routeTo;
  if (!diagnostic || !route?.label) return null;

  const kind = route.kind ?? (route.module ? 'fix' : 'manual');
  const moduleKey = route.module ?? null;
  // Modules that can be pointed at a single page vs ones that only run as a
  // site-wide pass. Cannibalisation and Content gap are the latter: deciding
  // which URL should own a query needs every URL, not just this one.
  const PAGE_LEVEL = new Set([
    'content-freshness', 'geo-page-rewrite', 'citable-passages', 'title-rewrite',
    'meta-rewrite', 'faq-schema', 'schema-markup', 'internal-linking',
    'external-citations', 'image-alt', 'keyword-opportunities',
  ]);
  const canTarget = !!moduleKey && PAGE_LEVEL.has(moduleKey);

  return (
    <div className="nb-sm" style={{ padding: '12px 14px', boxShadow: 'none', background: 'var(--info-50)', borderColor: 'var(--info)', display: 'grid', gap: 9 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="xlbl" style={{ color: 'var(--info)' }}>Next step</span>
        <span className="disp" style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>{route.label}</span>
        {kind === 'analysis' && (
          <span className="chip" style={{ fontSize: 10.5, padding: '3px 8px', color: 'var(--text-2)' }}>another analysis</span>
        )}
      </div>

      {route.outcome && (
        <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-2)', fontWeight: 500 }}>{route.outcome}</div>
      )}

      {kind === 'manual' ? (
        <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--text-2)', fontWeight: 500 }}>
          Nothing to run — this one needs a change to your site’s templates or hosting, which no fix module can make for you.
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', alignItems: 'center' }}>
          {canTarget ? (
            <button className="xbtn" disabled={busy || !fix.targetUrl} onClick={() => onRunTargeted(moduleKey!)}
              style={{ background: 'var(--info)', padding: '8px 14px' }}
              title={fix.targetUrl ? `Create the ${route.label} fix for this page` : 'This finding has no page URL to act on'}>
              → RUN {route.label.toUpperCase()} ON THIS PAGE
            </button>
          ) : (
            <button className="xbtn" disabled={busy} onClick={() => onRunScan(moduleKey!)}
              style={{ background: 'var(--info)', padding: '8px 14px' }}
              title={`${route.label} compares pages across your whole site, so it runs as a scan`}>
              → RUN {route.label.toUpperCase()}
            </button>
          )}
          <span className="xlbl" style={{ color: 'var(--text-2)' }}>
            {canTarget ? 'creates a draft you review before it ships'
              : 'runs across your site — it needs every URL to compare'}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * "Is it actually on my page?" panel for a shipped fix.
 *
 * The card's SHIPPED chip only means the write was attempted and the CMS
 * did not report an error - it is not evidence the value reached the live
 * page. This panel is that evidence, and it is deliberately reproducible:
 * it names the URL fetched, the exact strings looked for, and what is on
 * the page instead, so the user can confirm the same thing by hand in
 * view-source rather than taking the app's word for it.
 */
function LiveCheckPanel({ fix, busy, onVerify }: {
  fix: FixRow;
  busy: boolean;
  onVerify: () => void;
}) {
  const lc = fix.liveCheck ?? null;
  const [showHow, setShowHow] = React.useState(false);

  const TONE: Record<string, { color: string; bg: string; icon: string; title: string }> = {
    confirmed: { color: 'var(--success)', bg: 'var(--success-50)', icon: '✓', title: 'On your live page' },
    partial: { color: 'var(--warn)', bg: 'var(--warn-50)', icon: '◐', title: 'Partly live' },
    missing: { color: 'var(--danger)', bg: 'var(--danger-50)', icon: '✕', title: 'Not found on the page' },
    unreachable: { color: 'var(--warn)', bg: 'var(--warn-50)', icon: '?', title: 'Could not check' },
    not_applicable: { color: 'var(--text-2)', bg: 'var(--surface-2)', icon: 'ⓘ', title: 'Nothing was written' },
    unsupported: { color: 'var(--text-2)', bg: 'var(--surface-2)', icon: 'ⓘ', title: 'Check by hand' },
  };
  const tone = lc ? (TONE[lc.state] ?? TONE.unsupported) : null;
  // A diagnosis has nothing on the page to look for, so offering a re-check
  // would only invite the user to keep pressing a button that can't change.
  const canRecheckLive = !lc || (lc.state !== 'not_applicable' && lc.state !== 'unsupported');

  return (
    <div className="nb-sm" style={{ padding: 0, overflow: 'hidden', boxShadow: 'none', background: tone?.bg ?? 'var(--surface-2)', borderColor: tone?.color ?? 'var(--ink)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap', padding: '10px 13px', borderBottom: `2px solid ${tone?.color ?? 'var(--ink)'}` }}>
        <span className="disp" style={{ fontSize: 14, fontWeight: 700, color: tone?.color ?? 'var(--text-2)' }}>{tone?.icon ?? '⌕'}</span>
        <span className="xlbl" style={{ color: tone?.color ?? 'var(--text-2)' }}>
          {tone?.title ?? 'VERIFY ON YOUR PAGE'}
        </span>
        {lc && <span style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 500 }}>checked {new Date(lc.checkedAt).toLocaleString()}</span>}
        <span style={{ flex: 1 }} />
        {canRecheckLive && (
          <button className="gbtn" onClick={onVerify} disabled={busy} style={{ padding: '5px 11px', fontSize: 11 }}
            title="Fetch your live page right now and look for the exact text we shipped">
            {busy ? 'Checking…' : lc ? '↻ Check again' : '⌕ Check my page'}
          </button>
        )}
      </div>

      <div style={{ padding: '11px 13px', display: 'grid', gap: 10 }}>
        <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text)', fontWeight: 500 }}>
          {lc ? lc.note : 'We haven’t checked your live page for this change yet. Check my page fetches it now and looks for the exact text that was shipped.'}
        </div>

        {/* Found only after JS ran: real, but not the same as being in the
            HTML, and the difference decides which crawlers ever see it. */}
        {lc?.source === 'rendered' && (
          <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-2)', fontWeight: 500 }}>
            ⚠ Found only in the rendered page, not the HTML your server sends. Crawlers that don’t run JavaScript (most AI crawlers) will not see it.
          </div>
        )}

        {/* The evidence: exactly what we looked for, and what's there now. */}
        {!!lc?.checks?.length && (
          <div style={{ display: 'grid', gap: 7 }}>
            {lc.checks.map((c, i) => (
              <div key={`${c.label}-${i}`} className="nb-sm" style={{ padding: '8px 10px', boxShadow: 'none', background: 'var(--surface)', display: 'grid', gap: 3 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <span style={{ color: c.found ? 'var(--success)' : 'var(--danger)', fontWeight: 700, fontSize: 12 }}>{c.found ? '✓' : '✕'}</span>
                  <span className="xlbl" style={{ color: 'var(--text-2)' }}>{c.label}</span>
                </div>
                <div className="mono" style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--text)', wordBreak: 'break-word' }}>
                  {c.expected}
                </div>
                {!c.found && c.actual && (
                  <div className="mono" style={{ fontSize: 11, lineHeight: 1.45, color: 'var(--text-3)', wordBreak: 'break-word' }}>
                    on the page now: {c.actual}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Cache evidence only earns space when it might be the explanation. */}
        {lc && lc.state === 'missing' && lc.cache && (lc.cache.cacheStatus || lc.cache.age) && (
          <div style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 500 }}>
            Response came from a cache — {lc.cache.cacheStatus ? `x-cache: ${lc.cache.cacheStatus}` : `age: ${lc.cache.age}s`}. Purge your CDN and check again before assuming the write failed.
          </div>
        )}

        {/* Manual verification: the whole point is that they don't have to
            trust us. Only offered when there is something to go look for. */}
        {!!lc?.checks?.length && lc.url && (
          <div>
            <button className="tbtn" onClick={() => setShowHow((v) => !v)} style={{ fontSize: 11.5, color: 'var(--primary)' }}>
              {showHow ? 'Hide' : 'How do I check this myself?'}
            </button>
            {showHow && (
              <ol style={{ margin: '8px 0 0', paddingLeft: 20, fontSize: 11.5, lineHeight: 1.7, color: 'var(--text-2)', fontWeight: 500 }}>
                <li>Open <a href={`view-source:${lc.url}`} onClick={(e) => { e.preventDefault(); navigator.clipboard?.writeText(`view-source:${lc.url}`); }} style={{ color: 'var(--primary)' }}>view-source:{lc.url}</a> in your browser (click to copy — browsers block opening it from a link).</li>
                <li>Press <strong>Ctrl+F</strong> (⌘F on Mac) and paste the text shown above.</li>
                <li>Found it? The change is live for every crawler. Not there? It’s in your CMS but not on the served page — check your cache/CDN, or whether the page builder overrides that field.</li>
                <li>For the title and meta description specifically, Google’s <a href="https://search.google.com/test/rich-results" target="_blank" rel="noreferrer" style={{ color: 'var(--primary)' }}>Rich Results Test</a> shows you the same HTML Google fetches.</li>
              </ol>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Does the shipping text still correspond to this option?
 *
 * Mirrors isSameOption() in the ctr-rescue module, reimplemented here
 * rather than imported: that module pulls in the crawler, GSC client and
 * generator, none of which belong in a client bundle. Brand rules rewrite
 * the shipped title after generation (a suffix, a length cap), so exact
 * equality would show the picked option as unpicked on any brand that
 * configures one.
 */
function isSameOption(current: string | null | undefined, optionText: string): boolean {
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const a = norm(current ?? '');
  const b = norm(optionText);
  if (!a || !b) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

function CtrOptionPicker({ fix, busy, onEditDraft }: {
  fix: FixRow;
  busy: boolean;
  onEditDraft: (patch: Record<string, string>) => void;
}) {
  const g = (fix.generated ?? null) as {
    title?: string; description?: string;
    titleOptions?: { text: string; lever: string; strategy: string }[];
    descriptionOptions?: { text: string; lever: string; strategy: string }[];
  } | null;
  if (fix.moduleKey !== 'ctr-rescue' || !g) return null;
  const titles = g.titleOptions ?? [];
  const descriptions = g.descriptionOptions ?? [];
  if (titles.length < 2 && descriptions.length < 2) return null;

  const row = (
    label: string,
    field: 'title' | 'description',
    options: { text: string; lever: string; strategy: string }[],
    current?: string,
  ) => {
    if (options.length < 2) return null;
    return (
      <div style={{ display: 'grid', gap: 7 }}>
        <div className="xlbl" style={{ color: 'var(--text-2)' }}>{label}</div>
        {options.map((o) => {
          const selected = isSameOption(current, o.text);
          return (
            <button
              key={o.text}
              className="nb-sm"
              disabled={busy || selected}
              onClick={() => onEditDraft({ [field]: o.text })}
              title={selected ? 'This is the version that ships' : `Use this ${field}`}
              style={{
                textAlign: 'left', padding: '10px 12px', boxShadow: 'none', cursor: selected ? 'default' : 'pointer',
                background: selected ? 'var(--success-50)' : 'var(--surface)',
                borderColor: selected ? 'var(--success)' : 'var(--ink)',
                display: 'grid', gap: 4,
              }}
            >
              <span style={{ fontSize: 13, lineHeight: 1.45, fontWeight: 600, color: 'var(--text)' }}>
                {selected ? '✓ ' : ''}{o.text}
              </span>
              <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--text-2)', fontWeight: 500 }}>
                <b>{o.lever}</b>{o.strategy ? ` — ${o.strategy}` : ''}
                {' · '}{o.text.length} chars
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="nb-sm" style={{ padding: 14, background: 'var(--surface-2)', display: 'grid', gap: 13 }}>
      <div className="xlbl" style={{ color: 'var(--primary)' }}>
        Pick the angle — each option pulls a different lever. Switching is free.
      </div>
      {row('TITLE OPTIONS', 'title', titles, g.title)}
      {row('META DESCRIPTION OPTIONS', 'description', descriptions, g.description)}
    </div>
  );
}

function FixCard({ fix, title, preview, cost, revertable, impact, diagnostic, events, busy, armed, canShip, picked, onTogglePick, onGenerate, onApprove, onArm, onCancelArm, onShipConfirm, onRecheck, onRetry, onRegenerate, onRevert, onLoadHistory, onSaveMeta, hasConnector, hasTracker, onStage, onPublish, onTicket, onRequestReview, onDismiss, onRestore, onArchive, editableField, onEditDraft, onVerifyLive, onRunRecommended, onRunScan, downloadHref, open, onToggleOpen }: {
  fix: FixRow; title: string; preview: PreviewBlock | null | undefined; cost: number; revertable: boolean; impact?: 1 | 2 | 3;
  /** Module reports findings instead of editing the site — relabels the ship step. */
  diagnostic?: boolean;
  events: FixEvent[] | undefined; busy: boolean; armed: boolean; canShip: boolean; picked: boolean;
  onTogglePick: () => void; onGenerate: () => void; onApprove: () => void; onArm: () => void; onCancelArm: () => void;
  onShipConfirm: () => void; onRecheck: () => void; onRetry: () => void; onRegenerate: (instruction?: string) => void; onRevert: () => void; onLoadHistory: () => void;
  onSaveMeta: (patch: { note?: string; assignee?: string }) => void;
  hasConnector: boolean; hasTracker: boolean; onStage: () => void; onPublish: () => void; onTicket: () => void;
  onRequestReview: () => void; onDismiss: () => void; onRestore: () => void;
  onArchive: (archived: boolean) => void;
  editableField?: string;
  onEditDraft: (patch: Record<string, string>) => void;
  onVerifyLive: () => void;
  onRunRecommended: (moduleKey: string) => void;
  onRunScan: (moduleKey: string) => void;
  downloadHref?: string;
  open: boolean;
  onToggleOpen: () => void;
}) {
  const [editing, setEditing] = React.useState(false);
  const [editText, setEditText] = React.useState('');
  const [regenning, setRegenning] = React.useState(false);
  const [regenText, setRegenText] = React.useState('');
  const [showHistory, setShowHistory] = React.useState(false);
  const [note, setNote] = React.useState(fix.note || '');
  const [assignee, setAssignee] = React.useState(fix.assignee || '');
  React.useEffect(() => { setNote(fix.note || ''); setAssignee(fix.assignee || ''); }, [fix.note, fix.assignee]);
  const s = fix.status;
  // Channel B is applied by the Connector plugin on YOUR site, not by us.
  // Until it acks (connectorDeliveredAt), the change is queued - saying
  // SHIPPED there tells the user their site changed when it has not.
  const queuedOnConnector = fix.channel === 'B' && !fix.connectorDeliveredAt
    && (s === 'shipped' || s === 'verified');
  const sm = statusMeta(s, diagnostic, queuedOnConnector); const sev = sevMeta(fix.severity); const cf = chanFill(fix.channel);
  const isDetected = s === 'detected';
  const isReview = s === 'generated' || s === 'preview_ready';
  const isApproved = s === 'approved';
  const isStaged = s === 'staged';
  const isLive = s === 'shipped' || s === 'verified';
  const isAttention = s === 'failed' || s === 'reverted';
  const isDismissed = s === 'dismissed';
  // A shipped fix can still be revised when the module overwrites on ship
  // (title/meta — `revertable`): editing/regenerating re-opens it for review,
  // and the live page keeps its shipped copy until the new draft is re-shipped.
  const canRevise = isReview || (isLive && revertable);
  // Ignore is offered while a fix hasn't been applied to the site yet.
  const canIgnore = !isDismissed && !isLive && !isStaged && s !== 'shipping';
  // Staging is offered only for fixes whose module can express a draft patch
  // (page-content edits) and only once the Connector is paired.
  const stageable = STAGEABLE_MODULES.has(fix.moduleKey);
  const url = fix.targetUrl || '';
  const host = url.replace(/^https?:\/\//, '');
  // Link the target only when it's an absolute URL. A relative path (stored
  // by an older targeted fix before paths were resolved server-side) would
  // resolve against THIS dashboard's origin - sending the user to our
  // domain's /whatever instead of their own site.
  const absoluteUrl = /^https?:\/\//i.test(url) ? url : null;

  // Collapsed: one scannable line — severity, what & where, status — that
  // opens the full card on click. Keeps a 50-fix queue navigable.
  if (!open) {
    return (
      <article
        className="nb-sm"
        onClick={onToggleOpen}
        role="button"
        aria-expanded={false}
        title="Open this fix"
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 16px', cursor: 'pointer', boxShadow: `3px 3px 0 ${sev.color}`, background: 'var(--surface)', flexWrap: 'wrap' }}
      >
        <input type="checkbox" checked={picked} onClick={(e) => e.stopPropagation()} onChange={onTogglePick} aria-label="Select fix for bulk action" style={{ accentColor: 'var(--primary)', width: 15, height: 15, flexShrink: 0 }} />
        <span title={`${sev.label} severity`} style={{ width: 10, height: 10, borderRadius: '50%', background: sev.color, flexShrink: 0 }} />
        <span className="disp" style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
        <span style={{ flex: '1 1 160px', fontSize: 12.5, color: 'var(--text-2)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
          {fix.summary}{host ? ` · ${host}` : ''}
        </span>
        {busy && <span style={{ width: 13, height: 13, border: '2.5px solid var(--primary)', borderTopColor: 'transparent', borderRadius: '50%', flexShrink: 0, animation: 'xspin .7s linear infinite' }} />}
        <span className="chip" style={{ background: sm.bg, color: sm.color, borderColor: sm.color, flexShrink: 0 }}><span style={{ width: 6, height: 6, borderRadius: '50%', background: sm.color }} />{sm.label}</span>
        {canIgnore && (
          <button className="tbtn" title="Ignore — hide this suggestion (the AI may be wrong). Restore it later from the Ignored tab."
            onClick={(e) => { e.stopPropagation(); onDismiss(); }} disabled={busy}
            style={{ flexShrink: 0, fontSize: 11, color: 'var(--text-3)' }}>✕ Ignore</button>
        )}
        {isLive && !fix.archivedAt && (
          <button className="tbtn" title="Done with this one? Move it to the Archive tab. The shipped change stays live on your site."
            onClick={(e) => { e.stopPropagation(); onArchive(true); }} disabled={busy}
            style={{ flexShrink: 0, fontSize: 11, color: 'var(--text-3)' }}>⇣ Archive</button>
        )}
        {isLive && fix.archivedAt && (
          <button className="tbtn" title="Bring this fix back into the main list"
            onClick={(e) => { e.stopPropagation(); onArchive(false); }} disabled={busy}
            style={{ flexShrink: 0, fontSize: 11 }}>↩ Unarchive</button>
        )}
        {isDismissed && (
          <button className="tbtn" title="Restore this fix" onClick={(e) => { e.stopPropagation(); onRestore(); }} disabled={busy}
            style={{ flexShrink: 0, fontSize: 11 }}>↩ Restore</button>
        )}
        <span className="disp" aria-hidden style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-3)', flexShrink: 0 }}>▾</span>
      </article>
    );
  }

  return (
    <article className="nb" style={{ padding: 0, overflow: 'hidden', boxShadow: `5px 5px 0 ${sev.color}` }}>
      <div onClick={onToggleOpen} role="button" aria-expanded title="Collapse this fix" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 18px', background: sev.bg, borderBottom: '2.5px solid var(--ink)', cursor: 'pointer', flexWrap: 'wrap' }}>
        <input type="checkbox" checked={picked} onClick={(e) => e.stopPropagation()} onChange={onTogglePick} aria-label="Select fix for bulk action" style={{ accentColor: 'var(--primary)', width: 15, height: 15, flexShrink: 0 }} />
        <span className="disp" style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.04em', color: sev.color, textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{sev.glyph} {sev.label} SEVERITY</span>
        <span style={{ flex: 1 }} />
        {impact && (() => {
          const m = impact === 3 ? { l: 'HIGH IMPACT', c: 'var(--success)' } : impact === 1 ? { l: 'LOW IMPACT', c: 'var(--text-3)' } : { l: 'MED IMPACT', c: 'var(--info)' };
          return <span className="chip" title="Estimated SEO/GEO impact" style={{ color: m.c, borderColor: m.c }}>{'▲'.repeat(impact)} {m.l}</span>;
        })()}
        <span className="chip" style={{ background: sm.bg, color: sm.color, borderColor: sm.color }}><span style={{ width: 6, height: 6, borderRadius: '50%', background: sm.color }} />{sm.label}</span>
        <span className="disp" aria-hidden style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-2)' }}>▴</span>
      </div>

      <div style={{ padding: 18, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 160 }}>
            <h3 className="disp" style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: '-0.015em', color: 'var(--text)' }}>{title}</h3>
            <p style={{ margin: '5px 0 0', fontSize: 13, lineHeight: 1.5, color: 'var(--text-2)', fontWeight: 500 }}>{fix.summary}</p>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
            <span className="chip" style={{ background: cf.chBg, color: cf.chFg, borderColor: cf.chFg }}>{fix.channel === 'A' ? 'CH A · ON-SITE' : 'CH B · OFF-SITE'}</span>
            {fix.assignee && <span className="chip" title="assignee">👤 {fix.assignee}</span>}
          </div>
        </div>

        {typeof (fix.generated as { rationale?: unknown } | null)?.rationale === 'string' && (fix.generated as { rationale: string }).rationale.trim() && (
          <div className="nb-sm" style={{ padding: '10px 13px', boxShadow: 'none', background: 'var(--info-50)', borderColor: 'var(--info)', display: 'flex', gap: 9, alignItems: 'flex-start' }}>
            <span style={{ fontSize: 13, flexShrink: 0 }}>💡</span>
            <span style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text)', fontWeight: 500 }}><b className="disp" style={{ color: 'var(--info)' }}>Why this matters:</b> {(fix.generated as { rationale: string }).rationale}</span>
          </div>
        )}

        {(url || fix.aiBefore) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {absoluteUrl && <a href={absoluteUrl} target="_blank" rel="noreferrer" className="chip" style={{ cursor: 'pointer', fontSize: 11 }}>🌐 {host} ↗</a>}
            {url && !absoluteUrl && <span className="chip" title="Stored as a path, not a full URL - regenerate this fix to re-target it" style={{ fontSize: 11 }}>🌐 {host}</span>}
            {(() => {
              const g = fix.generated as { serpQuery?: unknown; serpCompared?: unknown } | null;
              if (!g || typeof g.serpQuery !== 'string' || !g.serpQuery || !Number(g.serpCompared)) return null;
              return (
                <span className="chip" title={`Draft was written against the ${Number(g.serpCompared)} pages currently ranking for "${g.serpQuery}" — to win the click on the live SERP`} style={{ color: 'var(--warning, #b45309)', borderColor: 'var(--warning, #b45309)' }}>
                  ⚔ VS {Number(g.serpCompared)} RANKING RESULTS · “{g.serpQuery.length > 32 ? `${g.serpQuery.slice(0, 32)}…` : g.serpQuery}”
                </span>
              );
            })()}
            {/* Why this fix is ranked where it is. Silent reordering is
                indistinguishable from a bug, so if measured history moved a
                fix up or down the list, say so and show the sample size. */}
            {!!fix.learnedWeight && fix.learnedWeight !== 1 && (fix.learnedSamples ?? 0) > 0 && (() => {
              const up = fix.learnedWeight! > 1;
              const pct = Math.round(Math.abs(fix.learnedWeight! - 1) * 100);
              const basis = fix.learnedBasis === 'brand' ? 'on this site'
                : fix.learnedBasis === 'industry' ? 'in this industry'
                : 'across Livesov';
              return (
                <span
                  className="chip"
                  title={`Ranked ${up ? 'higher' : 'lower'} because ${fix.learnedSamples} measured outcome(s) ${basis} show this fix type ${up ? 'tends to help' : 'has underperformed'} 28 days after publishing, adjusted for the site-wide trend. Ranking only — the fix is still available.`}
                  style={{ color: up ? 'var(--success, #15803d)' : 'var(--text-2)', borderColor: up ? 'var(--success, #15803d)' : undefined }}
                >
                  {up ? '📈' : '📉'} {up ? '+' : '−'}{pct}% RANK · {fix.learnedSamples} MEASURED {basis.toUpperCase()}
                </span>
              );
            })()}
            {(fix.pageImpressions ?? 0) > 0 && (
              <span className="chip" title="This page's Google impressions, last 28 days (GSC)" style={{ color: 'var(--info)', borderColor: 'var(--info)' }}>
                👁 {fix.pageImpressions! >= 1000 ? `${(fix.pageImpressions! / 1000).toFixed(1)}k` : fix.pageImpressions} impressions/28d
              </span>
            )}
            {fix.gscCheck14 && !fix.gscCheck14.unavailable && !fix.gscAfter && (() => {
              const c = fix.gscCheck14!;
              const v = c.verdict || 'thin';
              const tone = v === 'up' ? 'var(--success)' : v === 'down' ? 'var(--danger)' : 'var(--text-2)';
              const parts: string[] = [];
              if (c.clicksPerDayDelta != null) parts.push(`clicks ${c.clicksPerDayDelta > 0 ? '+' : ''}${Math.round(c.clicksPerDayDelta * 100)}%`);
              if (c.positionDelta != null && c.positionDelta !== 0) parts.push(`pos ${c.positionDelta > 0 ? '↑' : '↓'}${Math.abs(c.positionDelta)}`);
              const label = v === 'thin' ? 'not enough data yet' : parts.join(' · ') || v;
              return (
                <span className="chip" title="Early read: this page's last 14 days vs the 28 days before the fix shipped (per day). The 28-day result is final." style={{ color: tone, borderColor: tone, background: v === 'up' ? 'var(--success-50)' : undefined }}>
                  ⏱ 14-DAY: {label}
                </span>
              );
            })()}
            {fix.gscBefore && fix.gscAfter && !fix.gscAfter.unavailable && (() => {
              const b = Number(fix.gscBefore.ctr) || 0; const a = Number(fix.gscAfter.ctr) || 0;
              if (!(Number(fix.gscBefore.impressions) >= 100 && Number(fix.gscAfter.impressions) >= 100 && b > 0)) return null;
              const rel = Math.round(((a - b) / b) * 100);
              const tone = rel > 0 ? 'var(--success)' : rel < 0 ? 'var(--danger)' : 'var(--text-2)';
              return (
                <span className="chip" title="This page's Google CTR, 28 days before vs after this fix shipped" style={{ color: tone, borderColor: tone, background: rel > 0 ? 'var(--success-50)' : undefined }}>
                  📈 MEASURED: CTR {rel > 0 ? '+' : ''}{rel}%
                </span>
              );
            })()}
            {fix.scoreAfter != null && <span className="chip" style={{ background: 'var(--success-50)', color: 'var(--success)', borderColor: 'var(--success)' }}>SCORE {fix.scoreAfter}</span>}
            {(isLive) && fix.aiBefore?.sov != null && (() => {
              const before = fix.aiBefore!.sov!; const after = fix.aiAfter?.sov;
              const delta = after != null ? after - before : null;
              const tone = delta == null ? 'var(--text-2)' : delta > 0 ? 'var(--success)' : delta < 0 ? 'var(--danger)' : 'var(--text-2)';
              return (
                <span className="chip" title="Brand AI Share-of-Voice at ship vs latest run (directional)" style={{ color: tone, borderColor: tone }}>
                  🤖 AI SOV {before}%{after != null ? ` → ${after}%` : ' → …'}{delta != null && delta !== 0 ? ` (${delta > 0 ? '+' : ''}${delta})` : ''}
                </span>
              );
            })()}
          </div>
        )}

        {(() => {
          const g = fix.generated as { serpQuery?: unknown; serpCompetitors?: { title?: string; description?: string; url?: string }[] } | null;
          const comps = Array.isArray(g?.serpCompetitors) ? g!.serpCompetitors!.filter((c) => c && c.title) : [];
          if (!comps.length) return null;
          return (
            <details className="nb-sm" style={{ padding: '8px 13px', boxShadow: 'none', background: 'var(--surface-2)' }}>
              <summary className="disp" style={{ cursor: 'pointer', fontSize: 12, fontWeight: 700, letterSpacing: '0.03em', color: 'var(--text-2)' }}>
                THE SERP THIS DRAFT WAS WRITTEN TO BEAT{typeof g?.serpQuery === 'string' && g.serpQuery ? ` · “${g.serpQuery}”` : ''}
              </summary>
              <ol style={{ margin: '8px 0 2px', paddingLeft: 20, display: 'grid', gap: 7 }}>
                {comps.map((c, i) => (
                  <li key={i} style={{ fontSize: 12.5, lineHeight: 1.45 }}>
                    <span style={{ fontWeight: 700, color: 'var(--text)' }}>{c.title}</span>
                    {c.url && <span style={{ color: 'var(--text-3)', fontSize: 11 }}> — {String(c.url).replace(/^https?:\/\/(www\.)?/, '').split('/')[0]}</span>}
                    {c.description && <div style={{ color: 'var(--text-2)', fontWeight: 500 }}>{String(c.description).slice(0, 180)}</div>}
                  </li>
                ))}
              </ol>
            </details>
          );
        })()}

        {/* preview / states */}
        {isDetected && !busy && (() => {
          // Show the current ("before") value at the detected stage so the
          // change is clear before you even generate. The "after" is filled
          // in once you generate the fix.
          const now = currentValue(fix);
          if (!now) return (
            <div className="nb-sm stripes" style={{ padding: 16, fontFamily: "'Space Grotesk'", fontWeight: 600, fontSize: 13, color: 'var(--text-2)', background: 'var(--surface-2)', boxShadow: 'none' }}>Generate to preview the proposed fix →</div>
          );
          return (
            <div className="nb-sm" style={{ overflow: 'hidden', boxShadow: 'none' }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '11px 14px', background: 'var(--danger-50)', borderBottom: '2px solid var(--ink)' }}>
                <span className="disp" style={{ color: 'var(--danger)', fontWeight: 700, fontSize: 11, flexShrink: 0 }}>− Now</span>
                <span className="mono" style={{ fontSize: 12, color: 'var(--text-2)', fontStyle: now.missing ? 'italic' : 'normal', lineHeight: 1.5, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{now.value}</span>
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '11px 14px', background: 'var(--surface-2)' }}>
                <span className="disp" style={{ color: 'var(--text-3)', fontWeight: 700, fontSize: 11, flexShrink: 0 }}>+ Fix</span>
                <span style={{ fontSize: 12, color: 'var(--text-3)', fontWeight: 600, fontFamily: "'Space Grotesk'" }}>Generate the fix to see the proposed rewrite →</span>
              </div>
            </div>
          );
        })()}
        {busy && (
          <div className="nb-sm" style={{ padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 11, fontFamily: "'Space Grotesk'", fontWeight: 600, fontSize: 13, color: 'var(--text)', boxShadow: 'none', background: 'var(--primary-50)' }}><span style={{ width: 15, height: 15, border: '2.5px solid var(--primary-200)', borderTopColor: 'var(--primary)', borderRadius: '50%', animation: 'xspin .7s linear infinite', display: 'inline-block' }} />Working…</div>
        )}
        {!busy && preview && preview.kind === 'text-diff' && (
          <div className="nb-sm" style={{ overflow: 'hidden', boxShadow: 'none' }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '11px 14px', background: 'var(--danger-50)', borderBottom: '2px solid var(--ink)' }}><span className="disp" style={{ color: 'var(--danger)', fontWeight: 700, fontSize: 11, flexShrink: 0 }}>− Now</span><span className="mono" style={{ fontSize: 12, color: 'var(--text-2)', textDecoration: 'line-through', textDecorationColor: 'var(--danger-200)', lineHeight: 1.5, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{preview.before || '(empty)'}</span></div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '11px 14px', background: 'var(--success-50)' }}><span className="disp" style={{ color: 'var(--success)', fontWeight: 700, fontSize: 11, flexShrink: 0 }}>+ Fix</span><span className="mono" style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.5, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{preview.after}</span></div>
          </div>
        )}
        {!busy && preview && preview.kind === 'text-diff' && (fix.moduleKey === 'title-rewrite' || fix.moduleKey === 'meta-rewrite') && (() => {
          const isTitle = fix.moduleKey === 'title-rewrite';
          const gTitle = 'Your page title'; const gDesc = 'Your meta description appears here in Google results and AI answers.';
          const nowT = isTitle ? (preview.before || gTitle) : gTitle;
          const fixT = isTitle ? (preview.after || gTitle) : gTitle;
          const nowD = !isTitle ? (preview.before || gDesc) : gDesc;
          const fixD = !isTitle ? (preview.after || gDesc) : gDesc;
          return (
            <div style={{ display: 'grid', gap: 8 }}>
              <div className="xlbl" style={{ color: 'var(--primary)' }}>How it looks in search &amp; AI answers</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 }}>
                <SerpCard label="Now" host={host || 'your-site.com'} title={nowT} desc={nowD} color="var(--danger)" />
                <SerpCard label="After" host={host || 'your-site.com'} title={fixT} desc={fixD} color="var(--success)" />
              </div>
            </div>
          );
        })()}
        {!busy && preview && (preview.kind === 'code-block' || preview.kind === 'key-values') && (
          <BeforeAfter label={preview.label} before={preview.before} after={preview.after} addNote={preview.addNote} />
        )}
        {isAttention && fix.error && (
          <div className="nb-sm" style={{ padding: '14px 16px', background: 'var(--danger-50)', borderColor: 'var(--danger)', boxShadow: 'none', display: 'flex', gap: 11, alignItems: 'flex-start' }}><span className="disp" style={{ color: 'var(--danger)', fontSize: 16, fontWeight: 700 }}>✕</span><span style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text)', fontWeight: 500 }}><b className="disp" style={{ color: 'var(--danger)' }}>FAILED.</b> {fix.error}</span></div>
        )}

        {/* A Channel-B fix is applied by the plugin on the user's own site.
            Between shipping and that ack there is a real window where the
            card used to say SHIPPED and the site was unchanged. */}
        {queuedOnConnector && (
          <div className="nb-sm" style={{ padding: '11px 13px', boxShadow: 'none', background: 'var(--info-50)', borderColor: 'var(--info)', fontSize: 12.5, lineHeight: 1.5, color: 'var(--text)', fontWeight: 500 }}>
            <strong>Queued, not live yet.</strong> This one is written by the Connector plugin on your own site, which picks up changes every few minutes. It isn’t on your site until your site applies it — use <em>Check my page</em> below to see the moment it lands{downloadHref ? ', or Download file and upload it yourself' : ''}.
          </div>
        )}

        {/* Where an accepted diagnosis actually leads. Shown once the
            finding is accepted, which is the moment the user asks "so what
            changed?" and, for a diagnostic, the honest answer is "nothing
            yet - here is the thing that does". */}
        {isLive && (
          <NextStepPanel
            fix={fix} diagnostic={!!diagnostic} busy={busy}
            onRunTargeted={onRunRecommended} onRunScan={onRunScan}
          />
        )}

        {/* "Is it actually on my page?" - only once the fix has reached the
            site (or tried to). A draft has nothing live to check yet. */}
        {(isLive || isAttention) && (
          <LiveCheckPanel fix={fix} busy={busy} onVerify={onVerifyLive} />
        )}

        {/* actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 13, borderTop: '2.5px solid var(--ink)' }}>
          {isDetected && (<><button className="xbtn" onClick={onGenerate} disabled={busy}>✦ Generate fix</button><span className="xlbl" style={{ color: cost === 0 ? 'var(--success)' : 'var(--text-2)' }}>{cost === 0 ? 'free · no LLM' : `${cost} credit${cost === 1 ? '' : 's'}`}</span></>)}
          {isReview && (<>
            <button className="xbtn" onClick={onApprove} disabled={busy} style={{ background: 'var(--success)' }}>✓ Approve</button>
            {editableField && typeof (fix.generated as Record<string, unknown> | null)?.[editableField] === 'string' && (
              <button className="gbtn" disabled={busy} title="Edit the AI's draft yourself before approving" onClick={() => { setEditText(String((fix.generated as Record<string, unknown>)[editableField])); setRegenning(false); setEditing((e) => !e); }}>✎ Edit</button>
            )}
            <button className="gbtn" disabled={busy} title="Not quite right? Have the AI try again — with your guidance, or a fresh take" onClick={() => { setRegenText(String((fix.detected as Record<string, unknown> | null)?.instruction ?? '')); setEditing(false); setRegenning((r) => !r); }}>↻ Regenerate</button>
            <button className="gbtn" onClick={onRequestReview} disabled={busy} title="Ping a teammate (assignee) to review this draft via Linear/Jira/Slack">✋ Request approval</button>
            {absoluteUrl && <a className="tbtn" href={absoluteUrl} target="_blank" rel="noreferrer">View source</a>}
            {fix.shipResult && <span className="xlbl" style={{ width: '100%', color: 'var(--text-2)' }}>↩ Revising a live fix — your page keeps the shipped version until you approve &amp; re-ship.</span>}
          </>)}
          {isApproved && !armed && (<>
            <button className="xbtn" onClick={diagnostic ? onShipConfirm : onArm} disabled={busy} style={{ background: 'var(--success)' }}>{diagnostic ? '✓ ACCEPT FINDING' : '⬢ SHIP TO SITE'}</button>
            {!diagnostic && stageable && (
              hasConnector
                ? <button className="gbtn" onClick={onStage} disabled={busy} style={{ padding: '7px 13px' }} title="Stage as a draft revision on your site and preview it before going live">⎘ Ship as draft</button>
                : <span className="xlbl" style={{ color: 'var(--text-3)' }}>pair the Connector to preview as a draft</span>
            )}
            <span className="xlbl" style={{ color: 'var(--text-2)' }}>{diagnostic ? 'approved · nothing is written to your site' : 'approved · writes live'}</span>
          </>)}
          {isStaged && (() => {
            const publishing = fix.shipResult?.op === 'publish_content';
            return (<>
              <span className="chip" style={{ background: 'var(--info-50)', color: 'var(--info)', borderColor: 'var(--info)', fontSize: 11, padding: '6px 12px' }}>⎘ Staged draft</span>
              {fix.previewUrl
                ? <a className="xbtn" href={fix.previewUrl} target="_blank" rel="noreferrer" style={{ background: 'var(--info)' }}>↗ Preview</a>
                : <span className="xlbl" style={{ color: 'var(--text-2)' }}>waiting for the Connector to build the preview…</span>}
              {publishing
                ? <span className="xlbl" style={{ color: 'var(--success)' }}>publishing… (your site applies it within ~5 min)</span>
                : <button className="xbtn" onClick={onPublish} disabled={busy} style={{ background: 'var(--success)' }}>⬢ Publish live</button>}
            </>);
          })()}
          {isApproved && armed && (
            <div className="nb-sm" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', width: '100%', padding: '13px 15px', background: 'var(--warn-50)', borderColor: 'var(--warn)', boxShadow: 'none' }}>
              <span className="disp" style={{ fontSize: 20 }}>⚠</span>
              <span style={{ flex: 1, minWidth: 170, fontSize: 12.5, lineHeight: 1.4, fontWeight: 500, color: 'var(--text)' }}>This publishes to your <b className="disp">Live</b> site and can&apos;t be auto-undone.</span>
              <button className="gbtn" onClick={onCancelArm} style={{ padding: '7px 13px' }}>Cancel</button>
              <button className="xbtn" onClick={onShipConfirm} disabled={busy || !canShip} style={{ background: 'var(--success)' }}>{canShip ? 'CONFIRM SHIP' : 'CONNECT CMS FIRST'}</button>
            </div>
          )}
          {isLive && (<>
            {/* A diagnosis publishes nothing, so calling it SHIPPED reads as
                "this is on my site now" - which is exactly the misreading
                that sends people looking for a change that was never made. */}
            <span className="chip" style={{ background: sm.bg, color: sm.color, borderColor: sm.color, fontSize: 11, padding: '6px 12px' }}>{queuedOnConnector ? '⏳' : '✓'} {sm.label}</span>
            <button className="gbtn" onClick={onRecheck} disabled={busy} style={{ padding: '7px 13px' }}>↻ Re-check</button>
            {/* Revise a live title/meta fix: re-opens it for review; the page
                keeps its shipped copy until the new draft is re-shipped. */}
            {canRevise && editableField && typeof (fix.generated as Record<string, unknown> | null)?.[editableField] === 'string' && (
              <button className="gbtn" disabled={busy} title="Edit the live text — re-ships on approve" onClick={() => { setEditText(String((fix.generated as Record<string, unknown>)[editableField])); setRegenning(false); setEditing((e) => !e); }} style={{ padding: '7px 13px' }}>✎ Edit</button>
            )}
            {canRevise && (
              <button className="gbtn" disabled={busy} title="Not right? Have the AI rewrite it — with your guidance, or a fresh take. Re-ships on approve." onClick={() => { setRegenText(String((fix.detected as Record<string, unknown> | null)?.instruction ?? '')); setEditing(false); setRegenning((r) => !r); }} style={{ padding: '7px 13px' }}>↻ Regenerate</button>
            )}
            {revertable && <button className="gbtn" onClick={onRevert} disabled={busy} style={{ padding: '7px 13px' }}>⤺ Undo</button>}
            {absoluteUrl && <a className="tbtn" href={absoluteUrl} target="_blank" rel="noreferrer">View on site</a>}
          </>)}
          {s === 'reverted' && <span className="chip" style={{ background: 'var(--warn-50)', color: 'var(--warn)', borderColor: 'var(--warn)', fontSize: 11, padding: '6px 12px' }}>⤺ Reverted</span>}
          {isAttention && (<button className="xbtn" onClick={onRetry} disabled={busy} style={{ background: 'var(--danger)' }}>↻ Retry</button>)}
          {/* No-plugin fallback for site-root files (llms.txt / robots.txt). */}
          {downloadHref && !isDetected && !isReview && (
            <a className="gbtn" href={downloadHref} style={{ padding: '7px 13px' }} title="Download this file and drop it at your site root — no plugin needed">⬇ Download file</a>
          )}
          <span style={{ flex: 1 }} />
          {/* A live fix stays in the main list until explicitly archived —
              the shipped change stays on the site either way. */}
          {isLive && !fix.archivedAt && <button className="tbtn" onClick={() => onArchive(true)} disabled={busy} title="Done with this one? Move it to the Archive tab. The shipped change stays live on your site." style={{ color: 'var(--text-3)' }}>⇣ Archive</button>}
          {isLive && fix.archivedAt && <button className="tbtn" onClick={() => onArchive(false)} disabled={busy} title="Bring this fix back into the main list">↩ Unarchive</button>}
          {canIgnore && <button className="tbtn" onClick={onDismiss} disabled={busy} title="Ignore — hide this suggestion (the AI may be wrong). Restore it later from the Ignored tab." style={{ color: 'var(--text-3)' }}>✕ Ignore</button>}
          {isDismissed && <button className="xbtn" onClick={onRestore} disabled={busy} style={{ background: 'var(--primary)' }}>↩ Restore</button>}
          <button className="tbtn" onClick={onTicket} disabled={busy} title={hasTracker ? 'Create a Linear/Jira issue for this fix' : 'Connect Linear or Jira (or a webhook) to hand this off'}>⊕ {hasTracker ? 'Ticket' : 'Hand off'}</button>
          <button className="tbtn" onClick={() => { if (!showHistory && !events) onLoadHistory(); setShowHistory((h) => !h); }}>{showHistory ? 'Hide history' : 'History'}</button>
        </div>

        {/* CTR rescue returns three title and three meta options, each on a
            different persuasion lever. They come out of one model call, so
            switching between them is free — a PATCH of the two fields, not a
            regenerate. Only shown while the draft can still be revised. */}
        {canRevise && <CtrOptionPicker fix={fix} busy={busy} onEditDraft={onEditDraft} />}

        {editing && canRevise && editableField && (
          <div className="nb-sm" style={{ padding: 14, background: 'var(--surface-2)', display: 'grid', gap: 10 }}>
            <div className="xlbl" style={{ color: 'var(--primary)' }}>Edit the {isLive ? 'live' : 'draft'} ({editableField}) — your brand rules still apply{isLive ? '; re-ships on approve' : ' on save'}</div>
            <textarea className="xin" rows={editText.length > 160 ? 5 : 2} value={editText} onChange={(e) => setEditText(e.target.value)} style={{ boxShadow: 'none', fontSize: 13, lineHeight: 1.5 }} />
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10 }}>
              <button className="gbtn" onClick={() => setEditing(false)} style={{ padding: '7px 13px' }}>Cancel</button>
              <button className="xbtn" disabled={busy || !editText.trim()} onClick={() => { onEditDraft({ [editableField]: editText.trim() }); setEditing(false); }} style={{ padding: '7px 13px' }}>Save draft</button>
            </div>
          </div>
        )}

        {regenning && canRevise && (
          <div className="nb-sm" style={{ padding: 14, background: 'var(--surface-2)', display: 'grid', gap: 10 }}>
            <div className="xlbl" style={{ color: 'var(--primary)' }}>Tell the AI what to change {cost > 0 ? `— costs ${cost} credit${cost === 1 ? '' : 's'}` : ''}{isLive ? ' · re-ships on approve' : ''}</div>
            <textarea className="xin" rows={2} value={regenText} onChange={(e) => setRegenText(e.target.value)} placeholder="e.g. keep it under 55 chars · lead with the keyword · drop the question format. Leave blank for a fresh take." style={{ boxShadow: 'none', fontSize: 13, lineHeight: 1.5 }} />
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10 }}>
              <button className="gbtn" onClick={() => setRegenning(false)} style={{ padding: '7px 13px' }}>Cancel</button>
              <button className="xbtn" disabled={busy} onClick={() => { onRegenerate(regenText.trim()); setRegenning(false); }} style={{ padding: '7px 13px' }}>{regenText.trim() ? '↻ REGENERATE WITH GUIDANCE' : '↻ REGENERATE'}</button>
            </div>
          </div>
        )}

        {showHistory && (
          <div className="nb-sm" style={{ padding: '12px 14px', boxShadow: 'none', background: 'var(--surface-2)' }}>
            <div className="xlbl" style={{ color: 'var(--primary)', marginBottom: 8 }}>Notes & assignee</div>
            <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
              <input className="xin" style={{ boxShadow: 'none', fontSize: 12 }} placeholder="Assignee (name or email)" value={assignee} onChange={(e) => setAssignee(e.target.value)} />
              <textarea className="xin" style={{ boxShadow: 'none', fontSize: 12 }} rows={2} placeholder="Add a note for your team…" value={note} onChange={(e) => setNote(e.target.value)} />
              <div><button className="gbtn" style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => onSaveMeta({ note, assignee })}>Save note</button></div>
            </div>
            <div className="xlbl" style={{ color: 'var(--primary)', marginBottom: 8 }}>Activity</div>
            {events && events.length > 0 ? (
              <div style={{ display: 'grid', gap: 6 }}>
                {events.map((ev) => (
                  <div key={ev.id} style={{ display: 'flex', gap: 10, fontSize: 12, color: 'var(--text-2)' }}>
                    <span className="mono" style={{ color: 'var(--text-3)', whiteSpace: 'nowrap' }}>{new Date(ev.createdAt).toLocaleString()}</span>
                    <span className="disp" style={{ fontWeight: 600, color: 'var(--text)' }}>{ev.event}</span>
                  </div>
                ))}
              </div>
            ) : <p style={{ margin: 0, fontSize: 12, color: 'var(--text-2)' }}>{events ? 'No activity recorded yet.' : 'Loading…'}</p>}
          </div>
        )}
      </div>
    </article>
  );
}
