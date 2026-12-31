import { createHash } from 'node:crypto';
import { BLOCKS, BUILTIN_KINDS, checkOverview, MAX_OVERVIEW_BLOCKS, Overview, parseBlockData } from './blocks.js';
import { formatIssues } from './common.js';
import { addressOf, mockupsAt } from './edits.js';
import { componentAt, type Focus } from './focus.js';
import { sameText, type Sections } from './items.js';
import { drawnAt, sourceOf, unmarked, type Locator } from './markup.js';
import { activeOptions, isRemoved } from './options.js';
import { pageMockup, type Mockup } from './preview.js';
import { after, changeIn, drawn, drawOn, isPartOf, onPage, scopeOf, withSaved, type Saved, type Scope } from './saved.js';
import type { TabEntry } from './schema.js';
import type { PendingDecision } from './store.js';

// What a Component focus page is about. It starts with the options of the decision, but the developer may move on to
// something else there: from the art style of the page to the font of its headline. The agent asks whether to change the
// focus of the tab, and then sends the options of that: a small decision of its own, linked to the main one. Its options
// are drawn on the component as one of the main options has it (its "base"). The developer can have one applied now, for
// that component only, while the main decision stays open; or save it, and it becomes part of the main options they pick
// (src/saved.ts) and is carried out with the one they choose in the end.

export type Change = { css?: string; html?: string };
export interface TabOption extends Change {
  id: string;
  name: string;
  summary: string;
  pros: string[];
  cons: string[];
  perOption?: Record<string, Change>; // where it changes differently on the component of a main option
}
export interface TabDecision {
  id: string; // "f1.1", "f1.2"...
  title: string;
  options: TabOption[];
  criteria: { name: string; scores: Record<string, { score: number; note?: string }> }[];
  styles?: string; // CSS for all of its mockups (@font-face)
  recommendation?: { optionId: string; rationale: string };
  base?: string; // the main option to show it in first
  sections?: Sections; // blocks that assess it, from the same catalog as the other pages; their tabs are its own options
  more?: string[]; // the titles of the sections to come; none said and none sent: it still owes them
  choice?: TabChoice; // the last one to apply now
  saved?: Saved[]; // part of the main options
  inProject?: TabChoice; // the last one that was applied: it is in the code, so in every mockup once they are up to date (src/refresh.ts)
  frozen?: Record<string, { m: Mockup; loc: Locator }>; // by main option, the component before the first one was applied: its options are still compared on it
  added?: { name: string; base: string; what: string }[]; // of a main option, only what a choice applied here needed
}
export interface TabChoice {
  optionId: string;
  name: string; // the option may change its name later
  base: string; // the main option whose component they were looking at: "today", or "" in a mockup without tabs
  in: Scope; // the main options that have it once it is applied
  at: number;
  delivered: boolean; // has the agent received it?
  design?: string; // how it looked then: changed later, it can be applied again
  option?: TabOption; // the option as it was then
  styles?: string;
  applied?: { files: string[]; note?: string };
  doneAt?: number; // when it was
  blocked?: string; // what the project is missing for it, that a main option brings
  least?: string; // what adding only what it needs would be; none: that would be nearly the whole option
  only?: string; // they said yes to that
}
/** "Seems like you're focusing on <subject>": asked under the agent's answer, with Yes and No. */
export interface TabAsk {
  subject: string;
  threadId: string;
  at: number;
  answer?: 'yes' | 'no';
  delivered: boolean; // has the agent received a yes?
  done?: boolean; // it sent the options, or another question took its place
}

export interface SwitchAsk {
  focusId: string;
  subject: string;
}
/** Blocks that the agent still has to send for the decision of a tab. `more`: their titles, if it said them. */
export interface BlocksAsk {
  focusId: string;
  id: string;
  title: string;
  more: string[];
}
export interface ChoiceAsk {
  focusId: string;
  decision: TabDecision;
  choice: TabChoice;
}

const MAX_TAB_DECISIONS = 6; // in one tab
const MAX_TAB_SECTIONS = 6;
// Not in the blocks of a tab: the page draws the options on the component and compares their scores already, and what
// they change in files is for when one is carried out.
const NOT_IN_TABS: string[] = [...BUILTIN_KINDS, 'preview', 'files'];
/** The options come first, so that there is something to look at; the blocks that assess them follow. */
const owesBlocks = (t: TabDecision) => (t.more ? t.more.length > 0 : !t.sections);
const RESERVED = ['now', 'today'];

