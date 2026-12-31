import * as z from 'zod/v4';
import { checkOverview, DeepDiveInput, Overview } from './blocks.js';
import { Css, Html, viewChanges } from './preview.js';
import { checkGraph, Id, Level } from './common.js';
import { ElementCss } from './markup.js';

export { DeepDiveInput } from './blocks.js';

// Everything the agent sends to `request_decision` and `continue_decision`.
// The .describe() strings become the JSON Schema the agent sees on EVERY turn while reasonBoard is
// connected, so they stay short. Detailed guidance travels in the tool results, when it is needed.

// ---------- Topology (the diagram on the main page) ----------

export const TopologyNode = z.object({
  id: Id,
  label: z.string().min(1).max(48),
  kind: z.string().min(1).max(16).default('module').describe('Short word shown on the box: service, db, queue, lib, job, device, external... Keep "external" in English in any language: the page styles and translates it'),
});

export const TopologyEdge = z.object({
  from: Id,
  to: Id,
  label: z.string().max(32).optional(),
});

/** Today's graph. */
export const Topology = z
  .object({
    nodes: z.array(TopologyNode).min(1).max(30),
    edges: z.array(TopologyEdge).max(60).default([]),
  })
  .superRefine((t, ctx) => checkGraph(t, ctx));

const EdgeRef = z.object({ from: Id, to: Id });

/** An option's graph, as CHANGES to today's (or the whole graph when there is no currentTopology). */
export const TopologyChange = z.object({
  nodes: z.array(TopologyNode).max(30).default([]).describe('New nodes, or changed ones (same id as today)'),
  edges: z.array(TopologyEdge).max(60).default([]).describe('New connections'),
  removeNodes: z.array(Id).max(30).default([]),
  removeEdges: z.array(EdgeRef).max(60).default([]),
});

// ---------- Criteria & options ----------

export const Criterion = z.object({
  id: Id,
  name: z.string().min(1).max(48),
  weight: z.number().int().min(1).max(5).default(3).describe('Importance 1-5'),
  description: z.string().max(120).optional(),
});

// The developer can add criteria to what the agent sent (8 at most, it is told), so there is room for a few more.
export const MAX_CRITERIA = 12;

export const Score = z.object({
  criterionId: Id,
  score: z.number().int().min(1).max(5),
  note: z.string().max(100).optional(),
});

const OptionFields = {
  id: Id,
  name: z.string().min(1).max(60),
  summary: z.string().min(1).max(300).describe('What choosing it means in practice, 1-2 sentences'),
  pros: z.array(z.string().min(1).max(140)).min(1).max(6),
  cons: z.array(z.string().min(1).max(140)).min(1).max(6),
  effort: Level.describe('Relative size of the work, never a timeframe'),
  risk: Level,
  reversibility: z.enum(['easy', 'moderate', 'hard']),
  scores: z.array(Score).max(MAX_CRITERIA).default([]),
  topology: TopologyChange.optional().describe('How the diagram changes with this option. Only if the decision has a diagram'),
};
export const Option = z.object(OptionFields);

/** A revision of an existing option: only the fields that change. */
export const OptionPatch = z.object({
  id: Id,
  // no defaults in a patch: a missing field must stay missing, not become [] and wipe the option's value
  ...Object.fromEntries(
    Object.entries(OptionFields)
      .filter(([k]) => k !== 'id')
      .map(([k, v]) => [k, (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType)).optional()])
  ),
}) as unknown as z.ZodType<{ id: string } & Partial<z.infer<typeof Option>>, { id: string; [key: string]: unknown }>;

// ---------- The request ----------

export const MAX_OPTIONS = 6;
export const MAX_ASKED_OPTIONS = 12; // the page holds more than MAX_OPTIONS only when the developer asked for a number
export const MAX_VIEW_OPTIONS = 2; // designs of an entire view or a section of one, today's apart: each one is a lot to look at, and to draw

