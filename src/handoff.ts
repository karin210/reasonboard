import { DecisionRequest, type ContinueDecision, type DecisionInput } from './schema.js';
import {
  bumpAll,
  agentCalled,
  applyAgentReply,
  closeFromChat,
  createPending,
  deliverQueued,
  getById,
  pendingCriteria,
  pendingDives,
  pendingFocuses,
  pendingItems,
  pendingOptions,
  optionNews,
  pendingPick,
  pendingSections,
  pendingSuggestions,
  pendingViews,
  todayPaths,
  touch,
  unansweredQuestions,
  waitForNext,
  type Outcome,
  type PendingDecision,
  type QuestionResult,
  type WaitResult,
} from './store.js';
import { pendingChoices, pendingSwitches, pendingTabBlocks } from './tab-decision.js';
import { askRefresh, refreshAsks, remember } from './refresh.js';
import { getOrigin, hasLocale, maybeIdleShutdown, SIMULATED_WARNING } from './http.js';
import { listProjectFiles, resolveProjectRoot } from './files.js';
import { formatIssues } from './common.js';
import { lacksWarning, mediaErrors, mediaProblem } from './preview.js';
import { sourceProblem, withSources } from './source.js';
import { tryOpenBrowser } from './open.js';
import { findEditors } from './editor.js';

// No timeout by default: discussions can take a while. Set REASONBOARD_TIMEOUT_MS to bring one back: the
// decision settles as "timeout" after the agent has waited that long with no question in between.
export const DEFAULT_TIMEOUT_MS: number | undefined = Number(process.env.REASONBOARD_TIMEOUT_MS) || undefined;
// Every client ends a tool call that lasts too long, and the agent would get an error instead of the choice. So a wait
// ends first. Calling again makes its model read the whole conversation again, so a wait lasts 55 minutes where the
// client allows it: no longer, because Claude keeps a conversation cached for an hour at most, and reading it again
// costs several times more after that. Where a call can't last even 10 minutes (AGAIN_MS), the agent isn't asked to call
// again ("still waiting"): the wait ends for good ("away"), until the developer says "continue".
export const WAIT_SLICE_MS = 45_000; // a client nobody has measured: some allow 60 s
export const LONG_WAIT_MS = 55 * 60_000; // setup raises some clients' limits to fit it (allow.ts)
const SILENT_WAIT_MS = 25 * 60_000;
const AGAIN_MS = 10 * 60_000;
const MEDIUM_WAIT_MS = 150_000;

type Client = { name: string; version: string }; // MCP's clientInfo
const atLeast = (client: Client, major: number, minor: number) => {
  const [a = 0, b = 0] = client.version.split('.').map((n) => parseInt(n, 10) || 0);
  return a > major || (a === major && b >= minor);
};
/**
 * Claude Code ends a call after 30 min of silence (or what the developer set), and opencode after 60 s. So there a wait
 * sends a progress message at three quarters of that, which starts the count again. The model never sees it.
 */
export function signalMs(client?: Client, env: NodeJS.ProcessEnv = process.env): number | undefined {
  if (client?.name === 'claude-code') return (Number(env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT) || 30 * 60_000) * 0.75;
  return client?.name === 'opencode' && atLeast(client, 1, 19) ? 45_000 : undefined;
}

/** After a wait this long with no answer, does the agent call again by itself? Never sooner than every 10 minutes. */
export const waitsAgain = (sliceMs: number) => sliceMs >= AGAIN_MS;

