import type { PartialEntry } from './schema.js';
import type { PendingDecision } from './store.js';

// Partial decisions: the developer has one part of an option built already, asked for in the discussion, while the
// decision stays open and no option is chosen. When it isn't clear that they want it in the project, and not only on
// the page, the agent asks: their answer is a message of theirs in the same thread, sent by a button.

export interface PartialDecision {
  id: string; // "p1", "p2"...
  part: string; // what it is, in a few words, as the agent put it
  optionId?: string; // the option it comes from
  threadId: string;
  at: number; // when the agent asked, or did it
  doneAt?: number;
  applied?: { files: string[]; note?: string };
  blocked?: string; // why it could not be done
  undone?: boolean; // they had it taken out again
}
/** The button they pressed under the agent's question. */
export type PartialAnswer = { id: string; answer: 'apply' | 'show' };

export const MAX_PARTIALS = 20;

const answersTo = (d: PendingDecision, p: PartialDecision) => d.threads.find((t) => t.id === p.threadId)?.messages.filter((m) => m.partial?.id === p.id) ?? [];
/** Their answer, unless they cancelled it. */
const answerOf = (d: PendingDecision, p: PartialDecision) => answersTo(d, p).filter((m) => !m.withdrawn).at(-1);

export function partialStatus(d: PendingDecision, p: PartialDecision): 'asked' | 'queued' | 'working' | 'shown' | 'applied' | 'blocked' | 'undone' {
  if (p.undone) return 'undone';
  if (p.applied) return 'applied';
  if (p.blocked !== undefined) return 'blocked';
  const said = answerOf(d, p);
  if (!said) return 'asked';
  return said.partial!.answer === 'show' ? 'shown' : said.delivered ? 'working' : 'queued';
}

/** The agent is changing the project for one. */
export const isApplyingPartial = (d: PendingDecision) => d.partials.some((p) => partialStatus(d, p) === 'working');
/** Asked for in a thread, and neither done nor turned down. */
export const partialsDue = (d: PendingDecision, threadId: string) => d.partials.filter((p) => p.threadId === threadId && partialStatus(d, p) === 'working');

export const partialViews = (d: PendingDecision) =>
  d.partials.map((p) => ({
    id: p.id,
    part: p.part,
    option: optionName(d, p),
    threadId: p.threadId,
    status: partialStatus(d, p),
    files: p.applied?.files ?? [],
    note: p.applied?.note ?? null,
    reason: p.blocked ?? null,
    at: p.at,
    doneAt: p.doneAt ?? null,
  }));

const optionName = (d: PendingDecision, p: PartialDecision) => d.request.options.find((o) => o.id === p.optionId)?.name ?? null;

/** What the agent sends about one, checked. `commit` puts it in the decision. */
export function preparePartial(d: PendingDecision, e: PartialEntry, optionIds: Set<string>): { commit: (now: number) => void } | { error: string } {
  const what = `partialDecisions "${e.id ?? e.part ?? ''}"`;
  const results = [e.applied, e.blocked, e.undone].filter((x) => x !== undefined).length;
  if (e.optionId && !optionIds.has(e.optionId)) return { error: `${what}: "${e.optionId}" is not an option id` };
  if (e.id) {
    const p = d.partials.find((x) => x.id === e.id);
    if (!p) return { error: `${what}: unknown id. For a new one, send "part" and no id` };
    if (results !== 1) return { error: `${what}: send one of "applied", "blocked" or "undone"` };
    if (e.undone && !p.applied) return { error: `${what}: it is not in the project, so there is nothing to undo` };
    // Only their yes changes the project: a question still open, or answered with "only show it", is not one. One cancelled too late is.
    if (e.applied && !p.applied && !answersTo(d, p).some((m) => m.delivered && m.partial!.answer === 'apply')) return { error: `${what}: they have not said yes to it in the project` };
    return {
      commit: (now) => {
        if (e.applied) Object.assign(p, { applied: e.applied, blocked: undefined, undone: undefined, doneAt: now });
        else if (e.blocked !== undefined) Object.assign(p, { blocked: e.blocked, doneAt: now });
        else Object.assign(p, { undone: true, doneAt: now });
      },
    };
  }
  if (!e.part) return { error: `${what}: "part" is missing: what it is, in a few words` };
  if (e.blocked !== undefined || e.undone) return { error: `${what}: "blocked" and "undone" are about one that is there: send its id` };
  if (d.partials.length >= MAX_PARTIALS) return { error: `${what}: at most ${MAX_PARTIALS} in one decision: they can choose an option now` };
  const { part, optionId, threadId, applied } = e;
  return {
    commit: (now) => {
      d.partials.push({ id: `p${d.partials.length + 1}`, part, ...(optionId ? { optionId } : {}), threadId, at: now, ...(applied ? { applied, doneAt: now } : {}) });
    },
  };
}

const line = (d: PendingDecision, p: PartialDecision) => {
  const from = optionName(d, p);
  return `- ${p.id}: "${p.part}"${from ? `, from option "${from}" (${p.optionId})` : ''}${p.applied?.files.length ? `, in ${p.applied.files.join(', ')}` : ''}`;
};
/** The ones in the project now, and the ones they asked for that are not there yet. */
export function partialLines(d: PendingDecision): { applied: string[]; due: string[] } {
  const of = (...status: string[]) => d.partials.filter((p) => status.includes(partialStatus(d, p))).map((p) => line(d, p));
  return { applied: of('applied'), due: of('queued', 'working') };
}