/** Every option's topology change must make sense against today's graph. */
function checkTopologies(r: { currentTopology?: z.infer<typeof Topology>; options: z.infer<typeof Option>[] }, ctx: z.RefinementCtx, base: PropertyKey[] = []) {
  const today = r.currentTopology;
  const todayIds = new Set(today?.nodes.map((n) => n.id));
  const todayEdges = new Set(today?.edges.map((e) => `${e.from}>${e.to}`));
  r.options.forEach((o, i) => {
    const t = o.topology;
    if (!t) return;
    const at = (...p: PropertyKey[]) => [...base, 'options', i, 'topology', ...p];
    const issue = (path: PropertyKey[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const removed = new Set(t.removeNodes);
    const own = new Set<string>();
    t.nodes.forEach((n, j) => {
      if (own.has(n.id)) issue(at('nodes', j, 'id'), `duplicate node id "${n.id}"`);
      if (removed.has(n.id)) issue(at('nodes', j, 'id'), `"${n.id}" is both listed and removed`);
      own.add(n.id);
    });
    if (!today) {
      if (!t.nodes.length) issue(at('nodes'), 'without currentTopology, list the whole graph here');
      if (t.removeNodes.length || t.removeEdges.length) issue(at('removeNodes'), 'nothing to remove: there is no currentTopology');
    }
    t.removeNodes.forEach((id, j) => {
      if (!todayIds.has(id)) issue(at('removeNodes', j), `"${id}" is not a node of currentTopology`);
    });
    t.removeEdges.forEach((e, j) => {
      if (!todayEdges.has(`${e.from}>${e.to}`)) issue(at('removeEdges', j), `${e.from} -> ${e.to} is not an edge of currentTopology`);
    });
    const exists = (id: string) => own.has(id) || (todayIds.has(id) && !removed.has(id));
    t.edges.forEach((e, j) => {
      for (const end of ['from', 'to'] as const) if (!exists(e[end])) issue(at('edges', j, end), `"${e[end]}" is not a node (today's or listed here)`);
    });
  });
}

// "es", "pt-BR"... in its canonical form. It is written into the page's HTML, so nothing else may get through.
const Language = z.string().max(35).transform((v, ctx) => {
  try {
    if (/^[a-z]{2,3}(-|$)/i.test(v)) return Intl.getCanonicalLocales(v)[0]!;
  } catch {
    /* not a language code */
  }
  ctx.addIssue({ code: 'custom', message: 'use a language code such as "es" or "pt-BR"' });
  return z.NEVER;
});

/** What request_decision takes, before the checks that need all of it: a mockup's code may still be in the project's files (src/source.ts). */
export const DecisionInput = z.object({
  title: z
    .string()
    .min(1)
    .max(120)
    .refine((t) => !t.trim().endsWith('?'), {
      message: 'phrase the title as a sentence, not a question (no "?"), e.g. "Choose the global state approach: zustand or jotai"',
    })
    .describe('A sentence, not a question: "Choose the repository layout: monorepo or split"'),
  language: Language.optional().describe(
    'Code ("es", "pt-BR") of the language the developer writes to you in. Write every text of the view in it; the page\'s own buttons and labels follow it. Default: English'
  ),
  context: z.string().min(1).max(2000).describe('Markdown: the problem, constraints, relevant facts from the code'),
  criteria: z.array(Criterion).max(MAX_CRITERIA).default([]).describe('At most 8, the ones that decide it'),
  options: z
    .array(Option)
    .min(2)
    .max(MAX_ASKED_OPTIONS)
    .describe(
      `Include the status quo when it is a real option. At most ${MAX_OPTIONS}. Designs of an ENTIRE VIEW or a section of one: at most ${MAX_VIEW_OPTIONS} new ones, plus the current design, which the preview shows as "today". ` +
        'If the developer said how many they want, that many instead, and askedOptions'
    ),
  askedOptions: z.number().int().min(1).max(MAX_ASKED_OPTIONS).optional().describe('How many options the developer asked for. Only if they said a number: it lifts the limits of options'),
  topologyTitle: z.string().max(40).optional().describe('What the diagram shows, e.g. "Service topology", "CI pipeline", "Module dependencies"'),
  currentTopology: Topology.optional().describe('The diagram as it is today. Leave it out when the options do not change the structure'),
  overview: Overview.optional(),
  more: z
    .array(z.string().min(1).max(40))
    .max(6)
    .optional()
    .describe('Titles of the sections you send next: the page opens now, and says that they are coming'),
  recommendation: z
    .object({ optionId: Id, rationale: z.string().min(1).max(400) })
    .optional()
    .describe('Your recommendation, if any. Never preselected'),
  projectRoot: z
    .string()
    .min(1)
    .max(500)
    .describe(
      'Absolute path of the project you researched for this decision: your working directory, or the folder the developer named if it is another repo. Deep dives read and link its files: their paths are relative to it'
    ),
});

function checkRequest(r: z.infer<typeof DecisionInput>, ctx: z.RefinementCtx) {
  const optionIds = new Set<string>();
  r.options.forEach((o, i) => {
    if (optionIds.has(o.id)) ctx.addIssue({ code: 'custom', message: `duplicate option id "${o.id}"`, path: ['options', i, 'id'] });
    optionIds.add(o.id);
  });

  const criterionIds = new Set<string>();
  r.criteria.forEach((c, i) => {
    if (criterionIds.has(c.id)) ctx.addIssue({ code: 'custom', message: `duplicate criterion id "${c.id}"`, path: ['criteria', i, 'id'] });
    criterionIds.add(c.id);
  });

  r.options.forEach((o, i) =>
    o.scores.forEach((s, j) => {
      if (!criterionIds.has(s.criterionId))
        ctx.addIssue({ code: 'custom', message: `unknown criterionId "${s.criterionId}"`, path: ['options', i, 'scores', j, 'criterionId'] });
    })
  );

  if (r.recommendation && !optionIds.has(r.recommendation.optionId))
    ctx.addIssue({ code: 'custom', message: `recommendation.optionId "${r.recommendation.optionId}" is not an option id`, path: ['recommendation', 'optionId'] });

  checkTopologies(r, ctx);
  if (r.overview) checkOverview(r.overview, optionIds, ctx, ['overview']);
}

/** What request_decision was sent, whole. */
export const DecisionRequest = DecisionInput.superRefine((r, ctx) => {
  checkRequest(r, ctx);
  const asked = r.askedOptions ?? 0;
  const most = Math.max(MAX_OPTIONS, asked);
  if (r.options.length > most)
    ctx.addIssue({ code: 'custom', path: ['options'], message: `at most ${most} options (${r.options.length}); more only if the developer asked for a number: say it in askedOptions` });
  const drawn = new Set((r.overview ?? []).flatMap((sec) => sec.blocks.flatMap((b) => (b.kind === 'preview' ? viewChanges(b.perOption) : []))));
  if (drawn.size > Math.max(MAX_VIEW_OPTIONS, asked))
    ctx.addIssue({
      code: 'custom',
      path: ['options'],
      message: `designs of an entire view or a section of one: at most ${MAX_VIEW_OPTIONS} besides the current one ("today"), and there are ${drawn.size}. Keep the ones that differ most; the developer can ask for more on the page. Only if they said how many they want: askedOptions with that number`,
    });
});
/** The same later on: with what was added to it, and the options taken off the page still in it (their number is checked where they are added). */
export const StoredRequest = DecisionInput.extend({ options: z.array(Option).min(1).max(MAX_ASKED_OPTIONS * 4) }).superRefine(checkRequest);

// What the browser sends when the developer clicks (validated against the request's option ids server-side).
const TabDecisionId = z.string().regex(/^f\d{1,2}\.\d$/);
export const DecisionSubmission = z.object({
  optionId: Id,
  rationale: z.string().trim().max(2000).optional(), // why, in their own words: optional in the decision bar
  tab: z.object({ focusId: z.string().max(4), id: TabDecisionId }).optional(), // "Apply all of <option>", for a choice on a Component focus page that needs it
});

// The browser asks for a deep dive of one option.
export const DiveRequest = z.object({ optionId: Id });

// Another option on the page (the agent weighs it like the others), one taken off it, or one put back.
export const OptionAction = z.union([
  z.object({ name: z.string().trim().min(1).max(120) }),
  z.object({ action: z.enum(['remove', 'restore']), id: Id }),
]);
export type OptionAction = z.infer<typeof OptionAction>;

// ---------- Discussion ----------

const ThreadId = z.string().regex(/^t\d{1,3}$/, 'a threadId from the question result, e.g. "t1"');

// What the browser sends when the developer asks something: a reply (threadId) or a new topic
// (no threadId; the topic title is optional and auto-generated when missing).
// The page the developer was on when they wrote: the main page, or the deep dive of one option.
export const MessagePage = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('decision') }),
  z.object({ kind: z.literal('dive'), optionId: Id }),
]);

