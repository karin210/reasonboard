import * as z from 'zod/v4';
import { BLOCKS, blockSchema, BUILTIN_KINDS, type BlockKind } from './blocks.js';
import { formatIssues, Id } from './common.js';
import { blockAt, isItemKind, labelOf, placeOf, sameText, type ItemKind, type Place, type Placed, type Sections, type Spot } from './items.js';
import { mockupsOf, previewTabsIssue, type Mockup } from './preview.js';
import { activeOptions, isRemoved, onRemovedPage, visibleBlock } from './options.js';
import { CriterionItem, StoredRequest, MAX_CRITERIA, type DecisionRequest, type BlockPage, type ContinueDecision } from './schema.js';
import type { PendingDecision, Reference } from './store.js';

// Changing a block from the discussion: the developer points at it (or names it) and asks, and the agent sends that one
// block again, whole, with editBlocks. It keeps its place and its kind, and the page draws only that block again.
// A block is named by its address: "decision/1.0" (section 1, block 0), "dive:jotai/0.1", "tab:f1.1/0.0" (the decision of
// the tab of one component), "comparison" or "diagram".

export type Edit = ContinueDecision['editBlocks'][number];

/** What a tab was about at some point: its decision, by id. */
const tabDecision = (d: PendingDecision, id: string) => d.focuses.flatMap((f) => f.decisions).find((t) => t.id === id);
export const pageSections = (d: PendingDecision, page: BlockPage): Sections =>
  (page.kind === 'decision' ? d.request.overview : page.kind === 'tab' ? tabDecision(d, page.id)?.sections : d.dives.find((x) => x.optionId === page.optionId)?.data?.sections) ?? [];
/** The page in an address. */
const pageKey = (page: BlockPage) => (page.kind === 'dive' ? `dive:${page.optionId}` : page.kind === 'tab' ? `tab:${page.id}` : 'decision');
export const samePage = (a: BlockPage, b: BlockPage) => pageKey(a) === pageKey(b);
export const sameBlock = (a: Omit<Spot, 'kind'>, b: Omit<Spot, 'kind'>) => samePage(a.page, b.page) && a.section === b.section && a.block === b.block;
/** The criteria the developer compares by: without the ones they took off, and with their weights. */
export const activeCriteria = (d: PendingDecision) => d.request.criteria.filter((c) => !d.removedCriteria.includes(c.id));

const isBuiltin = (kind: string) => (BUILTIN_KINDS as readonly string[]).includes(kind);
export const addressOf = (at: Omit<Spot, 'kind'>) => `${pageKey(at.page)}/${at.section}.${at.block}`;

export function parseAddress(address: string): Omit<Spot, 'kind'> | undefined {
  const m = /^(?:decision|dive:([a-z0-9-]+)|tab:(f\d{1,2}\.\d))\/(\d{1,2})\.(\d)$/.exec(address);
  return m ? { page: m[1] ? { kind: 'dive', optionId: m[1] } : m[2] ? { kind: 'tab', id: m[2] } : { kind: 'decision' }, section: Number(m[3]), block: Number(m[4]) } : undefined;
}

const hasDiagram = (d: PendingDecision) =>
  (!!d.request.currentTopology || activeOptions(d).some((o) => o.topology)) && (d.showDiagram || !!d.request.overview?.some((sec) => sec.blocks.some((b) => b.kind === 'diagram')));

/** The blocks on a page that can be changed: address, kind and title, one per line. */
export function blockList(d: PendingDecision, page: BlockPage): string {
  const lines = pageSections(d, page).flatMap((sec, section) =>
    sec.blocks.flatMap((b, block) => (isBuiltin(b.kind) ? [] : [`${addressOf({ page, section, block })} ${b.kind} "${b.title ?? sec.title}"`]))
  );
  if (page.kind === 'decision') {
    if (d.request.criteria.length) lines.push('comparison');
    if (hasDiagram(d)) lines.push('diagram');
  }
  return lines.join('; ');
}