/** How long one call may wait in this client. REASONBOARD_WAIT_SLICE_MS decides if it is set. `heard`: this call takes progress messages. */
export function waitSliceMs(client?: Client, env: NodeJS.ProcessEnv = process.env, heard = true): number {
  const set = Number(env.REASONBOARD_WAIT_SLICE_MS);
  if (set > 0) return set;
  switch (client?.name) {
    case 'claude-code': // some 28 h, unless the developer set a limit of their own; 30 min in silence
      return Math.min(heard ? LONG_WAIT_MS : SILENT_WAIT_MS, (Number(env.MCP_TOOL_TIMEOUT) || Infinity) * 0.75);
    case 'opencode': // 12 h, with the signal
      return signalMs(client) && heard ? LONG_WAIT_MS : WAIT_SLICE_MS;
    case 'codex-mcp-client': // 5 min; older versions, 60 s. `reasonboard setup` raises it (allow.ts)
      return atLeast(client, 0, 174) ? MEDIUM_WAIT_MS : WAIT_SLICE_MS;
    case 'antigravity-client': // 3 min. Raised by setup too
      return MEDIUM_WAIT_MS;
    default:
      return WAIT_SLICE_MS;
  }
}
// Off by default (0): the agent keeps waiting wherever the developer is, and they press Esc in their
// client to talk to it (the agent tells them so before it starts waiting). Set it to end the wait once
// the developer has been out of the view this long, freeing the agent's chat for them.
export const AWAY_GRACE_MS = Number(process.env.REASONBOARD_AWAY_GRACE_MS) || 0;
// Before the developer has looked at the view at all (it may not have opened, or opened behind
// another window), the wait lasts this long instead.
export const OPEN_GRACE_MS = Number(process.env.REASONBOARD_OPEN_GRACE_MS) || 30_000;