// Where blocks are: those pages, and a Component focus page when it has a decision of its own ("f1.1").
export const BlockPage = z.discriminatedUnion('kind', [...MessagePage.options, z.object({ kind: z.literal('tab'), id: TabDecisionId })]);
export type BlockPage = z.infer<typeof BlockPage>;

const BlockSpot = { page: BlockPage, section: z.number().int().min(0).max(20), block: z.number().int().min(0).max(5) };

// An element inside a mockup, as the page counts them: which tab, which state, which element, and what it was there.
const PointedElement = z.object({
  tab: z.string().max(41),
  state: z.number().int().min(0).max(3),
  n: z.number().int().min(0).max(20_000),
  tag: z.string().max(40),
  cls: z.string().max(2000),
});

// What the context picker pointed at: the message holds only "Reference: #<key>"; this says what it is.
// `target`: the part of the view it belongs to, so that a change asked for lands there (src/edits.ts).
export const ReferenceTarget = z.discriminatedUnion('type', [
  z.object({ type: z.literal('block'), ...BlockSpot, kind: z.string().max(16), element: PointedElement.optional() }),
  z.object({ type: z.literal('comparison') }),
  z.object({ type: z.literal('diagram') }),
  z.object({ type: z.literal('option'), optionId: Id }),
  z.object({ type: z.literal('recommendation') }),
]);
export type ReferenceTarget = z.infer<typeof ReferenceTarget>;
export const MessageReference = z.object({
  key: z.string().regex(/^\d{1,6}$/),
  context: z.string().trim().min(1).max(600),
  target: ReferenceTarget.optional(),
});

