import { createHash } from 'node:crypto';
import * as z from 'zod/v4';
import { readProjectMedia } from './files.js';
import { annotate, editElement, viewHtml, type Locator, type Renumbered } from './markup.js';

// The `preview` block: a mockup of a UI component, or of an entire view, as each option would make it, so that a design
// can be judged without touching the project. The only place where markup of the agent's is rendered as HTML, so it never enters the
// page: each mockup is a document of its own (previewDocument), in a sandboxed frame. Its policy lets nothing run and
// nothing load; the checks below only tell the agent early about what would not show.
//
// A mockup is the project's own component, not a drawing of it: its images and fonts are read from the project and put
// into the document (withMedia), and an option sends only what it changes in today's (PreviewChange).
//
// A component comes in `states`. An entire view comes in `sections`, from top to bottom, and in parts: the first ones
// open the page, `more` names the ones to come, and the agent adds them (addSections). Whatever was sent, what is drawn
// is a Mockup: whole documents, one per state (a view has one).
//
// What cannot be had or cannot run here (a map, a chart that a script draws) is recreated by the agent from the code
// around it, and listed in `simulated` of its state or section, so the page warns about it. `leftOut` is the last resort.

const NOT_IN_A_MOCKUP = /<\s*\/?\s*(script|iframe|frame|frameset|object|embed|applet|link|meta|base|html|head|body)\b/i;

const LOADED = /^(script|iframe|frame|object|embed|applet)$/i; // what they show is worth recreating