export function formatDuration(ms: number): string {
  return ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds` : `${Math.round(ms / 60_000)} minutes`;
}

export interface WaitOptions {
  signal?: AbortSignal; // aborts when the client cancels the call (Esc): the decision stays open
  timeoutMs?: number;
  sliceMs?: number;
  again?: boolean; // false: once sliceMs is over the agent stops waiting ("away"), instead of calling again
  signalMs?: number; // how often to say that the call is alive; unset: never
  graceMs?: number;
  openMs?: number;
  progress?: (message: string) => void | Promise<void>; // forwarded as MCP progress notifications
}

function safeProgress(opts: WaitOptions) {
  return async (message: string) => {
    try {
      await opts.progress?.(message);
    } catch {
      /* a progress failure must never break the decision */
    }
  };
}

/** Wait for the developer, for as long as one call may last. */
async function waitForDeveloper(d: PendingDecision, opts: WaitOptions): Promise<WaitResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (timeoutMs) d.deadline ??= Date.now() + timeoutMs; // kept across "still waiting" and "away"
  const progress = safeProgress(opts);
  const alive = opts.signalMs ? setInterval(() => void progress('Waiting for the developer in the decision view'), opts.signalMs) : undefined;
  const r = await waitForNext(d, {
    signal: opts.signal,
    sliceMs: opts.sliceMs ?? waitSliceMs(),
    again: opts.again,
    graceMs: opts.graceMs ?? AWAY_GRACE_MS,
    openMs: opts.openMs ?? OPEN_GRACE_MS,
  }).finally(() => clearInterval(alive));
  if (r.status === 'question') d.deadline = undefined; // the developer is active: the clock restarts
  if (r.status !== 'waiting') console.error(`reasonboard: decision ${d.id} -> ${r.status}${r.status === 'away' ? ` (${r.reason})` : ''}`);
  if (d.outcome) maybeIdleShutdown();
  return r;
}

/**
 * What request_decision was sent, ready to open: the project it is about, the code its mockups take from there, and
 * every check. Nothing is opened if any of it fails.
 */
export async function prepareRequest(input: DecisionInput): Promise<{ ok: true; request: DecisionRequest; root: string; notes: string[]; sources: Record<string, string> } | { ok: false; error: string }> {
  // The project the agent researched: deep dives read, and editor links open, that folder's files.
  const project = await resolveProjectRoot(input.projectRoot);
  if (!project.ok) return { ok: false, error: `projectRoot: ${project.error}. Nothing was opened: pass the absolute path of the project you researched.` };
  const again = 'Nothing was opened; fix it and call request_decision again.';
  const { value, errors, notes, files: sources } = await withSources(input, project.root);
  if (errors.length) return { ok: false, error: `${sourceProblem(errors)}${again}` };
  const parsed = DecisionRequest.safeParse(value);
  if (!parsed.success) return { ok: false, error: `${formatIssues(parsed.error.issues).slice(0, 12).join('\n')}\n${again}` };
  const files = await mediaErrors(parsed.data.overview, project.root);
  if (files.length) return { ok: false, error: `${mediaProblem(files)} ${again}` };
  const warning = warningProblem(parsed.data.overview, parsed.data.language);
  if (warning) return { ok: false, error: `${warning} ${again}` };
  return { ok: true, request: parsed.data, root: project.root, notes, sources };
}

/** The page warns about simulated components: in a language it has no text for, the agent writes that warning. */
const warningProblem = (sent: unknown, language?: string) =>
  hasLocale(language) || !lacksWarning(sent)
    ? undefined
    : `"simulated": the page has no text of its own in "${language}", so write its warning too: in every "simulated" list, the first one also takes "warning", this sentence in that language: "${SIMULATED_WARNING}"`;

/** request_decision: register the decision, open the browser, wait for the developer. */
export async function runDecision(
  request: DecisionRequest,
  opts: WaitOptions & { onReady?: (info: { id: string; token: string; url: string }) => void; projectRoot?: string; sources?: Record<string, string> } = {}
): Promise<{ outcome: WaitResult; decision: PendingDecision }> {
  const decision = createPending(request, undefined, opts.projectRoot);
  remember(decision, opts.sources ?? {});
  void findEditors(bumpAll, decision.projectRoot); // the page shows its editor picker when this is known
  const url = `${await getOrigin()}/d/${decision.id}?t=${decision.token}`;
  decision.url = url;
  tryOpenBrowser(url);
  opts.onReady?.({ id: decision.id, token: decision.token, url });
  console.error(`reasonboard: decision ${decision.id} opened`);
  await safeProgress(opts)(`Decision view opened in the browser. If it did not open, visit: ${url} (to talk to the agent before deciding, press Esc)`);
  const outcome = await waitForDeveloper(decision, opts);
  return { outcome, decision };
}

/**
 * The deep dives just delivered say they change files that are not in the decision's project: the
 * agent most likely researched another folder than projectRoot. Tell it, so it can tell the developer
 * (the page shows those files as missing).
 */
async function missingFromProject(d: PendingDecision, delivered: NonNullable<Parameters<typeof todayPaths>[0]>[]): Promise<string[]> {
  const paths = [...new Set(delivered.flatMap((x) => todayPaths(x)))]; // only what this call sent: a part does not repeat earlier warnings
  if (!paths.length) return [];
  const tree = await listProjectFiles(d.projectRoot);
  if (tree.source === 'none' || tree.truncated) return [];
  const known = new Set(tree.files);
  const missing = paths.filter((p) => !known.has(p));
  if (!missing.length) return [];
  return [
    `these files from your deep dive are not in the decision's project (${d.projectRoot}): ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}. ` +
      'If you researched another folder, projectRoot does not match it: say so to the developer. Otherwise fix the paths (relative to that folder) in your next deep dive.',
  ];
}

/**
 * What the agent received and has not delivered yet, as a reminder: it goes before any more waiting. A page or a view
 * that is still being written, or drawn again, doesn't hold up the developer: what they asked meanwhile comes along.
 */
function stillOpen(d: PendingDecision): QuestionResult | null {
  const open = { questions: unansweredQuestions(d), dives: pendingDives(d), suggestions: pendingSuggestions(d), newOptions: pendingOptions(d), newItems: pendingItems(d), newCriteria: pendingCriteria(d), focuses: pendingFocuses(d), switches: pendingSwitches(d), choices: pendingChoices(d), pick: pendingPick(d) };
  const rest = { views: pendingViews(d), sections: pendingSections(d), tabBlocks: pendingTabBlocks(d), refreshes: refreshAsks(d) };
  const some = (lists: object) => Object.values(lists).some((list) => list.length);
  if (!some(open)) return some(rest) ? (deliverQueued(d) ?? { status: 'question', ...open, ...rest, ...optionNews(d), reminder: true }) : null;
  return { status: 'question', ...open, ...rest, ...optionNews(d), reminder: true };
}

