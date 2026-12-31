import { addressOf, mockupsAt } from './edits.js';
import { componentAt, type Focus } from './focus.js';
import { drawnAt, editElement, locatorAt, sourceOf, tagsOf, unmarked, type Locator } from './markup.js';
import type { Mockup } from './preview.js';
import { after, drawn, drawOn } from './saved.js';
import type { PendingDecision } from './store.js';

// What the developer changes on a Component focus page while it is about the main options. Only that page draws it, until
// they save it in one main option or in all, or discard it. Each option has its own version, kept as the component's
// whole markup: what they see there is what they save, whatever happens to the main mockups meanwhile.

export interface Draft {
  html: string; // the component; "" once it is taken out. Its own opening tag carries no mark: it takes the one it has on the page
  css: string; // inside its rule
  rules: string; // whole rules, for elements inside it
  note?: string; // the line under its mockup, if the change came with a new one
  threadId: string; // the last question that changed it
}
export type Drafts = Record<string, Draft>; // by main option ("" in a mockup without tabs)

const join = (between: string, ...css: (string | undefined)[]) => css.filter(Boolean).join(between);
const bare = (html: string) => {
  const first = tagsOf(html)[0];
  return first ? html.slice(0, first.start) + unmarked(first.open) + html.slice(first.start + first.open.length) : html;
};

/** The main options with a draft that can still be saved. */
export const draftTabs = (d: PendingDecision, f: Focus): string[] => {
  const m = mockupsAt(d, f.at) ?? {};
  return Object.keys(f.draft ?? {}).filter((tab) => m[tab] && !('error' in componentAt(d, f, tab)));
};

interface Shown {
  m: Mockup;
  at: Locator; // the component in what the agent sent
  loc?: Locator; // and in what the page draws; none if the draft takes it out
}
/** A main option as the Component focus page draws it: with what was saved, and the draft over it. */
export function asDrafted(d: PendingDecision, f: Focus, tab: string): Shown | undefined {
  const m = mockupsAt(d, f.at)?.[tab];
  const at = m && componentAt(d, f, tab);
  if (!m || !at || 'error' in at) return undefined;
  const x = drawn(d, addressOf(f.at!), tab, m);
  const loc = after(x, at);
  const own = f.draft?.[tab];
  if (!loc || !own) return loc && { m: x.m, at, loc };
  const r = drawOn(x.m, loc, { html: own.html, css: own.css || undefined }, own.rules, `${f.id}-0`);
  return r && { m: r.m, at, ...(r.renumbered.open ? { loc: { ...loc, open: r.renumbered.open } } : {}) };
}
/** Its markup as that page shows it. */
export function draftedSource(d: PendingDecision, f: Focus, tab: string): string | undefined {
  const x = asDrafted(d, f, tab);
  return x?.loc && sourceOf(x.m, x.loc);
}
export function draftedPlace(d: PendingDecision, f: Focus, tab: string): { state: number; n: number } | undefined {
  const x = asDrafted(d, f, tab);
  return x?.loc && drawnAt(x.m, x.loc);
}

/** How far into the component an element is (0: the component itself), if it is in it. */
export function placeInside(d: PendingDecision, f: Focus, loc: Locator): number | undefined {
  const x = asDrafted(d, f, loc.tab);
  const source = x?.loc && sourceOf(x.m, x.loc);
  const n = x ? loc.n - x.at.n : -1;
  return source !== undefined && loc.part === x!.at.part && n >= 0 && n < tagsOf(source).length ? n : undefined;
}
/** The element that the page is pointing at, counted from where the component is in what the agent sent. */
export function pointedInside(d: PendingDecision, f: Focus, e: { tab: string; state: number; n: number; tag: string; cls: string }): Locator | undefined {
  const x = asDrafted(d, f, e.tab);
  const hit = x?.loc && locatorAt(x.m, e.tab, e);
  if (!hit) return undefined;
  const loc = { ...hit, n: x.at.n + hit.n - x.loc!.n };
  const inside = placeInside(d, f, loc);
  return inside === 0 ? x.at : inside === undefined ? undefined : loc;
}
export function sourceInside(d: PendingDecision, f: Focus, loc: Locator): string | undefined {
  const x = asDrafted(d, f, loc.tab);
  const n = placeInside(d, f, loc);
  return x?.loc && n !== undefined ? sourceOf(x.m, n ? { ...loc, n: x.loc.n + n } : x.loc) : undefined;
}

/** One more change to the component of an option, or to an element inside it. */
export function changeDraft(d: PendingDecision, f: Focus, tab: string, by: { css?: string; html?: string }, threadId: string, inside?: Locator): Draft | { error: string } {
  if (by.css === undefined && by.html === undefined) return { error: 'nothing to change; send css or html' };
  const at = componentAt(d, f, tab);
  if ('error' in at) return at;
  const was = f.draft?.[tab];
  const now = was ?? { html: bare(draftedSource(d, f, tab) ?? ''), css: '', rules: '' };
  const n = inside ? placeInside(d, f, inside) : 0;
  if (n) {
    // a mark that neither the main mockup nor the draft has
    const used = [...JSON.stringify([mockupsAt(d, f.at), now]).matchAll(new RegExp(`data-rb=\\\\"${f.id}-(\\d+)`, 'g'))].map((x) => Number(x[1]));
    const r = editElement(now.html, { ...inside!, n }, by, `${f.id}-${Math.max(0, ...used) + 1}`);
    if (r) return { ...now, threadId, html: r.html, rules: join('\n', now.rules, r.css) };
  }
  if (n !== 0) return { error: 'that element is no longer in the mockup: ask the developer to point at it again' };
  if (by.html === undefined && !now.html.trim()) return { error: `"${tab}" does not have that component any more: to put it back, send its html` };
  return { ...now, threadId, html: by.html === undefined ? now.html : bare(by.html), css: join(';\n', now.css, by.css) };
}
