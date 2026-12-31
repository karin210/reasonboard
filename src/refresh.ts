import { mockupsAt, previewsIn } from './edits.js';
import { componentAt } from './focus.js';
import { fingerprints, readProjectFile } from './files.js';
import { isRemoved } from './options.js';
import { covers, scopeOf } from './saved.js';
import type { PendingDecision } from './store.js';
import { dropReplaced, savedSince } from './tab-decision.js';

// Keeping the mockups up to date with the code. "Today" is the project as it is now, and the other options are what they
// change in it, so when the code changes the agent draws "today" again from it, and the options follow.
//
// It is asked for in two ways: a change of the developer's was carried out while the decision is open (from a Component
// focus page, or a partial decision), or they press "Update mockups" because they changed the code themselves. Nothing
// watches the project. reasonBoard only remembers the files that the mockups were copied from (src/source.ts), with a
// fingerprint of each, and compares them at that moment. The agent gets the ones that changed; the page shows the
// mockups it has until the new ones are there.

export interface Refresh {
  id: string; // "u1", "u2"...
  files: string[]; // that changed
  full: boolean; // look at everything, whatever the fingerprints say
  done: string[]; // what the agent has just applied, in words
  prints: Record<string, string>; // the files as they were when it was asked for: what the next one compares with
  delivered: boolean; // has the agent received it?
  drew?: boolean; // it has sent some mockup for it already
}
/** The last one that ended. */
export interface Refreshed {
  id: string;
  at: number;
  drew: boolean; // false: the code changed, and nothing that the mockups show
  note?: string;
}
/** What the agent is asked for. `again`: it has it already, and has not finished. */
export type RefreshAsk = Pick<Refresh, 'files' | 'full' | 'done'> & { requestId: string; again: boolean };