/** How one element of a mockup changes. */
const ElementChange = { css: ElementCss.optional(), html: z.string().max(12_000).optional() };

// What the agent says about a Component focus page (src/tab-decision.ts): a question, the decision it is about now, or
// how the developer's choice there went. Its format travels in the tool results: the tools only say that it exists.
const TabChange = { css: ElementCss.pipe(Css).optional(), html: Html.max(12_000).optional() };
const Words = z.array(z.string().min(1).max(140)).max(4).optional();
const Applied = z.object({ files: z.array(z.string().min(1).max(300)).max(30).default([]), note: z.string().trim().min(1).max(300).optional() });
const TabEntry = z.object({
  focusId: z.string(),
  threadId: z.string().optional(),
  ask: z.string().trim().min(1).max(80).optional(),
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((t) => !t.endsWith('?'), 'a sentence, not a question: "Choose the font of the headline"')
    .optional(),
  options: z.array(z.object({ id: Id, name: z.string().min(1).max(60).optional(), summary: z.string().min(1).max(300).optional(), pros: Words, cons: Words, ...TabChange, perOption: z.record(z.string(), z.object(TabChange)).optional() })).max(6).optional(),
  criteria: z.array(z.object({ name: z.string().min(1).max(48), scores: z.record(Id, z.object({ score: z.number().int().min(1).max(5), note: z.string().max(100).optional() })) })).max(6).optional(),
  styles: Css.optional(),
  recommendation: z.object({ optionId: Id, rationale: z.string().min(1).max(400) }).optional(),
  seenIn: z.string().optional(),
  sections: Overview.optional(), // blocks that assess it, checked with its own options
  more: z.array(z.string().min(1).max(40)).max(6).optional(), // the titles of the ones to come
  applied: Applied.optional(),
  blocked: z.string().trim().min(1).max(300).optional(), // what the project is missing for their choice
  least: z.string().trim().min(1).max(300).optional(), // with "blocked": what adding only what it needs would be
});
export type TabEntry = z.infer<typeof TabEntry>;