export const aboutNow = (f: Focus) => f.decisions.find((x) => x.id === f.about);
export const openAsk = (f: Focus) => f.asks.find((x) => !x.answer && !x.done);
const waitingFor = (f: Focus) => f.asks.find((x) => x.answer === 'yes' && !x.done);
const isCarriedOut = ({ applied, blocked }: TabChoice) => !!applied || blocked !== undefined;

// ---------- drawing ----------

/** The main options that have the component, so that a change can be seen on it. */
export function basesOf(d: PendingDecision, f: Focus, t?: TabDecision): string[] {
  if (t?.frozen) return Object.keys(t.frozen).filter((tab) => !isRemoved(d, tab));
  const m = mockupsAt(d, f.at) ?? {};
  return Object.keys(m).filter((tab) => !m[tab]!.same && !('error' in componentAt(d, f, tab)));
}

/**
 * The component of a main option as the page has it, without what was saved from this same decision: what its options are
 * compared on. Once one of them is in the code, that is how it was before.
 */
function baseMockup(d: PendingDecision, f: Focus, id: string, base: string): { m: Mockup; loc: Locator } | undefined {
  const { frozen } = f.decisions.find((t) => t.id === id) ?? {};
  if (frozen) return frozen[base];
  const at = componentAt(d, f, base);
  if ('error' in at) return undefined;
  const x = drawn(d, addressOf(f.at!), base, mockupsAt(d, f.at)![base]!, id);
  const loc = after(x, at);
  return loc && onPage(x, at) ? { m: x.m, loc } : undefined;
}
const freeze = (d: PendingDecision, f: Focus, t: TabDecision): NonNullable<TabDecision['frozen']> =>
  Object.fromEntries(
    basesOf(d, f, t).flatMap((base) => {
      const x = baseMockup(d, f, t.id, base);
      return x ? [[base, x]] : [];
    })
  );

/** One option of a tab's decision on the component of a main option, or that component as it is ("now"). */
function drawOption(d: PendingDecision, id: string, base: string, optionId: string): { m: Mockup; loc: Locator } | undefined {
  const f = d.focuses.find((x) => x.decisions.some((t) => t.id === id));
  const t = f?.decisions.find((x) => x.id === id);
  const x = f && baseMockup(d, f, id, base);
  if (!x || optionId === 'now') return x;
  const o = t!.options.find((y) => y.id === optionId);
  const r = o && drawOn(x.m, x.loc, changeIn(o, base), t!.styles);
  return r && { m: r.m, loc: { ...x.loc, open: r.renumbered.open ?? x.loc.open } };
}
/** What its frame shows. */
export const tabMockup = (d: PendingDecision, id: string, base: string, optionId: string): Mockup | undefined => drawOption(d, id, base, optionId)?.m;

/** The markup of the component as an option of its tab makes it. */
export function tabElement(d: PendingDecision, id: string, base: string, optionId: string): string | undefined {
  const x = drawOption(d, id, base, optionId);
  const html = x && sourceOf(x.m, x.loc);
  return html && unmarked(html);
}

/** What an option does to the component, to tell two versions of it apart. */
const look = (o?: TabOption, styles?: string) => JSON.stringify([o?.css, o?.html, o?.perOption, styles]);
/** What they saved after the last one that was applied. That one is in the code: what was saved before it gave way. */
export const savedSince = (t: TabDecision): Saved[] => (t.saved ?? []).filter((s) => s.at > (t.inProject?.doneAt ?? 0));
/** The mockups are up to date with the code: what was applied shows there, and what it replaced is drawn no more. */
export const dropReplaced = (d: PendingDecision): void => {
  d.focuses = d.focuses.map((f) => ({ ...f, decisions: f.decisions.map((t) => (t.inProject && t.saved ? { ...t, saved: savedSince(t) } : t)) }));
};
/** A time to save at, after anything that was applied. */
const nowFor = (t: TabDecision) => Math.max(Date.now(), (t.inProject?.doneAt ?? 0) + 1);

const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 8);

