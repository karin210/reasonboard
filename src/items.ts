import type * as z from 'zod/v4';
import { BLOCKS } from './blocks.js';
import { formatIssues } from './common.js';
import { CriterionItem as CriterionSchema, type BlockTarget, type ContinueDecision, type MessagePage } from './schema.js';

// Blocks that are lists the developer can add to and remove from (metrics, risks). What they add and remove is kept
// beside the agent's data, never in it: the page puts the two together, so an overview or a deep dive the agent sends
// again loses none of it. Blocks have no ids: they are found by where they are, and followed when a page is replaced.

type CriterionItem = z.infer<typeof CriterionSchema>;

/** The kinds, and the field that names an item in each. */
export const ITEM_LABEL = { metrics: 'label', risks: 'risk' } as const;
export type ItemKind = keyof typeof ITEM_LABEL;
export const isItemKind = (kind: string): kind is ItemKind => Object.hasOwn(ITEM_LABEL, kind);

export interface ItemList {
  kind: string;
  title?: string;
  data?: unknown;
  perOption?: Record<string, unknown>;
}
export type Sections = { title: string; blocks: ItemList[] }[];

export interface Spot {
  page: MessagePage;
  section: number;
  block: number;
  kind: string;
}
/** Where a block is, and what it was there: enough to find it again. */
export type Placed<T extends Spot> = T & { sectionTitle: string; title?: string };
export type Place = Placed<BlockTarget>;

/** The block the page is pointing at, or undefined if the page is out of date. */
export function placeOf<T extends Spot>(sections: Sections, t: T): Placed<T> | undefined {
  const sec = sections[t.section];
  const b = sec?.blocks[t.block];
  return b && b.kind === t.kind ? { ...t, sectionTitle: sec.title, title: b.title } : undefined;
}

/** The same block after its page was replaced: same place, else same section, else the only one of its kind. */
export function follow<T extends Placed<Spot>>(sections: Sections, p: T): T | undefined {
  const all = sections.flatMap((sec, section) => sec.blocks.map((b, block) => ({ sec, b, section, block }))).filter((x) => x.b.kind === p.kind);
  const inSection = all.filter((x) => x.sec.title === p.sectionTitle);
  const hit =
    inSection.find((x) => x.section === p.section && x.block === p.block && x.b.title === p.title) ??
    inSection.find((x) => x.b.title === p.title) ??
    inSection[0] ??
    (all.length === 1 ? all[0] : undefined);
  return hit && { ...p, section: hit.section, block: hit.block, sectionTitle: hit.sec.title, title: hit.b.title };
}

export const blockAt = (sections: Sections, p: Omit<Spot, 'kind'>): ItemList | undefined => sections[p.section]?.blocks[p.block];
export const labelOf = (kind: ItemKind, item: unknown): string => (item as Record<string, string>)[ITEM_LABEL[kind]];
export const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The names of the agent's own items in a block, every tab's included. */
export function labelsIn(b: ItemList): string[] {
  if (!isItemKind(b.kind)) return [];
  const kind = b.kind;
  const lists = b.perOption ? Object.values(b.perOption) : [b.data];
  return [...new Set(lists.flatMap((l) => (l as unknown[]).map((x) => labelOf(kind, x))))];
}

/** The agent's data for one added item, by tab ("" when the block has none), checked against its kind. `off`: options taken off the page, which need none. */
export function parseItems(b: ItemList, kind: ItemKind, entry: ContinueDecision['blockItems'][number], off: string[] = []): { items: Record<string, unknown> } | { error: string } {
  const at = `blockItems "${entry.requestId}"`;
  const tabs = b.perOption ? Object.keys(b.perOption) : null;
  if (!tabs && entry.perOption) return { error: `${at}: this block has no tabs, send "item"` };
  if (tabs && !entry.perOption) return { error: `${at}: this block has a tab per option, send "perOption" (${tabs.join(', ')})` };
  const given: [string, unknown][] = tabs ? Object.entries(entry.perOption!) : [['', entry.item]];
  const stray = given.find(([k]) => tabs && !tabs.includes(k));
  if (stray) return { error: `${at}: "${stray[0]}" is not a tab of this block (${tabs!.join(', ')})` };
  if (!given.length) return { error: `${at}: perOption is empty` };
  // A number for some options only would make the comparison unfair. A risk may well be of one option alone.
  const missing = kind === 'metrics' ? (tabs ?? []).filter((k) => k !== 'today' && !off.includes(k) && !given.some(([g]) => g === k)) : [];
  if (missing.length) return { error: `${at}: a metric needs every option, missing ${missing.join(', ')}` };
  const items: Record<string, unknown> = {};
  for (const [k, data] of given) {
    const r = BLOCKS[kind].schema.element.safeParse(data);
    if (!r.success) return { error: `${formatIssues(r.error.issues, `${at}.${k ? `perOption.${k}` : 'item'}`).join('; ')}. One entry of: ${BLOCKS[kind].spec}` };
    items[k] = r.data;
  }
  return { items };
}

export const CRITERION_FORMAT = '{"name":"Bundle size","description":"what it means here, optional","weight":3,"scores":{"<optionId>":{"score":4,"note":"one line why"}}}';

/** A criterion the developer asked for, from the agent: it must score every option on the page, or the totals would not compare. */
export function parseCriterion(entry: ContinueDecision['blockItems'][number], optionIds: string[], off: string[] = []): { criterion: CriterionItem } | { error: string } {
  const at = `blockItems "${entry.requestId}"`;
  if (entry.perOption) return { error: `${at}: a criterion goes in "item", with its scores by option id: ${CRITERION_FORMAT}` };
  const r = CriterionSchema.safeParse(entry.item);
  if (!r.success) return { error: `${formatIssues(r.error.issues, `${at}.item`).join('; ')}. Format: ${CRITERION_FORMAT}` };
  const given = Object.keys(r.data.scores);
  const stray = given.find((id) => !optionIds.includes(id));
  if (stray) return { error: `${at}: "${stray}" is not an option id (${optionIds.join(', ')})` };
  const missing = optionIds.filter((id) => !off.includes(id) && !given.includes(id));
  if (missing.length) return { error: `${at}: score every option, missing ${missing.join(', ')}` };
  return { criterion: r.data };
}
