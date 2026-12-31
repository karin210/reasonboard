import { addressOf, mockupsAt, sameBlock } from './edits.js';
import { asDrafted, draftedPlace, draftedSource, draftTabs, type Drafts } from './draft.js';
import type { Placed, Spot } from './items.js';
import { counterpart, drawnAt, findAgain, nameOf, sourceOf, tagsOf, unmarked, type Locator } from './markup.js';
import { pageMockup, type Mockup } from './preview.js';
import { isRemoved } from './options.js';
import type { ContinueDecision } from './schema.js';
import type { PendingDecision } from './store.js';
import { tabView, type TabAsk, type TabDecision } from './tab-decision.js';

// Component focus, a page for one component of the mockups: the same mockups, each cut to that component. A change asked
// for there is a draft that only that page shows, until it is saved (src/draft.ts). The server finds the component in the other options when its markup is the same or alike;
// the agent says where it is in the rest, and how it compares.

export interface Focus {
  id: string; // "f1", "f2"...
  at?: Placed<Spot>; // its block; none once that is gone
  title: string;
  from: Locator; // the element it was opened from
  tabs: Record<string, { loc?: Locator; missing?: true; note?: string }>;
  threadId?: string; // the agent opened it, answering this question
  delivered: boolean; // has the agent received it?
  answered: boolean;
  time: number;
  decisions: TabDecision[]; // what the developer decides on it, apart from the main decision (src/tab-decision.ts)
  about?: string; // the one the tab shows; none: the main options
  draft?: Drafts; // what they changed there and have not saved
  asks: TabAsk[]; // did the agent ask whether to change what it is about?
}
/** What the agent is asked to complete. */
export interface FocusAsk {
  focusId: string;
  title: string;
  block: string;
  from: Locator;
  source: string;
  found: string[]; // the tabs where the page shows it already
  unmatched: string[]; // where the agent has to find it
}

export const MAX_FOCUSES = 12;

/** An option is back on the page: does the agent have to find the component in it? */
export const isIncomplete = (d: PendingDecision, f: Focus) => unmatchedIn(d, f).length > 0;

const locatorIn = (f: Focus, m: Record<string, Mockup>, tab: string) => f.tabs[tab]?.loc ?? (m[f.from.tab] && m[tab] ? counterpart(m[f.from.tab]!, f.from, m[tab]!, tab) : undefined);
const isThere = (f: Focus, m: Record<string, Mockup>, tab: string) => {
  const loc = locatorIn(f, m, tab);
  return loc && drawnAt(m[tab]!, loc);
};
const unmatchedIn = (d: PendingDecision, f: Focus) => {
  const m = mockupsAt(d, f.at);
  return m ? Object.keys(m).filter((tab) => !f.tabs[tab]?.missing && !isThere(f, m, tab)) : [];
};

/** A focus on an element, with its counterparts in the other tabs. Undefined if the element is not there any more. */
export function createFocus(d: PendingDecision, at: Placed<Spot>, from: Locator, o: { title?: string; threadId?: string } = {}): Focus | undefined {
  const m = mockupsAt(d, at);
  const here = m?.[from.tab];
  const source = here && sourceOf(here, from);
  if (!m || !source) return undefined;
  const tabs = Object.fromEntries(
    Object.keys(m).flatMap((tab) => {
      const loc = tab === from.tab ? from : counterpart(here, from, m[tab]!, tab);
      return loc ? [[tab, { loc }]] : [];
    })
  );
  return { id: `f${d.focuses.length + 1}`, at, title: o.title ?? nameOf(source), from, tabs, ...(o.threadId ? { threadId: o.threadId } : {}), delivered: false, answered: false, time: Date.now(), decisions: [], asks: [] };
}

/** The one that is already open for an element. */
export const focusOn = (d: PendingDecision, at: Spot, from: Locator) =>
  d.focuses.find((f) => f.at && sameBlock(f.at, at) && Object.values(f.tabs).some((x) => x.loc?.tab === from.tab && x.loc.part === from.part && x.loc.n === from.n));

