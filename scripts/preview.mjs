// Open the decision view for a fixture, without an agent. Prints the outcome when you click.
// Questions asked in the Discussion panel get canned answers from a simulated agent, so the
// whole loop can be tried (and the UI developed) without Claude. With REASONBOARD_AWAY_GRACE_MS set, leaving
// the page that long makes the agent stop waiting, as a real one would; this terminal then plays its
// chat: type "continue", or "pick <optionId>" / "decline" to answer there.
// UI files are read per request: edit ui/* and just reload the page.
// Deep dives are simulated in two page layouts that between them show every block kind. Options
// alternate between them (a real agent builds each page for its option); force one with --layout=a|b.
// An entire view (examples/landing-view.json) arrives as a real agent sends it: its first section, then the rest.
// --lang=es plays an agent that writes in Spanish: the default example and the simulated answers are translated
// with preview.es.json (another payload stays as it is; other languages only change the page's own text).
// --parts opens the page first, with the options and the recommendation, and sends the sections after it, as a real agent does.
// Usage: npm run preview -- [payload.json] [--no-open] [--parts] [--layout=a|b] [--lang=es]
import { existsSync, readFileSync } from 'node:fs';
import { wholePreviews } from '../dist/preview.js';

const args = process.argv.slice(2);
if (args.includes('--no-open')) process.env.REASONBOARD_NO_OPEN = '1';
process.env.REASONBOARD_UI_LIVE = '1'; // re-read ui/* per request: edit the UI and just reload (set before importing http.js)
const file = args.find((a) => !a.startsWith('--')) ?? new URL('../examples/zustand-to-jotai.json', import.meta.url);

const { DecisionInput, expandTopology } = await import('../dist/schema.js');
const FORCED_LAYOUT = args.find((a) => a.startsWith('--layout='))?.slice(9);
const { prepareRequest, runDecision, continueDecision, waitDecision, closeDecision } = await import('../dist/handoff.js');
const { currentText, pointedBlock } = await import('../dist/edits.js');
const { componentNow } = await import('../dist/focus.js');
const { aboutNow } = await import('../dist/tab-decision.js');
const { createInterface } = await import('node:readline');