const FROM_PROJECT = "come from the project's files, by their path in it (public/hero.jpg): nothing is loaded from the web or from outside the project";
const FROM_THE_WEB = /url\(\s*["']?\s*(?:(?!data:)[a-z][a-z0-9+.-]*:|\/\/)/i;

export const Html = z
  .string()
  .min(1)
  .max(60_000) // copied from the project (src/source.ts), it is as long as it is there
  .superRefine((html, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    const tag = NOT_IN_A_MOCKUP.exec(html)?.[1];
    if (tag) issue(`no <${tag.toLowerCase()}>: only the markup of what you show; nothing runs or loads in a mockup${LOADED.test(tag) ? '. Put a stand-in that looks like what it draws, and list it in "simulated"' : ''}`);
    if (/<[^>]*\sclassName\s*=/.test(html)) issue('HTML, not JSX: class, not className');
    else if (/<[^>]*\son[a-z]+\s*=/i.test(html)) issue('no event handlers: nothing runs in a mockup; show another state in "states"');
    if (/<[^>]*\ssrcset\s*=/i.test(html)) issue('no srcset: give the <img> one src');
    if (/<[^>]*\s(src|poster)\s*=\s*["']?\s*(?:(?!data:image\/)[a-z][a-z0-9+.-]*:|\/\/)/i.test(html)) issue(`images ${FROM_PROJECT}`);
    if (FROM_THE_WEB.test(html)) issue(`url() ${FROM_PROJECT}`);
  });

export const Css = z
  .string()
  .max(400_000)
  .superRefine((css, ctx) => {
    if (/<\s*[/!]/.test(css)) ctx.addIssue({ code: 'custom', message: 'only CSS, no tags' });
    if (/@import/i.test(css)) ctx.addIssue({ code: 'custom', message: "no @import, nothing is loaded: put the CSS here; for a web font, a font stack with a fallback (or @font-face with a font file of the project)" });
    if (FROM_THE_WEB.test(css)) ctx.addIssue({ code: 'custom', message: `url() ${FROM_PROJECT}` });
  });

// `warning`: the page's own warning, written by the agent when the page has no text in the language of the view.
const Simulated = z
  .array(z.object({ name: z.string().min(1).max(40), why: z.string().min(1).max(120), warning: z.string().trim().min(1).max(400).optional() }))
  .max(8)
  .optional();
type Simulated = z.infer<typeof Simulated>;

// The page has its own Desktop / Phone switch, and the CSS answers to it.
const A_SCREEN = /^(desktop|mobile|phone|tablet|escritorio|m[oó]vil|tel[eé]fono|celular|tableta)(\s*(view|width|\(.*\)|\d.*))?$/i;
const States = z
  .array(
    z.object({
      name: z
        .string()
        .min(1)
        .max(24)
        .refine((name) => !A_SCREEN.test(name.trim()), 'a state is not a screen size: the page has a Desktop / Phone switch, and the @media rules in css follow it. Send the component once'),
      html: Html,
      simulated: Simulated,
    })
  )
  .min(1)
  .max(4);
const MAX_SECTIONS = 14;
const SectionName = z.string().min(1).max(40);
const SectionNames = z.array(SectionName).max(MAX_SECTIONS);
const Sections = z.array(z.object({ name: SectionName, html: Html, css: Css.optional(), simulated: Simulated })).min(1).max(MAX_SECTIONS);
const ownNames = (p: { states?: { name: string }[]; sections?: { name: string }[] }, ctx: z.RefinementCtx) => {
  for (const [key, one] of [['states', 'state'], ['sections', 'section']] as const)
    if (p[key] && new Set(p[key].map((s) => s.name)).size !== p[key].length) ctx.addIssue({ code: 'custom', path: [key], message: `each ${one} needs its own name` });
};
const Width = z.union([z.number().int().min(40).max(1200), z.literal('full')], { error: 'the px the component takes (40-1200), or "full" if it spans the window' });

export const PreviewData = z
  .object({
    width: Width,
    css: Css.default(''),
    states: States.optional(),
    sections: Sections.optional(),
    more: SectionNames.optional(),
    leftOut: SectionNames.optional(),
    note: z.string().max(140).optional(),
    change: z.undefined({ error: 'change goes without width and css: they come from "today"' }).optional(),
  })
  .superRefine((p, ctx) => {
    if (!p.states === !p.sections) ctx.addIssue({ code: 'custom', path: ['states'], message: 'give "states" (a component) or "sections" (an entire view), one of them' });
    if (!p.sections && p.more) ctx.addIssue({ code: 'custom', path: ['more'], message: 'only an entire view, in "sections", comes in parts' });
    ownNames(p, ctx);
  });
export type PreviewData = z.infer<typeof PreviewData>;

/** An option's mockup as the difference from today's: CSS that comes after it, and the states or sections whose markup changes. */
const PreviewChange = z
  .strictObject({ change: Css.optional(), states: States.optional(), sections: Sections.optional(), order: SectionNames.min(1).optional(), note: z.string().max(140).optional() })
  .superRefine(ownNames);
type PreviewChange = z.infer<typeof PreviewChange>;

const isChange = (x: unknown): x is PreviewChange => !!x && typeof x === 'object' && !('width' in x) && !('css' in x);
/** The shape a tab of a preview block takes: an option may send only what it changes. */
export const previewTabSchema = (tab: string, data: unknown) => (tab && tab !== 'today' && isChange(data) ? PreviewChange : PreviewData);

const names = (list?: { name: string }[]) => (list ?? []).map((x) => x.name);
const quoted = (list: string[]) => list.map((x) => `"${x}"`).join(', ');

/** The options that change something in an entire view, or in a section of one (what spans the window). None in a smaller component. */
export function viewChanges(tabs: Record<string, unknown> = {}): string[] {
  const all = Object.entries(tabs).filter((x): x is [string, PreviewData & PreviewChange] => !!x[1] && typeof x[1] === 'object');
  if (!all.some(([, x]) => x.sections || x.width === 'full')) return [];
  return all.flatMap(([tab, { note, ...x }]) => (tab !== 'today' && Object.keys(x).length ? [tab] : []));
}

/** What the tabs of a block must hold together: a change needs a "today" to change. */
export function previewTabsIssue(tabs: Record<string, unknown>): { tab: string; message: string } | undefined {
  const today = tabs.today as PreviewData | undefined;
  for (const [tab, x] of Object.entries(tabs)) {
    if (tab === 'today' || !isChange(x)) continue;
    const issue = !today
      ? 'this only says what changes in "today", and the block has no "today": send what it is now there'
      : today.sections
        ? viewChangeIssue(today, x)
        : componentChangeIssue(today, x);
    if (issue) return { tab, message: issue };
  }
  return undefined;
}

function componentChangeIssue(today: PreviewData, x: PreviewChange): string | undefined {
  if (x.sections || x.order) return '"today" is a component in states: send "states", not "sections"';
  const known = names(today.states);
  const stray = names(x.states).find((n) => !known.includes(n));
  return stray && `"${stray}" is not a state of "today" (${known.join(', ')}): every option shows the same states`;
}

function viewChangeIssue(today: PreviewData, x: PreviewChange): string | undefined {
  if (x.states) return '"today" is an entire view in sections: send "sections", not "states"';
  const known = [...names(today.sections), ...(today.more ?? []), ...(today.leftOut ?? [])];
  const own = names(x.sections);
  if (!x.order) {
    const stray = own.find((n) => !known.includes(n));
    return stray && `"${stray}" is not a section of "today" (${known.join(', ')}): for one that only this option has, list in "order" the sections it shows, from top to bottom`;
  }
  const unknown = x.order.find((n) => !known.includes(n) && !own.includes(n));
  if (unknown) return `"${unknown}" in "order" is not a section of "today" (${known.join(', ')}) and is not sent here`;
  const unplaced = own.find((n) => !x.order!.includes(n));
  return unplaced && `"${unplaced}" is not in "order"`;
}

type Part = { name: string; html: string; simulated?: Simulated };
const partOf = ({ name, html, simulated }: Part): Part => ({ name, html, ...(simulated?.length ? { simulated } : {}) });
const simulatedIn = (parts: Part[]): Mockup['simulated'] => parts.flatMap((p) => (p.simulated ?? []).map((x) => ({ ...x, in: p.name })));

/** What the page draws: whole documents, one per state. `parts`: the agent's own pieces of markup, by name. */
export interface Mockup {
  width: PreviewData['width'];
  css: string;
  states: { name: string; html: string }[];
  parts: Part[];
  simulated: { name: string; why: string; warning?: string; in: string }[]; // what the agent recreated, and the state or section it is in
  leftOut?: string[]; // what of a component is not there; of an entire view, in `view`
  note?: string;
  same?: boolean; // nothing differs from today's
  view?: { sections: string[]; more: string[]; leftOut: string[] }; // an entire view, and what of it is not there
}

const join = (...css: (string | undefined)[]) => css.filter(Boolean).join('\n');

/** What was sent whole, as it is drawn. */
export function wholePreview(p: PreviewData): Mockup {
  const { width, note, sections } = p;
  const base = { width, ...(note ? { note } : {}) };
  if (!sections) {
    const states = (p.states ?? []).map(partOf);
    return { ...base, css: p.css ?? '', states, parts: states, simulated: simulatedIn(states), ...(p.leftOut?.length ? { leftOut: p.leftOut } : {}) };
  }
  const parts = sections.map(partOf);
  return {
    ...base,
    css: join(p.css, ...sections.map((s) => s.css)),
    states: [{ name: 'View', html: viewHtml(parts) }],
    parts,
    simulated: simulatedIn(parts),
    view: { sections: names(parts), more: p.more ?? [], leftOut: p.leftOut ?? [] },
  };
}

/** An option that only says what it changes, as it is drawn. */
function changed(today: PreviewData, x: PreviewChange): Mockup {
  const was = wholePreview(today);
  const swap = (list: Mockup['parts'], own?: Part[]) => list.map((p) => own?.find((o) => o.name === p.name) ?? p);
  const base = { width: was.width, ...(x.note ? { note: x.note } : {}) };
  if (!was.view) {
    const states = swap(was.parts, x.states?.map(partOf));
    return { ...base, css: join(was.css, x.change), states, parts: states, simulated: simulatedIn(states), ...(was.leftOut ? { leftOut: was.leftOut } : {}) };
  }
  const own = (x.sections ?? []).map(partOf);
  const all = [...swap(was.parts, own), ...own.filter((o) => !was.parts.some((p) => p.name === o.name))];
  // in "order", a section that is still to come is left out until it does
  const parts = x.order ? x.order.flatMap((n) => all.find((p) => p.name === n) ?? []) : all;
  return {
    ...base,
    css: join(was.css, x.change, ...(x.sections ?? []).map((s) => s.css)),
    states: [{ name: 'View', html: viewHtml(parts) }],
    parts,
    simulated: simulatedIn(parts),
    view: { ...was.view, sections: names(parts) },
  };
}

const look = (p: Mockup) => JSON.stringify([p.width, p.css.trim(), p.states.map((s) => [s.name, s.html])]);
/** Which mockups look like today's. Said again once the changes that the developer saved are drawn: they may make two alike, or tell them apart. */
export function markSame(all: Record<string, Mockup>): Record<string, Mockup> {
  const now = all.today && look(all.today);
  return Object.fromEntries(Object.entries(all).map(([tab, { same: _, ...m }]) => [tab, now !== undefined && tab !== 'today' && look(m) === now ? { ...m, same: true } : m]));
}

/** Every tab as a whole mockup. The tabs were validated already. */
export function wholePreviews(tabs: Record<string, unknown>): Record<string, Mockup> {
  const today = tabs.today as PreviewData | undefined;
  return markSame(
    Object.fromEntries(
      Object.entries(tabs).flatMap(([tab, x]): [string, Mockup][] => (isChange(x) && !today ? [] : [[tab, isChange(x) ? changed(today!, x) : wholePreview(x as PreviewData)]]))
    )
  );
}

/** The mockups of a block, by tab ("" without tabs). */
export const mockupsOf = (b: { data?: unknown; perOption?: Record<string, unknown> }): Record<string, Mockup> =>
  b.perOption ? wholePreviews(b.perOption) : { '': wholePreview(b.data as PreviewData) };

/** What the page needs to know of a mockup: its documents come on their own. `rev` changes when they do. */
export const pageMockup = ({ css, parts, states, ...m }: Mockup) => ({
  ...m,
  states: states.map(({ name }) => ({ name })),
  dark: /\.dark\b/.test(css),
  rev: createHash('sha1').update(JSON.stringify([m.width, css, states])).digest('hex').slice(0, 12),
});

// ---------- an entire view, in parts ----------

/** The sections the agent said would follow and has not sent. */
export const sectionsOwed = (b: { data?: unknown; perOption?: Record<string, unknown> }): string[] => [
  ...new Set((b.perOption ? Object.values(b.perOption) : [b.data]).flatMap((x) => (x as PreviewData | undefined)?.more ?? [])),
];

/**
 * One element of an option's mockup changed, and nothing else on the page: not the other options, nor other elements that
 * share its classes. An option that only says what it changes gets its own copy of that state or section.
 */
export function changeElement(tabs: Record<string, unknown>, loc: Locator, change: { html?: string; css?: string }, rules = ''): { tabs: Record<string, unknown>; renumbered: Renumbered } | { error: string } {
  if (loc.tab === 'today') return { error: 'it is in "today", which shows the project as it is. Change it in an option instead (ask which, if it is not clear), or fix "today" with editBlocks if it is not like the project' };
  const m = ('' in tabs ? { '': wholePreview(tabs[''] as PreviewData) } : wholePreviews(tabs))[loc.tab];
  const part = m?.parts.find((p) => p.name === loc.part);
  const marks = [...JSON.stringify(tabs).matchAll(/data-rb=\\"e(\d+)/g)].map((x) => Number(x[1]));
  const r = part && editElement(part.html, loc, change, `e${Math.max(0, ...marks) + 1}`);
  if (!r) return { error: 'that element is no longer in the mockup: ask the developer to point at it again' };
  const was = tabs[loc.tab] as PreviewData & PreviewChange;
  const key = m!.view ? 'sections' : 'states';
  const list = [...(was[key] ?? [])] as { name: string; html: string }[];
  const i = list.findIndex((x) => x.name === loc.part);
  const own = { ...partOf(part), ...list[i], name: loc.part, html: r.html.trim() || '<!-- -->' };
  if (i < 0) list.push(own);
  else list[i] = own;
  const styles = isChange(was) ? 'change' : 'css';
  return { tabs: { ...tabs, [loc.tab]: { ...was, [key]: list, ...(r.css || rules ? { [styles]: join(was[styles], rules, r.css) } : {}) } }, renumbered: r.renumbered };
}

const SectionsPart = z.strictObject({
  sections: Sections.optional(),
  change: Css.optional(),
  css: Css.optional(),
  order: SectionNames.min(1).optional(),
  note: z.string().max(140).optional(),
});

/**
 * More sections for the views of a block, or new versions of some: a section with a name that is there replaces it.
 * Returns every tab as it will be; the caller checks them as it does any block.
 */
export function addSections(
  now: { data?: unknown; perOption?: Record<string, unknown> },
  entry: { data?: unknown; perOption?: Record<string, unknown>; more?: string[]; leftOut?: string[] },
  optionIds: string[]
): { tabs: Record<string, unknown> } | { error: string } {
  const tabs: Record<string, unknown> = { ...(now.perOption ?? { '': now.data }) };
  const main = 'today' in tabs ? 'today' : Object.keys(tabs)[0]!; // the tab that says what is to come, for all of them
  if (!(tabs[main] as PreviewData).sections) return { error: 'it shows a component in states, not an entire view: change it with editBlocks' };
  if (now.perOption && entry.data !== undefined) return { error: `it has a tab per option: send perOption (${Object.keys(tabs).join(', ')})` };
  if (!now.perOption && entry.perOption) return { error: 'it has no tabs: send data' };
  const given: [string, unknown][] = entry.perOption ? Object.entries(entry.perOption) : entry.data !== undefined ? [['', entry.data]] : [];
  if (!given.length && !entry.leftOut?.length) return { error: 'no sections in it' };
  const owed = sectionsOwed(now);
  const sent = new Set<string>();
  for (const [tab, x] of given) {
    if (tab && tab !== 'today' && !optionIds.includes(tab)) return { error: `"${tab}" is not an option id (or "today")` };
    const r = SectionsPart.safeParse(x);
    if (!r.success) return { error: r.error.issues.map((i) => [tab, ...i.path.map(String)].filter(Boolean).join('.') + `: ${i.message}`).join('; ') };
    const { sections = [], change, css, order, note } = r.data;
    const was = (tabs[tab] ?? {}) as PreviewData & PreviewChange;
    if (tab === 'today' && !tabs.today) return { error: 'the block has no "today"' };
    const list = [...(was.sections ?? [])];
    for (const s of sections) {
      sent.add(s.name);
      const i = list.findIndex((y) => y.name === s.name);
      if (i < 0) list.push(s);
      else list[i] = s;
    }
    const more = join(change, css);
    const styles = isChange(was) ? 'change' : 'css';
    if (order && !isChange(was)) return { error: `${tab || 'data'}: "order" is for an option that only says what it changes` };
    tabs[tab] = {
      ...was,
      ...(list.length ? { sections: list } : {}),
      ...(more ? { [styles]: join((was as Record<string, unknown>)[styles] as string | undefined, more) } : {}),
      ...(order ? { order } : {}),
      ...(note ? { note } : {}),
    };
  }
  const { more = owed.filter((n) => !sent.has(n)) } = entry;
  const leftOut = [...new Set([...((tabs[main] as PreviewData).leftOut ?? []), ...(entry.leftOut ?? [])])].filter((n) => !sent.has(n));
  const lost = owed.filter((n) => !sent.has(n) && !more.includes(n) && !leftOut.includes(n));
  if (lost.length) return { error: `you said that ${quoted(lost)} would follow: send it, keep it in "more", or name it in "leftOut" so that the page says it is not drawn` };
  for (const [tab, x] of Object.entries(tabs)) {
    const { more: _, leftOut: __, ...rest } = x as PreviewData;
    tabs[tab] = tab === main ? { ...rest, ...(more.length ? { more: more.filter((n) => !sent.has(n) && !leftOut.includes(n)) } : {}), ...(leftOut.length ? { leftOut } : {}) } : rest;
  }
  return { tabs };
}

// ---------- the project's images and fonts ----------

const CSS_URL = /url\(\s*("[^"]*"|'[^']*'|[^)\s]*)\s*\)/gi;
const IMAGE_TAG = /<(?:img|image|input|source|video)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
const IMAGE_REF = /(\s(?:src|poster|href|xlink:href)\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi;
const bare = (s: string) => s.replace(/^(["'])(.*)\1$/s, '$2').trim();
const isFile = (ref: string) => ref !== '' && !/^(data:|#)/i.test(ref);

/** Swap every reference to a file. Base64 has no quotes, spaces or parentheses, so what goes in cannot end a string. */
const swapCss = (css: string, to: (ref: string) => string) => css.replace(CSS_URL, (all, ref: string) => (isFile(bare(ref)) ? `url(${to(bare(ref))})` : all));
const swapHtml = (html: string, to: (ref: string) => string) =>
  swapCss(html, to).replace(IMAGE_TAG, (tag) => tag.replace(IMAGE_REF, (all, attr: string, ref: string) => (isFile(bare(ref)) ? `${attr}"${to(bare(ref))}"` : all)));

const MAX_MEDIA = 40; // different files in one mockup
const MAX_MEDIA_CHARS = 24_000_000; // what they add to its document, each as often as it is used

type Parts = { css?: unknown; change?: unknown; states?: unknown; sections?: unknown };
async function readMedia(root: string, p: Parts): Promise<{ to: (ref: string) => string; errors: string[] }> {
  const used: string[] = [];
  const note = (ref: string) => (used.push(ref), '');
  const pieces = [p.states, p.sections].flatMap((list) => (Array.isArray(list) ? list : []) as { html?: unknown; css?: unknown }[]);
  for (const css of [p.css, p.change, ...pieces.map((s) => s?.css)]) if (typeof css === 'string') swapCss(css, note);
  for (const s of pieces) if (typeof s?.html === 'string') swapHtml(s.html, note);
  const all = [...new Set(used)];
  const refs = all.slice(0, MAX_MEDIA);
  const found = new Map(await Promise.all(refs.map(async (ref) => [ref, await readProjectMedia(root, ref)] as const)));
  const errors = [...found].flatMap(([ref, r]) => (r.ok ? [] : [`${ref}: ${r.error}`]));
  if (all.length > MAX_MEDIA) errors.push(`${all.length} files in one mockup: at most ${MAX_MEDIA}`);
  const size = used.reduce((n, ref) => n + (found.get(ref)?.uri?.length ?? 0), 0);
  if (size > MAX_MEDIA_CHARS) errors.push('the images are too heavy together: use fewer, or smaller ones of the project');
  return { to: (ref) => (size > MAX_MEDIA_CHARS ? undefined : found.get(ref)?.uri) ?? 'data:,', errors };
}

/** One state of a mockup with its files put in. What is not there any more is left out. */
export async function withMedia(p: Pick<Mockup, 'width' | 'css' | 'states'>, state: number, root: string): Promise<Pick<Mockup, 'width' | 'css' | 'states'> | undefined> {
  const s = p.states[state];
  if (!s) return undefined;
  const { to } = await readMedia(root, { css: p.css, states: [s] });
  return { width: p.width, css: swapCss(p.css, to), states: [{ name: s.name, html: swapHtml(s.html, to) }] };
}

/** The files that the previews somewhere in `input` (what the agent sent) name and the project does not have. */
export async function mediaErrors(input: unknown, root: string): Promise<string[]> {
  const parts: Parts[] = [];
  const visit = (x: unknown): void => {
    if (!x || typeof x !== 'object') return;
    const b = x as { kind?: unknown; data?: unknown; perOption?: unknown };
    if ('ref' in x) return void parts.push({ states: [x] }); // an element (editElements)
    if ('focusId' in x) {
      // one element in several options, or the options of the decision of its tab (src/tab-decision.ts)
      const { options, styles } = x as { options?: unknown; styles?: unknown };
      const of = (y: { perOption?: unknown }) => (y.perOption && typeof y.perOption === 'object' ? Object.values(y.perOption) : []);
      const each = Array.isArray(options) ? options.flatMap((o) => [o, ...of(o)]) : of(b).length ? of(b) : [x];
      return void parts.push({ css: styles, states: each });
    }
    if (b.kind === 'preview' || (b.kind === undefined && 'block' in x)) parts.push(...[b.data, ...(b.perOption && typeof b.perOption === 'object' ? Object.values(b.perOption) : [])].filter((p): p is Parts => !!p && typeof p === 'object'));
    else Object.values(x).forEach(visit);
  };
  visit(input);
  const errors = await Promise.all(parts.map(async (p) => (await readMedia(root, p)).errors));
  return [...new Set(errors.flat())];
}

/** Does something in `input` (what the agent sent) list simulated components without the warning in the language of the view? */
export function lacksWarning(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false;
  const { simulated } = input as { simulated?: unknown };
  if (Array.isArray(simulated) && simulated.length && !simulated.some((x) => typeof x?.warning === 'string' && x.warning.trim())) return true;
  return Object.values(input).some(lacksWarning);
}

/**
 * No scripts, no network, no forms, and only our own page may frame it. `allow-same-origin` lets that page measure the
 * mockup; without `allow-scripts` it gives the mockup itself nothing.
 */
export const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-same-origin";

export const mediaProblem = (errors: string[]) =>
  `Files used in a preview: ${errors.slice(0, 6).join('; ')}${errors.length > 6 ? '…' : ''}. Only images and fonts of the project can be shown. If one lives elsewhere (a CMS, a CDN), use the closest one of the project, or a stand-in in CSS or inline SVG if there is none, and list it in "simulated" of its state or section.`;

// The frame is as high as the mockup, so vh cannot go by it: it goes by the window the reader would have (ui/preview.js).
const VH = /(?<![\w.#[-])(-?(?:\d+\.\d+|\.\d+|\d+))[sld]?vh\b/gi;
const windowHeights = (css: string) =>
  css
    .split(/(url\([^)]*\))/i)
    .map((part, i) => (i % 2 ? part : part.replace(VH, 'calc($1 * var(--rb-vh))')))
    .join('');

/** One state of a mockup, as a document. The page adds the class "dark" to <html> for the dark theme. */
export function previewDocument(p: Pick<Mockup, 'width' | 'css' | 'states'>, state: number, language = 'en'): string | undefined {
  const s = p.states[state];
  if (!s) return undefined;
  // each element says which one of the source it is, for the context picker (ui/picker.js)
  // links lead nowhere: following one would only empty the frame
  const html = annotate(s.html)
    .replace(/(<a\b[^>]*?\s(?:xlink:)?href\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi, '$1"#"')
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/gi, windowHeights);
  const full = p.width === 'full';
  return (
    `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>Mockup</title><style>` +
    'html{color-scheme:light;overflow:hidden}html.dark{color-scheme:dark}*,*::before,*::after{box-sizing:border-box}' +
    // a hand where a drag moves the view (ui/preview.js); links and buttons keep the pointer of their own
    'html.rb-can-pan{cursor:grab}html.rb-is-panning,html.rb-is-panning *{cursor:grabbing!important}' +
    'html{--rb-vh:9px}@media(max-width:600px){html{--rb-vh:8.12px}}' +
    // an entrance animation has ended already: the mockup shows the component at rest, also when it is saved as an image
    '*,*::before,*::after{animation-delay:-60s!important}' +
    `body{margin:0;padding:${full ? 0 : 24}px;font-family:system-ui,sans-serif}#component{width:${full ? '100%' : `${p.width}px`};max-width:100%;margin:0 auto}` +
    `</style><style>${windowHeights(p.css)}</style></head><body><div id="component">${html}</div></body></html>`
  );
}