export function focusAsk(d: PendingDecision, f: Focus): FocusAsk | undefined {
  const m = mockupsAt(d, f.at);
  if (!m || !f.at) return undefined;
  const unmatched = unmatchedIn(d, f);
  return {
    focusId: f.id,
    title: f.title,
    block: addressOf(f.at),
    from: f.from,
    source: (m[f.from.tab] && sourceOf(m[f.from.tab]!, f.from)) ?? f.from.open,
    found: Object.keys(m).filter((tab) => !unmatched.includes(tab) && !f.tabs[tab]?.missing),
    unmatched,
  };
}

/** The component as each tab shows it now, for a question asked on its page. The tabs where it is the same go together. */
export function componentNow(d: PendingDecision, f: Focus): { tabs: string[]; source?: string }[] {
  const m = mockupsAt(d, f.at) ?? {};
  const out: { tabs: string[]; source?: string }[] = [];
  for (const tab of Object.keys(m)) {
    const loc = f.tabs[tab]?.missing ? undefined : locatorIn(f, m, tab);
    const source = loc && draftedSource(d, f, tab);
    const same = out.find((x) => x.source === source);
    if (same) same.tabs.push(tab);
    else out.push({ tabs: [tab], source });
  }
  return out;
}

/** The other states of a component drawn in several ("Hover", "Disabled"): a change to it leaves them as they are. */
export function otherStates(d: PendingDecision, f: Focus): string[] {
  const m = mockupsAt(d, f.at)?.[f.from.tab];
  return !m || m.view ? [] : m.states.map((s) => s.name).filter((name) => name !== f.from.part);
}

/** Where the component is in one tab, to change it there. */
export function componentAt(d: PendingDecision, f: Focus, tab: string): Locator | { error: string } {
  const m = mockupsAt(d, f.at);
  if (!m) return { error: 'the preview it was about is no longer on the page' };
  if (!m[tab]) return { error: `"${tab}" is not a tab of that preview (${Object.keys(m).join(', ')})` };
  if (f.tabs[tab]?.missing) return { error: `"${tab}" does not have that component: leave it out, or add it there with viewSections or editBlocks` };
  const loc = locatorIn(f, m, tab);
  return loc && drawnAt(m[tab]!, loc) ? loc : { error: `the page has not found it in "${tab}": say where it is with focusViews ("find" or "missing"), in this same call` };
}

/** What the agent says about a focus, checked: where the component is in each tab, and how it compares. */
export function completeFocus(d: PendingDecision, f: Focus, entry: ContinueDecision['focusViews'][number]): { focus: Focus } | { error: string } {
  const where = `focusViews "${entry.focusId ?? `#${entry.ref}`}"`;
  const m = mockupsAt(d, f.at);
  if (!m) return { error: `${where}: the preview it was about is no longer on the page` };
  const tabs = { ...f.tabs };
  for (const [tab, { find, missing, note }] of Object.entries(entry.perOption ?? {})) {
    if (!m[tab] && isRemoved(d, tab)) continue; // taken off the page meanwhile
    if (!m[tab]) return { error: `${where}: "${tab}" is not a tab of that preview (${Object.keys(m).join(', ')})` };
    if (find && missing) return { error: `${where}.${tab}: give find or missing, not both` };
    let loc = tabs[tab]?.loc;
    if (find) {
      const hits = findSource(m[tab]!, tab, find.trim());
      const near = hits.filter((x) => x.part === f.from.part);
      loc = hits.length === 1 ? hits[0] : near.length === 1 ? near[0] : undefined;
      if (!loc) return { error: `${where}.${tab}: ${hits.length ? `that is there ${hits.length} times: send more of its markup, from its opening tag on` : 'there is no element that starts like that: copy its opening tag exactly as in the markup'}` };
    }
    tabs[tab] = { ...(missing ? { missing } : loc ? { loc } : {}), ...((note ?? tabs[tab]?.note) ? { note: note ?? tabs[tab]!.note } : {}) };
  }
  // the one it was opened from may have been drawn again since (src/refresh.ts)
  const from = !m[f.from.tab] || drawnAt(m[f.from.tab]!, f.from) ? f.from : (tabs[f.from.tab]?.loc ?? f.from);
  const next: Focus = { ...f, title: entry.title ?? f.title, tabs, from };
  const left = unmatchedIn(d, next);
  if (left.length && f.delivered)
    return { error: `${where}: say where it is in ${left.map((x) => `"${x}"`).join(', ')} too: {"find":"<its opening tag there>"}, or {"missing":true} if that option does not have it` };
  return { focus: { ...next, answered: !left.length } };
}

