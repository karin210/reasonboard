import { addressOf, mockupsAt } from './edits.js';
import { componentAt, type Focus } from './focus.js';
import { drawnAt, editElement, locatorAt, renumber, viewHtml, type Locator, type Renumbered } from './markup.js';
import type { Mockup } from './preview.js';
import type { PendingDecision } from './store.js';
import type { Change, TabDecision, TabOption } from './tab-decision.js';

// What the developer saved on a Component focus page, as part of the main options they picked. It is never written into
// what the agent sent: it is drawn over it each time. So it can be taken out again, an option that comes later has it
// too, and a new version of a section does not lose it.

/** The main options that have it: all of them, also the ones added later, or some. */
export type Scope = 'all' | string[];
export interface Saved {
  option: TabOption; // as it was when they saved it
  styles?: string;
  in: Scope;
  at: number;
  later: Record<string, { css: string; html?: true }>; // by main option: what the agent changed in the component after that
}

export const covers = (scope: Scope, tab: string) => tab !== 'today' && (scope === 'all' || scope.includes(tab));
/** What an option of a tab does to the component of a main option. `asToday`: that one looks like today's, so what is said for today's holds. */
export const changeIn = (o: TabOption, tab: string, asToday = false): Change =>
  o.perOption?.[tab] ?? (asToday && o.css === undefined && o.html === undefined ? o.perOption?.today : undefined) ?? { css: o.css, html: o.html };

/** The main options where the component is, so that a change can go there ("" in a mockup without tabs). */
export const scopeOf = (d: PendingDecision, f: Focus): string[] =>
  Object.keys(mockupsAt(d, f.at) ?? {}).filter((tab) => tab !== 'today' && !('error' in componentAt(d, f, tab)));

/** Is it part of a main option? A mockup without tabs is about the whole decision, or about the option of its deep dive. */
export function isPartOf(d: PendingDecision, f: Focus, scope: Scope, optionId: string): boolean {
  if (f.at?.page.kind === 'dive' && f.at.page.optionId !== optionId) return false;
  const tabs = scopeOf(d, f);
  return tabs.includes('') ? scope === 'all' : covers(scope, optionId) && (!f.at || tabs.includes(optionId));
}

/** One more, in place of what was saved before for the same main options. */
export function withSaved(list: Saved[] = [], s: Saved): Saved[] {
  const left = list.flatMap((x): Saved[] => {
    if (x.option.id === s.option.id || s.in === 'all') return [];
    if (x.in === 'all') return [x]; // the newest one that has an option wins there
    const rest = x.in.filter((tab) => !s.in.includes(tab));
    return rest.length ? [{ ...x, in: rest }] : [];
  });
  return s.in.length ? [...left, s] : left;
}

/** What is drawn in one main option, the oldest first: of each decision, the last one saved for it. */
const savedFor = (d: PendingDecision, address: string, tab: string, except?: string): { f: Focus; t: TabDecision; s: Saved }[] =>
  d.focuses
    .filter((f) => f.at && addressOf(f.at) === address)
    .flatMap((f) => f.decisions.flatMap((t) => (t.id === except ? [] : (t.saved ?? []).filter((s) => covers(s.in, tab)).slice(-1).map((s) => ({ f, t, s })))))
    .sort((a, b) => a.s.at - b.s.at);

/** The whole mockup of a main option with one element changed, or undefined if it is not there. */
export function drawOn(m: Mockup, loc: Locator, by: Change, styles = '', mark = 'tab'): { m: Mockup; renumbered: Renumbered } | undefined {
  const part = m.parts.find((p) => p.name === loc.part);
  const r = part && editElement(part.html, loc, by, mark);
  if (!r) return undefined;
  const parts = m.parts.map((p) => (p === part ? { name: p.name, html: r.html } : p));
  const { same, ...rest } = m;
  return { m: { ...rest, css: [m.css, styles, r.css].filter(Boolean).join('\n'), parts, states: m.view ? [{ name: m.states[0]!.name, html: viewHtml(parts) }] : parts }, renumbered: r.renumbered };
}

interface Step extends Renumbered {
  was: string; // the opening tag it had
  replaced: boolean; // another markup, not only css
}
export interface Drawn {
  m: Mockup;
  steps: Step[];
}

/** A mockup as the page shows it: with what the developer saved for it. `except`: the tab decision that is being compared. */
export function drawn(d: PendingDecision, address: string, tab: string, m: Mockup, except?: string): Drawn {
  const out: Drawn = { m, steps: [] };
  const change = (loc: Locator, by: Change, styles: string | undefined, mark: string) => {
    const r = drawOn(out.m, loc, by, styles, mark);
    if (!r) return;
    out.m = r.m;
    out.steps.push({ ...r.renumbered, was: loc.open, replaced: by.html !== undefined });
  };
  for (const { f, t, s } of savedFor(d, address, tab, except)) {
    const at = componentAt(d, f, tab);
    if ('error' in at) continue;
    const { css, html } = changeIn(s.option, tab, m.same);
    const later = s.later[tab];
    const loc = after(out, at);
    if (loc) change(loc, { css, ...(later?.html ? {} : { html }) }, s.styles, t.id);
    const now = later?.css ? after(out, at) : undefined;
    if (now) change(now, { css: later!.css }, undefined, t.id);
  }
  return out;
}

/** Where an element of what the agent sent is once the saved changes are drawn. */
export const after = ({ steps }: Drawn, loc: Locator) => steps.reduce<Locator | undefined>((l, x) => l && renumber(l, x), loc);
export function onPage(x: Drawn, loc: Locator): { state: number; n: number } | undefined {
  const at = after(x, loc);
  return at && drawnAt(x.m, at);
}

/** The other way round: the element of what the agent sent under the one the page points at. */
export function fromPage(x: Drawn, tab: string, e: { state: number; n: number; tag: string; cls: string }): Locator | undefined {
  let loc = locatorAt(x.m, tab, e);
  for (const s of [...x.steps].reverse()) {
    if (!loc || loc.part !== s.part || loc.n < s.n) continue;
    const last = s.n + s.inside + s.shift; // the last element inside it now
    if (loc.n > last) loc = { ...loc, n: loc.n - s.shift };
    else if (loc.n === s.n || s.replaced) loc = { ...loc, n: s.n, open: s.was }; // its new markup is only here: the component itself
  }
  return loc;
}

/** The agent changes a component that has a saved change in that option: what comes later wins, so it goes over it. */
export function changedLater(d: PendingDecision, address: string, loc: Locator, by: Change): void {
  const hit = savedFor(d, address, loc.tab).filter(({ f }) => {
    const at = componentAt(d, f, loc.tab);
    return !('error' in at) && at.part === loc.part && at.n === loc.n;
  });
  for (const { s } of by.html === undefined ? hit.slice(-1) : hit) {
    const was = s.later[loc.tab];
    const css = s === hit.at(-1)!.s ? [was?.css, by.css].filter(Boolean).join(';\n') : (was?.css ?? '');
    s.later[loc.tab] = { css, ...(by.html !== undefined || was?.html ? { html: true as const } : {}) };
  }
}