/** What a list block (metrics, risks) holds by tab ("" without tabs): the agent's items and the ones the developer added, apart from those they took off. */
function listsIn(d: PendingDecision, at: Omit<Spot, 'kind'>, b: { kind: string; data?: unknown; perOption?: Record<string, unknown> }) {
  const kind = b.kind as ItemKind;
  const added = d.itemRequests.filter((x) => x.items && sameBlock(x.at, at));
  const isRemoved = (item: unknown) => d.removedItems.some((x) => sameBlock(x.at, at) && sameText(x.label, labelOf(kind, item)));
  const tabs: [string, unknown][] = b.perOption ? Object.entries(b.perOption) : [['', b.data]];
  return {
    added,
    tabs: Object.fromEntries(
      tabs.map(([tab, data]) => {
        const all = [...(data as unknown[])];
        for (const x of added) {
          const item = x.items![tab] ?? x.items![''];
          if (item && !all.some((y) => sameText(labelOf(kind, y), labelOf(kind, item)))) all.push(item);
        }
        return [tab, { shown: all.filter((x) => !isRemoved(x)), removed: all.filter(isRemoved) }];
      })
    ),
  };
}

/** A block as the developer sees it now, in the shape editBlocks takes. */
function currentData(d: PendingDecision, address: string): { kind: string; data?: unknown; perOption?: Record<string, unknown> } | undefined {
  if (address === 'comparison') {
    const data = activeCriteria(d).map((c) => ({
      ...c,
      scores: Object.fromEntries(activeOptions(d).flatMap((o) => o.scores.filter((s) => s.criterionId === c.id).map(({ criterionId, ...s }) => [o.id, s]))),
    }));
    return data.length ? { kind: 'comparison', data } : undefined;
  }
  if (address === 'diagram') {
    if (!hasDiagram(d)) return undefined;
    const { currentTopology } = d.request;
    const options = activeOptions(d);
    return { kind: 'diagram', perOption: { ...(currentTopology ? { today: currentTopology } : {}), ...Object.fromEntries(options.flatMap((o) => (o.topology ? [[o.id, o.topology]] : []))) } };
  }
  const at = parseAddress(address);
  const b = at && pageSections(d, at.page)[at.section]?.blocks[at.block];
  if (!b || isBuiltin(b.kind)) return undefined;
  if (!isItemKind(b.kind)) return { kind: b.kind, ...(b.perOption ? { perOption: b.perOption } : { data: b.data }) };
  const shown = Object.fromEntries(Object.entries(listsIn(d, at, b).tabs).map(([tab, x]) => [tab, x.shown]));
  return { kind: b.kind, ...(b.perOption ? { perOption: shown } : { data: shown[''] }) };
}

/** The address of the block a reference points at, if it points at one. */
export function pointedBlock(d: PendingDecision, r: Reference): string | undefined {
  const t = r.target;
  const address = t?.type === 'block' ? addressOf(t) : t?.type === 'comparison' || t?.type === 'diagram' ? t.type : undefined;
  return address && currentData(d, address) ? address : undefined;
}

/** What a block shows in one of its tabs ("" without tabs). */
export function blockContent(d: PendingDecision, address: string, tab: string): { kind: string; data: unknown } | undefined {
  const at = parseAddress(address);
  const b = at && pageSections(d, at.page)[at.section]?.blocks[at.block];
  if (!b) return undefined;
  if (b.kind === 'preview') {
    const m = mockupsOf(b);
    return Object.hasOwn(m, tab) ? { kind: b.kind, data: m[tab] } : undefined;
  }
  const tabs = b.perOption;
  const data = tabs ? (Object.hasOwn(tabs, tab) ? tabs[tab] : undefined) : b.data;
  return data === undefined ? undefined : { kind: b.kind, data };
}

/** The mockups of a preview, by tab, without the options taken off the page. */
export function mockupsAt(d: PendingDecision, at: Omit<Spot, 'kind'> | undefined): Record<string, Mockup> | undefined {
  const b = at && !onRemovedPage(d, at.page) && blockAt(pageSections(d, at.page), at);
  return b && b.kind === 'preview' ? Object.fromEntries(Object.entries(mockupsOf(b)).filter(([tab]) => !isRemoved(d, tab))) : undefined;
}

/** The previews of the decision, wherever they are: their address and what they hold. */
export const previewsIn = (d: PendingDecision) =>
  [{ kind: 'decision' as const }, ...d.dives.filter((x) => !isRemoved(d, x.optionId)).map((x) => ({ kind: 'dive' as const, optionId: x.optionId }))].flatMap((page) =>
    pageSections(d, page).flatMap((sec, section) => sec.blocks.flatMap((b, block) => (b.kind === 'preview' ? [{ address: addressOf({ page, section, block }), b }] : [])))
  );

/** What a block holds, by tab ("" without tabs), for a change to one piece of it. */
export function tabsAt(d: PendingDecision, address: string): Record<string, unknown> | undefined {
  const now = currentData(d, address);
  return now?.kind === 'preview' ? (now.perOption ?? { '': now.data }) : undefined;
}