/** What the page of the component gets: what it is about, and what else it was about before. */
export function tabView(d: PendingDecision, f: Focus) {
  const t = aboutNow(f);
  const bases = t ? basesOf(d, f, t).filter((base) => baseMockup(d, f, t.id, base)) : [];
  const ask = waitingFor(f);
  return {
    asks: f.asks.filter((x) => !x.done || x.answer).map(({ subject, threadId, at, answer }) => ({ subject, threadId, at, answer: answer ?? null })),
    preparing: ask?.subject ?? null,
    decisions: f.decisions.map(({ id, title }) => ({ id, title })),
    about: t && bases.length
      ? {
          id: t.id,
          title: t.title,
          options: t.options.map(({ id, name, summary, pros, cons, ...by }) => ({ id, name, summary, pros, cons, font: /\bfont(-family)?\s*:/i.test(JSON.stringify(by)) })), // font: the page checks that it is there
          criteria: t.criteria,
          recommendation: t.recommendation ?? null,
          sections: t.sections ?? [],
          coming: owesBlocks(t) ? (t.more ?? ['']) : [], // "": the agent has not said what
          base: [t.base, f.from.tab].find((x) => x !== undefined && bases.includes(x)) ?? bases[0]!,
          // the component keeps its number whatever an option changes: what comes before it is the same
          bases: Object.fromEntries(
            bases.map((base) => {
              const x = baseMockup(d, f, t.id, base)!;
              const data = pageMockup(x.m);
              return [base, { ...data, ...drawnAt(x.m, x.loc)!, revs: Object.fromEntries(t.options.map((o) => [o.id, `${data.rev}${hash([changeIn(o, base), t.styles])}`])) }];
            })
          ),
          scope: scopeOf(d, f).filter(Boolean), // the main options a change can be part of
          inProject: t.inProject && look(t.options.find((o) => o.id === t.inProject!.optionId), t.styles) === look(t.inProject.option, t.inProject.styles) ? t.inProject.optionId : null,
          saved: savedSince(t).map((s) => ({ optionId: s.option.id, name: s.option.name, in: s.in, changed: look(t.options.find((o) => o.id === s.option.id), t.styles) !== look(s.option, s.styles) })),
          choice: t.choice ? { ...choiceView(t.choice), baseName: baseName(d, t.choice.base), main: mainOf(d, f, t.choice.base), changed: hasChanged(d, t) } : null,
        }
      : null,
  };
}

/** What a choice looks like on its component. */
function designOf(d: PendingDecision, t: TabDecision, { optionId, base }: TabChoice): string | undefined {
  const o = t.options.find((x) => x.id === optionId);
  const html = tabElement(d, t.id, base, optionId);
  return o && html !== undefined ? hash([html, changeIn(o, base), t.styles]) : undefined;
}
/** The option is another one than what the agent received ("make it bigger", once applied). */
function hasChanged(d: PendingDecision, t: TabDecision): boolean {
  const now = t.choice?.design && designOf(d, t, t.choice);
  return !!now && now !== t.choice!.design;
}

const choiceView = ({ optionId, name, base, in: scope, applied, blocked, least, delivered }: TabChoice) => ({
  optionId,
  name,
  base,
  in: scope,
  status: applied ? 'applied' : blocked !== undefined ? 'blocked' : delivered ? 'working' : 'queued',
  files: applied?.files ?? [],
  note: applied?.note ?? null,
  reason: blocked ?? null,
  least: least ?? null,
});

/** The main option that brings what a choice needs: the one it is seen in, or the one whose deep dive it is in. */
function mainOf(d: PendingDecision, f: Focus, base: string): { id: string; name: string } | null {
  const id = f.at?.page.kind === 'dive' && base !== 'today' ? f.at.page.optionId : base;
  const o = activeOptions(d).find((x) => x.id === id);
  return o ? { id: o.id, name: o.name } : null;
}

/** The name of a main option; null for the project as it is, or a mockup without tabs. */
const baseName = (d: PendingDecision, base: string) => d.request.options.find((o) => o.id === base)?.name ?? null;