// One part of an option, built before the main decision (src/partial.ts). Its format travels in the results too.
const PartialId = z.string().regex(/^p\d{1,2}$/, 'an id from the question result, e.g. "p1"');
const PartialEntry = z.object({
  threadId: z.string(),
  id: PartialId.optional(), // one that is there; none: a new one
  part: z.string().trim().min(1).max(100).optional(),
  optionId: Id.optional(), // the option it comes from
  applied: Applied.optional(), // without it, a new one is asked about
  blocked: z.string().trim().min(1).max(300).optional(),
  undone: z.literal(true).optional(),
});
export type PartialEntry = z.infer<typeof PartialEntry>;

const FocusId = z.string().regex(/^f\d{1,2}$/, 'a focusId from the question result, e.g. "f1"');
// Its format travels in the results that ask for it.
const FocusViewEntry = z.object({
  focusId: FocusId.optional(), // one the developer opened
  threadId: ThreadId.optional(), // or, to open one they asked for: the question
  ref: z.string().regex(/^#?\d{1,6}$/).optional(), // and the number of the reference to the element
  title: z.string().trim().min(1).max(48).optional(),
  perOption: z
    .record(
      z.string(),
      z.object({
        find: z.string().min(1).max(4000).optional(), // the element's opening tag there, exactly as in the markup
        missing: z.literal(true).optional(), // it is not in that option
        note: z.string().trim().min(1).max(160).optional(), // how this component is there, compared with the others
      })
    )
    .default({}),
});
/** The developer opens one element of the mockups on its own. */
export const FocusRequest = z.object({ target: z.object({ ...BlockSpot, kind: z.literal('preview'), element: PointedElement }) });
export type FocusTarget = z.infer<typeof FocusRequest>['target'];

const TabScope = z.union([z.literal('all'), z.array(Id).max(MAX_ASKED_OPTIONS * 4)]); // the main options that have it
/** "Update mockups". `force`: also if no file that they come from changed. */
export const MockupsRequest = z.strictObject({ force: z.boolean().default(false) });
/** What the developer does on that tab: answer whether to change what it is about, look at another of its decisions, or choose. */
export const TabRequest = z.object({
  focusId: FocusId,
  do: z.discriminatedUnion('action', [
    z.object({ action: z.literal('answer'), answer: z.enum(['yes', 'no']) }),
    z.object({ action: z.literal('show'), id: TabDecisionId.nullable() }),
    z.object({ action: z.literal('choose'), id: TabDecisionId, optionId: Id, base: z.string().max(41), in: TabScope }),
    z.object({ action: z.literal('least'), id: TabDecisionId }),
    z.object({ action: z.literal('save'), id: TabDecisionId, optionId: Id, in: TabScope }),
    z.object({ action: z.literal('drop'), id: TabDecisionId, optionId: Id }),
    z.object({ action: z.literal('save-draft'), in: TabScope }), // what they changed in the main options there
    z.object({ action: z.literal('discard-draft') }),
  ]),
});

// One thing the developer had on screen when they wrote: a block by its address, and how they were looking at it.
const OnScreen = z.object({
  at: z.string().max(64).regex(/^(?:(?:decision|dive:[a-z0-9-]+|tab:f\d{1,2}\.\d)\/\d{1,2}\.\d|comparison|diagram|options|recommendation)$/),
  tab: z.string().max(41).optional(),
  state: z.string().max(80).optional(),
  phone: z.boolean().optional(),
  dark: z.boolean().optional(),
});
export type OnScreen = z.infer<typeof OnScreen>;

export const DeveloperMessage = z
  .object({
    threadId: ThreadId.optional(),
    topic: z.string().trim().min(1).max(80).optional(),
    text: z.string().trim().min(1).max(2000),
    references: z.array(MessageReference).max(10).optional(),
    page: MessagePage.optional(),
    focus: FocusId.optional(), // written on the Component focus page
    screen: z.array(OnScreen).max(8).optional(), // what that tab showed then
    partial: z.object({ id: PartialId, answer: z.enum(['apply', 'show']) }).optional(), // a button under the agent's question about a partial decision
  })
  .refine((m) => !(m.threadId !== undefined && m.topic !== undefined), {
    message: 'a reply (threadId) cannot set a topic',
  });

// A block the developer can add to and remove from, by where it is on its page (src/items.ts).
export const BlockTarget = z.object({
  ...BlockSpot,
  kind: z.enum(['metrics', 'risks']),
});
export type BlockTarget = z.infer<typeof BlockTarget>;

// add: the agent fills in what the developer typed. cancel: they no longer want it. remove/restore: by the item's name.
export const BlockItemAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), target: BlockTarget, text: z.string().trim().min(1).max(120) }),
  z.object({ action: z.literal('cancel'), requestId: z.string().regex(/^i\d{1,3}$/) }),
  z.object({ action: z.literal('remove'), target: BlockTarget, label: z.string().min(1).max(120) }),
  z.object({ action: z.literal('restore'), target: BlockTarget, label: z.string().min(1).max(120) }),
]);
export type BlockItemAction = z.infer<typeof BlockItemAction>;