// Parse exactly like the MCP SDK does, so defaults (e.g. node.change) are applied.
// The examples leave projectRoot out (it is machine-specific): this folder stands in for it.
const language = args.find((a) => a.startsWith('--lang='))?.slice(7);
const translate = translator(language);
const payload = translate(JSON.parse(readFileSync(file, 'utf8')));
const whole = structuredClone(payload); // before it is split in parts: what an update of the mockups draws
const rest = holdBack(payload); // the sections of an entire view that come later: block address -> what is left to send
const later = args.includes('--parts') ? openFirst(payload) : []; // the sections of the page that come later
const parsed = DecisionInput.safeParse({ projectRoot: process.cwd(), ...payload, ...(language && { language }) });
if (!parsed.success) {
  console.error('Invalid payload:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}

const ready = await prepareRequest(parsed.data);
if (!ready.ok) {
  console.error(ready.error);
  process.exit(1);
}

const ac = new AbortController();
process.on('SIGINT', () => process.exit(130)); // a cancelled wait leaves the decision open: just quit
// The HTTP server is unref'd (an MCP server lives as long as its stdin) and there is
// no timeout by default, so this standalone script must keep the event loop alive itself.
setInterval(() => {}, 1 << 30);

let { outcome, decision } = await runDecision(ready.request, {
  projectRoot: ready.root,
  sources: ready.sources,
  signal: ac.signal,
  sliceMs: rest.size || later.length ? 0 : undefined, // as the server does: the rest goes before any waiting
  onReady: ({ url }) => console.log(`\nDecision view: ${url}\n(Ctrl+C to quit)\n`),
});

// The terminal plays the agent's chat while the agent is away.
const lines = [];
let onLine;
createInterface({ input: process.stdin }).on('line', (l) => (onLine ? onLine(l) : lines.push(l)));
const nextLine = () => (lines.length ? Promise.resolve(lines.shift()) : new Promise((r) => (onLine = (l) => ((onLine = undefined), r(l)))));

async function chat() {
  console.log(
    outcome.reason === 'not-opened'
      ? `\n[away] The page has not been looked at yet. Open it: ${decision.url}`
      : '\n[away] You left the page, so the agent stopped waiting (a real one ends its turn here).'
  );
  console.log(`Type here, as in the agent's chat: continue | pick <optionId> (${decision.request.options.map((o) => o.id).join(', ')}) | decline`);
  for (;;) {
    const [cmd, arg] = (await nextLine()).trim().split(/\s+/);
    if (['continue', 'c', 'continúa', 'continua'].includes(cmd)) return (await waitDecision(decision.id, { signal: ac.signal })).outcome;
    if (cmd === 'pick' || cmd === 'decline') {
      const r = closeDecision({ decisionId: decision.id, optionId: cmd === 'pick' ? arg : undefined, declined: cmd === 'decline' || undefined, developerWords: `(preview) ${cmd} ${arg ?? ''}`.trim() });
      if (r.ok) return r.outcome;
      console.log(r.error);
    } else if (cmd) console.log('continue | pick <optionId> | decline');
  }
}

// Simulated agent: answer every question after a short "research" delay; wait again after
// "still waiting"; after "away", wait for the terminal.
for (;;) {
  if (outcome.status === 'waiting') {
    outcome = (await waitDecision(decision.id, { signal: ac.signal })).outcome;
    continue;
  }
  if (outcome.status === 'away') {
    outcome = await chat();
    continue;
  }
  if (outcome.status !== 'question') break;
  for (const q of outcome.questions) {
    console.log(`[question ${q.threadId}] ${q.topic}: ${q.text}`);
    const screen = (q.screen ?? []).map(({ part, block, ...look }) => `${part ?? block.title ?? block.sectionTitle} ${JSON.stringify(look)}`);
    console.log(`  sent from ${q.focus ?? (q.page?.optionId ? `the deep dive of ${q.page.optionId}` : 'the main page')}, showing ${screen.join(', ') || 'nothing known'}`);
  }
  for (const x of outcome.dives) console.log(`[deep dive] ${x.name}`);
  for (const x of outcome.suggestions ?? []) console.log(`[suggest ${x.requestId}] ${x.context}`);
  for (const x of outcome.newOptions) console.log(`[weigh ${x.requestId}] ${x.name}`);
  for (const x of outcome.newItems) console.log(`[add ${x.requestId}] ${x.at.kind}: ${x.text}`);
  for (const x of outcome.newCriteria) console.log(`[criterion ${x.requestId}] ${x.text}`);
  for (const x of outcome.focuses) console.log(`[focus ${x.focusId}] ${x.title}: find it in ${x.unmatched.join(', ') || '(nowhere: it is all there)'}`);
  for (const x of outcome.switches) console.log(`[new focus of ${x.focusId}] ${x.subject}`);
  for (const x of outcome.choices) console.log(`[carry out, ${x.focusId}] ${x.choice.name}, as in ${x.choice.base || 'the mockup'}${x.choice.only ? `, only what it needs: ${x.choice.only}` : ''}`);
  if (outcome.sections.length) console.log(`[page] still to send: ${outcome.sections.join(', ')}`);
  for (const x of outcome.views) console.log(`[view ${x.block}] still to send: ${x.more.join(', ')}`);
  for (const x of outcome.refreshes) console.log(`[mockups ${x.requestId}] ${x.again ? 'still to update' : x.done.length ? `after ${x.done.join('; ')}` : 'they pressed "Update mockups"'}: ${x.full ? 'everything' : x.files.join(', ') || 'no file known'}`);
  if (outcome.weights) console.log(`[weights] ${outcome.weights.join('; ') || "(back to the agent's)"}`);
  if (outcome.pick.length) console.log(`[recommend another] they removed ${outcome.pick[0]}`);
  if (outcome.removedOptions) console.log(`[options off the page] ${outcome.removedOptions.join(', ') || '(none any more)'}`);
  if (outcome.removedItems) console.log(`[removed] ${outcome.removedItems.join(', ') || '(nothing any more)'}`);
  // suggestions alone come back quickly (a real agent writes them without research)
  const onlySuggestions = !outcome.questions.length && !outcome.dives.length && !outcome.newOptions.length && !outcome.newItems.length && !outcome.newCriteria.length;
  await new Promise((r) => setTimeout(r, onlySuggestions ? 1200 : 2500));
  const answers = outcome.questions.map((q) => {
    const asked = q.text.replace(/^Reference: #\d+\s*$/gm, '').trim() || q.text; // without the picker's "Reference: #N" lines
    const pointed = (q.references ?? []).map((r) => `- #${r.key} points at ${r.context}\n`).join('');
    return {
      threadId: q.threadId,
      // a real agent names auto-named topics properly; the simulation just shows the rename happening
      topic: q.autoTopic ? `${asked.split(/\s+/).slice(0, 4).join(' ')} (agent title)`.slice(0, 60) : undefined,
      answer:
        `*(simulated agent, preview mode)*\n\nYou asked about **${q.topic}**:\n\n> ${asked.split('\n')[0]}\n\n` +
        (pointed ? `What you pointed at:\n\n${pointed}\n` : '') +
        'A real agent would read the relevant files and answer here, e.g.:\n\n' +
        '- `src/stores/cart.ts` uses `persist`; in jotai that becomes `atomWithStorage`\n' +
        '- about **3 files** change\n\n```ts\nconst cartAtom = atomWithStorage("cart", []);\n```',
    };
  });
  // Demo of revisions: asking about an "alternative" makes the simulated agent add an option.
  let revise;
  const wantsAlternative = outcome.questions.some((q) => /alternativ[ea]/i.test(q.text));
  if (wantsAlternative && !decision.request.options.some((o) => o.id === 'simulated-alternative')) {
    const base = decision.request.options[0];
    revise = {
      updateOptions: [],
      addOptions: [{ ...base, id: 'simulated-alternative', name: 'Alternative from the discussion (simulated)', summary: 'Added by the simulated agent because you asked about alternatives.' }],
    };
  }
  // In parts, as a real agent sends them: the first section alone (the page shows it at once), then the rest.
  const deepDives = outcome.dives.map((x) => {
    const full = simulatedDeepDive(decision, x.optionId);
    if (x.sectionsSent) return { optionId: full.optionId, sections: full.sections.slice(x.sectionsSent) };
    return full.sections.length > 1 ? { ...full, sections: full.sections.slice(0, 1), more: true } : full;
  });
  // Demo of changes in place: "change", "add"... about a block pointed at changes that block. "impossible" shows one that can't be done.
  const editBlocks = [];
  const editElements = [];
  const focusViews = outcome.focuses.map((x) => ({ focusId: x.focusId, perOption: Object.fromEntries([...x.found.map((k, i) => [k, { note: `What it is like here, ${i + 1} (simulated)` }]), ...x.unmatched.map((k) => [k, { missing: true }])]) }));
  const aboutBlocks = new Set(); // threads answered here
  // Demo of a tab with a decision of its own: asking there about fonts makes the agent ask whether the tab should be about
  // that ("let's compare fonts" is a yes already). Choosing there "changes the project"; Courier New shows one that needs a main
  // option: as in the first one it says what the least would be, and in the others that it takes nearly all of it.
  // The blocks that assess the fonts come one call later, as a real agent sends them.
  const tabDecisions = outcome.switches.map((x) => ({ focusId: x.focusId, ...simulatedFonts() }));
  for (const x of outcome.tabBlocks) {
    console.log(`[tab ${x.focusId}, "${x.title}"] blocks still to send: ${x.more.join(', ')}`);
    if (tabDecisions.some((y) => y.focusId === x.focusId) || [...outcome.choices, ...outcome.questions.map((q) => ({ focusId: q.focus }))].some((y) => y.focusId === x.focusId)) continue; // that first
    await new Promise((r) => setTimeout(r, 3000));
    tabDecisions.push({ focusId: x.focusId, sections: simulatedFontBlocks() });
  }
  if (outcome.choices.length) await new Promise((r) => setTimeout(r, 3000));
  // Demo of partial decisions: "meanwhile, move..." does it in the project at once; "move..." alone makes the agent ask first.
  const partialDecisions = [];
  const partOfIt = (threadId, extra) => ({ threadId, ...extra, applied: { files: ['app/page.tsx'], note: 'Nothing was really changed (simulated).' } });
  const from = decision.request.options[0];
  const lessLeft = () => (revise = { updateOptions: [{ id: from.id, summary: `${from.summary} One part is in the project already (simulated).` }], addOptions: revise?.addOptions ?? [] });
  for (const { focusId, choice } of outcome.choices)
    tabDecisions.push(choice.optionId === 'courier' && !choice.only ? { focusId, blocked: 'The headline is part of the new hero, which the project does not have yet (simulated).', ...(choice.base === decision.request.options[0].id ? { least: 'Adds the headline to the hero there is now; its photo and its button stay as they are (simulated).' } : {}) } : { focusId, applied: { files: ['app/components/hero.tsx'], note: 'Nothing was really changed (simulated).' } });
  for (const q of outcome.questions) {
    const block = (q.references ?? []).map((r) => pointedBlock(decision, r)).find(Boolean);
    const asked = q.text.replace(/^Reference: #\d+\s*$/gm, '').trim();
    const a = answers.find((x) => x.threadId === q.threadId);
    const said = q.partials?.at(-1);
    const now = /\b(meanwhile|already|in the project|mientras|en el proyecto)(?!\p{L})/iu.test(asked);
    if (said || now || /^(move|mueve)(?!\p{L})/iu.test(asked)) {
      aboutBlocks.add(q.threadId);
      const apply = said ? said.answer === 'apply' : now;
      if (apply) await new Promise((r) => setTimeout(r, 2000));
      if (apply) partialDecisions.push(partOfIt(q.threadId, said ? { id: said.id } : { part: 'The part you asked for', optionId: from.id }));
      else if (!said) partialDecisions.push({ threadId: q.threadId, part: 'The part you asked for', optionId: from.id });
      if (apply) lessLeft();
      a.answer = apply ? 'Done in the project: only that part (simulated).' : said ? 'I changed it on this page only (simulated).' : 'I would move that section and keep the rest as it is (simulated).';
      continue;
    }
    // On the Component focus page: "suggest", "change", "how would it look"... changes it in each option; "why", "which"... only answers.
    const own = decision.focuses.find((f) => f.id === q.focus);
    const tab = own && aboutNow(own);
    if (own && !tab && /\b(fonts?|typefaces?|fuentes?|tipograf[ií]as?)(?!\p{L})/iu.test(asked) && !tabDecisions.some((x) => x.focusId === own.id)) {
      aboutBlocks.add(q.threadId);
      const already = /\b(compare|comparemos|yes|s[ií])(?!\p{L})/iu.test(asked);
      tabDecisions.push({ focusId: own.id, threadId: q.threadId, ...(already ? simulatedFonts() : { ask: language?.startsWith('es') ? 'la fuente de este componente' : 'the font of this component' }) });
      a.answer = already ? 'This tab compares fonts now (simulated).' : 'Georgia, Verdana or Fraunces could work here (simulated).';
      continue;
    }
    if (tab && /\b(graph|chart|table|gr[aá]fic[ao]|tabla)(?!\p{L})/iu.test(asked)) {
      aboutBlocks.add(q.threadId);
      tabDecisions.push({ focusId: own.id, threadId: q.threadId, sections: [{ title: 'You asked for this', blocks: [{ kind: 'chart', data: { unit: 'KB', series: ['Download'], items: [{ label: 'Georgia', values: [0] }, { label: 'Verdana', values: [0] }, { label: 'Fraunces', values: [68] }, { label: 'Courier New', values: [0] }] } }] }] });
      a.answer = 'I added it to this tab (simulated).';
      continue;
    }
    if (tab && /bigger|smaller|m[aá]s (grande|peque)/i.test(asked)) {
      aboutBlocks.add(q.threadId);
      const size = /bigger|m[aá]s grande/i.test(asked) ? 1.3 : 0.75;
      tabDecisions.push({ focusId: own.id, threadId: q.threadId, options: tab.options.map((o) => ({ id: o.id, css: `${o.css};font-size:${size * 2}em` })) });
      a.answer = 'Done: every option of this tab has another size (simulated).';
      continue;
    }
    const wantsChange = /\b(suggest|other|another|change|make|how would|what if|bigger|smaller|sugiere|sugerencias?|otr[oa]s?|cambia|haz|c[oó]mo (?:se ver[ií]a|quedar[ií]a)|y si|m[aá]s (?:grande|peque[ñn][oa]))(?!\p{L})/iu.test(asked);
    if (own && wantsChange && !/^(why|which|por qu[eé]|cu[aá]l)(?!\p{L})/iu.test(asked)) {
      const { perOption, lines } = simulatedVersions(decision, own, asked);
      if (lines.length) {
        aboutBlocks.add(q.threadId);
        editElements.push({ threadId: q.threadId, focusId: own.id, perOption });
        a.answer = `Done: each option has its own now (simulated).\n\n${lines.join('\n')}`;
        continue;
      }
    }
    // An element of a mockup: "focus" opens it on its own; "change" gives it the first color named in the message.
    const element = q.references?.find((r) => r.element);
    if (element && /\b(focus|enf[oó]ca|c[eé]ntr)/i.test(asked)) {
      aboutBlocks.add(q.threadId);
      focusViews.push({ threadId: q.threadId, ref: element.key, perOption: {} });
      a.answer = 'I opened it on its own (simulated).';
      continue;
    }
    if (element && element.element.tab !== 'today' && /\b(change|make|cambia|haz)\b/i.test(asked)) {
      aboutBlocks.add(q.threadId);
      const color = /\b(red|green|blue|orange|purple|black|teal|gold)\b/i.exec(asked)?.[1] ?? 'teal';
      editElements.push({ threadId: q.threadId, ref: element.key, css: `background:${color};border-color:${color};color:#fff` });
      a.answer = `Done: only that element changed, to ${color} (simulated).`;
      continue;
    }
    if (!block || !/\b(change|add|remove|edit|cambia|a[ñn]ade|quita|edita)\b/i.test(asked)) continue;
    aboutBlocks.add(q.threadId);
    if (/\b(impossible|imposible)\b/i.test(asked)) {
      a.answer = "I can't make that change: this kind of block can't show it (simulated).";
      continue;
    }
    if (editBlocks.some((x) => x.block === block)) continue;
    editBlocks.push(simulatedEdit(decision, q.threadId, block, asked));
    a.answer = 'Done: I changed the block you pointed at (simulated).';
  }
  // Demo of UI on demand: asking for a chart/graph/table adds one on the page it was asked on.
  for (const q of outcome.questions.filter((x) => !aboutBlocks.has(x.threadId) && /\b(graph|chart|diagram|table|gr[aá]fic[ao]|diagrama|tabla)\b/i.test(x.text))) {
    const section = { title: `Asked: ${q.text.replace(/^Reference: #\d+\s*$/gm, '').trim().slice(0, 30)}`, blocks: [{ kind: 'metrics', title: 'Simulated', data: [{ label: 'Re-renders per action', unit: 'count', today: 9, after: 3, better: 'lower' }] }] };
    const onDive = q.page?.kind === 'dive' && decision.dives.some((x) => x.optionId === q.page.optionId && x.data);
    if (onDive) deepDives.push({ optionId: q.page.optionId, add: true, sections: [section] });
    else revise = { updateOptions: [], addOptions: [], ...revise, addOverview: [...(revise?.addOverview ?? []), section] };
    const a = answers.find((x) => x.threadId === q.threadId);
    if (a) a.answer += `\n\n**I added "${section.title}" ${onDive ? 'to this deep dive' : 'to the main page'}** (simulated).`;
  }
  if (wantsAlternative) {
    const a = answers.find((x) => outcome.questions.some((q) => q.threadId === x.threadId && /alternativ[ea]/i.test(q.text)));
    if (a) a.answer += '\n\n**I added the alternative to the main page** (simulated).';
  }
  // The option recommended was removed: another one, of those left.
  if (outcome.pick.length) {
    const left = decision.request.options.find((o) => !decision.removedOptions.includes(o.id));
    revise = { ...revise, recommendation: { optionId: left.id, rationale: 'The best of the ones left (simulated).' } };
  }
  // Options typed next to the title of the options: made-up data for each. "none" in the name shows one being turned down.
  const weighedOptions = outcome.newOptions.map((x) =>
    /\bnone\b/i.test(x.name) ? { requestId: x.requestId, reason: 'It is not a way to do this (simulated).' } : { requestId: x.requestId, optionId: `weighed-${x.requestId}` }
  );
  const weighed = outcome.newOptions.filter((x) => weighedOptions.some((w) => w.requestId === x.requestId && w.optionId)).map((x) => simulatedOption(decision, x));
  if (weighed.length) {
    revise = { ...revise, addOptions: [...(revise?.addOptions ?? []), ...weighed] };
    // and its tab in each block that has one per option: in a mockup, a change of today's; elsewhere, a copy
    (decision.request.overview ?? []).forEach((sec, i) =>
      sec.blocks.forEach(({ kind, perOption }, j) => {
        const like = perOption && Object.entries(perOption).find(([tab]) => tab !== 'today');
        if (!like) return;
        const data = kind === 'preview' ? { change: '#component{filter:hue-rotate(120deg)}' } : like[1];
        editBlocks.push({ block: `decision/${i}.${j}`, kind, perOption: Object.fromEntries(weighed.map((o) => [o.id, data])) });
      })
    );
  }
  const blockItems = [...outcome.newItems.map(simulatedItem), ...outcome.newCriteria.map((x) => simulatedCriterion(decision, x))];
  // The next section of an entire view, one per turn.
  const nextSections = outcome.sections.length ? { sections: [later.shift()] } : undefined;
  const viewSections = outcome.views.map(({ block }) => rest.get(block)?.shift()).filter(Boolean);
  if (viewSections.length || nextSections) await new Promise((r) => setTimeout(r, nextSections ? 3500 : 1500));
  // The code changed: "today" again, copied from the files if the payload does, and with what was applied on tabs, which the
  // simulated agent never wrote in the project. A choice still to carry out goes first.
  const updating = outcome.choices.length ? undefined : outcome.refreshes[0];
  if (updating) {
    await new Promise((r) => setTimeout(r, 3000));
    editBlocks.push(...simulatedUpdate(decision, whole));
  }
  const updatedMockups = updating && { requestId: updating.requestId, note: updating.done.length ? 'With what you applied (simulated).' : undefined };
  const suggestedQuestions = (outcome.suggestions ?? []).map((x) => simulatedSuggestions(x));
  const r = await continueDecision({ decisionId: decision.id, ...translate({ answers, revise, deepDives, suggestedQuestions, weighedOptions, blockItems, editBlocks, editElements, focusViews, tabDecisions, partialDecisions }), viewSections, nextSections, updatedMockups }, { signal: ac.signal });
  if (!r.ok) {
    console.error('continue failed:', r.error);
    process.exit(1);
  }
  outcome = r.outcome;
}
console.log('Outcome:', JSON.stringify(outcome, null, 2));
// Like the MCP server (which serves 30 s more), stay up a moment so open pages can show the outcome.
setTimeout(() => process.exit(0), 6000);

// Leaves the options and the recommendation, and returns the sections a real agent would send after them.
function openFirst(payload) {
  const { criteria = [], currentTopology } = payload;
  const data = {
    comparison: { data: criteria.map((c) => ({ ...c, scores: Object.fromEntries(payload.options.map((o) => [o.id, (({ criterionId, ...s }) => s)(o.scores.find((s) => s.criterionId === c.id) ?? { score: 3 })])) })) },
    diagram: { perOption: { ...(currentTopology ? { today: currentTopology } : {}), ...Object.fromEntries(payload.options.filter((o) => o.topology).map((o) => [o.id, o.topology])) } },
  };
  const sections = (payload.overview ?? []).filter((sec) => sec.placement !== 'before').map((sec) => ({ ...sec, blocks: sec.blocks.map((b) => ({ ...b, ...data[b.kind] })) }));
  if (criteria.length && !sections.some((sec) => sec.blocks.some((b) => b.kind === 'comparison'))) sections.push({ title: translate('Comparison'), blocks: [{ kind: 'comparison', ...data.comparison }] });
  const before = (payload.overview ?? []).filter((sec) => sec.placement === 'before');
  Object.assign(payload, { criteria: [], options: payload.options.map(({ scores, topology, ...o }) => o), currentTopology: undefined, overview: before.length ? before : undefined, more: sections.map((sec) => sec.title) });
  return sections;
}

// Keeps the first section of every entire view, and returns what a real agent would send after it, a section at a time.
function holdBack(payload) {
  const rest = new Map();
  (payload.overview ?? []).forEach((sec, i) =>
    sec.blocks.forEach(({ kind, perOption }, j) => {
      const names = kind === 'preview' ? (perOption?.today?.sections?.slice(1).map((x) => x.name) ?? []) : [];
      if (!names.length || perOption.today.more) return;
      const later = (x, name) => x.sections?.filter((y) => y.name === name) ?? [];
      const parts = names.map((name, k) => ({
        block: `decision/${i}.${j}`,
        perOption: Object.fromEntries(Object.entries(perOption).map(([tab, x]) => [tab, { sections: later(x, name) }]).filter(([, x]) => x.sections.length)),
        more: names.slice(k + 1),
      }));
      for (const x of Object.values(perOption)) if (x.sections) x.sections = x.sections.filter((y) => !names.includes(y.name));
      perOption.today.more = names;
      rest.set(`decision/${i}.${j}`, parts);
    })
  );
  return rest;
}

// Plays an agent that writes in `lang`: every text found in preview.<lang>.json, line by line, is replaced.
// "{a}" in an entry stands for anything, translated in turn; what has no entry stays as it is (code, ids, names).
function translator(lang) {
  const url = new URL(`./preview.${lang?.split('-')[0]}.json`, import.meta.url);
  if (!existsSync(url)) return (x) => x;
  const entries = Object.entries(JSON.parse(readFileSync(url, 'utf8')));
  const exact = new Map(entries);
  const patterns = entries
    .filter(([from]) => from.includes('{a}'))
    .map(([from, to]) => [new RegExp(`^${from.replace(/[.*+?^$()[\]\\|]/g, '\\$&').replace(/\{(\w)\}/g, '(?<$1>.+)')}$`), to]);
  const line = (text) => {
    if (exact.has(text)) return exact.get(text);
    for (const [re, to] of patterns) {
      const m = re.exec(text);
      if (m) return to.replace(/\{(\w)\}/g, (_, name) => line(m.groups[name]));
    }
    return text;
  };
  const walk = (x) =>
    typeof x === 'string' ? x.split('\n').map(line).join('\n') : Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x;
  return walk;
}

// A metric or a risk the developer added, with made-up data. "none" in it shows one being turned down; a risk with
// "only" in it goes to the first option alone.
function simulatedItem({ requestId, text, at, tabs }) {
  if (/\bnone\b/i.test(text)) return { requestId, reason: 'There is nothing to base it on (simulated).' };
  const entry = (i) =>
    at.kind === 'metrics'
      ? { label: text.slice(0, 40), unit: 'MB', today: 120, after: 90 + 45 * i, better: 'lower', note: 'estimate (simulated)' }
      : { risk: text.slice(0, 80), likelihood: ['low', 'medium', 'high'][i % 3], impact: 'high', mitigation: 'Simulated: a real agent proposes one' };
  if (!tabs) return { requestId, item: entry(0) };
  const keys = tabs.filter((k) => k !== 'today');
  return { requestId, perOption: Object.fromEntries((/\bonly\b/i.test(text) ? keys.slice(0, 1) : keys).map((k, i) => [k, entry(i)])) };
}

// The block pointed at, with one more entry in it, or a new title when there is nothing simple to add.
function simulatedEdit(decision, threadId, block, asked) {
  const { kind, text } = currentText(decision, block);
  const now = text.startsWith('{') ? JSON.parse(text) : {};
  const label = asked.slice(0, 30);
  const more = {
    metrics: (x) => [...x, { label, unit: 'MB', today: 10, after: 8, better: 'lower' }],
    risks: (x) => [...x, { risk: label, likelihood: 'low', impact: 'high' }],
    timeline: (x) => [...x, { phase: label }],
    sequence: (x) => ({ ...x, messages: [...x.messages, { ...x.messages[0], label, change: 'added' }] }),
    graph: (x) => ({ ...x, nodes: [...x.nodes, { id: 'simulated', label, change: 'added' }], edges: [...(x.edges ?? []), { from: x.nodes[0].id, to: 'simulated' }] }),
    comparison: (x) => [{ ...x[0], name: label }, ...x.slice(1)],
    preview: (x) => (x.width ? { ...x, css: `${x.css}#component{outline:3px dashed tomato}` } : x), // an option only holds its change: it follows today's
    diagram: (x) => ({ ...x, nodes: [...(x.nodes ?? []), { id: 'simulated', label }] }),
  }[kind];
  const edit = { threadId, block, kind };
  if (!more || !(now.data || now.perOption)) return { ...edit, title: label };
  return now.perOption ? { ...edit, perOption: Object.fromEntries(Object.entries(now.perOption).map(([k, x]) => [k, more(x)])) } : { ...edit, data: more(now.data) };
}

// A criterion the developer added, with made-up scores. "none" in it shows one being turned down.
function simulatedCriterion({ request }, { requestId, text }) {
  if (/\bnone\b/i.test(text)) return { requestId, reason: 'There is nothing to base it on (simulated).' };
  const scores = Object.fromEntries(request.options.map((o, i) => [o.id, { score: 2 + ((i * 3) % 4), note: 'made up (simulated)' }]));
  return { requestId, item: { name: text.slice(0, 48), weight: 3, scores } };
}

// The option the developer typed, with made-up data. A real agent researches it and judges it like the others.
function simulatedOption({ request }, { requestId, name }) {
  return {
    ...request.options[0],
    id: `weighed-${requestId}`,
    name: name.slice(0, 60),
    summary: 'Added by the simulated agent because you asked to weigh it.',
    effort: 'medium',
    risk: 'medium',
    reversibility: 'moderate',
    scores: request.criteria.map((c, i) => ({ criterionId: c.id, score: 2 + (i % 3) })),
  };
}

// A change to a component in each option: the color or the size they name; else another text, if that is all it has.
function simulatedVersions(decision, focus, asked) {
  const color = /\b(red|green|blue|orange|purple|black|teal|gold)\b/i.exec(asked)?.[1].toLowerCase();
  const size = /bigger|m[aá]s grande/i.test(asked) ? 1.3 : /smaller|m[aá]s peque/i.test(asked) ? 0.75 : 0;
  const css = [color && `color:${color}`, size && `font-size:${size * 2}em`].filter(Boolean).join(';');
  const perOption = {};
  const lines = [];
  for (const { tabs, source } of componentNow(decision, focus)) {
    for (const tab of source ? tabs.filter((x) => x && x !== 'today') : []) {
      const name = decision.request.options.find((o) => o.id === tab).name;
      if (css) {
        perOption[tab] = { css };
        lines.push(`- **${name}:** ${css} (simulated)`);
        continue;
      }
      const [, open, text, close] = /^(<[^>]+>)([^<]+)(<\/[^>]+>)$/.exec(source) ?? [];
      const hue = 60 * (lines.length + 1);
      perOption[tab] = text ? { html: `${open}Another text for ${name} (simulated)${close}` } : { css: `filter:hue-rotate(${hue}deg)` };
      lines.push(text ? `- **${name}:** “${text.trim()}” → “Another text for ${name} (simulated)”` : `- **${name}:** another color (simulated)`);
    }
  }
  return { perOption, lines };
}

// The options of a tab that is about the font of its component.
// What assesses the fonts, which has nothing to do with what the main decision compares.
function simulatedFontBlocks() {
  const loads = (kb, ms) => [
    { label: 'Font files', unit: 'KB', today: 0, after: kb, better: 'lower', note: 'estimate' },
    { label: 'Delay of the first text', unit: 'ms', today: 0, after: ms, better: 'lower', note: 'estimate' },
  ];
  const reads = (large, small, brand) => [
    { dimension: 'Large sizes', score: large, note: 'In the headline (simulated)' },
    { dimension: 'Small sizes', score: small, note: 'On a phone (simulated)' },
    { dimension: 'Personality', score: brand, note: 'How much it stands out (simulated)' },
  ];
  const code = (family, face = '') => ({ language: 'css', after: `${face}.headline {\n  font-family: ${family};\n}` });
  return [
    { title: 'What each font loads', blocks: [{ kind: 'metrics', perOption: { georgia: loads(0, 0), verdana: loads(0, 0), fraunces: loads(68, 90), courier: loads(0, 0) } }, { kind: 'risks', title: 'What can go wrong', data: [{ risk: 'The text jumps when the font arrives', likelihood: 'medium', impact: 'low', mitigation: 'A fallback of the same width (simulated)' }] }] },
    {
      title: 'How it reads and what it takes',
      blocks: [
        { kind: 'impact', title: 'Compared with the font there now', perOption: { georgia: reads(1, 0, 1), verdana: reads(0, 2, 0), fraunces: reads(2, -1, 2), courier: reads(0, -2, 1) } },
        {
          kind: 'code',
          title: 'What it takes to add it',
          perOption: { georgia: code('Georgia, serif'), verdana: code('Verdana, sans-serif'), fraunces: code('"Fraunces Display", serif', '@font-face {\n  font-family: "Fraunces Display";\n  src: url("/fonts/fraunces.woff2");\n  font-display: swap;\n}\n'), courier: code('"Courier New", monospace') },
        },
      ],
    },
  ];
}

function simulatedFonts() {
  const option = (id, name, css, summary, pros, cons) => ({ id, name, css: `font-family:${css}`, summary, pros: [pros], cons: [cons] });
  return {
    title: 'Choose the font of this component',
    options: [
      option('georgia', 'Georgia', 'Georgia,serif', 'A classic serif that every computer has.', 'Nothing to download', 'Looks less modern'),
      option('verdana', 'Verdana', 'Verdana,sans-serif', 'A wide sans serif made for screens.', 'Very easy to read', 'Takes more room'),
      option('fraunces', 'Fraunces', '"Fraunces Display",serif', 'A soft serif with a lot of character.', 'The most distinctive one', 'A file to download'),
      option('courier', 'Courier New', '"Courier New",monospace', 'A typewriter look.', 'Stands out', 'Hard to read when long'),
    ],
    criteria: [{ name: 'Readability', scores: { georgia: { score: 4 }, verdana: { score: 5, note: 'Large and open letters' }, fraunces: { score: 3 }, courier: { score: 2 } } }],
    recommendation: { optionId: 'georgia', rationale: 'Easy to read, with nothing to download (simulated).' },
    more: ['What each font loads', 'How it reads and what it takes'],
  };
}

// Two questions about what was picked. A real agent writes them for the element and this decision.
/** "today" of each mockup on the main page, as the payload has it, with a rule for each choice that was applied. */
function simulatedUpdate(d, { overview = [] }) {
  const applied = d.focuses.flatMap((f) =>
    f.decisions.flatMap(({ inProject: x }) => {
      const css = x?.option?.perOption?.[x.base]?.css ?? x?.option?.css;
      const [, tag, cls] = /^<([\w-]+)(?:[^>]*?\sclass="([^"]*)")?/.exec(f.from.open) ?? [];
      return css ? [`${tag}${cls ? `.${cls.trim().split(/\s+/).join('.')}` : ''}{${css.replaceAll(';', '!important;')}!important}`] : [];
    })
  );
  return overview.flatMap((sec, i) =>
    sec.blocks.flatMap(({ kind, perOption }, j) => (kind === 'preview' && perOption?.today ? [{ block: `decision/${i}.${j}`, kind, perOption: { today: { ...perOption.today, css: [perOption.today.css, ...applied].flat() } } }] : []))
  );
}
function simulatedSuggestions({ requestId, context }) {
  const where = context.match(/^\[([^\]]+)\]/)?.[1].split(' › ') ?? [];
  const quoted = context.match(/“([^”]*)”\s*$/)?.[1];
  const last = (where.at(-1) ?? 'this').replace(/^\w+ “|”$/g, '');
  const subject = quoted && quoted.length <= 40 ? `“${quoted}”` : `“${last}”`;
  return {
    requestId,
    questions: [`Why does it say ${subject} here? (simulated)`.slice(0, 160), `What would change ${subject} in our code? (simulated)`.slice(0, 160)],
  };
}

// Two made-up page layouts (block ids point at the simulated data below). A real agent builds each
// option's page from the blocks that explain that option best.
// (A function: the simulation loop above runs before a const down here would be initialised.)
function layouts() {
  return {
  a: {
    sections: [
      { title: 'What changes', blocks: [{ id: 'impact', kind: 'impact' }, { id: 'perf', kind: 'metrics', title: 'Measured today, estimated after' }] },
      { title: 'Structure', blocks: [{ id: 'flow', kind: 'graph', title: 'Data flow' }, { id: 'modules', kind: 'tree', title: 'Modules' }] },
      { title: 'How the code would look', blocks: [{ id: 'files', kind: 'files' }, { id: 'usage', kind: 'code', title: 'Usage' }] },
      { title: 'Behaviour', blocks: [{ id: 'request', kind: 'sequence', title: 'Checkout request' }, { id: 'journeys', kind: 'steps', title: 'Journeys' }] },
      { title: 'How users see it', blocks: [{ id: 'screens', kind: 'wireframes' }] },
      { title: 'Plan and risks', blocks: [{ id: 'plan', kind: 'timeline' }, { id: 'risks', kind: 'risks' }, { id: 'areas', kind: 'areas', title: 'Code impact' }] },
    ],
  },
  b: {
    sections: [
      { title: 'Repository layout', blocks: [{ id: 'repo', kind: 'tree' }] },
      { title: 'Pipeline', blocks: [{ id: 'pipeline', kind: 'graph', title: 'CI and deploys' }, { id: 'ci', kind: 'metrics', title: 'CI per change' }] },
      { title: 'Cost at scale', blocks: [{ id: 'cost', kind: 'chart' }] },
      { title: 'Shared contracts', blocks: [{ id: 'types', kind: 'entities', title: 'API types' }, { id: 'owners', kind: 'table', title: 'Ownership' }] },
      { title: 'Release', blocks: [{ id: 'release', kind: 'sequence', title: 'A cross-cutting change' }, { id: 'runbook', kind: 'steps', title: 'Runbooks' }] },
      { title: 'Notes', blocks: [{ id: 'note', kind: 'text' }] },
      { title: 'Plan', blocks: [{ id: 'plan', kind: 'timeline' }, { id: 'risks', kind: 'risks' }] },
    ],
  },
  };
}

// A complete, made-up deep dive built from the option itself, so every block of the layout shows.
// A real agent reads the codebase and sends specific content instead.
function simulatedDeepDive(decision, optionId) {
  const index = decision.request.options.findIndex((x) => x.id === optionId);
  const o = decision.request.options[index];
  const name = FORCED_LAYOUT ?? (index % 2 ? 'b' : 'a');
  const heavy = o.effort === 'high' ? 2 : o.effort === 'medium' ? 1.5 : 1;
  const chips = o.pros.map((p) => p.split(/[,.;:(]/)[0].trim().split(/\s+/).slice(0, 5).join(' ')).slice(0, 5);
  const risks = o.cons.slice(0, 4).map((c, i) => ({
    risk: c.slice(0, 80),
    likelihood: ['high', 'medium', 'low', 'medium'][i],
    impact: ['medium', 'high', 'low', 'low'][i],
    mitigation: 'Simulated mitigation',
  }));
  const plan = [
    { phase: 'Spike', note: 'Simulated: prove the core idea' },
    { phase: 'Core change', note: heavy > 1 ? 'The bulk of the work' : undefined },
    { phase: 'Migrate callers' },
    { phase: 'Hardening', note: 'Tests and docs' },
  ];
  const blocks =
    name === 'b'
      ? {
          repo: {
            caption: 'Simulated',
            items: [
              { path: 'apps/web', change: 'added', note: 'was shop-web' },
              { path: 'apps/api', change: 'added', note: 'was shop-api' },
              { path: 'packages/api-types', change: 'added' },
              { path: 'packages/api-types/src/order.ts', change: 'added' },
              { path: 'apps/web/types/api.ts', change: 'removed', note: 'copied by hand today' },
              { path: '.github/workflows/ci.yml', change: 'modified' },
            ],
          },
          pipeline: {
            caption: 'Simulated: only affected apps build',
            nodes: [
              { id: 'push', label: 'git push', kind: 'event' },
              { id: 'affected', label: 'affected graph', kind: 'job', change: 'added' },
              { id: 'web', label: 'build web', kind: 'job' },
              { id: 'api', label: 'build api', kind: 'job' },
              { id: 'fly', label: 'Fly.io', kind: 'external' },
            ],
            edges: [
              { from: 'push', to: 'affected', change: 'added' },
              { from: 'affected', to: 'web', label: 'if changed', change: 'added' },
              { from: 'affected', to: 'api', label: 'if changed', change: 'added' },
              { from: 'web', to: 'fly', label: 'deploy' },
              { from: 'api', to: 'fly', label: 'deploy' },
            ],
          },
          ci: [
            { label: 'CI time per change', unit: 'min', today: 11, after: 7 * heavy, better: 'lower', note: 'estimate' },
            { label: 'PRs per feature', today: 2, after: 1, better: 'lower' },
            { label: 'Repo size', unit: 'MB', today: 180, after: 260, better: 'lower' },
          ],
          cost: { unit: '$/month', series: ['today', 'with this option'], items: [{ label: '2 devs', values: [20, 22] }, { label: '4 devs', values: [40, 38] }, { label: '10 devs', values: [100, 80 * heavy] }] },
          types: {
            entities: [
              { id: 'order', name: 'Order', fields: [{ name: 'id', type: 'uuid' }, { name: 'status', type: 'enum', change: 'modified' }, { name: 'total', type: 'money' }] },
              { id: 'line', name: 'OrderLine', change: 'added', fields: [{ name: 'sku', type: 'string' }, { name: 'qty', type: 'int' }] },
              { id: 'user', name: 'User', fields: [{ name: 'email', type: 'string' }, { name: 'legacyId', type: 'int', change: 'removed' }] },
            ],
            relations: [{ from: 'user', to: 'order', cardinality: '1-n', label: 'places' }, { from: 'order', to: 'line', cardinality: '1-n' }],
          },
          owners: { columns: ['Area', 'Owner', 'Deploys'], rows: [['apps/web', 'frontend', 'on merge'], ['apps/api', 'backend', 'on merge'], ['packages/api-types', 'both', 'with its users']] },
          release: {
            participants: [{ id: 'dev', label: 'Developer' }, { id: 'gh', label: 'GitHub' }, { id: 'ci', label: 'CI' }, { id: 'fly', label: 'Fly.io' }],
            messages: [
              { from: 'dev', to: 'gh', label: 'one PR: api + web', change: 'modified' },
              { from: 'gh', to: 'ci', label: 'run affected builds', change: 'added' },
              { from: 'ci', to: 'ci', label: 'type-check shared types', change: 'added' },
              { from: 'dev', to: 'gh', label: 'second PR in web repo', change: 'removed' },
              { from: 'ci', to: 'fly', label: 'deploy api, then web' },
            ],
          },
          runbook: [
            { title: 'Migration', steps: [{ label: 'Merge histories', actor: 'dev', change: 'added' }, { label: 'Move CI', actor: 'CI', change: 'added' }, { label: 'Archive old repos', actor: 'ops', change: 'added' }] },
            { title: 'Hotfix', steps: [{ label: 'Branch from main', actor: 'dev' }, { label: 'Build affected', actor: 'CI', change: 'modified' }, { label: 'Deploy', actor: 'CI' }] },
          ],
          note: { tone: 'warning', markdown: `*Simulated.* With **${o.name}**, Go and Node tooling share one CI config: pin both versions.` },
          plan,
          risks,
        }
      : {
          impact: [
            { dimension: 'Scalability', score: 1, note: 'Simulated: more room to grow' },
            { dimension: 'Security', score: o.risk === 'high' ? -1 : 1, note: 'Simulated: depends on the risk level' },
            { dimension: 'Performance', score: 2, note: 'Simulated: fewer re-renders' },
            { dimension: 'Maintainability', score: -1, note: 'Simulated: more moving parts to keep in sync' },
            { dimension: 'Debugging', score: -1, note: 'Simulated: one more layer to trace' },
            { dimension: 'Team effort', score: o.effort === 'high' ? -2 : o.effort === 'medium' ? -1 : 0, note: `Effort is ${o.effort}` },
          ],
          perf: [
            { label: 'Re-renders per add-to-cart', today: 38, after: Math.round(38 / (heavy * 3)), better: 'lower', note: 'estimate' },
            { label: 'Bundle size', unit: 'kB', today: 212, after: 212 + 3 * heavy, better: 'lower' },
          ],
          flow: o.topology
            ? { caption: 'Simulated: the option diagram as a data flow', ...expandTopology(decision.request.currentTopology, o.topology) }
            : { nodes: [{ id: 'ui', label: 'UI', kind: 'component' }, { id: 'core', label: o.name.slice(0, 40), change: 'added' }], edges: [{ from: 'ui', to: 'core', change: 'added' }] },
          modules: {
            items: [
              { path: 'src/stores/cart.ts', change: 'removed' },
              { path: 'src/state/cart', change: 'added' },
              { path: 'src/state/cart/totals.ts', change: 'added', note: 'derived' },
              { path: 'src/components/Cart.tsx', change: 'modified' },
            ],
          },
          files: simulatedFileChanges(o),
          usage: { language: 'ts', caption: 'Simulated', before: 'const total = useCart((s) => s.total);', after: 'const total = useAtomValue(cartTotalAtom);' },
          request: {
            participants: [{ id: 'view', label: 'CartView' }, { id: 'state', label: 'State' }, { id: 'api', label: 'API' }],
            messages: [
              { from: 'view', to: 'state', label: 'add item' },
              { from: 'state', to: 'api', label: 'POST /cart', change: 'modified' },
              { from: 'state', to: 'state', label: 'recompute totals', change: 'added', note: 'derived' },
              { from: 'view', to: 'view', label: 'useMemo totals', change: 'removed' },
              { from: 'state', to: 'view', label: 'notify subscribers' },
            ],
          },
          journeys: [
            {
              title: 'Checkout',
              summary: 'Simulated: one step fewer for returning users',
              steps: [
                { label: 'Open cart', actor: 'user' },
                { label: 'Recalculate totals', actor: 'system', change: 'modified', note: 'derived state' },
                { label: 'Re-enter address', actor: 'user', change: 'removed' },
                { label: 'Pay', actor: 'user' },
              ],
            },
            { title: 'Release', steps: [{ label: 'Merge', actor: 'dev' }, { label: 'Canary', actor: 'CI', change: 'added' }, { label: 'Rollout', actor: 'CI' }] },
          ],
          // the first option has no visible change, so its page leaves the wireframes out
          ...(index === 0
            ? {}
            : {
                screens: [
                  {
                    screen: 'Cart',
                    note: 'Simulated example',
                    before: { blocks: [{ kind: 'header', label: 'Cart' }, { kind: 'list', label: 'Items' }, { kind: 'button', label: 'Checkout' }] },
                    after: { blocks: [{ kind: 'header', label: 'Cart' }, { kind: 'list', label: 'Items' }, { kind: 'text', label: 'Live total', change: 'added' }, { kind: 'button', label: 'Checkout' }] },
                  },
                ],
              }),
          plan,
          risks,
          areas: [
            { area: 'src/stores', size: heavy > 1 ? 'large' : 'medium', files: 6 },
            { area: 'src/components', size: 'medium', files: 12 },
            { area: 'tests', size: 'small', files: 2 },
          ],
        };
  // the page: the layout's sections, each block with its data inline; blocks without data are left out
  const sections = layouts()
    [name].sections.map((sec) => ({
      title: sec.title,
      blocks: sec.blocks.filter((b) => blocks[b.id] !== undefined).map((b) => ({ kind: b.kind, title: b.title, data: blocks[b.id] })),
    }))
    .filter((sec) => sec.blocks.length);
  // a decision about how a component looks: its page starts with that option's mockup
  const mockup = decision.request.overview?.flatMap((sec) => sec.blocks).find((b) => b.kind === 'preview')?.perOption;
  const { width, css, states, view } = (mockup && wholePreviews(mockup)[optionId]) ?? {};
  if (width && !view) sections.unshift({ title: 'The component', blocks: [{ kind: 'preview', data: { width, css, states } }] });
  return { optionId, benefits: chips.length ? chips : ['Simpler code'], sections };
}

// Forecasts for files that exist in THIS folder (the preview's project root), so the deep dive's
// "Today" side shows real code read from disk. Edits are hunks with REAL line numbers, like a real
// agent sends them. Files that don't exist here are simply skipped. At most 4 files.
function simulatedFileChanges(o) {
  const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8').replace(/\n$/, '').split('\n') : null);
  const lineOf = (lines, needle) => lines.findIndex((l) => l.includes(needle)) + 1; // 1-based, 0 if missing
  const tag = `// simulated by the preview for: ${o.name.slice(0, 50)}`;
  const out = [];

  const handoff = read('src/handoff.ts');
  if (handoff) {
    const hunks = [{ startLine: 2, endLine: 1, label: 'Import the session module', content: "import { session } from './session.js';" }];
    const fmt = lineOf(handoff, 'export function formatDuration');
    if (fmt) hunks.push({ startLine: fmt, endLine: fmt + 2, label: 'Durations also show hours', content: ['export function formatDuration(ms: number): string {', "  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)} hours`;", "  return ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds` : `${Math.round(ms / 60_000)} minutes`;", '}'].join('\n') });
    hunks.push({ startLine: handoff.length + 1, endLine: handoff.length, label: 'New helper at the end', content: ['', tag, 'export function sessionIsActive(): boolean {', '  return session.isActive();', '}'].join('\n') });
    out.push({ path: 'src/handoff.ts', status: 'edited', hunks, note: 'Simulated edit' });
  }
  const open = read('src/open.ts');
  const best = open ? lineOf(open, '// Best-effort') : 0;
  if (best) out.push({ path: 'src/browser/open.ts', from: 'src/open.ts', status: 'moved-edited', hunks: [{ startLine: best, endLine: best, label: 'Header comment', content: `${tag}\n${open[best - 1]}` }] });
  if (existsSync('scripts/smoke-http.mjs')) out.push({ path: 'scripts/smoke-http.mjs', status: 'removed', note: 'Simulated removal' });
  out.push({
    path: 'src/session.ts',
    status: 'new',
    content: [tag, '', 'let active = false;', '', 'export const session = {', '  start() {', '    active = true;', '  },', '  isActive() {', '    return active;', '  },', '};'].join('\n'),
  });
  return out.slice(0, 4);
}