/** continue_decision: deliver answers (+ optional revisions), then wait again. */
export async function continueDecision(
  input: ContinueDecision,
  opts: WaitOptions = {}
): Promise<Result> {
  const d = getById(input.decisionId);
  if (!d) return unknown(input.decisionId);
  agentCalled(d);
  const copied = await withSources(input, d.projectRoot);
  if (copied.errors.length) return { ok: false, error: `${sourceProblem(copied.errors)}Nothing was applied; fix it and call continue_decision again.` };
  input = copied.value;

  // Lists default to empty: the MCP schema fills them in, direct callers (preview, tests) may not.
  const answers = input.answers ?? [];
  const deepDives = input.deepDives ?? [];
  const suggested = input.suggestedQuestions ?? [];
  const weighed = input.weighedOptions ?? [];
  const blockItems = input.blockItems ?? [];
  const editBlocks = input.editBlocks ?? [];
  const { editElements = [], viewSections = [], focusViews = [], tabDecisions = [], partialDecisions = [], nextSections, updatedMockups } = input;
  const mockups = [deepDives, editBlocks, input.revise, editElements, viewSections, tabDecisions, nextSections];
  const files = await mediaErrors(mockups, d.projectRoot);
  const wrong = files.length ? mediaProblem(files) : warningProblem(mockups, d.request.language);
  if (wrong) return { ok: false, error: `${wrong} Nothing was applied; fix it and call continue_decision again.` };
  const applied = applyAgentReply(d, answers, input.revise, deepDives, suggested, weighed, blockItems, editBlocks, { editElements, viewSections, focusViews, tabDecisions, partialDecisions, nextSections, updatedMockups });
  if (!applied.ok) return { ok: false, error: `${applied.error}. Nothing was applied; fix it and call continue_decision again.` };
  remember(d, copied.files);
  const landed = changedInProject(d, input);
  if (landed && !d.outcome) {
    await askRefresh(d, landed); // the mockups show the code, and it is another one now
    touch(d);
  }
  for (const id of applied.opened) if (d.url) tryOpenBrowser(d.url.replace('?', `/focus/${id}?`)); // the developer asked to see it on its own
  // Checked alongside the wait (it lists the project's files), so the wait starts at once; its
  // warnings come with this call's result.
  const missingP = missingFromProject(d, [...deepDives, ...editBlocks.filter((x) => x.kind === 'files' && x.data).map((x) => ({ sections: [{ blocks: [{ kind: 'files', data: x.data }] }] }))]).catch(() => []);
  const withWarnings = async () => [...applied.warnings, ...copied.notes, ...(await missingP)];

  // The developer may have decided while the agent was researching.
  if (d.outcome) {
    maybeIdleShutdown();
    return { ok: true, outcome: d.outcome, decision: d, warnings: await withWarnings() };
  }

  // Everything the agent received must be delivered before it waits again.
  const open = stillOpen(d);
  if (open?.reminder && !input.revise?.recommendation && !nextSections && !updatedMockups && !viewSections.length && !editBlocks.length && !focusViews.length && !tabDecisions.length && answers.length === 0 && deepDives.length === 0 && suggested.length === 0 && weighed.length === 0 && blockItems.length === 0) {
    const missing = [
      ...open.questions.map((q) => `question ${q.threadId}`),
      ...open.dives.map((x) => `deep dive for "${x.optionId}"`),
      ...open.suggestions.map((x) => `suggested questions for ${x.requestId}`),
      ...open.newOptions.map((x) => `option to weigh ${x.requestId}`),
      ...open.newItems.map((x) => `item to add ${x.requestId}`),
      ...open.newCriteria.map((x) => `criterion to add ${x.requestId}`),
      ...open.focuses.map((x) => `component on its own ${x.focusId}`),
      ...open.switches.map((x) => `the options for the tab ${x.focusId}, now about "${x.subject}"`),
      ...open.choices.map((x) => `the choice on the tab ${x.focusId}: carry it out and say how it went`),
      ...open.pick.map(() => 'another recommendation'),
      ...(open.sections.length ? [`sections of the page (${open.sections.join(', ')})`] : []),
      ...open.tabBlocks.map((x) => `the blocks for the tab ${x.focusId}, about "${x.title}"`),
      ...open.refreshes.map((x) => `the mockups to bring up to date with the code (${x.requestId}): updatedMockups once they are`),
      ...open.views.map((x) => `sections of the view ${x.block} (${x.more.join(', ')})`),
    ];
    return {
      ok: false,
      error: `Still open: ${missing.join(', ')}. Call continue_decision with one answer per threadId, one deepDives entry per requested option, and one suggestedQuestions, weighedOptions or blockItems entry per requestId, one focusViews entry per focusId, one tabDecisions entry per tab, nextSections for the rest of the page, viewSections for the rest of a view and revise.recommendation for another recommendation.`,
    };
  }
  if (open) return { ok: true, outcome: open, decision: d, warnings: await withWarnings() };

  try {
    await safeProgress(opts)('Answer delivered to the decision view.');
    const outcome = await waitForDeveloper(d, opts);
    return { ok: true, outcome, decision: d, warnings: await withWarnings() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** What this reply says was done in the project while the decision is open: on a Component focus page, or as a partial decision. */
function changedInProject(d: PendingDecision, { tabDecisions = [], partialDecisions = [] }: ContinueDecision): { done: string[]; files: string[] } | undefined {
  const tabs = tabDecisions.flatMap(({ focusId, applied }) => {
    const f = applied && d.focuses.find((x) => x.id === focusId);
    const t = f && f.decisions.filter((x) => x.inProject).sort((a, b) => b.inProject!.doneAt! - a.inProject!.doneAt!)[0];
    return t ? [{ what: `"${t.inProject!.name}" for "${f.title}" (${focusId})`, files: applied!.files }] : [];
  });
  const parts = partialDecisions.flatMap(({ id, part, applied, undone }) => {
    const p = d.partials.find((x) => (id ? x.id === id : x.part === part));
    return p && (applied || undone) ? [{ what: `${undone ? 'took out ' : ''}"${p.part}"`, files: p.applied?.files ?? [] }] : [];
  });
  const all = [...tabs, ...parts];
  return all.length ? { done: all.map((x) => x.what), files: all.flatMap((x) => x.files) } : undefined;
}

type Result = { ok: true; outcome: WaitResult; decision: PendingDecision; warnings: string[] } | { ok: false; error: string };
const unknown = (id: string) => ({ ok: false as const, error: `Unknown or expired decisionId "${id}". Start a new one with request_decision.` });

/** wait_decision: keep waiting (after "still waiting", or when the developer is back in the view). */
export async function waitDecision(decisionId: string, opts: WaitOptions = {}): Promise<Result> {
  const d = getById(decisionId);
  if (!d) return unknown(decisionId);
  agentCalled(d);
  // What the agent already received must be delivered first: remind it instead of waiting.
  const open = stillOpen(d);
  if (!d.outcome && open) return { ok: true, outcome: open, decision: d, warnings: [] };
  try {
    return { ok: true, outcome: await waitForDeveloper(d, opts), decision: d, warnings: [] };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** close_decision: the developer decided (or declined) in the chat and confirmed the view can close. */
export function closeDecision(input: {
  decisionId: string;
  optionId?: string;
  declined?: boolean;
  developerWords: string;
  rationale?: string;
}): { ok: true; outcome: Outcome; already: boolean; decision: PendingDecision } | { ok: false; error: string } {
  const d = getById(input.decisionId);
  if (!d) return unknown(input.decisionId);
  const r = closeFromChat(d, input);
  if (!r.ok) return r;
  if (!r.already) console.error(`reasonboard: decision ${d.id} -> ${r.outcome.status} (in chat)`);
  maybeIdleShutdown();
  return { ...r, decision: d };
}