function findSource(m: Mockup, tab: string, find: string): Locator[] {
  return m.parts.flatMap((p) => {
    const tags = tagsOf(p.html);
    const exact = tags.filter((t) => p.html.startsWith(find, t.start));
    const same = exact.length ? exact : tags.filter((t) => unmarked(t.open) === find);
    return same.map((t) => ({ tab, part: p.name, n: t.n, open: unmarked(t.open) }));
  });
}

/**
 * The mockups were drawn again from the code (src/refresh.ts): where each component is now. `was`: the mockups before, by
 * focus. Where the page can't tell, the agent is asked again.
 */
export function findFocusesAgain(d: PendingDecision, was: Map<string, Record<string, Mockup>>): void {
  d.focuses = d.focuses.map((f) => {
    const [before, now] = [was.get(f.id), mockupsAt(d, f.at)];
    if (!before || !now) return f;
    // what was applied on its own page may have given it another opening tag
    const names = f.decisions.flatMap(({ inProject: x }) => [x?.option?.html, ...Object.values(x?.option?.perOption ?? {}).map((y) => y.html)]).flatMap((html) => (html ? tagsOf(html).slice(0, 1).map((t) => unmarked(t.open)) : []));
    const again = (tab: string, loc: Locator) => {
      const [old, fresh] = [before, now].map((m) => m[tab]?.parts.find((p) => p.name === loc.part)?.html);
      return old === undefined || fresh === undefined ? undefined : findAgain(old, fresh, loc, names);
    };
    const tabs = Object.fromEntries(
      Object.entries(f.tabs).map(([tab, { loc, ...x }]) => {
        const at = loc && (now[tab] ? again(tab, loc) : loc); // an option off the page keeps its place
        return [tab, { ...x, ...(at ? { loc: at } : {}) }];
      })
    );
    const next = { ...f, tabs, from: again(f.from.tab, f.from) ?? f.from };
    return isIncomplete(d, next) ? { ...next, delivered: false, answered: false } : next;
  });
}

/** What the page draws: which element to cut each mockup to. */
export function focusView(d: PendingDecision, f: Focus) {
  const m = mockupsAt(d, f.at);
  const drafts = draftTabs(d, f);
  return {
    id: f.id,
    title: f.title,
    block: f.at && m ? addressOf(f.at) : null,
    from: f.from.tab,
    threadId: f.threadId ?? null,
    at: f.time,
    ready: f.answered,
    ...tabView(d, f),
    // the mockups of the main options that this page alone draws another way
    drafts: Object.fromEntries(
      drafts.flatMap((tab) => {
        const x = asDrafted(d, f, tab);
        return x ? [[tab, { ...pageMockup(x.m), src: { at: `${f.id}@draft`, tab } }]] : [];
      })
    ),
    tabs: Object.fromEntries(
      Object.keys(m ?? {}).map((tab) => {
        const loc = f.tabs[tab]?.missing ? undefined : locatorIn(f, m!, tab);
        const there = loc && draftedPlace(d, f, tab);
        return [tab, { ...(there ? { ...there, part: loc!.part } : {}), status: there ? 'there' : f.tabs[tab]?.missing || f.answered ? 'missing' : 'finding', note: (drafts.includes(tab) ? f.draft![tab]!.note : undefined) ?? f.tabs[tab]?.note ?? null }];
      })
    ),
  };
}
