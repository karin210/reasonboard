import { BUILTIN_KINDS } from './blocks.js';
import { sameText, type ItemList } from './items.js';
import { MAX_OPTIONS, type BlockPage, type DecisionRequest } from './schema.js';
import type { PendingDecision } from './store.js';

// Options the developer took off the page. Nothing is deleted: an option stays in the request with all that was written
// for it, and the page is sent without it, so putting it back is exact and needs no agent. Taking it off takes along
// its card, its column in the comparison, its tabs and mockups, its deep dive, its diagram, and in the blocks that show
// every option at once (a chart, a table) the part that is about it.

type Ref = { id: string; name: string };

export const isRemoved = (d: PendingDecision, optionId: string) => d.removedOptions.includes(optionId);
/** The options on the page. */
export const activeOptions = (d: PendingDecision) => d.request.options.filter((o) => !isRemoved(d, o.id));
export const removedOptions = (d: PendingDecision) => d.request.options.filter((o) => isRemoved(d, o.id));
/** Is this the page of an option that was taken off, or a Component focus page of a component that is only there? */
export const onRemovedPage = (d: PendingDecision, page: BlockPage): boolean => {
  const on = page.kind === 'tab' ? d.focuses.find((f) => f.decisions.some((t) => t.id === page.id))?.at?.page : page;
  return on?.kind === 'dive' && isRemoved(d, on.optionId);
};
/** How many options the page holds: more than usual only when the developer asked for a number. */
export const optionLimit = (r: { askedOptions?: number }) => Math.max(MAX_OPTIONS, r.askedOptions ?? 0);

/** The option the agent recommended is off the page, and there is still a choice to make: it has to recommend another. */
export const needsPick = (d: PendingDecision) => !d.outcome && !!d.request.recommendation && isRemoved(d, d.request.recommendation.optionId) && activeOptions(d).length > 1;

/** The request as the page shows it. */
export function visibleRequest(d: PendingDecision): DecisionRequest {
  if (!d.removedOptions.length) return d.request;
  const { recommendation, overview, currentTopology, ...r } = d.request;
  const options = activeOptions(d);
  const compared = d.request.options.some((o) => o.topology) && !options.some((o) => o.topology); // the diagram was only about what is gone
  return {
    ...r,
    options,
    ...(currentTopology && !compared ? { currentTopology } : {}),
    ...(recommendation && !isRemoved(d, recommendation.optionId) ? { recommendation } : {}),
    ...(overview ? { overview: visibleSections(d, overview) } : {}),
  };
}

/** Sections without what is about the options taken off. A block left with nothing stays as a hidden one, so the others keep their addresses. */
export function visibleSections<T extends { title: string; placement?: string; blocks: ItemList[] }>(d: PendingDecision, sections: T[]): T[] {
  if (!d.removedOptions.length) return sections;
  return sections.map((sec) => {
    const gone = sec.placement !== 'before' && titleIsAbout(d, sec.title);
    return { ...sec, blocks: sec.blocks.map((b) => (gone && !isBuiltin(b.kind) ? hidden(b) : (visibleBlock(d, b) ?? hidden(b)))) };
  });
}

const isBuiltin = (kind: string) => (BUILTIN_KINDS as readonly string[]).includes(kind);
const hidden = (b: ItemList) => ({ kind: b.kind, ...(b.title ? { title: b.title } : {}), hidden: true });

/** A block without the options taken off, or undefined when nothing else is in it. */
export function visibleBlock<T extends ItemList>(d: PendingDecision, b: T): T | undefined {
  if (!d.removedOptions.length || isBuiltin(b.kind)) return b;
  if (b.perOption) {
    const entries = Object.entries(b.perOption);
    const left = entries.filter(([tab]) => !isRemoved(d, tab));
    if (left.length === entries.length) return b;
    return left.some(([tab]) => tab !== 'today') ? { ...b, perOption: Object.fromEntries(left) } : undefined; // only "today" left: it was there to compare
  }
  if (b.title && titleIsAbout(d, b.title)) return undefined;
  const data = without(d, b.kind, b.data);
  return data === undefined ? undefined : data === b.data ? b : { ...b, data };
}