// The comparison: add a criterion (the agent scores it), cancel that, take one off or put it back, and set the weights.
export const CriteriaAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), text: z.string().trim().min(1).max(120) }),
  z.object({ action: z.literal('cancel'), requestId: z.string().regex(/^c\d{1,3}$/) }),
  z.object({ action: z.literal('remove'), id: Id }),
  z.object({ action: z.literal('restore'), id: Id }),
  z.object({ action: z.literal('weights'), weights: z.record(Id, z.number().int().min(1).max(5)) }),
]);
export type CriteriaAction = z.infer<typeof CriteriaAction>;

/** What the agent sends for a criterion the developer asked for: every option scored in one go. */
export const CriterionItem = Criterion.omit({ id: true }).extend({ scores: z.record(Id, Score.omit({ criterionId: true })) });

// The developer pointed at something with the context picker and wants suggested questions about it.
export const QuestionSuggestionRequest = z.object({ context: z.string().trim().min(1).max(600) });

// The developer cancels one of their messages that has not been answered yet.
export const WithdrawMessage = z.object({
  threadId: ThreadId,
  messageId: z.string().regex(/^m\d{1,5}$/),
});

const DecisionId = z.string().regex(/^[a-f0-9]{16}$/);

// The format of an option and of a section is in request_decision, which the agent has in front of it too: written out
// again here, it was a third of all that the tools take. What it sends is still checked whole, against the second schema.
const OptionLike = z.looseObject({ id: Id });
const SectionsLike = z.array(z.looseObject({ title: z.string() }));