/** Everything chosen on tabs of their own, for the main page. `in`: the names of the main options that have it. */
export const tabChoices = (d: PendingDecision) =>
  d.focuses.flatMap((f) =>
    f.decisions.flatMap((t) => {
      const of = { focusId: f.id, id: t.id, component: f.title, title: t.title };
      const names = (scope: Scope) => (scope === 'all' ? scope : activeOptions(d).flatMap((o) => (scope.includes(o.id) ? [o.name] : [])));
      const chosen = [...(t.inProject && !t.choice?.applied ? [t.inProject] : []), ...(t.choice ? [t.choice] : [])];
      return [
        // one that is applied is in the code, which every option starts from
        ...chosen.map((c) => ({ ...of, ...choiceView(c), baseName: baseName(d, c.base), in: names(c.applied ? 'all' : c.in) })),
        ...savedSince(t).map((s) => ({ ...of, optionId: s.option.id, name: s.option.name, base: null, baseName: null, status: 'saved', files: [], note: null, reason: null, least: null, in: names(s.in) })),
      ];
    })
  );

// ---------- the developer ----------

export type TabAction =
  | { action: 'answer'; answer: 'yes' | 'no' }
  | { action: 'show'; id: string | null } // what the tab is about: one of its decisions, or the main one
  | { action: 'choose'; id: string; optionId: string; base: string; in: Scope } // apply it now
  | { action: 'least'; id: string } // apply the one that needs a main option, with only what it needs of it
  | { action: 'save'; id: string; optionId: string; in: Scope } // make it part of those main options
  | { action: 'drop'; id: string; optionId: string }; // take it out of them

/** What the developer does on the tab itself. `wakes`: the agent has something to do. */
export function changeTab(d: PendingDecision, focusId: string, a: TabAction): { wakes: boolean } | { error: string; status: number } {
  const f = d.focuses.find((x) => x.id === focusId);
  if (!f) return { error: 'unknown component', status: 400 };
  if (a.action === 'answer') {
    const ask = openAsk(f);
    if (!ask) return { error: 'nothing to answer', status: 409 };
    ask.answer = a.answer;
    if (a.answer === 'no') ask.done = true;
    return { wakes: a.answer === 'yes' };
  }
  if (a.action === 'show') {
    if (a.id !== null && !f.decisions.some((x) => x.id === a.id)) return { error: 'unknown tab decision', status: 400 };
    f.about = a.id ?? undefined;
    return { wakes: false };
  }
  const t = f.decisions.find((x) => x.id === a.id);
  if (!t) return { error: 'unknown tab decision', status: 400 };
  if (a.action === 'drop') {
    if (!savedSince(t).some((s) => s.option.id === a.optionId)) return { error: 'nothing saved to remove', status: 409 };
    t.saved = t.saved!.filter((s) => s.option.id !== a.optionId);
    return { wakes: false };
  }
  if (a.action === 'least') {
    const c = t.choice;
    if (c?.blocked === undefined || !c.least) return { error: 'nothing to answer', status: 409 };
    if (!basesOf(d, f, t).includes(c.base)) return { error: 'this mockup changed', status: 409 };
    t.choice = { optionId: c.optionId, name: c.name, base: c.base, in: c.in, at: Date.now(), delivered: false, only: c.least };
    return { wakes: true };
  }
  const o = t.options.find((x) => x.id === a.optionId);
  const known = scopeOf(d, f);
  if (!o || (a.in !== 'all' && a.in.some((x) => !known.includes(x)))) return { error: 'this mockup changed', status: 409 };
  // the agent is changing the project for the one before: two at once would mix
  if (t.choice?.delivered && !isCarriedOut(t.choice)) return { error: 'the agent is still applying your last choice', status: 409 };
  if (a.action === 'save') {
    if (!known.length || !a.in.length) return { error: 'choose at least one main option', status: 400 };
    t.saved = withSaved(t.saved, { option: structuredClone(o), ...(t.styles ? { styles: t.styles } : {}), in: a.in, at: nowFor(t), later: {} });
    if (!t.choice?.applied) delete t.choice; // instead of applying one that waits its turn, or that could not be done alone
    return { wakes: false };
  }
  if (!basesOf(d, f, t).includes(a.base)) return { error: 'this mockup changed', status: 409 };
  t.choice = { optionId: o.id, name: o.name, base: a.base, in: a.in, at: Date.now(), delivered: false };
  return { wakes: true };
}

/**
 * "Apply all of <option>": the choice needs a main option, and they take all of it. The choice becomes part of that
 * option, also if they had left it out of it; the caller settles the main decision.
 */