const MAX_CURRENT = 12_000; // characters: past this, the agent works from what it sent
export function currentText(d: PendingDecision, address: string): { kind: string; text: string } | undefined {
  const all = currentData(d, address);
  if (!all) return undefined;
  const now = parseAddress(address)?.page.kind === 'tab' ? all : visibleBlock(d, all); // a tab compares options of its own
  if (!now) return { kind: all.kind, text: '(only about an option that the developer took off the page)' };
  const text = JSON.stringify(now.perOption ? { perOption: now.perOption } : { data: now.data });
  return { kind: now.kind, text: text.length > MAX_CURRENT ? '(long: as you last sent it)' : text };
}

export const COMPARISON_FORMAT =
  'the criteria to show, in order: [{"id":"<of an existing one; leave it out for a new one>","name":"...","description":"...","weight":3,"scores":{"<optionId>":{"score":4,"note":"..."}}}]. ' +
  'A new one scores every option; on an existing one, what you leave out stays as it is (leave weight out unless they asked to change it); one you leave out of the list is taken off';
/** The same for a page that has none yet (src/sections.ts). */
export const COMPARISON_DATA = '[{"id":"cost","name":"...","description":"...","weight":3,"scores":{"<optionId>":{"score":4,"note":"..."}}}], at most 8, every option scored 1-5';
export const DIAGRAM_FORMAT = 'perOption with only the views that change: {"today":{"nodes":[...],"edges":[...]},"<optionId>":{"nodes":[...],"edges":[...],"removeNodes":[...],"removeEdges":[...]}}, as in request_decision';
export const formatOf = (kind: string) => (kind === 'comparison' ? COMPARISON_FORMAT : kind === 'diagram' ? DIAGRAM_FORMAT : BLOCKS[kind as BlockKind].spec);

const NO_FIT = 'If what the developer asked for does not fit this block, send no edit and tell them why in the answer';

export const EditedCriteria = z
  .array(CriterionItem.extend({ id: Id.optional(), weight: z.number().int().min(1).max(5).optional(), scores: CriterionItem.shape.scores.default({}) }))
  .min(1);

export interface PreparedEdit {
  address: string;
  threadId?: string; // the question it answers; none for the rest of a view, or the tab of a new option
  at?: Placed<Spot>; // not for the comparison and the diagram
  label?: string;
  commit: () => void;
}

/**
 * Check an edit against the block it changes. Nothing changes until `commit`. `request`: with this reply's revisions.
 * `optionsOf`: the options that a page compares, with this reply's too.
 */