const clean = (path: string) => path.trim().replace(/\\/g, '/').replace(/^\.\//, '');

/** The files that the mockups come from. One that is known keeps its fingerprint, so that a change to it is not lost: only an update gives it a new one. */
export function remember(d: PendingDecision, files: Record<string, string>): void {
  for (const [path, print] of Object.entries(files)) {
    if (!d.sources.has(path)) d.sources.set(path, print);
    if (d.refresh?.delivered) d.refresh.prints[path] = print; // read again for the new mockups
  }
}

/**
 * The code changed, or may have. `done` and `files`: what the agent applied, and where. Without them the developer asks,
 * and `force` is "check everything anyway".
 */
export async function askRefresh(d: PendingDecision, { done = [], files = [], force = false }: { done?: string[]; files?: string[]; force?: boolean } = {}): Promise<'asked' | 'unchanged'> {
  if (!previewsIn(d).length) {
    dropReplaced(d); // nothing is drawn, so there is nothing to wait for
    return 'unchanged';
  }
  const own = files.map(clean);
  const prints = await fingerprints([...new Set([...d.sources.keys(), ...own])].map((path) => [path, readProjectFile(d.projectRoot, path)]));
  if (d.outcome) return 'unchanged';
  const open = d.refresh;
  // since the last update, or since the one that is going on was asked for
  const changed = [...d.sources].filter(([path, print]) => prints[path] !== (open?.prints[path] ?? print)).map(([path]) => path);
  // with no file to go by (the agent wrote it all out itself), only the agent can tell
  const full = force || (!done.length && !d.sources.size);
  if (!done.length && !changed.length && (open ? !full || open.full : !full)) return open ? 'asked' : 'unchanged';
  d.refresh = {
    id: open && !open.delivered ? open.id : `u${++d.refreshSeq}`,
    files: [...new Set([...(open?.files ?? []), ...changed, ...own])],
    full: full || !!open?.full,
    done: [...(open?.done ?? []), ...done],
    prints,
    delivered: false,
    ...(open?.drew ? { drew: true } : {}),
  };
  return 'asked';
}

export const hasRefreshNews = (d: PendingDecision) => !!d.refresh && !d.refresh.delivered;
/** What the agent has to bring up to date, new or not. */
export function refreshAsks(d: PendingDecision): RefreshAsk[] {
  if (!d.refresh || d.outcome) return [];
  const { id, files, full, done, delivered } = d.refresh;
  return [{ requestId: id, files, full, done, again: delivered }];
}

/** The agent says that the mockups are up to date. */
export function endRefresh(d: PendingDecision, requestId: string, note?: string): { commit: () => void; warning?: string } | { error: string } {
  const now = d.refresh;
  if (Number(requestId.slice(1)) > d.refreshSeq) return { error: `updatedMockups: unknown requestId "${requestId}"` };
  if (now?.id !== requestId) return { commit: () => {}, ...(now ? { warning: `The code changed again since ${requestId}: ${now.id} asks for the rest.` } : {}) };
  return {
    commit() {
      for (const [path, print] of Object.entries(now.prints)) print ? d.sources.set(path, print) : d.sources.delete(path);
      d.refresh = undefined;
      d.refreshed = { id: now.id, at: Date.now(), drew: !!now.drew, ...(note ? { note } : {}) };
      dropReplaced(d);
    },
  };
}

/** What the developer saved or was trying on a component that the new mockups do not have any more, so it is not drawn. */
function unplaced(d: PendingDecision) {
  if (!d.refreshed) return [];
  return d.focuses.flatMap((f) => {
    const m = mockupsAt(d, f.at);
    if (!m || !f.answered) return []; // the agent may still find it
    const lost = (tab: string) => !!m[tab] && 'error' in componentAt(d, f, tab);
    const nameOf = (tab: string) => d.request.options.find((o) => o.id === tab)?.name;
    const of = (name: string | null, tabs: string[]) => (tabs.length ? [{ focusId: f.id, component: f.title, name, options: tabs.flatMap((tab) => nameOf(tab) ?? []) }] : []);
    return [
      ...f.decisions.flatMap((t) =>
        savedSince(t).flatMap((s) => {
          const tabs = Object.keys(m).filter((tab) => covers(s.in, tab) && lost(tab));
          return s.in === 'all' && scopeOf(d, f).length ? [] : of(s.option.name, tabs); // for all: some never had the component
        })
      ),
      ...of(null, Object.keys(f.draft ?? {}).filter((tab) => !isRemoved(d, tab) && lost(tab))),
    ];
  });
}

/** What the page says about it. */
export const refreshView = (d: PendingDecision) => ({
  id: d.refresh?.id ?? null,
  status: d.refresh ? (d.refresh.delivered ? 'working' : 'queued') : null,
  files: d.refresh?.files ?? [],
  last: d.refreshed ? { ...d.refreshed, note: d.refreshed.note ?? null } : null,
  unplaced: unplaced(d),
});

/** The previews that an update is about, with the options that hold a copy of their own of some part: what does not follow "today". */
export const previewsToUpdate = (d: PendingDecision) =>
  previewsIn(d).map(({ address, b }) => {
    const tabs = (b.perOption ?? { '': b.data }) as Record<string, { width?: unknown; states?: { name: string }[]; sections?: { name: string }[] }>;
    const parts = (x?: { states?: { name: string }[]; sections?: { name: string }[] }) => (x?.sections ?? x?.states ?? []).map((p) => p.name);
    const today = tabs.today;
    return {
      address,
      today: today ? parts(today) : undefined,
      view: Object.values(tabs).some((x) => x.sections),
      own: Object.entries(tabs).flatMap(([tab, x]) => (tab !== 'today' && !isRemoved(d, tab) && (x.width !== undefined || parts(x).length) ? [{ tab, whole: x.width !== undefined, parts: parts(x), data: x }] : [])),
    };
  });
export type PreviewToUpdate = ReturnType<typeof previewsToUpdate>[number];