export function applyWhole(d: PendingDecision, { focusId, id }: { focusId: string; id: string }, optionId: string): { ok: true } | { error: string; status: number } {
  const f = d.focuses.find((x) => x.id === focusId);
  const t = f?.decisions.find((x) => x.id === id);
  const c = t?.choice;
  const option = t?.options.find((o) => o.id === c?.optionId);
  if (!f || !t || !option || c?.blocked === undefined || mainOf(d, f, c.base)?.id !== optionId) return { error: 'nothing to answer', status: 409 };
  const scope = c.in === 'all' || !scopeOf(d, f).includes(optionId) ? 'all' : [...new Set([...c.in, optionId])];
  t.saved = withSaved(t.saved, { option: structuredClone(option), ...(t.styles ? { styles: t.styles } : {}), in: scope, at: nowFor(t), later: {} });
  delete t.choice;
  return { ok: true };
}

// ---------- the agent ----------

const switchAsks = (d: PendingDecision, delivered: boolean): { ask: TabAsk; out: SwitchAsk }[] =>
  d.focuses.flatMap((f) => {
    const ask = waitingFor(f);
    return ask && ask.delivered === delivered ? [{ ask, out: { focusId: f.id, subject: ask.subject } }] : [];
  });
const choiceAsks = (d: PendingDecision, delivered: boolean): ChoiceAsk[] =>
  d.focuses.flatMap((f) => f.decisions.flatMap((t) => (t.choice && t.choice.delivered === delivered && !isCarriedOut(t.choice) ? [{ focusId: f.id, decision: t, choice: t.choice }] : [])));

/** Received and not delivered yet. */
export const pendingSwitches = (d: PendingDecision): SwitchAsk[] => switchAsks(d, true).map((x) => x.out);
export const pendingChoices = (d: PendingDecision): ChoiceAsk[] => choiceAsks(d, true);
/** Options sent, and the blocks that assess them not yet. */
export const pendingTabBlocks = (d: PendingDecision): BlocksAsk[] =>
  d.outcome ? [] : d.focuses.flatMap((f) => (mockupsAt(d, f.at) ? f.decisions.filter(owesBlocks).map((t) => ({ focusId: f.id, id: t.id, title: t.title, more: t.more ?? [] })) : []));
export const hasTabNews = (d: PendingDecision) => switchAsks(d, false).length + choiceAsks(d, false).length > 0;
export function deliverTabs(d: PendingDecision): { switches: SwitchAsk[]; choices: ChoiceAsk[] } {
  const switches = switchAsks(d, false);
  const choices = choiceAsks(d, false);
  switches.forEach((x) => (x.ask.delivered = true));
  for (const { decision: t, choice } of choices) {
    const option = t.options.find((o) => o.id === choice.optionId);
    Object.assign(choice, { delivered: true, design: designOf(d, t, choice), option: option && structuredClone(option), styles: t.styles });
  }
  return { switches: switches.map((x) => x.out), choices };
}

/** `next`: the decision of the tab as it will be. `resent`: one of its sections comes again. */
type Prepared = { commit: (f: Focus) => Focus; warning?: string; next?: TabDecision; resent?: boolean } | { error: string };

/** Sections of blocks for a tab, checked with its options. One with the title of another takes its place. */
function addBlocks(was: Sections, sent: Overview, ids: string[], what: string): { sections: Sections; resent: boolean } | { error: string } {
  const wrong = sent.flatMap((s) => s.blocks).find((b) => NOT_IN_TABS.includes(b.kind));
  if (wrong) return { error: `${what}.sections: no "${wrong.kind}" here. The page draws the options on the component and compares their scores (criteria) already: use the other kinds, for what that does not show` };
  const r = Overview.superRefine((o, ctx) => checkOverview(o, new Set(ids), ctx, [])).safeParse(sent.map(({ placement: _, ...s }) => s));
  if (!r.success) return { error: formatIssues(r.error.issues, `${what}.sections`).slice(0, 12).join('; ') };
  const sections = [...was];
  let resent = false;
  for (const { title, blocks } of r.data) {
    const section = {
      title,
      blocks: blocks.map(({ kind, title: name, data, perOption }) => ({
        kind,
        ...(name ? { title: name } : {}),
        ...(perOption ? { perOption: Object.fromEntries(Object.entries(perOption).map(([tab, x]) => [tab, parseBlockData(kind, x, tab)])) } : { data: parseBlockData(kind, data) }),
      })),
    };
    const i = sections.findIndex((s) => sameText(s.title, title));
    if (i < 0) sections.push(section);
    else sections[i] = section;
    resent ||= i >= 0 && i < was.length;
  }
  const blocks = sections.flatMap((s) => s.blocks).length;
  if (sections.length > MAX_TAB_SECTIONS || blocks > MAX_OVERVIEW_BLOCKS)
    return { error: `${what}.sections: at most ${MAX_TAB_SECTIONS} sections and ${MAX_OVERVIEW_BLOCKS} blocks in one tab (${sections.length} and ${blocks} with the ones there): keep what helps to choose` };
  return { sections, resent };
}