export function prepareEdit(d: PendingDecision, e: Edit, request: DecisionRequest, replaced: (page: BlockPage) => boolean, optionsOf: (page: BlockPage) => string[]): PreparedEdit | { error: string } {
  const where = `editBlocks "${e.block}"`;
  const now = currentData(d, e.block);
  const spot = parseAddress(e.block);
  if (!now) return { error: `${where}: there is no such block. On that page: ${blockList(d, spot?.page ?? { kind: 'decision' }) || 'none'}` };
  if (now.kind !== e.kind) return { error: `${where} is a ${now.kind} block, not ${e.kind}, and a block keeps its kind. ${NO_FIT}` };
  if (e.data === undefined && !e.perOption && e.title === undefined && !e.sectionTitle) return { error: `${where}: nothing to change; send data, perOption, title or sectionTitle` };
  if (e.data !== undefined && e.perOption) return { error: `${where}: send data or perOption, not both` };
  if (now.perOption && e.data !== undefined) return { error: `${where} has a tab per option: send perOption with the tabs that change (${Object.keys(now.perOption).join(', ')})` };
  if (!now.perOption && e.perOption) return { error: `${where} has no tabs: send data. ${NO_FIT}` };
  if (!spot) {
    if (e.title !== undefined || e.sectionTitle) return { error: `${where}: its title cannot change here` };
    return e.block === 'comparison' ? prepareComparison(d, e, where, request) : prepareDiagram(d, e, where, request);
  }

  if (replaced(spot.page)) return { error: `${where}: this same call sends that whole page again. Send only the edit` };
  const sections = pageSections(d, spot.page);
  const b = blockAt(sections, spot)!;
  const kind = b.kind as BlockKind;
  const optionIds = optionsOf(spot.page);
  const edited: Record<string, unknown> = {};
  for (const [tab, data] of e.perOption ? Object.entries(e.perOption) : e.data !== undefined ? [['', e.data] as const] : []) {
    if (tab && tab !== 'today' && !optionIds.includes(tab)) return { error: `${where}: "${tab}" is not an option id (or "today")` };
    const r = blockSchema(kind, tab, data).safeParse(data);
    if (!r.success) return { error: `${formatIssues(r.error.issues, `${where}.${tab ? `perOption.${tab}` : 'data'}`).slice(0, 8).join('; ')}\nFormat of ${kind}: ${BLOCKS[kind].spec}\n${NO_FIT}` };
    edited[tab] = r.data;
  }

  let content: Record<string, unknown> = { ...(b.perOption ?? { '': b.data }), ...edited };
  const odd = kind === 'preview' && b.perOption ? previewTabsIssue(content) : undefined;
  if (odd) return { error: `${where}.perOption.${odd.tab}: ${odd.message}` };
  let baked: string[] = [];
  let sent: string[] = [];
  // In a list, what the developer added becomes part of the block (the agent saw it and sent it back, or left it out
  // because they asked), and what they took off stays off, there to be put back, unless the edit brings it back.
  if (isItemKind(kind) && Object.keys(edited).length) {
    const lists = listsIn(d, spot, b);
    const names = (list: unknown[]) => list.map((x) => labelOf(kind, x));
    content = {};
    for (const tab of new Set([...Object.keys(lists.tabs), ...Object.keys(edited)])) {
      const list = (edited[tab] as unknown[] | undefined) ?? lists.tabs[tab]!.shown;
      const off = (lists.tabs[tab]?.removed ?? []).filter((x) => !names(list).some((l) => sameText(l, labelOf(kind, x))));
      content[tab] = [...list, ...off].slice(0, Math.max(list.length, MAX_LIST));
    }
    sent = Object.values(edited).flatMap((list) => names(list as unknown[]));
    baked = lists.added.map((x) => x.id);
  }

  const at = placeOf(sections, { ...spot, kind })!;
  const title = e.title === undefined ? b.title : e.title || undefined;
  const sectionTitle = e.sectionTitle ?? at.sectionTitle;
  return {
    address: e.block,
    threadId: e.threadId,
    at: { ...at, sectionTitle, title },
    label: title ?? sectionTitle,
    commit() {
      const swap = <T extends Sections>(list: T) =>
        list.map((sec, i) => {
          if (i !== spot.section) return sec;
          const blocks = sec.blocks.map((x, j) => {
            if (j !== spot.block) return x;
            const { title: _, ...rest } = x;
            return { ...rest, ...(title ? { title } : {}), ...(b.perOption ? { perOption: content } : { data: content[''] }) };
          });
          return { ...sec, title: sectionTitle, blocks };
        }) as unknown as T;
      if (spot.page.kind === 'decision') d.request = { ...d.request, overview: swap(d.request.overview!) };
      else if (spot.page.kind === 'tab') {
        const { id } = spot.page;
        d.focuses = d.focuses.map((f) => ({ ...f, decisions: f.decisions.map((t) => (t.id === id ? { ...t, sections: swap(t.sections!) } : t)) }));
      } else {
        const { optionId } = spot.page;
        const dive = d.dives.find((x) => x.optionId === optionId)!;
        dive.data = { ...dive.data!, sections: swap(dive.data!.sections) }; // readyAt stays: the rest of the page is not drawn again
      }
      d.itemRequests = d.itemRequests.filter((x) => !baked.includes(x.id));
      d.removedItems = d.removedItems.filter((x) => !(sameBlock(x.at, spot) && sent.some((l) => sameText(l, x.label))));
      // what remembers a block by its titles goes by the new ones
      mapPlaces(d, (p) => (!samePage(p.page, spot.page) || p.section !== spot.section ? p : { ...p, sectionTitle, ...(p.block === spot.block ? { title } : {}) }));
    },
  };
}
const MAX_LIST = 20; // what the schema of a list block takes

