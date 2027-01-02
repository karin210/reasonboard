import { randomBytes, timingSafeEqual } from 'node:crypto';
import { BLOCKS, MAX_DIVE_BLOCKS, MAX_DIVE_SECTIONS, parseBlockData, validateDive, type BlockKind, type DeepDive, type DeepDiveInput } from './blocks.js';
import { DEFAULT_ROOT } from './files.js';
import { addSections, changeElement, markSame, mockupsOf, pageMockup, sectionsOwed, type Mockup } from './preview.js';
import { completeFocus, componentAt, createFocus, findFocusesAgain, focusAsk, focusOn, focusView, isIncomplete, MAX_FOCUSES, type Focus, type FocusAsk } from './focus.js';
import { changeDraft, draftTabs, placeInside, pointedInside, type Draft, type Drafts } from './draft.js';
import { changedLater, drawn, fromPage } from './saved.js';
import { renumber, type Locator, type Renumbered } from './markup.js';
import { activeCriteria, addressOf, freeId, mapPlaces, mockupsAt, pageSections, parseAddress, pointedBlock, prepareEdit, previewsIn, sameBlock, samePage, tabsAt, type Edit, type PreparedEdit } from './edits.js';
import { blockAt, follow, labelOf, labelsIn, parseCriterion, parseItems, placeOf, sameText, type Place, type Placed, type Sections, type Spot } from './items.js';
import { activeOptions, isRemoved, needsPick, onRemovedPage, optionLimit, removedOptions, visibleRequest, visibleSections } from './options.js';
import { addPageSections } from './sections.js';
import { askRefresh, endRefresh, hasRefreshNews, refreshAsks, refreshView, type Refresh, type RefreshAsk, type Refreshed } from './refresh.js';
import { isApplyingPartial, partialsDue, partialStatus, partialViews, preparePartial, type PartialAnswer, type PartialDecision } from './partial.js';
import { deliverTabs, hasTabNews, pendingChoices, pendingTabBlocks, prepareTab, tabChoices, type BlocksAsk, type ChoiceAsk, type SwitchAsk, type TabDecision } from './tab-decision.js';
import { expandTopology, MAX_CRITERIA, StoredRequest, type BlockItemAction, type BlockPage, type BlockTarget, type ContinueDecision, type CriteriaAction, type DecisionRequest, type DeveloperMessage, type FocusTarget, type MessagePage, type OnScreen, type ReferenceTarget, type WithdrawMessage } from './schema.js';

export { activeCriteria, activeOptions, removedOptions };

// In-memory store of open decisions and their discussion threads.
//
// Lifecycle: a decision is OPEN until it settles exactly once (first outcome wins).
// While open, the agent is either WAITING (blocked in a tool call, `waiter` set), WORKING (the
// tool returned a question; the agent is researching an answer) or AWAY (the wait ended because
// the developer left the view for the chat, where they may answer instead; `away` set).
// Developer messages posted while the agent works or is away are queued and delivered on its next call.
//
// A wait never outlasts a client's tool-call timeout: it ends after a slice. Then the agent calls again
// ("still waiting") if that slice was long enough, or is AWAY if the client allows too little, because
// every call makes its model read the whole conversation again (waitsAgain, handoff.ts).

const IDLE_TTL_MS = 2 * 60 * 60 * 1000; // an open decision nobody touches for 2h is dropped (never while the agent waits)
const SETTLED_GRACE_MS = 10 * 60 * 1000; // keep a settled decision so open tabs can show its final state
export const MAX_QUESTIONS = 12; // guardrail: developer messages per decision
export const MAX_TOPICS = 8; // guardrail: topics (panel tabs) per decision
export const MAX_SUGGESTION_REQUESTS = 20; // guardrail: context picks the agent writes questions for
export const MAX_ITEM_REQUESTS = 20; // guardrail: metrics and risks the developer asks to add, in all blocks
export const MAX_CRITERION_REQUESTS = 12; // guardrail: criteria the developer asks to add
export const MAX_ADDED_PER_BLOCK = 6; // more than this and the block no longer reads at a glance
export const MAX_OPTION_REQUESTS = 12; // guardrail: options the developer asks to weigh, the ones turned down included

// Where the developer gave the outcome: a click in the view, or an answer in the agent's chat
// (recorded by close_decision after they confirmed it).
export type Via = 'view' | 'chat';
export type Outcome =
  | { status: 'decided'; optionId: string; rationale?: string; decidedAt: number; via: Via; developerWords?: string }
  | { status: 'cancelled'; via: 'chat'; developerWords?: string } // the developer declined to choose, in the agent's chat
  | { status: 'stopped' } // the developer stopped the whole task ("Stop task")
  | { status: 'timeout' }; // only if REASONBOARD_TIMEOUT_MS is set

// Why a wait ended without the developer acting: they left the view, never looked at it, the agent's call
// was cancelled (Esc), or its client allows no longer call (limit). The decision stays open in all of them.
export type AwayReason = 'left' | 'not-opened' | 'detached' | 'replaced' | 'limit';
export type Released = { status: 'waiting' } | { status: 'away'; reason: AwayReason };

/** What a "Reference: #<key>" line points at. A block's place follows it when its page is sent again. */
export interface Reference {
  key: string;
  context: string; // the picker's line: [where] “what it says”
  target?: Exclude<ReferenceTarget, { type: 'block' }> | Placed<Extract<ReferenceTarget, { type: 'block' }>>;
  element?: Locator; // the element of a mockup in that block
}
/** A block the agent changed because the developer asked for it in the discussion. */
export interface BlockEdit {
  at?: Placed<Spot>; // none for the comparison and the diagram, or once it is gone
  builtin?: string; // "comparison" or "diagram"
  label?: string;
  threadId?: string; // none for the tab of an option that was added
  time: number;
}
export interface Question {
  threadId: string;
  topic: string;
  autoTopic: boolean; // the agent may rename it
  text: string;
  references: Reference[]; // what "Reference: #<key>" lines in the text point at
  page?: MessagePage; // where the developer was when they wrote (the latest message)
  focus?: string; // on the Component focus page
  screen?: Seen[]; // what that tab showed then
  partials?: PartialAnswer[]; // the buttons they pressed about partial decisions
}
/** Something that was on screen when the developer wrote. */
export interface Seen extends Omit<OnScreen, 'at'> {
  part?: string; // "comparison", "diagram", "options" or "recommendation"
  block?: Placed<Spot>; // or a block
}
/** An entire view that is not whole yet: the agent said that these sections would follow. */
export interface ViewAsk {
  block: string;
  more: string[];
}
export interface DiveAsk {
  optionId: string;
  name: string;
  sectionsSent?: number; // a deep dive in parts: how many sections the page already shows
}
// The developer pointed at something with the context picker: the agent suggests questions about it.
export interface SuggestionAsk {
  requestId: string;
  context: string; // the picker's line: [where] “what it says”
}
// The developer wants another option weighed: the agent adds it, or says why it can't be one.
export interface OptionAsk {
  requestId: string;
  name: string; // as the developer typed it
}
// The developer wants something added to a block: the agent sends its data, or says why it can't.
export interface ItemAsk {
  requestId: string;
  text: string; // as the developer typed it
  at: Place;
  tabs: string[] | null; // the block has a tab per option: these
  has: string[]; // what the block lists already
}
export interface CriterionAsk {
  requestId: string;
  text: string; // as the developer typed it
}
export type QuestionResult = { status: 'question'; questions: Question[]; dives: DiveAsk[]; suggestions: SuggestionAsk[]; newOptions: OptionAsk[]; newItems: ItemAsk[]; newCriteria: CriterionAsk[]; focuses: FocusAsk[]; switches: SwitchAsk[]; choices: ChoiceAsk[]; views: ViewAsk[]; sections: string[]; tabBlocks: BlocksAsk[]; refreshes: RefreshAsk[]; pick: string[]; removedItems?: string[]; removedOptions?: string[]; weights?: string[]; reminder: boolean };
export type WaitResult = Outcome | QuestionResult | Released;

export interface Message {
  id: string; // "m1", "m2"...
  from: 'developer' | 'agent';
  text: string;
  at: number;
  delivered: boolean; // developer messages: has the agent received it yet?
  withdrawn?: boolean; // developer cancelled it after the agent received it
  references?: Reference[]; // developer messages: what its "Reference: #<key>" lines point at
  page?: MessagePage; // developer messages: the page they wrote it on
  focus?: string; // or a Component focus page (its id)
  screen?: Seen[]; // and what it showed then
  partial?: PartialAnswer; // developer messages: sent by a button under the agent's question about a partial decision
}
export interface Thread {
  id: string; // "t1", "t2"...
  topic: string;
  topicAuto: boolean; // generated from the question; the agent may rename it once
  createdAt: number;
  messages: Message[];
}
export interface Dive {
  optionId: string;
  requestedAt: number;
  delivered: boolean; // has the agent received the request?
  readyAt?: number; // when its data last changed (each part of a deep dive in parts)
  data?: DeepDive;
  partial?: boolean; // the agent sent a part (more: true): more sections follow
}
export interface SuggestionRequest {
  id: string; // "s1", "s2"...
  context: string;
  at: number;
  delivered: boolean; // has the agent received it?
  questions?: string[]; // the agent's suggestions
  superseded?: boolean; // a newer pick replaced it before the agent answered: its answer is dropped
}
export interface OptionRequest {
  id: string; // "o1", "o2"...
  name: string;
  at: number;
  delivered: boolean; // has the agent received it?
  optionId?: string; // the option the agent added for it
  reason?: string; // or why it can't be one
}
export interface ItemRequest {
  id: string; // "i1", "i2"...
  at: Place;
  text: string;
  delivered: boolean; // has the agent received it?
  items?: Record<string, unknown>; // the agent's data, by tab ("" when the block has none)
  reason?: string; // or why there is none
  withdrawn?: boolean; // the developer cancelled it after the agent received it
}
export interface CriterionRequest {
  id: string; // "c1", "c2"...
  text: string;
  delivered: boolean; // has the agent received it?
  criterionId?: string; // the criterion the agent scored for it
  reason?: string; // or why there is none
  withdrawn?: boolean; // the developer cancelled it after the agent received it
}
export interface Revision {
  at: number;
  round: number;
  added: string[];
  updated: string[];
  recommendationChanged: boolean;
  threadIds: string[]; // the answers this revision came with
}

export interface PendingDecision {
  id: string; // 16 hex chars, goes in the URL path
  token: string; // 192-bit secret, required for every browser access
  request: DecisionRequest; // current version (revisions applied)
  originalRequest: DecisionRequest; // as first sent
  projectRoot: string; // the project the decision is about: deep dives read its files, editor links open them
  createdAt: number;
  expiresAt: number;
  deadline?: number; // only when a timeout is configured
  outcome?: Outcome;
  threads: Thread[];
  revisions: Revision[];
  dives: Dive[];
  suggestionRequests: SuggestionRequest[];
  suggestionSeq: number;
  optionRequests: OptionRequest[];
  itemRequests: ItemRequest[];
  itemSeq: number;
  criterionRequests: CriterionRequest[];
  criterionSeq: number;
  removedOptions: string[]; // ids: they stay in the request, with everything about them, so they can be put back (src/options.ts)
  optionsTold: string; // what the agent was last told about those
  pickAsked: boolean; // the agent has been asked for another recommendation: the option it recommended is off the page
  removedCriteria: string[]; // ids: they stay in the request, with their scores, so they can be put back
  agentWeights: Record<string, number>; // as the agent gave them: `request` has the developer's
  weightsTold: string; // what the agent was last told about the weights
  removedItems: { at: Place; label: string }[]; // taken off a block by the developer (they can put them back)
  removedTold: string; // what the agent was last told about those
  draftsSaved: string[]; // saved from a Component focus page into the main mockups, and the agent not told yet
  savedTold?: string; // what the agent knows of what was saved on Component focus pages
  edits: BlockEdit[]; // blocks changed from the discussion
  focuses: Focus[]; // components of the mockups opened on their own (src/focus.ts)
  partials: PartialDecision[]; // parts of an option built before the decision (src/partial.ts)
  sources: Map<string, string>; // the project files that the mockups come from, with a fingerprint of each (src/refresh.ts)
  refresh?: Refresh; // the mockups are being brought up to date with the code
  refreshed?: Refreshed; // the last time they were
  refreshSeq: number;
  addedBeside: Set<string>; // messages about a block that the agent was asked about once: change it, or add something new?
  catalogSent?: boolean; // the block catalog went out with an earlier deep-dive request
  rounds: number; // question deliveries to the agent
  questionsAsked: number;
  threadSeq: number;
  messageSeq: number;
  version: number; // bumped on every change; the page re-renders when it moves
  waiter?: (r: WaitResult) => void; // the agent's blocked tool call, if any
  url?: string; // the page's address, for results that hand it to the developer
  showDiagram: boolean; // show the topology diagram even where the overview does not place it (showsDiagram)
  linkGiven?: boolean; // the agent was told to write that address in its chat
  // Presence: is the developer in the view? Each open page (decision or deep dive) reports its focus.
  tabs: Map<string, { focused: boolean; at: number }>;
  presentAt?: number; // the last time a page of this decision had the developer's focus
  away?: AwayReason; // the last wait ended without the developer acting (cleared when a wait starts)
  rewaitUntil?: number; // a wait just returned "still waiting": the agent is about to call again
  silent?: boolean; // the agent should have called again by now: its client may be asking for permission
}