/** What the developer chose in the decision of a tab: it stays, whatever the agent sends about it. */
const chosenIn = ({ choice, saved, added, inProject, frozen }: TabDecision) => ({ ...(choice ? { choice } : {}), ...(saved ? { saved } : {}), ...(added ? { added } : {}), ...(inProject ? { inProject } : {}), ...(frozen ? { frozen } : {}) });

/** What the agent sends about a tab, checked against it. `commit` gives the tab as it will be. */
export function prepareTab(d: PendingDecision, f: Focus, e: TabEntry): Prepared {
  const what = `tabDecisions "${f.id}"`;
  const { ask, applied, blocked, least, focusId, threadId, ...own } = e;
  const sent = Object.values(own).some((x) => x !== undefined);
  if (least !== undefined && blocked === undefined) return { error: `${what}: "least" goes with "blocked"` };
  if ([ask, applied, blocked, sent || undefined].filter((x) => x !== undefined).length !== 1)
    return { error: `${what}: send one thing: "ask", the decision ("title", "options"...), "applied" or "blocked"` };

  if (ask !== undefined) {
    if (!threadId) return { error: `${what}: "ask" goes with the answer to a question: send its threadId` };
    const said = f.asks.find((x) => x.answer === 'no' && sameText(x.subject, ask));
    if (said) return { commit: (x) => x, warning: `They already said no to "${said.subject}" for ${f.id}, so it was not asked again.` };
    return { commit: (x) => ({ ...x, asks: [...x.asks.map((y) => (y.answer ? y : { ...y, done: true })), { subject: ask, threadId, at: Date.now(), delivered: false }] }) };
  }

  if (applied || blocked !== undefined) {
    const t = f.decisions.find((x) => x.choice?.delivered && !isCarriedOut(x.choice));
    if (!t) return { error: `${what}: there is no choice to carry out there` };
    const { name, base, only } = t.choice!;
    if (least !== undefined && only !== undefined) return { error: `${what}: they already said yes to adding only what it needs ("${only}"): do it and send "applied"` };
    const choice: TabChoice = { ...t.choice!, ...(applied ? { applied, doneAt: Date.now() } : { blocked, ...(least ? { least } : {}) }) };
    // in the project now, so in every main option: the mockups get it from the code (src/refresh.ts)
    const landed = applied ? { inProject: choice, frozen: freeze(d, f, t), ...(only ? { added: [...(t.added ?? []), { name, base, what: only }] } : {}) } : {};
    return { commit: (x) => ({ ...x, decisions: x.decisions.map((y) => (y.id === t.id ? { ...y, choice, ...landed } : y)) }) };
  }

  if (d.outcome) return { commit: (x) => x, warning: 'The decision is already closed, so the tab was not changed.' };
  if (!mockupsAt(d, f.at)) return { error: `${what}: the preview it was about is no longer on the page` };
  // Blocks alone are the rest of what it sent before: they don't take the developer back to it if they are looking at something else.
  const { title: _, sections: sentSections, more: sentMore, ...design } = own;
  const onlyBlocks = Object.values(design).every((x) => x === undefined) && (!!sentSections || !!sentMore);
  const was =
    own.title === undefined ? ((onlyBlocks ? f.decisions.find(owesBlocks) : undefined) ?? aboutNow(f) ?? f.decisions.at(-1)) : f.decisions.find((x) => sameText(x.title, own.title!));
  if (!was && !own.title) return { error: `${what}: "title" is missing: what they choose there, as a sentence` };
  if (!was && f.decisions.length >= MAX_TAB_DECISIONS) return { error: `${what}: at most ${MAX_TAB_DECISIONS} decisions in one tab: change one of those there` };
  // the options that are there stay; one with the same id is changed, only in the fields that come
  const options: Partial<TabOption>[] = [...(was?.options ?? [])];
  for (const o of own.options ?? []) {
    const i = options.findIndex((x) => x.id === o.id);
    const fields = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    if (i < 0) options.push(fields);
    else options[i] = { ...options[i], ...fields };
  }
  const ids = options.map((o) => o.id!);
  const mains = [...RESERVED, ...d.request.options.map((o) => o.id)];
  const bases = Object.keys(mockupsAt(d, f.at)!);
  for (const o of options) {
    const at = `${what}.options "${o.id}"`;
    if (mains.includes(o.id!)) return { error: `${at}: that id is taken${RESERVED.includes(o.id!) ? '' : ' by a main option'}; use another` };
    if (!o.name || !o.summary) return { error: `${at}: a new option needs name and summary` };
    const each = Object.entries(o.perOption ?? {});
    const stray = each.find(([k]) => !bases.includes(k));
    if (stray) return { error: `${at}.perOption: "${stray[0]}" is not a tab of that preview (${bases.join(', ')})` };
    if (![o as Change, ...each.map(([, c]) => c)].some((c) => c.css !== undefined || c.html !== undefined)) return { error: `${at}: nothing to see: say how the component changes, with css or html` };
  }
  if (ids.length < 2 || ids.length > 6) return { error: `${what}: from 2 to 6 options (${ids.length})` };
  const criteria = own.criteria ?? was?.criteria ?? [];
  const unknown = criteria.flatMap((c) => Object.keys(c.scores)).find((id) => !ids.includes(id));
  if (unknown) return { error: `${what}.criteria: "${unknown}" is not one of its options (${ids.join(', ')})` };
  const recommendation = own.recommendation ?? was?.recommendation;
  if (recommendation && !ids.includes(recommendation.optionId)) return { error: `${what}.recommendation: "${recommendation.optionId}" is not one of its options (${ids.join(', ')})` };
  if (own.seenIn !== undefined && !bases.includes(own.seenIn)) return { error: `${what}: seenIn "${own.seenIn}" is not a tab of that preview (${bases.join(', ')})` };
  const blocks = sentSections ? addBlocks(was?.sections ?? [], sentSections, ids, what) : { sections: was?.sections, resent: false };
  if ('error' in blocks) return blocks;
  const { sections } = blocks;
  const more = sentMore ?? (was?.more ?? (sentSections ? [] : undefined))?.filter((title) => !sentSections?.some((s) => sameText(s.title, title)));
  const next: TabDecision = {
    id: was?.id ?? `${f.id}.${f.decisions.length + 1}`,
    title: was?.title ?? own.title!,
    options: options.map((o) => ({ pros: [], cons: [], ...o }) as TabOption),
    criteria,
    ...((own.styles ?? was?.styles) ? { styles: own.styles ?? was!.styles } : {}),
    ...(recommendation ? { recommendation } : {}),
    ...((own.seenIn ?? was?.base) !== undefined ? { base: own.seenIn ?? was!.base } : {}),
    ...(sections ? { sections } : {}),
    ...(more ? { more } : {}),
    ...(was ? chosenIn(was) : {}),
  };
  // An option that comes later has nothing in the blocks that are there.
  const fresh = was ? ids.filter((id) => !was.options.some((o) => o.id === id)) : [];
  const without = fresh.length ? (sections ?? []).flatMap((s, i) => s.blocks.flatMap((b, j) => (b.perOption && fresh.some((id) => !(id in b.perOption!)) ? [`${addressOf({ page: { kind: 'tab', id: next.id }, section: i, block: j })} (${b.kind})`] : []))) : [];
  // An option that draws nothing on some of the main options: the page would show it there as if it changed nothing.
  const silent = next.options.flatMap((o) => {
    if (o.css !== undefined || o.html !== undefined) return [];
    const none = basesOf(d, f, was).filter((base) => !o.perOption?.[base]);
    return none.length ? [`"${o.id}" on ${none.map((x) => `"${x}"`).join(', ')}`] : [];
  });
  const warnings = [
    silent.length ? `In ${f.id}, these options change nothing where they say nothing: ${silent.join('; ')}. The component looks there as it does without them: send css or html for all, or perOption for those` : '',
    without.length ? `${fresh.map((id) => `"${id}"`).join(', ')} is new in ${f.id}, and these blocks have no tab for it: ${without.join(', ')}. Send it with editBlocks, perOption with only that tab, without threadId` : '',
  ].filter(Boolean);
  return {
    next,
    resent: blocks.resent,
    ...(warnings.length ? { warning: warnings.join('. ') } : {}),
    commit: (x) => ({
      ...x,
      about: onlyBlocks && was ? x.about : next.id,
      decisions: was ? x.decisions.map((y) => (y.id === next.id ? { ...next, ...chosenIn(y) } : y)) : [...x.decisions, next],
      // also when they said yes in words instead of with the button
      asks: onlyBlocks && was ? x.asks : x.asks.map((y) => (y.done ? y : { ...y, answer: 'yes' as const, delivered: true, done: true })),
    }),
  };
}