// ---------- finding an option in a block that shows them all ----------
// The agent labels these in its own words ("Zustand" for "Stay on Zustand"). What is not clearly about an option that is
// gone stays: a leftover is easy to see and to ask about, something that vanished is not.

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const within = (a: string[], b: string[]) => a.length > 0 && a.every((w) => b.includes(w));
const isToday = (label: string): boolean => /^(today|current|now|hoy|actual)$/i.test(words(label)[0] ?? '');

function optionNamed(options: Ref[], label: string): { id: string; exact: boolean } | undefined {
  const exact = options.find((o) => sameText(o.name, label) || o.id === label.trim());
  if (exact) return { id: exact.id, exact: true };
  const own = words(label);
  const alike = options.filter((o) => within(own, words(o.name)) || within(words(o.name), own));
  return alike.length === 1 ? { id: alike[0]!.id, exact: false } : undefined;
}

/**
 * The labels that stand for an option that is gone, by position. Only where the labels list the options: two of them
 * (or one and "today"). `exact`: one label with the option's own name is enough (a series or a column named like it).
 */
function goneIn(d: PendingDecision, labels: string[], exact: boolean): Set<number> {
  const found = labels.map((label) => optionNamed(d.request.options, label));
  const listed = new Set(found.flatMap((x) => (x ? [x.id] : [])));
  const lists = listed.size + (labels.some((l, i) => !found[i] && isToday(l)) ? 1 : 0) > 1;
  return new Set(found.flatMap((x, i) => (x && isRemoved(d, x.id) && (lists || (exact && x.exact)) ? [i] : [])));
}

/** Is this title about one option, by its name, that is gone? "Jotai vs Redux" is about more than one. */
function titleIsAbout(d: PendingDecision, title: string): boolean {
  const all = words(title);
  return d.request.options.some((o) => {
    const own = words(o.name);
    if (!isRemoved(d, o.id) || !new RegExp(`(^|[^\\p{L}\\p{N}])${o.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(title)) return false;
    return !d.request.options.some((x) => x !== o && !isRemoved(d, x.id) && words(x.name).some((w) => w.length > 3 && !own.includes(w) && all.includes(w)));
  });
}

type Chart = { series: string[]; items: { label: string; values: number[] }[] };
type Table = { columns: string[]; rows: string[][] };
type Graph = { nodes: { id: string; label: string }[]; edges?: { from: string; to: string }[] };

/** The data of a shared block without the options taken off; undefined when nothing is left of it. */
function without(d: PendingDecision, kind: string, data: unknown): unknown {
  const drop = <T>(list: T[], gone: Set<number>) => list.filter((_, i) => !gone.has(i));
  if (kind === 'chart') {
    const c = data as Chart;
    const series = goneIn(d, c.series, true);
    const items = goneIn(d, c.items.map((x) => x.label), false);
    if (!series.size && !items.size) return data;
    if ((series.size && drop(c.series, series).every(isToday)) || items.size === c.items.length) return undefined;
    return { ...c, series: drop(c.series, series), items: drop(c.items, items).map((x) => ({ ...x, values: drop(x.values, series) })) };
  }
  if (kind === 'table') {
    const t = data as Table;
    const cols = new Set([...goneIn(d, t.columns.slice(1), true)].map((i) => i + 1));
    const rows = goneIn(d, t.rows.map((r) => r[0]!), false);
    if (!cols.size && !rows.size) return data;
    if ((cols.size && drop(t.columns, cols).slice(1).every(isToday)) || rows.size === t.rows.length) return undefined;
    return { columns: drop(t.columns, cols), rows: drop(t.rows, rows).map((r) => drop(r, cols)) };
  }
  if (kind === 'metrics') {
    const list = data as { label: string }[];
    const gone = goneIn(d, list.map((x) => x.label), false);
    return !gone.size ? data : gone.size === list.length ? undefined : drop(list, gone);
  }
  if (kind === 'graph') {
    const g = data as Graph;
    const gone = goneIn(d, g.nodes.map((n) => n.label), false);
    if (!gone.size) return data;
    const nodes = drop(g.nodes, gone);
    const left = new Set(nodes.map((n) => n.id));
    return nodes.length ? { ...g, nodes, edges: (g.edges ?? []).filter((e) => left.has(e.from) && left.has(e.to)) } : undefined;
  }
  return data;
}