// What the agent sends to continue_decision.
export const ContinueDecision = z.object({
  decisionId: DecisionId,
  answers: z
    .array(
      z.object({
        threadId: ThreadId,
        answer: z.string().min(1).max(4000).describe('Markdown, specific to THIS codebase'),
        topic: z.string().trim().min(1).max(60).optional().describe('Only for auto-named topics: a short title'),
      })
    )
    .max(12)
    .default([]),
  revise: z
    .object({
      updateOptions: z.array(OptionLike.pipe(OptionPatch)).max(6).default([]).describe('Existing options by id, with ONLY the fields that change, as in request_decision.options'),
      addOptions: z.array(OptionLike.pipe(Option)).max(4).default([]).describe('New ones, whole, as in request_decision.options'),
      recommendation: z.object({ optionId: Id, rationale: z.string().min(1).max(400) }).optional(),
      overview: SectionsLike.pipe(Overview).optional().describe('Replaces the main page overview, same format'),
      addOverview: SectionsLike.pipe(Overview).optional().describe('Sections added at its end (what is there stays)'),
    })
    .optional()
    .describe('Only the developer removes options, on the page'),
  nextSections: z
    .object({
      sections: SectionsLike.pipe(Overview).optional().describe('As in request_decision.overview. "comparison" and "diagram" may bring their data'),
      more: z.array(z.string().min(1).max(40)).max(6).optional().describe('What is left after these, if it is not what you said ([]: nothing)'),
    })
    .optional()
    .describe('The sections named in request_decision.more'),
  deepDives: z.array(DeepDiveInput).max(6).default([]),
  weighedOptions: z
    .array(
      z
        .object({
          requestId: z.string().regex(/^o\d{1,3}$/, 'a requestId from the question result, e.g. "o1"'),
          optionId: Id.optional().describe('The option you added for it in revise.addOptions'),
          reason: z.string().trim().min(1).max(200).optional().describe('Or why it cannot be an option here, for the developer'),
        })
        .refine((w) => (w.optionId === undefined) !== (w.reason === undefined), { message: 'give exactly one of optionId or reason' })
    )
    .max(MAX_OPTIONS)
    .default([])
    .describe('Options the developer asked you to weigh, one per requestId'),
  blockItems: z
    .array(
      z
        .object({
          requestId: z.string().regex(/^[ic]\d{1,3}$/, 'a requestId from the question result, e.g. "i1"'),
          item: z.unknown().optional().describe('One entry of the block, or the criterion'),
          perOption: z.record(z.string(), z.unknown()).optional().describe('Or one entry per option, if the block has tabs'),
          reason: z.string().trim().min(1).max(200).optional().describe('Or why it cannot be added, for the developer'),
        })
        .refine((x) => [x.item, x.perOption, x.reason].filter((v) => v !== undefined).length === 1, { message: 'give exactly one of item, perOption or reason' })
    )
    .max(20)
    .default([])
    .describe('Metrics, risks or criteria the developer asked to add, one per requestId'),
  editBlocks: z
    .array(
      z.object({
        threadId: ThreadId.optional().describe('The question that asked for it, answered in this same call. Not to give a new option its tab'),
        block: z.string().max(64).describe('Its address from the question result, e.g. "decision/1.0" or "comparison"'),
        kind: z.string().max(16).describe('Its kind, which stays'),
        data: z.unknown().optional().describe('The whole block as it should be'),
        perOption: z.record(z.string(), z.unknown()).optional().describe('Or, if it has tabs, only the tabs that change'),
        title: z.string().max(48).optional(),
        sectionTitle: z.string().min(1).max(40).optional(),
      })
    )
    .max(8)
    .default([])
    .describe('Blocks on the page that the developer asked to change, edited in place'),
  editElements: z
    .array(
      z.object({
        threadId: ThreadId.describe('The question that asked for it, answered in this same call'),
        ref: z.string().regex(/^#?\d{1,6}$/).optional().describe('What they pointed at: the number of its reference, e.g. "3"'),
        css: ElementChange.css.describe('What goes inside the CSS rule of that element: "background:#0a7;&:hover{background:#085}"'),
        html: ElementChange.html.describe('Or its markup, whole, as it should be ("" takes it out)'),
        focusId: FocusId.optional().describe('Or, not ref: the component of the tab they asked on'),
        perOption: z.record(z.string(), z.object(ElementChange)).optional().describe('With focusId: css or html by option'),
      })
    )
    .max(12)
    .default([])
    .describe('One element of a mockup, changed alone: the one they pointed at, or the component of a tab'),
  viewSections: z
    .array(
      z.object({
        block: z.string().max(64).describe('The address of the preview, e.g. "decision/0.0"'),
        perOption: z.record(z.string(), z.unknown()).optional().describe('{"today"|"<optionId>": {"sections":[...],"change":"css"}}'),
        data: z.unknown().optional().describe('Or the same without tabs'),
        more: z.array(z.string().min(1).max(40)).max(14).optional().describe('Names of the sections still to come after these'),
        leftOut: z.array(z.string().min(1).max(40)).max(14).optional().describe('Sections impossible even to simulate: the page says so'),
        threadId: ThreadId.optional().describe('If a question asked for this change'),
      })
    )
    .max(4)
    .default([])
    .describe('Sections of an entire view: the next ones, or a new version of one'),
  focusViews: z.array(z.looseObject({}).pipe(FocusViewEntry)).max(4).default([]).describe('The Component focus page: one component of the mockups compared across the options, as the result says'),
  tabDecisions: z
    .array(z.looseObject({ focusId: FocusId }).pipe(TabEntry))
    .max(4)
    .default([])
    .describe('About a Component focus page, as the result says'),
  updatedMockups: z
    .object({
      requestId: z.string().regex(/^u\d{1,3}$/, 'the requestId from the result, e.g. "u1"'),
      note: z.string().trim().min(1).max(200).optional().describe('What changed in them, for the developer'),
    })
    .optional()
    .describe('The mockups are up to date with the code, as the result asked'),
  partialDecisions: z.array(z.looseObject({ threadId: ThreadId }).pipe(PartialEntry)).max(4).default([]).describe('Parts of an option built early, as the result says'),
  suggestedQuestions: z
    .array(
      z.object({
        requestId: z.string().regex(/^s\d{1,4}$/, 'a requestId from the question result, e.g. "s1"'),
        questions: z.array(z.string().trim().min(1).max(160)).min(1).max(2),
      })
    )
    .max(4)
    .default([])
    .describe('Questions they might ask about what they pointed at, one per requestId'),
});

// What the agent sends to wait_decision.
export const WaitDecision = z.object({ decisionId: DecisionId });

// What the agent sends to close_decision: the developer decided (or declined) in the chat, and
// confirmed that the view can close. Exactly one of optionId and declined.
export const CloseDecision = z
  .object({
    decisionId: DecisionId,
    optionId: Id.optional().describe('The option the developer chose in chat'),
    declined: z.literal(true).optional().describe('The developer declined to choose any option'),
    developerWords: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('Their chat messages that made the choice and confirmed closing the view, quoted as written'),
    rationale: z.string().max(2000).optional().describe('Their reasons, in their own words, if they gave any'),
  })
  .refine((c) => (c.optionId === undefined) !== (c.declined === undefined), { message: 'give exactly one of optionId or declined' });

export type DecisionInput = z.infer<typeof DecisionInput>;
export type DecisionRequest = z.infer<typeof DecisionRequest>;
export type DecisionSubmission = z.infer<typeof DecisionSubmission>;
export type DeveloperMessage = z.infer<typeof DeveloperMessage>;
export type MessageReference = z.infer<typeof MessageReference>;
export type MessagePage = z.infer<typeof MessagePage>;
export type WithdrawMessage = z.infer<typeof WithdrawMessage>;
export type ContinueDecision = z.infer<typeof ContinueDecision>;
export type Option = z.infer<typeof Option>;
export type Topology = z.infer<typeof Topology>;
export type TopologyChange = z.infer<typeof TopologyChange>;

// ---------- What the page receives ----------

export type ChangeMark = 'unchanged' | 'added' | 'modified' | 'removed';
export interface ExpandedTopology {
  nodes: { id: string; label: string; kind: string; change: ChangeMark }[];
  edges: { from: string; to: string; label?: string }[];
}

/**
 * An option's full graph from today's graph plus its changes. Removed nodes stay (struck through),
 * their edges go: the page draws today's edges that are missing here as "dropped".
 */
export function expandTopology(today: Topology | undefined, change: Partial<TopologyChange>): ExpandedTopology {
  // direct callers (preview, tests) may pass unparsed input: no defaults applied
  const t = { nodes: change.nodes ?? [], edges: change.edges ?? [], removeNodes: change.removeNodes ?? [], removeEdges: change.removeEdges ?? [] };
  if (!today) return { nodes: t.nodes.map((n) => ({ ...n, change: 'unchanged' })), edges: t.edges };
  const removed = new Set(t.removeNodes);
  const listed = new Map(t.nodes.map((n) => [n.id, n]));
  const nodes: ExpandedTopology['nodes'] = today.nodes.map((n) =>
    removed.has(n.id) ? { ...n, change: 'removed' } : listed.has(n.id) ? { ...listed.get(n.id)!, change: 'modified' } : { ...n, change: 'unchanged' }
  );
  const todayIds = new Set(today.nodes.map((n) => n.id));
  for (const n of t.nodes) if (!todayIds.has(n.id)) nodes.push({ ...n, change: 'added' });
  const key = (e: { from: string; to: string }) => `${e.from}>${e.to}`;
  const dropped = new Set(t.removeEdges.map(key));
  const edges = (today.edges ?? []).filter((e) => !dropped.has(key(e)) && !removed.has(e.from) && !removed.has(e.to));
  const have = new Set(edges.map(key));
  for (const e of t.edges) if (!have.has(key(e))) edges.push(e);
  return { nodes, edges };
}
