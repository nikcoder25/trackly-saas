/**
 * robots.txt, read the way crawlers read it. Pure.
 *
 * A group that names a crawler wins for that crawler; the `*` group applies
 * only when no group names it. Within a group the longest matching rule
 * wins and Allow wins a tie.
 */

export interface RobotsGroup { agents: string[]; allow: string[]; disallow: string[]; crawlDelay: number | null }
export interface Robots { groups: RobotsGroup[]; sitemaps: string[] }

export function parseRobotsFile(text: string): Robots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let cur: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const field = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (field === 'sitemap') { if (value) sitemaps.push(value); continue; }
    if (field === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], allow: [], disallow: [], crawlDelay: null }; groups.push(cur); }
      if (value) cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (field === 'allow') { if (value) cur.allow.push(value); }
    else if (field === 'disallow') { if (value) cur.disallow.push(value); }
    else if (field === 'crawl-delay') { const n = Number(value); if (Number.isFinite(n) && n >= 0) cur.crawlDelay = n; }
  }
  return { groups, sitemaps };
}

/** The rules that apply to one crawler name. */
export function rulesFor(robots: Robots, agent: string): RobotsGroup {
  const a = agent.toLowerCase();
  const named = robots.groups.filter(g => g.agents.some(x => x !== '*' && (a === x || a.includes(x))));
  const pick = named.length ? named : robots.groups.filter(g => g.agents.includes('*'));
  return {
    agents: [a],
    allow: pick.flatMap(g => g.allow),
    disallow: pick.flatMap(g => g.disallow),
    crawlDelay: pick.map(g => g.crawlDelay).find(d => d != null) ?? null,
  };
}

function longest(rules: string[], path: string): number {
  let best = -1;
  for (const rule of rules) {
    const pattern = rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const anchored = pattern.endsWith('\\$') ? `^${pattern.slice(0, -2)}$` : `^${pattern}`;
    try { if (new RegExp(anchored).test(path)) best = Math.max(best, rule.length); } catch { /* skip a rule that cannot be read */ }
  }
  return best;
}

/** May this crawler read this path (path plus query)? */
export function robotsAllow(group: RobotsGroup, path: string): boolean {
  const d = longest(group.disallow, path);
  if (d < 0) return true;
  return longest(group.allow, path) >= d;
}