const pending = new Map<string, PendingDecision>();

/** Without a section of the agent's below the cards, a diagram it sent is shown anyway; otherwise only where it is placed. */
const showsDiagram = ({ overview, more }: Pick<DecisionRequest, 'overview' | 'more'>) => !more?.length && !overview?.some((sec) => sec.placement !== 'before');

export function createPending(request: DecisionRequest, ttlMs = IDLE_TTL_MS, projectRoot = DEFAULT_ROOT): PendingDecision {
  sweep();
  const now = Date.now();
  const d: PendingDecision = {
    id: randomBytes(8).toString('hex'),
    token: randomBytes(24).toString('base64url'),
    request,
    originalRequest: request,
    showDiagram: showsDiagram(request),
    projectRoot,
    createdAt: now,
    expiresAt: now + ttlMs,
    threads: [],
    revisions: [],
    dives: [],
    suggestionRequests: [],
    suggestionSeq: 0,
    optionRequests: [],
    itemRequests: [],
    itemSeq: 0,
    criterionRequests: [],
    criterionSeq: 0,
    removedOptions: [],
    optionsTold: '[]',
    pickAsked: false,
    removedCriteria: [],
    agentWeights: Object.fromEntries(request.criteria.map((c) => [c.id, c.weight])),
    weightsTold: '[]',
    removedItems: [],
    removedTold: '[]',
    edits: [],
    focuses: [],
    draftsSaved: [],
    partials: [],
    sources: new Map(),
    refreshSeq: 0,
    addedBeside: new Set(),
    rounds: 0,
    questionsAsked: 0,
    threadSeq: 0,
    messageSeq: 0,
    version: 0,
    tabs: new Map(),
  };
  pending.set(d.id, d);
  return d;
}