function prepareComparison(d: PendingDecision, e: Edit, where: string, request: DecisionRequest): PreparedEdit | { error: string } {
  const r = EditedCriteria.safeParse(e.data);
  if (!r.success) return { error: `${formatIssues(r.error.issues, `${where}.data`).slice(0, 8).join('; ')}\nFormat: ${COMPARISON_FORMAT}\n${NO_FIT}` };
  const { criteria, options } = request;
  const optionIds = options.map((o) => o.id);
  const taken = [...criteria];
  const seen = new Set<string>();
  const list: { c: (typeof criteria)[number]; scores: (typeof r.data)[number]['scores'] }[] = [];
  for (const { id, scores, ...x } of r.data) {
    if (id && !criteria.some((c) => c.id === id)) return { error: `${where}: "${id}" is not a criterion id (${criteria.map((c) => c.id).join(', ')}); leave id out for a new one` };
    const old = criteria.find((c) => (id ? c.id === id : sameText(c.name, x.name)));
    const stray = Object.keys(scores).find((o) => !optionIds.includes(o));
    if (stray) return { error: `${where}: "${stray}" is not an option id (${optionIds.join(', ')})` };
    const missing = old ? [] : optionIds.filter((o) => !scores[o] && !isRemoved(d, o));
    if (missing.length) return { error: `${where}: "${x.name}" is new, so score every option: missing ${missing.join(', ')}` };
    const c = { ...(old ?? { id: freeId('added', taken), weight: 3 }), ...Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) } as (typeof criteria)[number];
    if (seen.has(c.id) || list.some((y) => sameText(y.c.name, c.name))) return { error: `${where}: "${c.name}" is there twice` };
    seen.add(c.id);
    if (!old) taken.push(c);
    list.push({ c, scores });
  }
  const off = criteria.filter((c) => !seen.has(c.id)); // kept with their scores, so the developer can put them back
  if (list.length + off.length > MAX_CRITERIA) return { error: `${where}: at most ${MAX_CRITERIA} criteria, the ones taken off included (${list.length + off.length}). ${NO_FIT}` };
  return {
    address: 'comparison',
    threadId: e.threadId,
    commit() {
      for (const { c } of list) if (!criteria.some((x) => x.id === c.id)) d.agentWeights[c.id] = c.weight;
      d.removedCriteria = off.map((c) => c.id);
      d.request = {
        ...d.request,
        criteria: [...list.map((x) => x.c), ...off],
        options: d.request.options.map((o) => {
          const sent = list.flatMap(({ c, scores }) => (scores[o.id] ? [{ criterionId: c.id, ...scores[o.id]! }] : []));
          return { ...o, scores: [...o.scores.filter((s) => !sent.some((x) => x.criterionId === s.criterionId)), ...sent] };
        }),
      };
    },
  };
}

function prepareDiagram(d: PendingDecision, e: Edit, where: string, request: DecisionRequest): PreparedEdit | { error: string } {
  const { today, ...views } = e.perOption!;
  const stray = Object.keys(views).find((id) => !request.options.some((o) => o.id === id));
  if (stray) return { error: `${where}: "${stray}" is not an option id (or "today")` };
  const r = StoredRequest.safeParse({
    ...request,
    ...(today === undefined ? {} : { currentTopology: today }),
    options: request.options.map((o) => (views[o.id] === undefined ? o : { ...o, topology: views[o.id] })),
  });
  if (!r.success) return { error: `${formatIssues(r.error.issues, where).slice(0, 8).join('; ')}\nFormat: ${DIAGRAM_FORMAT}\n${NO_FIT}` };
  return {
    address: 'diagram',
    threadId: e.threadId,
    commit() {
      const drawn = new Map(r.data.options.map((o) => [o.id, o.topology]));
      d.request = { ...d.request, currentTopology: r.data.currentTopology, options: d.request.options.map((o) => ({ ...o, topology: drawn.get(o.id) })) };
    },
  };
}

/** Everything that remembers a block by its place, moved by `fn` (undefined: that block is gone). */
export function mapPlaces(d: PendingDecision, fn: <T extends Placed<Spot>>(p: T) => T | undefined): void {
  const move = <T extends { at: Place }>(list: T[]): T[] =>
    list.flatMap((x) => {
      const at = fn(x.at);
      return at ? [{ ...x, at }] : [];
    });
  d.itemRequests = move(d.itemRequests);
  d.removedItems = move(d.removedItems);
  d.edits = d.edits.map((x) => (x.at ? { ...x, at: fn(x.at) } : x));
  d.focuses = d.focuses.map((x) => (x.at ? { ...x, at: fn(x.at) } : x));
  for (const t of d.threads)
    for (const m of t.messages) {
      if (m.references?.some((r) => r.target?.type === 'block')) m.references = m.references.map((r) => (r.target?.type === 'block' ? { ...r, target: fn(r.target) } : r));
      if (m.screen) m.screen = m.screen.flatMap((x) => (x.block ? (fn(x.block) ? [{ ...x, block: fn(x.block)! }] : []) : [x]));
    }
}

export function freeId(wanted: string, taken: { id: string }[]): string {
  let id = wanted;
  for (let n = 2; taken.some((x) => x.id === id); n++) id = `${wanted}-${n}`;
  return id;
}