const changeText = (o: TabOption) => JSON.stringify({ css: o.css, html: o.html, perOption: o.perOption });
const inText = (d: PendingDecision, scope: Scope) =>
  scope === 'all' ? 'every main option' : scope.map((id) => `"${d.request.options.find((o) => o.id === id)?.name ?? id}" (${id})`).join(', ') || 'no main option';

/** What is part of the main options now, for the agent. */
export const savedText = (d: PendingDecision, clip: (text: string) => string): string =>
  d.focuses
    .flatMap((f) => f.decisions.flatMap((t) => savedSince(t).map((s) => `- "${f.title}" (${f.id}), "${t.title}": ${s.option.name}, in ${inText(d, s.in)}, not applied. ${clip(changeText(s.option))}`)))
    .join('\n');

/**
 * What was chosen on tabs of their own, once the main decision is over. With a main option: what is part of it, and
 * what is not. `added`: what was put in the project ahead of it, for a choice that needed it.
 */
export function chosenOnTabs(d: PendingDecision, optionId?: string, clip = (text: string) => text): { part: string[]; other: string[]; applied: string[]; added: string[] } {
  const out = { part: [] as string[], other: [] as string[], applied: [] as string[], added: [] as string[] };
  for (const f of d.focuses)
    for (const t of f.decisions) {
      const what = `- "${f.title}" (${f.id}), "${t.title}": `;
      const [c, done] = [t.choice, t.inProject];
      for (const x of t.added ?? []) out.added.push(`${what}for ${x.name}, from option "${mainOf(d, f, x.base)?.name ?? baseName(d, x.base) ?? x.base}": ${x.what}`);
      const as = ({ base }: TabChoice) => (base !== '' ? (baseName(d, base) ? `, as in option "${baseName(d, base)}" (${base})` : ', on the component as the project has it') : '');
      const inIt = optionId === undefined ? undefined : savedSince(t).filter((s) => isPartOf(d, f, s.in, optionId)).at(-1);
      if (inIt) out.part.push(`${what}${inIt.option.name}. Not applied yet. ${clip(changeText(inIt.option))}`);
      if (done) {
        const line = `${what}${done.name}${as(done)}. You applied it${done.applied!.files.length ? `, in ${done.applied!.files.join(', ')}` : ''}.`;
        out.applied.push(line);
        (inIt ? out.other : out.part).push(line); // in the code, and so in the option, unless they saved another one there after it
      }
      if (!c || c.applied) continue;
      // to apply on its own, and the main decision came first
      const why = c.delivered && c.blocked === undefined ? 'You had it and have not said that it is done.' : `Not applied${c.blocked ? `, because: ${c.blocked}` : ''}.`;
      const o = c.option ?? t.options.find((x) => x.id === c.optionId);
      (optionId !== undefined && isPartOf(d, f, c.in, optionId) ? out.part : out.other).push(`${what}${c.name}${as(c)}. ${why}${o ? ` ${clip(changeText(o))}` : ''}`);
    }
  return out;
}

/** The main options a tab's decision can be seen in, by name, for the agent. */
export const seenIn = (d: PendingDecision, f: Focus) => basesOf(d, f, aboutNow(f)).map((b) => (b === '' ? 'the mockup' : b === 'today' ? '"today"' : `"${activeOptions(d).find((o) => o.id === b)?.name ?? b}" (${b})`));