/** Browser access: the id must exist, not be expired, AND the token must match. */
export function getAuthorized(id: string, token: string | null | undefined): PendingDecision | undefined {
  sweep();
  const d = pending.get(id);
  if (!d || !token) return undefined;
  const a = Buffer.from(token);
  const b = Buffer.from(d.token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
  return d;
}

/** Agent access (inside the MCP process, already trusted): by id only. */
export function getById(id: string): PendingDecision | undefined {
  sweep();
  return pending.get(id);
}

/** Is any decision still waiting for an outcome? (used to shut the HTTP server down when idle) */
export function hasOpenDecisions(): boolean {
  sweep();
  for (const d of pending.values()) if (!d.outcome) return true;
  return false;
}

export function touch(d: PendingDecision): void {
  d.version++;
  if (!d.outcome) d.expiresAt = Math.max(d.expiresAt, Date.now() + IDLE_TTL_MS);
}

// ---------- presence ----------

const PRESENCE_STALE_MS = 8_000; // a focused page reports at least every 2 s (it polls)
const MAX_TABS = 32;

/** A page reports whether it has the developer's focus (on every poll, and at once when it changes). */
export function reportPresence(d: PendingDecision, tabId: string, focused: boolean): void {
  const now = Date.now();
  const wasPresent = isPresent(d, now);
  d.tabs.delete(tabId); // re-insert: the map stays ordered by the last report
  d.tabs.set(tabId, { focused, at: now });
  if (d.tabs.size > MAX_TABS) d.tabs.delete(d.tabs.keys().next().value!);
  if (focused || wasPresent) d.presentAt = now; // leaving: the grace period starts now
}

/** Is the developer in the view right now (some page of this decision focused, and still reporting)? */
export function isPresent(d: PendingDecision, now = Date.now()): boolean {
  for (const t of d.tabs.values()) if (t.focused && now - t.at < PRESENCE_STALE_MS) return true;
  return false;
}

/** Settle a decision. Returns false if it was already settled (first outcome wins). */
export function settle(d: PendingDecision, outcome: Outcome): boolean {
  if (d.outcome) return false;
  d.outcome = outcome;
  // The agent isn't listening (it is paused, or working): it must still find this when the developer says "continue".
  const told = !!d.waiter || ('via' in outcome && outcome.via === 'chat');
  d.expiresAt = Date.now() + (told ? SETTLED_GRACE_MS : IDLE_TTL_MS);
  d.version++;
  d.waiter?.(outcome);
  return true;
}

// Developer messages after the agent's last answer that were not cancelled.
function openMessages(t: Thread): Message[] {
  const lastAgent = t.messages.map((m) => m.from).lastIndexOf('agent');
  return t.messages.slice(lastAgent + 1).filter((m) => m.from === 'developer' && !m.withdrawn);
}
function lastAgentIndex(t: Thread): number {
  return t.messages.map((m) => m.from).lastIndexOf('agent');
}

export type ThreadState = 'queued' | 'answering' | 'answered';
export function threadState(t: Thread): ThreadState {
  const open = openMessages(t);
  if (!open.length) return 'answered';
  return open.some((m) => m.delivered) ? 'answering' : 'queued';
}

// A line the context picker adds to a message: the element itself travels in `references`.
const REFERENCE_LINE = /^Reference: #\d{1,6}\s*$/gm;

/** A short title from the first sentence of the question, cut at a word boundary. */
export function autoTopic(text: string): string {
  const first = text.split('\n')[0]!.split(/(?<=[.?!])\s/)[0]!.replace(/\s+/g, ' ').trim();
  if (first.length <= 48) return first;
  const cut = first.slice(0, 46);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : 46).replace(/[\s,;:.-]+$/, '')}…`;
}

// ---------- developer side ----------

export function addDeveloperMessage(
  d: PendingDecision,
  m: DeveloperMessage
): { threadId: string; messageId: string } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  const about = m.partial && d.partials.find((p) => p.id === m.partial!.id);
  if (m.partial && (!about || about.threadId !== m.threadId || partialStatus(d, about) !== 'asked')) return { error: 'nothing to answer', status: 409 };
  if (!m.partial && d.questionsAsked >= MAX_QUESTIONS) return { error: `question limit reached (${MAX_QUESTIONS})`, status: 429 };
  const now = Date.now();
  let t: Thread | undefined;
  if (m.threadId) {
    t = d.threads.find((x) => x.id === m.threadId);
    if (!t) return { error: 'unknown thread', status: 400 };
  } else {
    if (d.threads.length >= MAX_TOPICS) return { error: `topic limit reached (${MAX_TOPICS})`, status: 429 };
    // Named from the question, not from its "Reference: #<key>" lines (or, with nothing else, from what it points at).
    const own = m.text.replace(REFERENCE_LINE, '').trim();
    t = { id: `t${++d.threadSeq}`, topic: m.topic ?? autoTopic(own || m.references?.[0]?.context || m.text), topicAuto: !m.topic, createdAt: now, messages: [] };
    d.threads.push(t);
  }
  const msg: Message = { id: `m${++d.messageSeq}`, from: 'developer', text: m.text, at: now, delivered: false };
  if (m.references?.length) msg.references = m.references.map((r) => locate(d, r, d.focuses.find((f) => f.id === m.focus)));
  // A deep dive of an option that is not (or no longer) in the decision counts as the main page.
  const page = m.page;
  if (page) msg.page = page.kind === 'dive' && !activeOptions(d).some((o) => o.id === page.optionId) ? { kind: 'decision' } : page;
  if (m.focus && d.focuses.some((x) => x.id === m.focus)) msg.focus = m.focus;
  const screen = (m.screen ?? []).flatMap((x) => seenAt(d, x) ?? []);
  if (screen.length) msg.screen = screen;
  if (m.partial) msg.partial = m.partial;
  t.messages.push(msg);
  if (!m.partial) d.questionsAsked++; // the agent asked
  touch(d);
  wake(d);
  return { threadId: t.id, messageId: msg.id };
}

/** What was on screen, with the block's place, if it is still on the page. */
function seenAt(d: PendingDecision, { at, tab, ...look }: OnScreen): Seen | undefined {
  const spot = parseAddress(at);
  const options = spot?.page.kind === 'tab' ? optionsOnTab(d, spot.page.id) : activeOptions(d);
  const known = tab && (tab === 'today' || options.some((o) => o.id === tab)) ? { tab } : {};
  if (!spot) return { part: at, ...known };
  const sections = pageSections(d, spot.page);
  const kind = sections[spot.section]?.blocks[spot.block]?.kind;
  const block = kind && placeOf(sections, { ...spot, kind });
  return block ? { block, ...known, ...look } : undefined;
}

/** A reference with its block's place, or without a target if that is no longer on the page. */
function locate(d: PendingDecision, { target, ...r }: NonNullable<DeveloperMessage['references']>[number], on?: Focus): Reference {
  if (!target) return r;
  if (target.type === 'option') return d.request.options.some((o) => o.id === target.optionId) ? { ...r, target } : r;
  if (target.type !== 'block') return { ...r, target };
  const { element, ...block } = target;
  const at = placeOf(pageSections(d, block.page), block);
  if (!at) return r;
  const there = on?.at && sameBlock(on.at, at) ? on : undefined; // it draws the mockups its own way
  const loc = element && ((there && pointedInside(d, there, element)) ?? elementAt(d, at, element));
  return { ...r, target: at, ...(loc ? { element: loc } : {}) };
}

/** The element of a mockup that the page is pointing at. */
function elementAt(d: PendingDecision, at: Spot, e: NonNullable<Extract<ReferenceTarget, { type: 'block' }>['element']>): Locator | undefined {
  const m = mockupsAt(d, at);
  return m && Object.hasOwn(m, e.tab) ? fromPage(drawn(d, addressOf(at), e.tab, m[e.tab]!), e.tab, e) : undefined;
}

/** The developer opens one element of the mockups on its own. Asking for the same one again gives the one there is. */
export function addFocus(d: PendingDecision, { element, ...target }: FocusTarget): { focus: Focus } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  const at = placeOf(pageSections(d, target.page), target);
  const loc = at && elementAt(d, at, element);
  const known = at && loc && focusOn(d, at, loc);
  if (known) return { focus: known };
  const focus = at && loc && createFocus(d, at, loc);
  if (!focus) return { error: 'this mockup changed', status: 409 };
  if (d.focuses.length >= MAX_FOCUSES) return { error: `focus limit reached (${MAX_FOCUSES})`, status: 429 };
  d.focuses.push(focus);
  touch(d);
  wake(d);
  return { focus };
}

const focusAsks = (d: PendingDecision, list: Focus[]): FocusAsk[] => list.flatMap((f) => focusAsk(d, f) ?? []);
/** Components on their own that the agent received but has not completed yet. */
export const pendingFocuses = (d: PendingDecision): FocusAsk[] => focusAsks(d, d.focuses.filter((f) => f.delivered && !f.answered));

/** Entire views with sections to come. */
export const pendingViews = (d: PendingDecision): ViewAsk[] =>
  d.outcome ? [] : previewsIn(d).flatMap(({ address, b }) => (sectionsOwed(b).length ? [{ block: address, more: sectionsOwed(b) }] : []));

/** Sections of the main page that the agent said would follow. */
export const pendingSections = (d: PendingDecision): string[] => (d.outcome ? [] : (d.request.more ?? []));
/** The page, or a view in it, is still being written: the agent sends the rest before it waits. */
const isPartial = (d: PendingDecision) => !!pendingSections(d).length || !!pendingViews(d).length || !!pendingTabBlocks(d).length;

/**
 * Cancel a developer message that has not been answered yet.
 * Not delivered yet -> removed entirely (and its question refunded; an emptied topic disappears).
 * Already delivered -> marked withdrawn; the agent's answer to it will be dropped.
 */
export function withdrawMessage(
  d: PendingDecision,
  w: WithdrawMessage
): { removed: boolean; text: string; references: Reference[]; threadRemoved: boolean } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  const t = d.threads.find((x) => x.id === w.threadId);
  if (!t) return { error: 'unknown thread', status: 400 };
  const idx = t.messages.findIndex((m) => m.id === w.messageId);
  const m = t.messages[idx];
  if (!m || m.from !== 'developer') return { error: 'unknown message', status: 400 };
  if (m.withdrawn) return { error: 'message already cancelled', status: 409 };
  if (idx < lastAgentIndex(t)) return { error: 'message already answered', status: 409 };

  let threadRemoved = false;
  if (!m.delivered) {
    t.messages.splice(idx, 1);
    if (!m.partial) d.questionsAsked--;
    if (!t.messages.length) {
      d.threads.splice(d.threads.indexOf(t), 1);
      threadRemoved = true;
    }
  } else {
    m.withdrawn = true;
  }
  touch(d);
  return { removed: !m.delivered, text: m.text, references: m.references ?? [], threadRemoved };
}

const diveAsk = (d: PendingDecision, x: Dive): DiveAsk => ({
  optionId: x.optionId,
  name: d.request.options.find((o) => o.id === x.optionId)?.name ?? x.optionId,
  ...(x.partial && x.data ? { sectionsSent: x.data.sections.length } : {}),
});

/** The developer asks for a deep dive of one option. Idempotent: asking twice is a no-op. */
export function addDiveRequest(d: PendingDecision, optionId: string): { created: boolean } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  if (!activeOptions(d).some((o) => o.id === optionId)) return { error: 'unknown option', status: 400 };
  if (d.dives.some((x) => x.optionId === optionId)) return { created: false };
  d.dives.push({ optionId, requestedAt: Date.now(), delivered: false });
  touch(d);
  wake(d);
  return { created: true };
}

/**
 * The developer pointed at something and wants suggested questions about it. Only the latest pick
 * matters: an earlier one the agent hasn't answered yet is superseded (dropped if still queued).
 */
export function addSuggestionRequest(d: PendingDecision, context: string): { requestId: string } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  if (d.suggestionSeq >= MAX_SUGGESTION_REQUESTS) return { error: `suggestion limit reached (${MAX_SUGGESTION_REQUESTS})`, status: 429 };
  d.suggestionRequests = d.suggestionRequests.filter((x) => x.delivered); // a queued one is simply replaced
  for (const x of d.suggestionRequests) if (!x.questions) x.superseded = true;
  const r: SuggestionRequest = { id: `s${++d.suggestionSeq}`, context, at: Date.now(), delivered: false };
  d.suggestionRequests.push(r);
  if (d.suggestionRequests.length > 8) d.suggestionRequests.splice(0, d.suggestionRequests.length - 8);
  touch(d);
  wake(d);
  return { requestId: r.id };
}

const isOpen = (x: OptionRequest) => !x.optionId && !x.reason;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The developer wants another option on the page. Open requests hold a place, so the agent can always add them. */
export function addOptionRequest(d: PendingDecision, name: string): { requestId?: string; restored?: boolean } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  const open = d.optionRequests.filter(isOpen);
  const known = d.request.options.find((o) => sameName(o.name, name));
  if (known && isRemoved(d, known.id)) return restoreOption(d, known.id); // it is all there
  if (known) return { error: 'already one of the options', status: 409 };
  if (open.some((x) => sameName(x.name, name))) return { error: 'already being weighed', status: 409 };
  const limit = optionLimit(d.request);
  if (activeOptions(d).length + open.length >= limit) return { error: `option limit reached (${limit})`, status: 429 };
  if (d.optionRequests.length >= MAX_OPTION_REQUESTS) return { error: `option request limit reached (${MAX_OPTION_REQUESTS})`, status: 429 };
  const r: OptionRequest = { id: `o${d.optionRequests.length + 1}`, name, at: Date.now(), delivered: false };
  d.optionRequests.push(r);
  touch(d);
  wake(d);
  return { requestId: r.id };
}

/**
 * The developer takes an option off the page, with everything about it (src/options.ts). The agent hears of it along
 * with the next thing it is asked, unless it had recommended that option: then it is called to recommend another.
 */
export function removeOption(d: PendingDecision, id: string): { ok: true } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  const active = activeOptions(d);
  if (!d.request.options.some((o) => o.id === id)) return { error: 'unknown option', status: 400 };
  if (isRemoved(d, id)) return { ok: true };
  if (active.length < 2) return { error: 'at least one option has to stay', status: 409 };
  d.removedOptions.push(id);
  // What the agent still owed about it can wait: it is asked for again if the option comes back.
  for (const x of d.dives) if (x.optionId === id && !x.data) x.delivered = false;
  for (const x of d.itemRequests) if (onRemovedPage(d, x.at.page) && itemOpen(x)) x.delivered = false;
  touch(d);
  wake(d);
  return { ok: true };
}

/** An option is back on the page, as it was. */
export function restoreOption(d: PendingDecision, id: string): { restored: boolean } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  if (!d.request.options.some((o) => o.id === id)) return { error: 'unknown option', status: 400 };
  if (!isRemoved(d, id)) return { restored: false };
  const limit = optionLimit(d.request);
  if (activeOptions(d).length + d.optionRequests.filter(isOpen).length >= limit) return { error: `option limit reached (${limit})`, status: 429 };
  d.removedOptions = d.removedOptions.filter((x) => x !== id);
  if (!needsPick(d)) d.pickAsked = false;
  // A component opened on its own while the option was away: the agent finds it there now.
  for (const f of d.focuses) if (f.answered && isIncomplete(d, f)) Object.assign(f, { delivered: false, answered: false });
  touch(d);
  wake(d);
  return { restored: true };
}

/** The options off the page, if that changed since the agent last heard: with the next thing it is asked or reminded of. */
export function optionNews(d: PendingDecision): { removedOptions?: string[] } {
  const names = removedOptions(d).map((o) => o.name);
  if (JSON.stringify(names) === d.optionsTold) return {};
  d.optionsTold = JSON.stringify(names);
  return { removedOptions: names };
}

/** Another recommendation the agent was asked for and has not sent: the name of the option it had recommended. */
export const pendingPick = (d: PendingDecision): string[] => (needsPick(d) && d.pickAsked ? [optionName(d, d.request.recommendation!.optionId)] : []);
const optionName = (d: PendingDecision, id: string) => d.request.options.find((o) => o.id === id)?.name ?? id;

/** Options to weigh that the agent received but has not answered yet. */
export function pendingOptions(d: PendingDecision): OptionAsk[] {
  return d.optionRequests.filter((x) => x.delivered && isOpen(x)).map((x) => ({ requestId: x.id, name: x.name }));
}

/** Something new for the agent: if it is waiting, its call returns with it. */
export function wake(d: PendingDecision): void {
  if (!d.waiter) return;
  const q = deliverQueued(d);
  if (q) d.waiter(q);
}

// ---------- items of a block (src/items.ts) ----------

const itemOpen = (x: ItemRequest) => !x.items && !x.reason && !x.withdrawn;
const addedLabels = (x: ItemRequest) => Object.values(x.items ?? {}).map((item) => labelOf(x.at.kind, item));

/** The developer adds to a block (the agent fills it in), cancels that, or takes an item off and puts it back. */
export function changeBlockItems(d: PendingDecision, a: BlockItemAction): { requestId?: string; restored?: boolean } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  if (a.action === 'cancel') {
    const r = d.itemRequests.find((x) => x.id === a.requestId);
    if (!r || !itemOpen(r)) return { error: 'nothing left to cancel', status: 409 };
    if (r.delivered) r.withdrawn = true;
    else d.itemRequests = d.itemRequests.filter((x) => x !== r);
    touch(d);
    return {};
  }
  const at = placeOf(pageSections(d, a.target.page), a.target);
  if (!at) return { error: 'this block changed', status: 409 };
  const here = d.itemRequests.filter((x) => sameBlock(x.at, at));
  const labels = [...labelsIn(blockAt(pageSections(d, at.page), at)!), ...here.flatMap(addedLabels)];
  const wanted = a.action === 'add' ? a.text : a.label;
  const removed = d.removedItems.find((x) => sameBlock(x.at, at) && sameText(x.label, wanted));
  const listed = labels.find((l) => sameText(l, wanted));

  if (a.action === 'remove') {
    if (!listed) return { error: 'not in this block', status: 409 };
    if (removed) return {};
    d.removedItems.push({ at, label: listed });
    touch(d);
    return {};
  }
  // Asking for something they had taken off just puts it back: its data is there.
  if (removed) {
    d.removedItems = d.removedItems.filter((x) => x !== removed);
    touch(d);
    return { restored: true };
  }
  if (a.action === 'restore') return {};
  if (listed) return { error: 'already in this block', status: 409 };
  const open = here.filter(itemOpen);
  if (open.some((x) => sameText(x.text, wanted))) return { error: 'already asked for', status: 409 };
  const kept = here.filter((x) => x.items && addedLabels(x).some((l) => !d.removedItems.some((r) => sameBlock(r.at, at) && sameText(r.label, l))));
  if (open.length + kept.length >= MAX_ADDED_PER_BLOCK) return { error: `item limit reached (${MAX_ADDED_PER_BLOCK})`, status: 429 };
  if (d.itemRequests.length >= MAX_ITEM_REQUESTS) return { error: `item request limit reached (${MAX_ITEM_REQUESTS})`, status: 429 };
  const r: ItemRequest = { id: `i${++d.itemSeq}`, at, text: wanted, delivered: false };
  d.itemRequests.push(r);
  touch(d);
  wake(d);
  return { requestId: r.id };
}

function itemAsk(d: PendingDecision, x: ItemRequest): ItemAsk {
  const b = blockAt(pageSections(d, x.at.page), x.at)!;
  const added = d.itemRequests.filter((y) => sameBlock(y.at, x.at)).flatMap(addedLabels);
  return { requestId: x.id, text: x.text, at: x.at, tabs: b.perOption ? Object.keys(b.perOption).filter((tab) => !isRemoved(d, tab)) : null, has: [...new Set([...labelsIn(b), ...added])] };
}

/** Items the agent received but has not answered yet. */
export function pendingItems(d: PendingDecision): ItemAsk[] {
  return d.itemRequests.filter((x) => x.delivered && itemOpen(x) && !onRemovedPage(d, x.at.page)).map((x) => itemAsk(d, x));
}

/** What the developer took off the page: a sign of what does not weigh on this choice for them. */
export const removedLabels = (d: PendingDecision): string[] => [
  ...new Set([...d.removedItems.map((x) => x.label), ...d.request.criteria.filter((c) => d.removedCriteria.includes(c.id)).map((c) => c.name)]),
];

// ---------- the comparison ----------

const criterionOpen = (x: CriterionRequest) => !x.criterionId && !x.reason && !x.withdrawn;

/** The weights the developer changed, for the agent and the record. */
export const weightChanges = (d: PendingDecision): string[] =>
  activeCriteria(d).flatMap((c) => (d.agentWeights[c.id] === c.weight ? [] : [`${c.name}: ${d.agentWeights[c.id]} -> ${c.weight}`]));

/** The developer adds a criterion (the agent scores it), cancels that, takes one off, puts it back, or sets the weights. */
export function changeCriteria(d: PendingDecision, a: CriteriaAction): { requestId?: string; restored?: boolean } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  const { criteria } = d.request;
  const known = (id: string) => criteria.some((c) => c.id === id);
  if (a.action === 'cancel') {
    const r = d.criterionRequests.find((x) => x.id === a.requestId);
    if (!r || !criterionOpen(r)) return { error: 'nothing left to cancel', status: 409 };
    if (r.delivered) r.withdrawn = true;
    else d.criterionRequests = d.criterionRequests.filter((x) => x !== r);
    touch(d);
    return {};
  }
  if (a.action === 'weights') {
    if (!Object.keys(a.weights).every(known)) return { error: 'unknown criterion', status: 409 };
    d.request = { ...d.request, criteria: criteria.map((c) => ({ ...c, weight: a.weights[c.id] ?? c.weight })) };
    touch(d);
    return {};
  }
  if (a.action === 'remove' || a.action === 'restore') {
    if (!known(a.id)) return { error: 'unknown criterion', status: 409 };
    d.removedCriteria = d.removedCriteria.filter((id) => id !== a.id);
    if (a.action === 'remove') d.removedCriteria.push(a.id);
    touch(d);
    return {};
  }
  const same = criteria.find((c) => sameText(c.name, a.text));
  if (same && d.removedCriteria.includes(same.id)) {
    d.removedCriteria = d.removedCriteria.filter((id) => id !== same.id);
    touch(d);
    return { restored: true };
  }
  if (same) return { error: 'already a criterion', status: 409 };
  const open = d.criterionRequests.filter(criterionOpen);
  if (open.some((x) => sameText(x.text, a.text))) return { error: 'already asked for', status: 409 };
  if (criteria.length + open.length >= MAX_CRITERIA) return { error: `criterion limit reached (${MAX_CRITERIA})`, status: 429 };
  if (d.criterionRequests.length >= MAX_CRITERION_REQUESTS) return { error: `criterion request limit reached (${MAX_CRITERION_REQUESTS})`, status: 429 };
  const r: CriterionRequest = { id: `c${++d.criterionSeq}`, text: a.text, delivered: false };
  d.criterionRequests.push(r);
  touch(d);
  wake(d);
  return { requestId: r.id };
}

/** Criteria the agent received but has not scored yet. */
export function pendingCriteria(d: PendingDecision): CriterionAsk[] {
  return d.criterionRequests.filter((x) => x.delivered && criterionOpen(x)).map((x) => ({ requestId: x.id, text: x.text }));
}

/** Suggestion requests the agent received but has not answered yet. */
export function pendingSuggestions(d: PendingDecision): SuggestionAsk[] {
  return d.suggestionRequests.filter((x) => x.delivered && !x.questions && !x.superseded).map((x) => ({ requestId: x.id, context: x.context }));
}

/** Deep dives the agent received but has not delivered yet. */
export function pendingDives(d: PendingDecision): DiveAsk[] {
  return d.dives.filter((x) => x.delivered && (!x.data || x.partial) && !isRemoved(d, x.optionId)).map((x) => diveAsk(d, x));
}

const partialsIn = (list: Message[]) => (list.some((m) => m.partial) ? { partials: list.flatMap((m) => m.partial ?? []) } : {});

/** Hand every not-yet-delivered developer message to the agent, grouped by thread. */
export function deliverQueued(d: PendingDecision): QuestionResult | null {
  const questions: Question[] = [];
  for (const t of d.threads) {
    const fresh = t.messages.filter((m) => m.from === 'developer' && !m.delivered && !m.withdrawn);
    if (!fresh.length) continue;
    fresh.forEach((m) => (m.delivered = true));
    questions.push({
      threadId: t.id,
      topic: t.topic,
      autoTopic: t.topicAuto,
      text: fresh.map((m) => m.text).join('\n\n'),
      references: fresh.flatMap((m) => m.references ?? []),
      ...(fresh.at(-1)!.page ? { page: fresh.at(-1)!.page } : {}),
      ...(fresh.at(-1)!.focus ? { focus: fresh.at(-1)!.focus } : {}),
      ...(fresh.at(-1)!.screen ? { screen: fresh.at(-1)!.screen } : {}),
      ...partialsIn(fresh),
    });
  }
  const freshDives = d.dives.filter((x) => !x.delivered && !x.data && !isRemoved(d, x.optionId));
  freshDives.forEach((x) => (x.delivered = true));
  const dives = freshDives.map((x) => diveAsk(d, x));
  const freshSuggestions = d.suggestionRequests.filter((x) => !x.delivered);
  freshSuggestions.forEach((x) => (x.delivered = true));
  const suggestions = freshSuggestions.map((x) => ({ requestId: x.id, context: x.context }));
  const freshOptions = d.optionRequests.filter((x) => !x.delivered);
  freshOptions.forEach((x) => (x.delivered = true));
  const newOptions = freshOptions.map((x) => ({ requestId: x.id, name: x.name }));
  const freshFocuses = d.focuses.filter((x) => !x.delivered);
  const freshItems = d.itemRequests.filter((x) => !x.delivered && !onRemovedPage(d, x.at.page));
  const newPick = needsPick(d) && !d.pickAsked;
  if (![questions, dives, suggestions, newOptions, freshFocuses, freshItems].some((list) => list.length) && !newPick && !hasTabNews(d) && !hasRefreshNews(d) && !d.criterionRequests.some((x) => !x.delivered)) return null;
  if (newPick) d.pickAsked = true;
  const pick = newPick ? pendingPick(d) : [];
  freshFocuses.forEach((x) => (x.delivered = true));
  const focuses = focusAsks(d, freshFocuses);
  const { switches, choices } = deliverTabs(d);
  const freshCriteria = d.criterionRequests.filter((x) => !x.delivered);
  freshCriteria.forEach((x) => (x.delivered = true));
  const newCriteria = freshCriteria.map((x) => ({ requestId: x.id, text: x.text }));
  freshItems.forEach((x) => (x.delivered = true));
  const newItems = freshItems.map((x) => itemAsk(d, x));
  const refreshes = refreshAsks(d);
  if (d.refresh) d.refresh.delivered = true;
  // Taking something off, or weighing it differently, is no reason to call the agent: it hears of it along with the next thing it is asked.
  const removedItems = removedLabels(d);
  const news = JSON.stringify(removedItems) !== d.removedTold;
  d.removedTold = JSON.stringify(removedItems);
  const weights = weightChanges(d);
  const weightNews = JSON.stringify(weights) !== d.weightsTold;
  d.weightsTold = JSON.stringify(weights);
  d.rounds++;
  touch(d);
  return { status: 'question', questions, dives, suggestions, newOptions, newItems, newCriteria, focuses, switches, choices, views: pendingViews(d), sections: pendingSections(d), tabBlocks: pendingTabBlocks(d), refreshes, pick, ...(news ? { removedItems } : {}), ...optionNews(d), ...(weightNews ? { weights } : {}), reminder: false };
}

/** Questions the agent received but has not answered yet (cancelled ones excluded). */
export function unansweredQuestions(d: PendingDecision): Question[] {
  return d.threads
    .filter((t) => threadState(t) === 'answering')
    .map((t) => {
      const asked = openMessages(t).filter((m) => m.delivered);
      return {
        threadId: t.id,
        topic: t.topic,
        autoTopic: t.topicAuto,
        text: asked.map((m) => m.text).join('\n\n'),
        references: asked.flatMap((m) => m.references ?? []),
        ...(asked.at(-1)?.page ? { page: asked.at(-1)!.page } : {}),
        ...(asked.at(-1)?.focus ? { focus: asked.at(-1)!.focus } : {}),
        ...(asked.at(-1)?.screen ? { screen: asked.at(-1)!.screen } : {}),
        ...partialsIn(asked),
      };
    });
}

// ---------- agent side ----------

export interface WaitTiming {
  signal?: AbortSignal; // the agent's call was cancelled (Esc): the decision stays open
  sliceMs: number; // the longest one call waits: then "still waiting"...
  again?: boolean; // ...or, if false, "away": the agent doesn't call again by itself
  graceMs: number; // how long the developer may be out of the view before the wait ends; 0 = never
  openMs: number; // before the developer has been in the view at all: how long to wait for them
}
// After "still waiting", the page keeps showing "agent waiting" this long. After a question, the agent may
// work this long before the page suggests looking at its terminal. (The variables are for the tests.)
const REWAIT_MS = Number(process.env.REASONBOARD_REWAIT_MS) || 15_000;
const BUSY_MS = Number(process.env.REASONBOARD_BUSY_MS) || 60_000;

/** How long the agent may be at it: a section of an entire view is a lot to write, and so are the mockups again, or a change to the project. */
const busyMs = (d: PendingDecision) => (isPartial(d) || pendingChoices(d).length || isApplyingPartial(d) || d.refresh?.delivered ? 4 * BUSY_MS : BUSY_MS);

const callTimers = new WeakMap<PendingDecision, NodeJS.Timeout>();

/**
 * The agent's next call is due. reasonBoard can't see its client's permission prompts: a call that doesn't
 * come is the only sign of one, and looks the same as an agent that ended its turn or is still
 * researching. So the page says where to look, without claiming to know which it is.
 */
function expectCall(d: PendingDecision, ms: number, paused: boolean): void {
  clearTimeout(callTimers.get(d));
  const timer = setTimeout(() => {
    if (d.waiter || d.outcome) return;
    d.silent = true;
    if (paused) {
      d.rewaitUntil = undefined;
      d.away = 'detached';
    }
    touch(d);
  }, ms);
  timer.unref();
  callTimers.set(d, timer);
}

/** The agent called a tool for this decision: it is there, whatever the page was saying. */
export function agentCalled(d: PendingDecision): void {
  if (d.silent || d.away) d.version++;
  d.silent = undefined;
  d.away = undefined;
  d.rewaitUntil = undefined;
  if (!d.outcome) expectCall(d, busyMs(d), false); // if this call returns without waiting, the next one is due
}

/** End the wait that is open, if any, for a newer call that takes over. */
const endWait = (d: PendingDecision) => d.waiter?.({ status: 'away', reason: 'replaced' });

/**
 * Wait until the developer does something (decides, dismisses, stops, asks), leaves the view, or the
 * slice runs out. Queued questions and an outcome reached while the agent was away return at once.
 * The optional timeout (d.deadline) settles the decision. One wait at a time: a newer one takes over, because the older
 * may be a call that its client moved to the background, or gave up without saying.
 */
export function waitForNext(d: PendingDecision, t: WaitTiming): Promise<WaitResult> {
  if (d.outcome) return Promise.resolve(d.outcome);
  endWait(d);
  const queued = deliverQueued(d);
  if (queued) return Promise.resolve(queued);

  return new Promise((resolve) => {
    const started = Date.now();
    let release: Released | undefined;
    const check = () => {
      const now = Date.now();
      if (isPresent(d, now)) d.presentAt = now;
      if (d.deadline && now >= d.deadline) return void settle(d, { status: 'timeout' });
      // graceMs 0: leaving the view never ends the wait (REASONBOARD_AWAY_GRACE_MS is off by default)
      const gone = d.presentAt === undefined ? now - d.createdAt >= t.openMs : t.graceMs > 0 && now - d.presentAt >= t.graceMs;
      if (gone) return end({ status: 'away', reason: d.presentAt === undefined ? 'not-opened' : 'left' });
      if (now - started >= t.sliceMs) end(t.again === false ? { status: 'away', reason: 'limit' } : { status: 'waiting' });
    };
    const end = (r: Released) => {
      release = r;
      d.waiter?.(r);
    };
    const onAbort = () => end({ status: 'away', reason: 'detached' });
    const timer = setInterval(check, Math.max(20, Math.min(250, (t.graceMs || Infinity) / 3, t.sliceMs / 3)));
    d.waiter = (r) => {
      clearInterval(timer);
      t.signal?.removeEventListener('abort', onAbort);
      d.waiter = undefined;
      if (r === release && r.status === 'away') d.away = r.reason;
      if (r === release && r.status === 'waiting' && isPartial(d)) expectCall(d, busyMs(d), false); // it was told to send the rest
      else if (r === release && r.status === 'waiting') {
        d.rewaitUntil = Date.now() + REWAIT_MS;
        expectCall(d, REWAIT_MS, true);
      } else if (r.status === 'question') expectCall(d, busyMs(d), false);
      else clearTimeout(callTimers.get(d)); // it's over, or the agent was told to stop waiting
      touch(d);
      resolve(r);
    };
    d.away = undefined;
    d.silent = undefined;
    d.rewaitUntil = undefined;
    d.version++; // the page shows "agent waiting" now
    if (t.signal?.aborted) onAbort();
    else {
      t.signal?.addEventListener('abort', onAbort, { once: true });
      check();
    }
  });
}

/**
 * The developer decided (or declined) in the agent's chat instead of the view, and confirmed that the
 * view can close. First outcome wins: if the view already settled it, that outcome is returned.
 */
export function closeFromChat(
  d: PendingDecision,
  c: { optionId?: string; declined?: boolean; developerWords: string; rationale?: string }
): { ok: true; outcome: Outcome; already: boolean } | { ok: false; error: string } {
  if (d.outcome) return { ok: true, outcome: d.outcome, already: true };
  const words = c.developerWords.trim();
  const known = c.declined || d.request.options.some((o) => o.id === c.optionId);
  if (c.optionId && !c.declined) d.removedOptions = d.removedOptions.filter((id) => id !== c.optionId); // chosen after all
  if (known) endWait(d); // it would tell the agent the same, a second time
  if (c.declined) settle(d, { status: 'cancelled', via: 'chat', developerWords: words });
  else {
    if (!known)
      return { ok: false, error: `"${c.optionId}" is not an option id of this decision (${d.request.options.map((o) => o.id).join(', ')})` };
    settle(d, { status: 'decided', optionId: c.optionId!, rationale: c.rationale?.trim() || undefined, decidedAt: Date.now(), via: 'chat', developerWords: words });
  }
  return { ok: true, outcome: d.outcome!, already: false };
}

/**
 * Record the agent's answers, optional revisions and deep dives. All-or-nothing on errors: if
 * anything is invalid, nothing is applied. Guardrails: options can be updated (patched) or added,
 * never removed (only the developer does); the merged request must still pass the full DecisionRequest validation. Answers
 * to questions the developer cancelled are dropped (with a warning), not shown. Deep dives are
 * validated block by block; an error carries the format of the kinds that failed.
 */
export function applyAgentReply(
  d: PendingDecision,
  answers: ContinueDecision['answers'],
  revise: ContinueDecision['revise'],
  deepDives: DeepDiveInput[] = [],
  suggested: ContinueDecision['suggestedQuestions'] = [],
  weighed: ContinueDecision['weighedOptions'] = [],
  blockItems: ContinueDecision['blockItems'] = [],
  editBlocks: ContinueDecision['editBlocks'] = [],
  { editElements = [], viewSections = [], focusViews = [], tabDecisions = [], partialDecisions = [], nextSections, updatedMockups }: Partial<Pick<ContinueDecision, 'editElements' | 'viewSections' | 'focusViews' | 'tabDecisions' | 'partialDecisions' | 'nextSections' | 'updatedMockups'>> = {}
): { ok: true; warnings: string[]; opened: string[] } | { ok: false; error: string } {
  const warnings: string[] = [];
  const suggestionsIn: { r: SuggestionRequest; questions: string[] }[] = [];
  for (const sq of suggested) {
    const r = d.suggestionRequests.find((x) => x.id === sq.requestId);
    if (!r && Number(sq.requestId.slice(1)) > d.suggestionSeq) return { ok: false, error: `unknown requestId "${sq.requestId}"` };
    if (!r || r.superseded) continue; // the developer picked something else since: nobody is waiting for these
    suggestionsIn.push({ r, questions: sq.questions });
  }
  const accepted: { t: Thread; a: ContinueDecision['answers'][number] }[] = [];
  for (const a of answers) {
    const t = d.threads.find((x) => x.id === a.threadId);
    if (!t) return { ok: false, error: `unknown threadId "${a.threadId}"` };
    const sinceAnswer = t.messages.slice(lastAgentIndex(t) + 1).filter((m) => m.from === 'developer');
    if (threadState(t) !== 'answering' && sinceAnswer.length > 0 && sinceAnswer.every((m) => m.withdrawn)) {
      warnings.push(`The developer cancelled the question in ${a.threadId}, so your answer was not shown. Do not repeat it.`);
      continue;
    }
    if (threadState(t) !== 'answering') warnings.push(`Thread ${a.threadId} had no open question; your answer was added anyway.`);
    if (a.topic && !t.topicAuto) warnings.push(`The developer named topic ${a.threadId} themselves, so it was not renamed.`);
    accepted.push({ t, a });
  }

  let next: DecisionRequest | undefined;
  let added: string[] = [];
  let updated: string[] = [];
  // direct callers (preview, tests) may leave the lists out: the MCP schema fills them in
  if (revise) revise = { ...revise, updateOptions: revise.updateOptions ?? [], addOptions: revise.addOptions ?? [] };
  const wantsRevision = !!revise && (revise.updateOptions.length > 0 || revise.addOptions.length > 0 || !!revise.recommendation || !!revise.overview || !!revise.addOverview?.length);
  if (wantsRevision && d.outcome) {
    warnings.push('The decision is already closed, so the revisions were not applied.');
  } else if (wantsRevision && revise) {
    const ids = new Set(d.request.options.map((o) => o.id));
    for (const o of revise.updateOptions)
      if (!ids.has(o.id)) return { ok: false, error: `updateOptions: "${o.id}" is not an existing option id (use addOptions for new ones)` };
    for (const o of revise.addOptions)
      if (ids.has(o.id)) return { ok: false, error: `addOptions: "${o.id}" already exists (${isRemoved(d, o.id) ? 'the developer took it off the page, and only they can put it back, there' : 'use updateOptions to change it'})` };
    if (revise.recommendation && isRemoved(d, revise.recommendation.optionId))
      return { ok: false, error: `recommendation: the developer took "${revise.recommendation.optionId}" off the page. Recommend one of those left (${activeOptions(d).map((o) => o.id).join(', ')})` };
    const [count, limit] = [activeOptions(d).length + revise.addOptions.length, optionLimit(d.request)];
    if (revise.addOptions.length && count > limit) return { ok: false, error: `addOptions: at most ${limit} options on the page (${count} with these)` };
    // A patch replaces only the fields it carries.
    const byId = new Map(revise.updateOptions.map((o) => [o.id, Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))]));
    // It may not know of the criteria the developer added, or forget them: their scores stay unless it sends new ones.
    const sent = new Set(d.originalRequest.criteria.map((c) => c.id));
    const own = new Set(d.request.criteria.map((c) => c.id).filter((id) => !sent.has(id)));
    for (const o of d.request.options) {
      const patch = byId.get(o.id) as { scores?: typeof o.scores } | undefined;
      if (patch?.scores) patch.scores = [...patch.scores, ...o.scores.filter((s) => own.has(s.criterionId) && !patch.scores!.some((p) => p.criterionId === s.criterionId))];
    }
    const merged = {
      ...d.request,
      options: [...d.request.options.map((o) => (byId.has(o.id) ? { ...o, ...byId.get(o.id) } : o)), ...revise.addOptions],
      recommendation: revise.recommendation ?? d.request.recommendation,
      // addOverview appends to the overview (the new one, if this revision also replaces it)
      overview: revise.addOverview?.length ? [...(revise.overview ?? d.request.overview ?? []), ...revise.addOverview] : (revise.overview ?? d.request.overview),
    };
    const parsed = StoredRequest.safeParse(merged);
    if (!parsed.success)
      return {
        ok: false,
        error: 'revision is invalid: ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      };
    next = parsed.data;
    updated = [...byId.keys()];
    added = revise.addOptions.map((o) => o.id);
  }

  // The next sections of the page: not a revision, the page adds them to what it shows.
  let arrived: DecisionRequest | undefined;
  if (nextSections && !d.outcome) {
    const r = addPageSections(next ?? d.request, nextSections, d.removedOptions);
    if ('error' in r) return { ok: false, error: r.error };
    arrived = r.request;
  }
  const after = arrived ?? next ?? d.request;

  const optionIds = new Set(after.options.map((o) => o.id));
  const weighedIn: { r: OptionRequest; optionId?: string; reason?: string }[] = [];
  // Once the decision is closed its options stay as they were: there is nothing to link a request to.
  for (const w of d.outcome ? [] : weighed) {
    const r = d.optionRequests.find((x) => x.id === w.requestId);
    if (!r) return { ok: false, error: `weighedOptions: unknown requestId "${w.requestId}"` };
    if (w.optionId && !optionIds.has(w.optionId))
      return { ok: false, error: `weighedOptions "${w.requestId}": "${w.optionId}" is not an option id; add the option with revise.addOptions in the same call` };
    if (isOpen(r)) weighedIn.push({ r, optionId: w.optionId, reason: w.reason });
  }
  for (const dd of deepDives)
    if (!optionIds.has(dd.optionId)) return { ok: false, error: `deepDives: "${dd.optionId}" is not an option id` };
    else if (isRemoved(d, dd.optionId)) warnings.push(`The developer took "${dd.optionId}" off the page, so its deep dive is not shown. Send no more of it.`);

  const dives: DeepDive[] = [];
  const diveErrors: string[] = [];
  const failedKinds = new Set<BlockKind>();
  deepDives.forEach((dd, i) => {
    const v = validateDive(dd, `deepDives[${i}]`);
    if (v.ok) dives.push(v.dive);
    else {
      diveErrors.push(...v.errors);
      v.kinds.forEach((k) => failedKinds.add(k));
    }
  });
  if (diveErrors.length)
    return {
      ok: false,
      error:
        `invalid deep dive: ${diveErrors.slice(0, 12).join('; ')}\n` +
        [...failedKinds].map((k) => `Format of ${k}: ${BLOCKS[k].spec}`).join('\n'),
    };
  const newSections = new Map<string, Sections>(); // the deep dives as they will be
  // A part continues the page the agent already started (more: true earlier), and `add` extends a page
  // already shown; the limits hold for the whole page.
  for (const dd of dives) {
    const existing = d.dives.find((x) => x.optionId === dd.optionId && x.data);
    if (dd.add && !existing) return { ok: false, error: `deepDives "${dd.optionId}": add needs a deep dive already shown for it; send the whole page instead` };
    const started = existing && (existing.partial || dd.add) ? existing.data : undefined;
    if (!started && !dd.benefits.length) return { ok: false, error: `deepDives "${dd.optionId}": benefits are required in the first part` };
    const sections = [...(started?.sections ?? []), ...dd.sections];
    newSections.set(dd.optionId, sections);
    const blocks = sections.flatMap((s) => s.blocks);
    if (sections.length > MAX_DIVE_SECTIONS)
      return { ok: false, error: `deepDives "${dd.optionId}": at most ${MAX_DIVE_SECTIONS} sections in the whole page (${sections.length} with the earlier parts)` };
    if (blocks.length > MAX_DIVE_BLOCKS)
      return { ok: false, error: `deepDives "${dd.optionId}": at most ${MAX_DIVE_BLOCKS} blocks in the whole page (${blocks.length} with the earlier parts): keep what matters most` };
    if (blocks.filter((b) => b.kind === 'files').length > 1) return { ok: false, error: `deepDives "${dd.optionId}": at most one "files" block in the whole page` };
  }

  // The change comes with the answer to the question that asked for it: null if so, false if that question was cancelled.
  const unanswered = (threadId: string, what: string): string | false | null => {
    if (accepted.some(({ t }) => t.id === threadId)) return null;
    if (!answers.some((a) => a.threadId === threadId)) return `${what}: send the answer to ${threadId} in the same call, saying what changed`;
    warnings.push(`So ${what.replace(/^\w+ /, '')} was not changed either.`);
    return false;
  };
  // What a Component focus page is about. How a choice there went counts after the decision is closed too: the project changed.
  const tabsIn: { focusId: string; commit: (f: Focus) => Focus; next?: TabDecision; resent?: boolean }[] = [];
  const tabNext = (id: string) => tabsIn.find((x) => x.next?.id === id)?.next;
  for (const e of tabDecisions) {
    const f = d.focuses.find((x) => x.id === e.focusId);
    if (!f) return { ok: false, error: `tabDecisions: unknown focusId "${e.focusId}"` };
    if (tabsIn.some((x) => x.focusId === f.id)) return { ok: false, error: `tabDecisions: "${f.id}" is there twice; send one entry for each tab in a call` };
    const problem = e.threadId && !d.outcome ? unanswered(e.threadId, `tabDecisions "${f.id}"`) : null;
    if (problem) return { ok: false, error: problem };
    if (problem === false) continue;
    const r = prepareTab(d, f, e);
    if ('error' in r) return { ok: false, error: r.error };
    if (r.warning) warnings.push(r.warning);
    tabsIn.push({ focusId: f.id, ...r });
  }
  // Parts of an option built before the decision. One that is in the project counts whatever happened meanwhile: the project changed.
  const partialsDone: ((now: number) => void)[] = [];
  for (const e of partialDecisions) {
    const name = `partialDecisions "${e.id ?? e.part ?? ''}"`;
    if (partialDecisions.some((x) => x !== e && x.id && x.id === e.id)) return { ok: false, error: `${name} is there twice` };
    const r = preparePartial(d, e, optionIds);
    if ('error' in r) return { ok: false, error: r.error };
    const changed = !!e.applied || !!e.undone;
    if (!answers.some((a) => a.threadId === e.threadId) && !d.outcome) return { ok: false, error: `${name}: send the answer to ${e.threadId} in the same call, saying what you did or would do` };
    if (!changed && (d.outcome || !accepted.some(({ t }) => t.id === e.threadId))) continue; // closed or cancelled: nobody to ask
    if (changed && !d.outcome && !accepted.some(({ t }) => t.id === e.threadId)) warnings.push(`They cancelled the question about ${name.replace(/^\w+ /, '')}, but the project had changed already, so the page lists it. Do not undo it unless they ask.`);
    partialsDone.push(r.commit);
  }
  if (!d.outcome)
    for (const { t } of accepted)
      for (const p of partialsDue(d, t.id))
        if (!partialDecisions.some((e) => e.id === p.id))
          return { ok: false, error: `In ${t.id} they pressed "Apply it in the project" for ${p.id} ("${p.part}"): do it, and send with the answer partialDecisions [{"threadId":"${t.id}","id":"${p.id}","applied":{"files":["..."]}}], or "blocked":"why"` };
  // What the developer added or removed stays with its block, also when this reply replaces the page it is on.
  const sectionsAfter = (page: BlockPage): Sections =>
    (page.kind === 'decision' ? after.overview : page.kind === 'tab' ? tabNext(page.id)?.sections : newSections.get(page.optionId)) ?? pageSections(d, page);
  const itemsIn: { r: ItemRequest; items?: Record<string, unknown>; reason?: string }[] = [];
  const criteriaIn: { r: CriterionRequest; criterion?: Extract<ReturnType<typeof parseCriterion>, { criterion: unknown }>['criterion']; reason?: string }[] = [];
  for (const x of d.outcome ? [] : blockItems) {
    if (x.requestId.startsWith('c')) {
      const r = d.criterionRequests.find((y) => y.id === x.requestId);
      if (!r) return { ok: false, error: `blockItems: unknown requestId "${x.requestId}"` };
      if (r.withdrawn) warnings.push(`The developer cancelled ${x.requestId}, so it was not added. Do not bring it up.`);
      if (!criterionOpen(r)) continue;
      if (x.reason) {
        criteriaIn.push({ r, reason: x.reason });
        continue;
      }
      const parsed = parseCriterion(x, [...optionIds], d.removedOptions);
      if ('error' in parsed) return { ok: false, error: parsed.error };
      criteriaIn.push({ r, criterion: parsed.criterion });
      continue;
    }
    const r = d.itemRequests.find((y) => y.id === x.requestId);
    if (!r) {
      if (Number(x.requestId.slice(1)) > d.itemSeq) return { ok: false, error: `blockItems: unknown requestId "${x.requestId}"` };
      warnings.push(`The block that ${x.requestId} was for is no longer on the page, so it was not added.`);
      continue;
    }
    if (r.withdrawn) {
      warnings.push(`The developer cancelled ${x.requestId}, so it was not added. Do not bring it up.`);
      continue;
    }
    if (!itemOpen(r)) continue; // answered already
    const place = follow(sectionsAfter(r.at.page), r.at);
    if (!place) {
      warnings.push(`The block that ${x.requestId} was for is no longer on the page, so it was not added.`);
      continue;
    }
    if (x.reason) {
      itemsIn.push({ r, reason: x.reason });
      continue;
    }
    const parsed = parseItems(blockAt(sectionsAfter(r.at.page), place)!, r.at.kind, x, d.removedOptions);
    if ('error' in parsed) return { ok: false, error: parsed.error };
    itemsIn.push({ r, items: parsed.items });
  }
  // Blocks changed in place, each with the answer to the question that asked for it.
  const edits: PreparedEdit[] = [];
  const whole = (dd: DeepDive) => !dd.add && !d.dives.find((x) => x.optionId === dd.optionId)?.partial; // sends the page again
  if ((editBlocks.length || editElements.length || viewSections.length || focusViews.length) && d.outcome) warnings.push('The decision is already closed, so the blocks were not changed.');
  // Component focus: completing what the developer opened, or opening what they asked for.
  const focusIn: Focus[] = [];
  const opened: string[] = [];
  for (const e of d.outcome ? [] : focusViews) {
    if (!e.focusId === !(e.threadId && e.ref)) return { ok: false, error: 'focusViews: give focusId, or threadId and ref' };
    let f = e.focusId ? d.focuses.find((x) => x.id === e.focusId) : undefined;
    if (e.focusId && !f) return { ok: false, error: `focusViews: unknown focusId "${e.focusId}"` };
    if (!f) {
      const problem = unanswered(e.threadId!, `focusViews "#${refKey(e.ref!)}"`);
      if (problem) return { ok: false, error: problem };
      if (problem === false) continue;
      const r = referenceOf(d, e.threadId!, e.ref!);
      const at = r?.target?.type === 'block' ? r.target : undefined;
      if (!r?.element || !at) return { ok: false, error: `focusViews "#${refKey(e.ref!)}": that reference is not an element of a mockup: ask the developer to point at the component inside one` };
      f = focusOn(d, at, r.element) ?? createFocus(d, at, r.element, { title: e.title });
      if (!f) return { ok: false, error: `focusViews "#${refKey(e.ref!)}": that element is no longer in the mockup` };
      if (!d.focuses.includes(f)) {
        if (d.focuses.length + opened.length >= MAX_FOCUSES) return { ok: false, error: `focusViews: at most ${MAX_FOCUSES} components on their own` };
        f = { ...f, id: `f${d.focuses.length + opened.length + 1}` };
      }
      f = { ...f, threadId: e.threadId };
      if (!opened.includes(f.id)) opened.push(f.id);
    }
    if (!f.at) {
      warnings.push(`The preview that ${f.id} was about is no longer on the page.`);
      focusIn.push({ ...f, answered: true });
      continue;
    }
    const r = completeFocus(d, f, e);
    if ('error' in r) return { ok: false, error: r.error };
    focusIn.push({ ...r.focus, delivered: true, time: opened.includes(f.id) ? Date.now() : f.time });
  }
  // Everything that changes a block goes into one edit of it: the block, an element of its mockups, sections of a view.
  const wanted = new Map<string, Edit & { renumbered: Renumbered[] }>();
  const tabsOfNew = (e: Edit) => !!e.perOption && !!added.length && Object.keys(e.perOption).every((tab) => added.includes(tab));
  for (const e of d.outcome ? [] : editBlocks) {
    // An option added in this call gets its tabs in the blocks that are there: no question asked for that. In the blocks of
    // a tab, any option that has none. And the mockups are brought up to date with the code because of the code.
    if (!e.threadId && !tabsOfNew(e) && !fillsTab(d, e) && !(d.refresh && e.kind === 'preview')) return { ok: false, error: `editBlocks "${e.block}": send the threadId of the question that asked for it. Only the tabs of an option added in this same call need none` };
    const problem = e.threadId ? unanswered(e.threadId, `editBlocks "${e.block}"`) : null;
    if (problem) return { ok: false, error: problem };
    if (problem === false) continue;
    if (wanted.has(e.block)) return { ok: false, error: `editBlocks: "${e.block}" is there twice; send it once, with every change` };
    wanted.set(e.block, { ...e, renumbered: [] });
  }
  const change = (address: string, threadId: string, tabs: Record<string, unknown>, renumbered: Renumbered[] = []) => {
    const w = wanted.get(address);
    wanted.set(address, {
      ...(w ?? { block: address, kind: 'preview' }),
      threadId: w?.threadId || threadId || undefined,
      ...('' in tabs ? { data: tabs[''] } : { perOption: tabs }),
      renumbered: [...(w?.renumbered ?? []), ...renumbered],
    });
  };
  // A change asked for on a Component focus page is a draft of that page: the main options get it when it is saved there.
  const drafts = new Map<string, Drafts>();
  const askedOnFocus = (threadId: string) => {
    const t = d.threads.find((x) => x.id === threadId);
    const asked = t?.messages.filter((m) => m.from === 'developer' && !m.withdrawn) ?? []; // also if it was answered already
    const id = (asked.filter((m) => m.delivered).at(-1) ?? asked.at(-1))?.focus;
    return focusIn.find((x) => x.id === id) ?? d.focuses.find((x) => x.id === id);
  };
  const draftOne = (f: Focus, threadId: string, tab: string, by: { css?: string; html?: string }, inside?: Locator): string | undefined => {
    const own = { ...f, draft: { ...f.draft, ...drafts.get(f.id) } };
    const next = changeDraft(d, own, tab, by, threadId, inside);
    if ('error' in next) return next.error;
    const r = prepareDraft(d, f, { [tab]: next }); // as it will be saved
    if ('error' in r) return r.error;
    drafts.set(f.id, { ...drafts.get(f.id), [tab]: next });
    return undefined;
  };
  for (const [name, list] of [['editBlocks', editBlocks], ['viewSections', viewSections]] as const)
    for (const e of d.outcome ? [] : list) {
      const f = e.threadId ? askedOnFocus(e.threadId) : undefined;
      if (f?.at && addressOf(f.at) === e.block)
        return { ok: false, error: `${name} "${e.block}": they asked on a Component focus page, where a change is a draft until they save it, and this would change the main mockups at once. Change the component with editElements and "focusId":"${f.id}". What is not in that component can only change from the main page: say so in the answer` };
    }
  const tabsNow = (address: string) => {
    const now = tabsAt(d, address);
    const w = wanted.get(address);
    return now && { ...now, ...(w?.perOption ?? (w?.data === undefined ? {} : { '': w.data })) };
  };
  const later: (() => void)[] = []; // over what the developer saved for that element
  /** One element, where it is after the changes before it in this call. */
  const changeOne = (address: string, threadId: string, at: Locator, by: { css?: string; html?: string }): string | undefined => {
    if (by.css === undefined && by.html === undefined) return 'nothing to change; send css or html';
    const loc = (wanted.get(address)?.renumbered ?? []).reduce<Locator | undefined>((l, x) => l && renumber(l, x), at);
    const x = loc ? changeElement(tabsNow(address)!, loc, by) : { error: 'another change in this call takes it out' };
    if ('error' in x) return x.error;
    change(address, threadId, x.tabs, [x.renumbered]);
    later.push(() => changedLater(d, address, at, by));
    return undefined;
  };
  const found: { focusId: string; loc: Locator }[] = []; // where each component was when it changed
  for (const e of d.outcome ? [] : editElements) {
    if (!e.ref === !e.focusId) return { ok: false, error: 'editElements: give ref, for what they pointed at, or focusId with perOption, for the component of a Component focus page' };
    const what = `editElements "${e.focusId ?? `#${refKey(e.ref!)}`}"`;
    const problem = unanswered(e.threadId, what);
    if (problem) return { ok: false, error: problem };
    if (problem === false) continue;
    if (e.focusId) {
      const f = focusIn.find((x) => x.id === e.focusId) ?? d.focuses.find((x) => x.id === e.focusId);
      if (!f) return { ok: false, error: `${what}: there is no component with that focusId` };
      const alone = !!f.at && '' in (mockupsAt(d, f.at) ?? {}); // a mockup without tabs
      const own: [string, { css?: string; html?: string }][] = e.perOption ? Object.entries(e.perOption) : alone ? [['', e]] : [];
      if (!own.length) return { ok: false, error: `${what}: say in which options it changes, and how: "perOption":{"<optionId>":{"html":"..."}}` };
      for (const [tab, by] of own) {
        if (isRemoved(d, tab)) continue; // taken off the page meanwhile
        const loc = componentAt(d, f, tab);
        if (askedOnFocus(e.threadId)) {
          const no = draftOne(f, e.threadId, tab, by);
          if (no) return { ok: false, error: `${what}${tab ? `, in "${tab}"` : ''}: ${no}` };
          continue;
        }
        const wrong = 'error' in loc ? loc.error : changeOne(addressOf(f.at!), e.threadId, loc, by);
        if (wrong) return { ok: false, error: `${what}${tab ? `, in "${tab}"` : ''}: ${wrong}` };
        if (!('error' in loc)) found.push({ focusId: f.id, loc });
      }
      continue;
    }
    if (e.perOption) return { ok: false, error: `${what}: perOption goes with focusId; a reference is one element, in one option` };
    const r = referenceOf(d, e.threadId, e.ref!);
    const address = r && pointedBlock(d, r);
    if (!r?.element || !address || !tabsNow(address)) return { ok: false, error: `${what}: that reference is not an element of a mockup${r ? '; change the block with editBlocks' : ''}` };
    const on = askedOnFocus(e.threadId);
    const inIt = !!on?.at && addressOf(on.at) === address && placeInside(d, on, r.element) !== undefined;
    const wrong = inIt ? draftOne(on, e.threadId, r.element.tab, e, r.element) : changeOne(address, e.threadId, r.element, e);
    if (wrong) return { ok: false, error: `${what}: ${wrong}` };
  }
  for (const e of d.outcome ? [] : viewSections) {
    const what = `viewSections "${e.block}"`;
    const problem = e.threadId ? unanswered(e.threadId, what) : null;
    if (problem) return { ok: false, error: problem };
    if (problem === false) continue;
    const tabs = tabsNow(e.block);
    if (!tabs) return { ok: false, error: `${what}: there is no preview there. The previews on the page: ${previewsIn(d).map((x) => x.address).join(', ') || 'none'}` };
    const x = addSections('' in tabs ? { data: tabs[''] } : { perOption: tabs }, e, [...optionIds]);
    if ('error' in x) return { ok: false, error: `${what}: ${x.error}` };
    change(e.block, e.threadId ?? '', x.tabs);
  }
  const sentAgain = (page: BlockPage) =>
    page.kind === 'decision' ? !!revise?.overview : page.kind === 'tab' ? tabsIn.some((x) => x.next?.id === page.id && x.resent) : dives.some((dd) => dd.optionId === page.optionId && whole(dd));
  const optionsOf = (page: BlockPage) => (page.kind === 'tab' ? (tabNext(page.id)?.options ?? optionsOnTab(d, page.id)) : after.options).map((o) => o.id);
  for (const e of wanted.values()) {
    const r = prepareEdit(d, e, after, sentAgain, optionsOf);
    if ('error' in r) {
      const sent = editBlocks.some((x) => x.block === e.block) ? 'editBlocks' : viewSections.some((x) => x.block === e.block) ? 'viewSections' : 'editElements'; // name what the agent sent
      return { ok: false, error: r.error.replace(/^editBlocks/, sent) };
    }
    edits.push(r);
  }

  const ended = updatedMockups && !d.outcome ? endRefresh(d, updatedMockups.requestId, updatedMockups.note) : undefined;
  if (ended && 'error' in ended) return { ok: false, error: ended.error };
  if (ended?.warning) warnings.push(ended.warning);

  // Pointing at a block and getting another one next to it is the likely mistake: asked about once, then it is the agent's call.
  const addsBlocks = !!revise?.addOverview?.length || (!!revise?.overview && !added.length) || dives.some((dd) => dd.add || (whole(dd) && d.dives.some((x) => x.optionId === dd.optionId && x.data)));
  if (addsBlocks && !d.outcome)
    for (const { t } of accepted) {
      const about = openMessages(t).filter((m) => m.delivered && !d.addedBeside.has(m.id));
      const address = about.flatMap((m) => m.references ?? []).map((r) => pointedBlock(d, r)).find(Boolean);
      if (!address || edits.some((x) => x.threadId === t.id)) continue;
      about.forEach((m) => d.addedBeside.add(m.id));
      return {
        ok: false,
        error: `In ${t.id} the developer pointed at ${address}. If they asked to change it, edit it in place with editBlocks instead of adding a section or sending the page again; if it cannot take the change, add nothing and say why in the answer. Only if they did ask for something new, send the same call again`,
      };
    }

  // commit
  const now = Date.now();
  for (const { r, questions } of suggestionsIn) r.questions = questions;
  for (const commit of partialsDone) commit(now);
  for (const { r, optionId, reason } of weighedIn) Object.assign(r, { delivered: true, optionId, reason });
  for (const { r, items, reason } of itemsIn) Object.assign(r, { delivered: true, items, reason });
  // What the developer added, removed or pointed at stays with its block.
  mapPlaces(d, (p) => follow(sectionsAfter(p.page), p));
  d.removedItems = d.removedItems.filter((x) => !itemsIn.some(({ r }) => sameBlock(r.at, x.at) && addedLabels(r).some((l) => sameText(l, x.label))));
  for (const { more, add, ...dd } of dives) {
    const existing = d.dives.find((x) => x.optionId === dd.optionId);
    const started = existing?.partial || add ? existing?.data : undefined;
    const data: DeepDive = started ? { ...started, benefits: dd.benefits.length ? dd.benefits : started.benefits, sections: [...started.sections, ...dd.sections] } : dd;
    if (existing) Object.assign(existing, { data, readyAt: now, delivered: true, partial: !!more });
    else d.dives.push({ optionId: dd.optionId, requestedAt: now, delivered: true, readyAt: now, data, partial: !!more });
  }
  for (const { t, a } of accepted) {
    t.messages.push({ id: `m${++d.messageSeq}`, from: 'agent', text: a.answer, at: now, delivered: true });
    if (a.topic && t.topicAuto) {
      t.topic = a.topic;
      t.topicAuto = false;
    }
  }
  if (arrived) {
    const isNew = (c: { id: string }) => !d.request.criteria.some((x) => x.id === c.id);
    const criteria = arrived.criteria.filter(isNew);
    for (const c of criteria) d.agentWeights[c.id] = c.weight;
    d.originalRequest = { ...d.originalRequest, criteria: [...d.originalRequest.criteria, ...criteria] };
    d.request = arrived;
    if (!arrived.more?.length) d.showDiagram = showsDiagram(arrived);
  }
  if (next) {
    d.request = after;
    if (revise?.recommendation) d.pickAsked = false;
    if (revise?.overview) d.showDiagram = showsDiagram(after); // sections only added leave the diagram as it was
    d.revisions.push({
      at: now,
      round: d.rounds,
      added,
      updated,
      recommendationChanged: !!revise?.recommendation,
      threadIds: accepted.map(({ a }) => a.threadId),
    });
  }
  // Not a revision either: the page draws only these blocks again.
  for (const f of focusIn) {
    const i = d.focuses.findIndex((x) => x.id === f.id);
    const was = d.focuses[i];
    const own = drafts.get(f.id) ?? {};
    // the new line under a mockup goes with its draft
    const tabs = Object.fromEntries(
      Object.entries(f.tabs).map(([tab, x]) => {
        const old = was?.tabs[tab]?.note;
        if (!own[tab] || x.note === old) return [tab, x];
        own[tab] = { ...own[tab]!, note: x.note };
        const { note: _, ...rest } = x;
        return [tab, { ...rest, ...(old === undefined ? {} : { note: old }) }];
      })
    );
    if (was) d.focuses[i] = { ...f, tabs, at: was.at };
    else d.focuses.push({ ...f, tabs });
  }
  d.focuses = d.focuses.map((f) => (drafts.has(f.id) ? { ...f, draft: { ...f.draft, ...drafts.get(f.id) } } : f));
  later.forEach((f) => f()); // before anything moves: it goes by where each element was
  for (const { focusId, commit } of tabsIn) d.focuses = d.focuses.map((f) => (f.id === focusId ? commit(f) : f));
  // Its new markup may not look like the one it was found by: from here on it is followed by its place.
  for (const { focusId, loc } of found) d.focuses = d.focuses.map((f) => (f.id === focusId ? { ...f, tabs: { ...f.tabs, [loc.tab]: { ...f.tabs[loc.tab], loc } } } : f));
  const before = new Map(d.focuses.flatMap((f): [string, Record<string, Mockup>][] => (mockupsAt(d, f.at) ? [[f.id, mockupsAt(d, f.at)!]] : [])));
  for (const x of edits) {
    x.commit();
    relocate(d, x, wanted.get(x.address)!.renumbered);
    if (x.threadId || added.length) d.edits.push({ at: x.at, ...(x.at ? {} : { builtin: x.address }), label: x.label, threadId: x.threadId, time: now });
  }
  if (d.refresh && edits.some((x) => x.at?.kind === 'preview')) {
    d.refresh.drew = true;
    findFocusesAgain(d, before);
  }
  ended?.commit();
  // Not a revision: only the comparison changes, and the page draws only that again.
  for (const { r, criterion, reason } of criteriaIn) {
    if (!criterion) {
      r.reason = reason;
      continue;
    }
    const { scores, ...c } = criterion;
    const existing = d.request.criteria.find((y) => sameText(y.name, c.name));
    r.criterionId = existing?.id ?? freeId(`added-${r.id}`, d.request.criteria);
    d.removedCriteria = d.removedCriteria.filter((id) => id !== r.criterionId);
    if (existing) continue; // the same thing under another name: the page points at it
    d.agentWeights[r.criterionId] = c.weight;
    d.request = {
      ...d.request,
      criteria: [...d.request.criteria, { id: r.criterionId, ...c }],
      options: d.request.options.map((o) => ({ ...o, scores: scores[o.id] ? [...o.scores, { criterionId: r.criterionId!, ...scores[o.id]! }] : o.scores })),
    };
  }
  touch(d);
  return { ok: true, warnings, opened };
}

/** "Update mockups": the developer changed the code. The agent hears of it only if a file that the mockups come from is another one now, or if `force`. */
export async function updateMockups(d: PendingDecision, force: boolean): Promise<'asked' | 'unchanged'> {
  const r = await askRefresh(d, { force });
  if (r === 'asked') {
    touch(d);
    wake(d);
  }
  return r;
}

/** The drafts of some main options, checked as what they will be in the main mockups. */
function prepareDraft(d: PendingDecision, f: Focus, drafts: Drafts): { edit: PreparedEdit; renumbered: Renumbered[]; at: Locator[] } | { error: string } {
  const address = f.at && addressOf(f.at);
  let tabs = address ? tabsAt(d, address) : undefined;
  if (!address || !tabs) return { error: 'the preview it was about is no longer on the page' };
  const renumbered: Renumbered[] = [];
  const at: Locator[] = [];
  for (const [tab, x] of Object.entries(drafts)) {
    const loc = componentAt(d, f, tab);
    if ('error' in loc) return loc;
    const r = changeElement(tabs, loc, { html: x.html, css: x.css || undefined }, x.rules);
    if ('error' in r) return r;
    tabs = r.tabs;
    renumbered.push(r.renumbered);
    at.push(loc);
  }
  const ids = d.request.options.map((o) => o.id);
  const threadId = Object.values(drafts).at(-1)?.threadId;
  const edit = prepareEdit(d, { block: address, kind: 'preview', threadId, ...('' in tabs ? { data: tabs[''] } : { perOption: tabs }) }, d.request, () => false, () => ids);
  return 'error' in edit ? { error: edit.error.replace(/^editBlocks/, 'editElements') } : { edit, renumbered, at };
}

type DraftResult = { ok: true } | { error: string; status: number };
/** What they changed on a Component focus page becomes part of the main options they chose. In the others it is dropped: nothing is left waiting. */
export function saveDraft(d: PendingDecision, focusId: string, scope: 'all' | string[]): DraftResult {
  const f = d.focuses.find((x) => x.id === focusId);
  if (!f) return { error: 'unknown component', status: 400 };
  const tabs = draftTabs(d, f).filter((tab) => scope === 'all' || scope.includes(tab));
  if (!tabs.length) return { error: 'nothing to save', status: 409 };
  const own: Drafts = Object.fromEntries(tabs.map((tab): [string, Draft] => [tab, f.draft![tab]!]));
  const r = prepareDraft(d, f, own);
  if ('error' in r) return { error: 'this mockup changed', status: 409 };
  const address = addressOf(f.at!);
  tabs.forEach((tab, i) => changedLater(d, address, r.at[i]!, { html: own[tab]!.html, css: own[tab]!.css || undefined }));
  const dropped = draftTabs(d, f).filter((tab) => !tabs.includes(tab));
  const placed = Object.fromEntries(tabs.map((tab, i) => [tab, { ...f.tabs[tab], loc: r.at[i]!, ...(own[tab]!.note === undefined ? {} : { note: own[tab]!.note }) }]));
  d.focuses = d.focuses.map((x) => (x === f ? { ...x, draft: {}, tabs: { ...x.tabs, ...placed } } : x));
  r.edit.commit();
  relocate(d, r.edit, r.renumbered);
  d.edits.push({ at: r.edit.at, label: r.edit.label, threadId: r.edit.threadId, time: Date.now() });
  d.draftsSaved.push(`- "${f.title}" (${f.id})${tabs.includes('') ? '' : `, in: ${tabs.join(', ')}`}${dropped.length ? `; dropped in: ${dropped.join(', ')}` : ''}`);
  touch(d);
  return { ok: true };
}
export function discardDraft(d: PendingDecision, focusId: string): DraftResult {
  const f = d.focuses.find((x) => x.id === focusId);
  if (!f) return { error: 'unknown component', status: 400 };
  if (!Object.keys(f.draft ?? {}).length) return { error: 'nothing to discard', status: 409 };
  d.focuses = d.focuses.map((x) => (x === f ? { ...x, draft: {} } : x));
  d.draftsSaved.push(`- "${f.title}" (${f.id}): discarded, so its page shows the main options as they are`);
  touch(d);
  return { ok: true };
}

const optionsOnTab = (d: PendingDecision, id: string) => d.focuses.flatMap((f) => f.decisions).find((t) => t.id === id)?.options ?? [];
/** Does it only give tabs to options that have none, in a block of a Component focus page? */
function fillsTab(d: PendingDecision, e: Edit): boolean {
  const at = parseAddress(e.block);
  const has = at?.page.kind === 'tab' && blockAt(pageSections(d, at.page), at)?.perOption;
  return !!has && !!e.perOption && Object.keys(e.perOption).every((tab) => !(tab in has));
}

const refKey = (ref: string) => ref.replace(/^#/, '');
/** What "Reference: #<key>" points at, first in the thread that asked. */
const referenceOf = (d: PendingDecision, threadId: string, ref: string): Reference | undefined =>
  [...d.threads]
    .sort((a, b) => Number(b.id === threadId) - Number(a.id === threadId))
    .flatMap((t) => t.messages.flatMap((m) => m.references ?? []))
    .find((r) => r.key === refKey(ref));

/** Elements pointed at or opened on their own, after others in the same mockup were changed. */
function relocate(d: PendingDecision, { address }: PreparedEdit, changes: Renumbered[]): void {
  if (!changes.length) return;
  const move = (loc: Locator | undefined) => changes.reduce<Locator | undefined>((l, x) => l && renumber(l, x), loc);
  for (const t of d.threads)
    for (const m of t.messages)
      m.references = m.references?.map((r) => (r.element && r.target?.type === 'block' && addressOf(r.target) === address ? { ...r, element: move(r.element) } : r));
  d.focuses = d.focuses.map((f) =>
    f.at && addressOf(f.at) === address
      ? {
          ...f,
          from: move(f.from) ?? f.from,
          tabs: Object.fromEntries(Object.entries(f.tabs).map(([tab, { loc, ...x }]) => [tab, { ...x, ...(loc && (move(loc) ? { loc: move(loc) } : { missing: true as const })) }])),
        }
      : f
  );
}

/** What the page receives. */
export function snapshot(d: PendingDecision) {
  return {
    id: d.id,
    version: d.version,
    status: d.outcome?.status ?? 'pending',
    closedVia: d.outcome && 'via' in d.outcome ? d.outcome.via : null,
    decidedOptionId: d.outcome?.status === 'decided' ? d.outcome.optionId : null,
    agentWaiting: !!d.waiter || (!d.outcome && (d.rewaitUntil ?? 0) > Date.now()),
    agentAway: !d.waiter && !d.outcome && !!d.away,
    agentSilent: !d.waiter && !d.outcome && !!d.silent,
    deadline: d.waiter && d.deadline ? d.deadline : null,
    questionsAsked: d.questionsAsked,
    maxQuestions: MAX_QUESTIONS,
    maxTopics: MAX_TOPICS,
    maxOptions: optionLimit(d.request),
    removedOptions: removedOptions(d).map((o) => ({ id: o.id, name: o.name })),
    newPick: needsPick(d) ? (d.pickAsked ? 'working' : 'queued') : null,
    request: { ...pageRequest(d, visibleRequest(d)), criteria: activeCriteria(d), showDiagram: d.showDiagram },
    comparison: {
      agentWeights: d.agentWeights,
      removed: d.request.criteria.filter((c) => d.removedCriteria.includes(c.id)).map((c) => ({ id: c.id, name: c.name })),
      requests: d.criterionRequests
        .filter((x) => !x.withdrawn)
        .map((x) => ({ requestId: x.id, text: x.text, status: x.criterionId ? 'added' : x.reason ? 'declined' : x.delivered ? 'working' : 'queued', criterionId: x.criterionId ?? null, reason: x.reason ?? null })),
    },
    revisions: d.revisions,
    edits: d.edits.map((x) => ({ block: x.builtin ?? (x.at ? addressOf(x.at) : null), label: x.label ?? null, threadId: x.threadId, at: x.time })),
    threads: d.threads.map((t) => ({ id: t.id, topic: t.topic, topicAuto: t.topicAuto, state: threadState(t), messages: t.messages.map(({ screen, ...m }) => m) })),
    // the latest picks, so the tab that made one can show the agent's suggestions
    questionSuggestions: d.suggestionRequests.map((x) => ({
      requestId: x.id,
      status: x.questions ? 'ready' : x.superseded ? 'superseded' : x.delivered ? 'writing' : 'queued',
      questions: x.questions ?? [],
    })),
    optionRequests: d.optionRequests.map((x) => ({
      requestId: x.id,
      name: x.name,
      status: x.optionId ? 'added' : x.reason ? 'declined' : x.delivered ? 'weighing' : 'queued',
      optionId: x.optionId ?? null,
      reason: x.reason ?? null,
    })),
    // what the developer added to the blocks and took off them: the page puts it together with the agent's data
    blockItems: d.itemRequests
      .filter((x) => !x.withdrawn)
      .map((x) => ({
        requestId: x.id,
        page: x.at.page,
        section: x.at.section,
        block: x.at.block,
        text: x.text,
        status: x.items ? 'added' : x.reason ? 'declined' : x.delivered ? 'working' : 'queued',
        items: x.items ?? null,
        reason: x.reason ?? null,
      })),
    removedItems: d.removedItems.map(({ at, label }) => ({ page: at.page, section: at.section, block: at.block, label })),
    dives: d.dives.filter((x) => !isRemoved(d, x.optionId)).map((x) => ({
      optionId: x.optionId,
      status: x.data ? (x.partial ? 'partial' : 'ready') : x.delivered ? 'preparing' : 'queued',
      readyAt: x.readyAt ?? null,
      data: x.data ? { ...x.data, sections: visibleSections(d, x.data.sections as Sections).map((sec, section) => ({ ...sec, blocks: sec.blocks.map((b, block) => (b.kind === 'preview' && b.data !== undefined ? { ...b, data: shownMockups(d, addressOf({ page: { kind: 'dive', optionId: x.optionId }, section, block }), b)['']! } : b)) })) } : null,
    })),
    focuses: d.focuses.map((f) => focusView(d, f)),
    partialDecisions: partialViews(d),
    mockupUpdate: refreshView(d),
    tabChoices: tabChoices(d),
  };
}

/** The request as the page draws it: option topologies expanded to full graphs, block defaults applied. */
function pageRequest(d: PendingDecision, r: DecisionRequest) {
  return {
    ...r,
    options: r.options.map((o) => ({ ...o, topology: o.topology ? expandTopology(r.currentTopology, o.topology) : undefined })),
    overview: r.overview?.map((sec, section) => ({
      ...sec,
      blocks: sec.blocks.map((b, block) => {
        const data = b.data === undefined ? undefined : parseBlockData(b.kind, b.data);
        const perOption = b.perOption && Object.fromEntries(Object.entries(b.perOption).map(([k, v]) => [k, parseBlockData(b.kind, v, k)]));
        if (b.kind !== 'preview' || (data === undefined && !perOption)) return { ...b, data, perOption };
        const shown = shownMockups(d, addressOf({ page: { kind: 'decision' }, section, block }), { data, perOption });
        return { ...b, data: perOption ? undefined : shown[''], perOption: perOption && shown };
      }),
    })),
  };
}

/** The mockups of a block for the page, with what the developer saved for them. That may make one like today's, or no longer. */
const shownMockups = (d: PendingDecision, address: string, b: { data?: unknown; perOption?: Record<string, unknown> }) =>
  Object.fromEntries(Object.entries(markSame(Object.fromEntries(Object.entries(mockupsOf(b)).map(([tab, m]) => [tab, drawn(d, address, tab, m).m])))).map(([tab, m]) => [tab, pageMockup(m)]));

/** The "today" paths of the files a deep dive (or a part of one) shows: what it edits, moves or removes. */
export function todayPaths(data: { sections: { blocks: { kind: string; data: unknown }[] }[] } | undefined): string[] {
  const out: string[] = [];
  for (const sec of data?.sections ?? [])
    for (const b of sec.blocks)
      if (b.kind === 'files')
        for (const c of b.data as { path: string; from?: string; status: string }[])
          if (c.status !== 'new') out.push(c.status === 'moved' || c.status === 'moved-edited' ? c.from! : c.path);
  return out;
}

/** The "today" paths of every file a ready deep dive shows (the only files the page may read). */
export function diveFilePaths(d: PendingDecision): Set<string> {
  return new Set(d.dives.flatMap((x) => todayPaths(x.data)));
}

/** Make every page re-fetch (e.g. after the editor for links changed). */
export function bumpAll(): void {
  for (const d of pending.values()) d.version++;
}

export function removePending(id: string): void {
  pending.delete(id);
}

// Expiry is checked lazily on access: no timers keeping the process alive.
function sweep(): void {
  const now = Date.now();
  for (const [id, d] of pending) if (!d.waiter && d.expiresAt <= now) pending.delete(id);
}
