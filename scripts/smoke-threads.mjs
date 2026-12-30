// Smoke test for the discussion threads (run after `npm run build`).
// Plays the developer (raw HTTP, like the page) and the agent (continueDecision, like the MCP tool).
// Usage: node scripts/smoke-threads.mjs
import { request } from 'node:http';
import { readFileSync } from 'node:fs';

process.env.REASONBOARD_NO_OPEN = '1';
delete process.env.REASONBOARD_TIMEOUT_MS;
const { runDecision, continueDecision, waitDecision } = await import('../dist/handoff.js');
const { getOrigin, stopServer } = await import('../dist/http.js');
const { MAX_QUESTIONS, MAX_TOPICS } = await import('../dist/store.js');

const payload = JSON.parse(readFileSync(new URL('../examples/zustand-to-jotai.json', import.meta.url), 'utf8'));
const { DecisionRequest } = await import('../dist/schema.js');
const parsed = DecisionRequest.parse({ ...payload, projectRoot: process.cwd() }); // the examples leave it out
const { port } = new URL(await getOrigin());

function http(method, path, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `127.0.0.1:${port}`, 'content-type': 'application/json' };
    if (token) headers['x-reasonboard-token'] = token;
    const r = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let json;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });
}
const ask = (info, body) => http('POST', `/api/decisions/${info.id}/messages`, { token: info.token, body });
const snap = async (info) => (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json;
const submit = (info, optionId) => http('POST', `/api/decisions/${info.id}/submit`, { token: info.token, body: { optionId } });

function start(opts = {}) {
  let ready;
  const readyP = new Promise((r) => (ready = r));
  const run = runDecision(parsed, { ...opts, onReady: ready });
  return { run, ready: readyP };
}
const tick = () => new Promise((r) => setTimeout(r, 20));
const option = (id, patch) => ({ ...parsed.options.find((o) => o.id === id), ...patch });

let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : '  -> ' + extra}`);
  if (!ok) failed++;
};

// 1. The full conversation loop
{
  const s = start();
  const info = await s.ready;
  let st = await snap(info);
  check('no timeout by default (no deadline)', st.deadline === null);
  check('agent shown as waiting', st.agentWaiting === true);

  const r1 = await ask(info, { topic: 'Devtools', text: 'How would our devtools setup migrate?' });
  check('new topic -> 200 with threadId t1', r1.status === 200 && r1.json.threadId === 't1', JSON.stringify(r1.json));
  const { outcome: q1 } = await s.run;
  check('request_decision returns the question', q1.status === 'question' && q1.questions[0].threadId === 't1' && q1.questions[0].topic === 'Devtools');
  st = await snap(info);
  check('thread state "answering" while the agent researches', st.threads[0].state === 'answering' && st.agentWaiting === false);

  // while the agent works, the developer asks two more things: they queue
  await ask(info, { threadId: 't1', text: 'And Redux DevTools specifically?' });
  await ask(info, { topic: 'Bundle size', text: 'Is jotai smaller?' });
  st = await snap(info);
  check('follow-up + new topic queue while the agent works', st.threads[1].state === 'queued' && st.threads.length === 2);

  const c1 = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'Use `jotai-devtools`.' }] });
  check('continue returns the queued questions immediately', c1.ok && c1.outcome.status === 'question' && c1.outcome.questions.length === 2, JSON.stringify(c1));
  check('queued follow-up is in its own thread', c1.outcome.questions.some((q) => q.threadId === 't1' && q.text.includes('Redux DevTools')));

  // answering only one of two -> reminder for the other, without waiting
  const c2 = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'Yes, via the devtools extension.' }] });
  check('partial answer -> reminder for the unanswered thread', c2.ok && c2.outcome.status === 'question' && c2.outcome.reminder === true && c2.outcome.questions[0].threadId === 't2');
  const c3 = await continueDecision({ decisionId: info.id, answers: [] });
  check('no answers while questions are open -> error', !c3.ok && c3.error.includes('t2'));

  // answer + revise: update jotai, add zustand-slices
  const waitP = continueDecision({
    decisionId: info.id,
    answers: [{ threadId: 't2', answer: 'Yes, ~3kB vs ~1kB.' }],
    revise: {
      updateOptions: [{ id: 'jotai', pros: ['Smaller bundle (~3kB)', 'Atom-level subscriptions'] }], // a patch: only what changes
      addOptions: [option('stay-zustand', { id: 'zustand-slices', name: 'Zustand with slices' })],
    },
  });
  await tick();
  st = await snap(info);
  check('revision applied: 3 options', st.request.options.length === 3);
  const jotai = st.request.options.find((o) => o.id === 'jotai');
  check('a patch changes only its fields (pros), the rest is kept', jotai.pros[0] === 'Smaller bundle (~3kB)' && jotai.scores.length === 4 && jotai.effort === 'high' && !!jotai.topology);
  const nodes = Object.fromEntries(jotai.topology.nodes.map((n) => [n.id, n.change]));
  check('the page gets the full graph: today + changes, marked', nodes['cart-store'] === 'removed' && nodes['user-store'] === 'unchanged' && nodes['cart-atoms'] === 'added' && nodes.components === 'modified', JSON.stringify(nodes));
  check('edges of removed nodes are dropped, today\'s other edges kept', !jotai.topology.edges.some((e) => e.to === 'cart-store') && jotai.topology.edges.some((e) => e.to === 'ui-store'));
  check('revision recorded (added + updated, linked to t2)', st.revisions[0]?.added[0] === 'zustand-slices' && st.revisions[0]?.updated[0] === 'jotai' && st.revisions[0]?.threadIds[0] === 't2');
  check('agent waiting again after continue', st.agentWaiting === true && st.threads.every((t) => t.state === 'answered'));
  check('answers visible in the threads', st.threads[1].messages.at(-1).from === 'agent');

  const sub = await submit(info, 'zustand-slices');
  check('developer can choose the ADDED option', sub.status === 200);
  const done = await waitP;
  check('continue returns decided', done.ok && done.outcome.status === 'decided' && done.outcome.optionId === 'zustand-slices');
  check('original request kept', done.decision.originalRequest.options.length === 2);
}

// 2. Guardrails on revisions (all-or-nothing)
{
  const s = start();
  const info = await s.ready;
  await ask(info, { topic: 'Q', text: 'q?' });
  await s.run;
  const bad1 = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }], revise: { updateOptions: [option('jotai', { id: 'nope' })], addOptions: [] } });
  check('update of unknown option id -> error', !bad1.ok && bad1.error.includes('nope'));
  const bad2 = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }], revise: { updateOptions: [], addOptions: [option('jotai', {})] } });
  check('add of existing option id -> error', !bad2.ok && bad2.error.includes('already exists'));
  const bad3 = await continueDecision({
    decisionId: info.id,
    answers: [{ threadId: 't1', answer: 'a' }],
    revise: { updateOptions: [option('jotai', { scores: [{ criterionId: 'ghost', score: 3 }] })], addOptions: [] },
  });
  check('revision breaking cross-references -> error', !bad3.ok && bad3.error.includes('ghost'));
  const many = [1, 2, 3, 4, 5].map((i) => option('jotai', { id: `extra-${i}`, name: `Extra ${i}` }));
  const bad4 = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }], revise: { updateOptions: [], addOptions: many } });
  check('more than 6 options in total (2 + 5) -> error', !bad4.ok);
  const st = await snap(info);
  check('failed revisions applied NOTHING (no answer, no options)', st.threads[0].state === 'answering' && st.request.options.length === 2 && st.revisions.length === 0);
  const unk = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't9', answer: 'a' }] });
  check('unknown threadId -> error', !unk.ok && unk.error.includes('t9'));
  const gone = await continueDecision({ decisionId: '0'.repeat(16), answers: [] });
  check('unknown decisionId -> error', !gone.ok && gone.error.includes('Unknown'));
  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
}

// 3. Developer decides while the agent is researching
{
  const s = start();
  const info = await s.ready;
  await ask(info, { topic: 'Q', text: 'q?' });
  await s.run;
  await submit(info, 'jotai');
  const r = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'late answer' }], revise: { updateOptions: [], addOptions: [option('jotai', { id: 'late', name: 'Late' })] } });
  check('continue after the developer decided -> decided, no wait', r.ok && r.outcome.status === 'decided');
  check('late revision ignored with a warning', r.warnings.some((w) => w.includes('closed')) && r.decision.request.options.length === 2);
  check('late answer still recorded (for the ADR)', r.decision.threads[0].messages.at(-1).text === 'late answer');
}

// 4. Limits and validation on the developer side
{
  const s = start();
  const info = await s.ready;
  check('message with both threadId and topic -> 400', (await ask(info, { threadId: 't1', topic: 'x', text: 'y' })).status === 400);
  check('message without text -> 400', (await ask(info, { topic: 'x', text: '   ' })).status === 400);
  check('reply to unknown thread -> 400', (await ask(info, { threadId: 't5', text: 'y' })).status === 400);
  check('topic over 80 chars -> 400', (await ask(info, { topic: 'x'.repeat(81), text: 'y' })).status === 400);
  for (let i = 1; i <= MAX_TOPICS; i++) await ask(info, { topic: `T${i}`, text: 'q' });
  check(`topic #${MAX_TOPICS + 1} -> 429`, (await ask(info, { topic: 'one too many', text: 'q' })).status === 429);
  for (let i = MAX_TOPICS; i < MAX_QUESTIONS; i++) await ask(info, { threadId: 't1', text: `more ${i}` });
  check(`question #${MAX_QUESTIONS + 1} -> 429`, (await ask(info, { threadId: 't1', text: 'too many' })).status === 429);
  await s.run;
  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
  check('messages after close -> 409', (await ask(info, { threadId: 't1', text: 'hello?' })).status === 409);
}

// 5. Abort and double-wait
{
  const s = start();
  const info = await s.ready;
  await ask(info, { topic: 'Q', text: 'q?' });
  await s.run;
  const ac = new AbortController();
  const w = continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }] }, { signal: ac.signal });
  await tick();
  const newer = continueDecision({ decisionId: info.id, answers: [] }, { signal: ac.signal });
  const old = await w;
  check('a newer wait takes over, and the older one says so', old.ok && old.outcome.status === 'away' && old.outcome.reason === 'replaced' && (await snap(info)).agentWaiting && !(await snap(info)).agentAway);
  ac.abort();
  const r = await newer;
  check('abort during continue -> away, the decision stays open', r.ok && r.outcome.status === 'away' && !r.decision.outcome);
  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
}

// 6. Optional timeout still works when configured
{
  const s = start({ timeoutMs: 120 });
  const info = await s.ready;
  check('deadline exposed when a timeout is set', (await snap(info)).deadline !== null);
  check('timeout when configured', (await s.run).outcome.status === 'timeout');
}

// 7. Auto-named topics
{
  const { autoTopic } = await import('../dist/store.js');
  check('autoTopic keeps a short question as-is', autoTopic('Is jotai smaller?') === 'Is jotai smaller?');
  const long = autoTopic('How would our persist middleware and the devtools integration migrate if we moved every store to jotai atoms?');
  check('autoTopic cuts long text at a word boundary with …', long.length <= 48 && long.endsWith('…') && !long.includes('  '), long);
  check('autoTopic uses only the first sentence', autoTopic('Bundle size. Also, what about SSR?') === 'Bundle size.');

  const s = start();
  const info = await s.ready;
  const r = await ask(info, { text: 'What happens to our persist middleware?' });
  check('new topic without a title -> 200', r.status === 200);
  const { outcome: q } = await s.run;
  check('question marks the topic as auto-named', q.questions[0].autoTopic === true && q.questions[0].topic === 'What happens to our persist middleware?');
  const w = continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a', topic: 'Persist middleware migration' }] });
  await tick();
  let st = await snap(info);
  check('agent renamed the auto-named topic', st.threads[0].topic === 'Persist middleware migration' && st.threads[0].topicAuto === false);

  await ask(info, { topic: 'My own title', text: 'q2' });
  const { outcome: q2 } = await w;
  const w2 = continueDecision({ decisionId: info.id, answers: [{ threadId: q2.questions[0].threadId, answer: 'a', topic: 'Agent title' }] });
  await tick();
  st = await snap(info);
  check('agent can NOT rename a topic the developer named', st.threads[1].topic === 'My own title');
  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
  const done = await w2;
  check('...and gets a warning about it', done.warnings.some((x) => x.includes('named topic')));
}

// 8. Cancelling (withdrawing) messages
{
  const s = start();
  const info = await s.ready;
  await ask(info, { topic: 'First', text: 'delivered question' }); // delivered immediately (agent waiting)
  await s.run;
  // agent is now researching; these two queue
  const queuedNew = await ask(info, { text: 'oops, wrong question' }); // new auto topic t2, queued
  await ask(info, { threadId: 't1', text: 'queued follow-up' });
  let st = await snap(info);
  const asked = st.questionsAsked;

  const wq = (threadId, messageId) => http('POST', `/api/decisions/${info.id}/withdraw`, { token: info.token, body: { threadId, messageId } });
  const r1 = await wq('t2', queuedNew.json.messageId);
  check('cancel a queued message -> removed, text returned, emptied topic removed',
    r1.status === 200 && r1.json.removed === true && r1.json.text === 'oops, wrong question' && r1.json.threadRemoved === true, JSON.stringify(r1.json));
  st = await snap(info);
  check('queued cancel refunds the question and drops the topic', st.questionsAsked === asked - 1 && st.threads.length === 1);

  const followUp = st.threads[0].messages.find((m) => m.text === 'queued follow-up');
  await wq('t1', followUp.id);
  const delivered = st.threads[0].messages.find((m) => m.text === 'delivered question');
  const r2 = await wq('t1', delivered.id);
  check('cancel a delivered message -> marked withdrawn (agent already has it)', r2.status === 200 && r2.json.removed === false);
  st = await snap(info);
  check('thread is no longer waiting for an answer', st.threads[0].state === 'answered' && st.threads[0].messages.some((m) => m.withdrawn));
  check('cancel twice -> 409', (await wq('t1', delivered.id)).status === 409);

  const t2 = await ask(info, { topic: 'Second', text: 'real question' });
  const c = continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'answer to a cancelled question' }] });
  const res = await c;
  check('answer to a cancelled question is dropped with a warning', res.ok && res.warnings.some((x) => x.includes('cancelled')), JSON.stringify(res.warnings ?? res));
  st = await snap(info);
  check('dropped answer is not in the thread', !st.threads[0].messages.some((m) => m.from === 'agent'));
  check('the next queued question still arrives', res.outcome.status === 'question' && res.outcome.questions[0].threadId === t2.json.threadId);

  const ans = continueDecision({ decisionId: info.id, answers: [{ threadId: t2.json.threadId, answer: 'ok' }] });
  await tick();
  st = await snap(info);
  const answeredMsg = st.threads.find((t) => t.id === t2.json.threadId).messages[0];
  check('cancel an already answered message -> 409', (await wq(t2.json.threadId, answeredMsg.id)).status === 409);
  check('cancel with a bad messageId -> 400', (await wq('t1', 'nope')).status === 400);

  // 9. Stop task
  const stop = await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
  check('stop -> 200', stop.status === 200);
  const fin = await ans;
  check('agent gets outcome "stopped"', fin.ok && fin.outcome.status === 'stopped');
  check('stop after closed -> 409', (await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} })).status === 409);
}

// 10. Deep dives: each one brings its own page layout, blocks validated per kind
{
  const { DeepDiveInput } = await import('../dist/schema.js');
  const { validateDive, BLOCKS } = await import('../dist/blocks.js');
  const impact = [{ dimension: 'Scalability', score: 1, note: 'n' }, { dimension: 'Performance', score: 2, note: 'n' }];
  // a page: an impact section first, then any extra sections
  const dd = (optionId, ...sections) => ({ optionId, benefits: ['Atom-level updates'], sections: [{ title: 'What changes', blocks: [{ kind: 'impact', data: impact }] }, ...sections] });

  const s = start();
  const info = await s.ready;
  const dive = (optionId) => http('POST', `/api/decisions/${info.id}/dives`, { token: info.token, body: { optionId } });

  const r1 = await dive('jotai');
  check('dive request -> 200 created', r1.status === 200 && r1.json.created === true);
  const { outcome: q } = await s.run;
  check('waiting agent receives the dive request', q.status === 'question' && q.dives[0]?.optionId === 'jotai' && q.dives[0]?.name === 'Migrate to jotai' && q.questions.length === 0);
  check('second request for the same option is a no-op', (await dive('jotai')).json.created === false);
  check('dive for an unknown option -> 400', (await dive('redux')).status === 400);
  let st = await snap(info);
  check('snapshot shows the dive as preparing', st.dives[0]?.status === 'preparing' && st.dives[0].data === null);

  // the agent researches; meanwhile the developer asks a question and requests another dive
  await ask(info, { topic: 'Q', text: 'And SSR?' });
  await dive('stay-zustand');
  const none = await continueDecision({ decisionId: info.id, answers: [] });
  check('continue with nothing while a dive is pending -> error naming it', !none.ok && none.error.includes('deep dive for "jotai"'), none.error);

  const badData = await continueDecision({ decisionId: info.id, deepDives: [dd('jotai', { title: 'Flow', blocks: [{ kind: 'graph', data: { nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'zzz' }] } }] })] });
  check('invalid block data -> error with section, block, kind and path', !badData.ok && badData.error.includes('deepDives[0].sections[1].blocks[0] (graph).data.edges.0.to'), badData.error);
  check('the error repeats the format of the kind that failed (and only that one)', badData.error.includes('Format of graph:') && !badData.error.includes('Format of impact:'));
  check('nothing was applied after the error', (await snap(info)).dives.every((x) => x.status !== 'ready'));

  const c1 = await continueDecision({ decisionId: info.id, deepDives: [dd('jotai', { title: 'Plan', blocks: [{ kind: 'timeline', data: [{ phase: 'Spike' }] }] })] });
  check('delivering the dive returns the queued question + dive', c1.ok && c1.outcome.questions.length === 1 && c1.outcome.dives[0]?.optionId === 'stay-zustand', c1.error);
  st = await snap(info);
  const ready = st.dives.find((x) => x.optionId === 'jotai');
  check('snapshot has the ready dive with its own sections, in order', ready?.status === 'ready' && ready.data.benefits[0] === 'Atom-level updates' && ready.data.sections.map((x) => x.title).join() === 'What changes,Plan' && ready.data.sections[1].blocks[0].data[0].phase === 'Spike');

  const partial = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }] });
  check('answering the question but not the dive -> reminder for the dive', partial.ok && partial.outcome.reminder && partial.outcome.dives[0]?.optionId === 'stay-zustand' && partial.outcome.questions.length === 0);

  const ghost = await continueDecision({ decisionId: info.id, deepDives: [{ ...dd('stay-zustand'), optionId: 'ghost-option' }] });
  check('deep dive for an unknown option id -> error, nothing applied', !ghost.ok && ghost.error.includes('ghost-option'));

  // the page structure itself
  const D = (sections) => DeepDiveInput.safeParse({ optionId: 'x', benefits: ['b'], sections });
  const T = { kind: 'text', data: { markdown: 'x' } };
  check('page: no sections -> rejected', !D([]).success);
  check('page: unknown block kind -> rejected', !D([{ title: 'a', blocks: [{ kind: 'pie', data: {} }] }]).success);
  check('page: more than 3 blocks side by side -> rejected', !D([{ title: 'a', blocks: [T, T, T, T] }]).success);
  check('page: more than 12 blocks -> rejected', !D([1, 2, 3, 4, 5].map((i) => ({ title: `s${i}`, blocks: [T, T, T] }))).success);
  check('page: two files blocks -> rejected', !D([{ title: 'a', blocks: [{ kind: 'files', data: [] }, { kind: 'files', data: [] }] }]).success);
  check('page: 12 blocks in 4 sections -> accepted', D([1, 2, 3, 4].map((i) => ({ title: `s${i}`, blocks: [T, T, T] }))).success);
  check('validateDive applies defaults (graph edges)', validateDive(dd('x', { title: 'g', blocks: [{ kind: 'graph', data: { nodes: [{ id: 'a', label: 'A' }] } }] }), 'd').dive?.sections[1].blocks[0].data.edges.length === 0);

  // every block kind: a valid example passes, a broken one fails with a readable message
  const kinds = { impact, metrics: [{ label: 'p95', unit: 'ms', today: 180, after: 120, better: 'lower' }], chart: { series: ['a', 'b'], items: [{ label: 'x', values: [1, 2] }] },
    graph: { nodes: [{ id: 'a', label: 'A' }], edges: [] }, tree: { items: [{ path: 'apps/web', change: 'added' }] },
    sequence: { participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], messages: [{ from: 'a', to: 'b', label: 'call' }] },
    entities: { entities: [{ id: 'o', name: 'Order', fields: [{ name: 'id' }] }], relations: [] }, table: { columns: ['a', 'b'], rows: [['1', '2']] },
    timeline: [{ phase: 'p', note: 'n' }], risks: [{ risk: 'r', likelihood: 'low', impact: 'high' }], files: [{ path: 'a.ts', status: 'removed' }],
    code: { after: 'x' }, preview: { width: 300, states: [{ name: 'Default', html: '<b>x</b>' }] }, wireframes: [{ screen: 's', after: { blocks: [{ kind: 'text', label: 'x' }] } }], steps: [{ title: 't', steps: [{ label: 'a' }, { label: 'b' }] }],
    areas: [{ area: 'src', size: 'small' }], text: { markdown: 'note' } };
  check('the test covers every block kind', Object.keys(kinds).sort().join() === Object.keys(BLOCKS).sort().join());
  for (const [kind, data] of Object.entries(kinds)) check(`block ${kind}: valid example accepted`, BLOCKS[kind].schema.safeParse(data).success, JSON.stringify(BLOCKS[kind].schema.safeParse(data).error?.issues));
  check('preview: states need their own names', !BLOCKS.preview.schema.safeParse({ width: 300, states: [{ name: 'a', html: 'x' }, { name: 'a', html: 'y' }] }).success);
  check('chart: values must match the series', !BLOCKS.chart.schema.safeParse({ series: ['a', 'b'], items: [{ label: 'x', values: [1] }] }).success);
  check('table: rows must match the columns', !BLOCKS.table.schema.safeParse({ columns: ['a', 'b'], rows: [['1']] }).success);
  check('sequence: messages must use participant ids', !BLOCKS.sequence.schema.safeParse({ participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], messages: [{ from: 'a', to: 'c', label: 'x' }] }).success);
  check('entities: relations must use entity ids', !BLOCKS.entities.schema.safeParse({ entities: [{ id: 'o', name: 'O' }], relations: [{ from: 'o', to: 'x' }] }).success);
  check('timeline: durations are dropped, never shown', BLOCKS.timeline.schema.parse([{ phase: 'p', weeks: 3 }])[0].weeks === undefined);
  check('code: more than 40 lines -> rejected', !BLOCKS.code.schema.safeParse({ after: Array(41).fill('x').join('\n') }).success);

  // files block rules
  const fc = (x) => BLOCKS.files.schema.safeParse(Array.isArray(x) ? x : [x]);
  const H = (startLine, endLine, content = 'x') => ({ startLine, endLine, content });
  check('edited with hunks -> accepted', fc({ path: 'app/stores/cart.ts', status: 'edited', hunks: [H(2, 4), H(10, 12)] }).success);
  check('insertion hunk (endLine = startLine - 1) -> accepted', fc({ path: 'a.ts', status: 'edited', hunks: [H(5, 4)] }).success);
  check('edited without hunks -> rejected', !fc({ path: 'a.ts', status: 'edited' }).success);
  check('edited with complete content -> rejected (hunks only)', !fc({ path: 'a.ts', status: 'edited', content: 'x' }).success);
  check('overlapping hunks -> rejected', !fc({ path: 'a.ts', status: 'edited', hunks: [H(2, 8), H(6, 9)] }).success);
  check('more than 3 hunks -> rejected', !fc({ path: 'a.ts', status: 'edited', hunks: [H(1, 1), H(3, 3), H(5, 5), H(7, 7)] }).success);
  check('a hunk over 60 lines -> rejected', !fc({ path: 'a.ts', status: 'edited', hunks: [H(1, 1, Array(61).fill('x').join('\n'))] }).success);
  check('new file: main part up to 80 lines -> accepted', fc({ path: 'n.ts', status: 'new', content: Array(80).fill('x').join('\n') }).success);
  check('new file over 80 lines -> rejected', !fc({ path: 'n.ts', status: 'new', content: Array(81).fill('x').join('\n') }).success);
  check('file change: path with ".." -> rejected', !fc({ path: 'app/../../etc/passwd', status: 'removed' }).success);
  check('file change: moved without "from" -> rejected', !fc({ path: 'a.ts', status: 'moved' }).success);
  check('more than 4 file changes -> rejected', !fc([1, 2, 3, 4, 5].map((i) => ({ path: `f${i}.ts`, status: 'removed' }))).success);
  check('the same path twice -> rejected', !fc([{ path: 'a.ts', status: 'removed' }, { path: 'a.ts', status: 'removed' }]).success);

  const w = continueDecision({
    decisionId: info.id,
    deepDives: [
      // a different page than jotai's: code first, no plan
      {
        optionId: 'stay-zustand',
        benefits: ['No new dependency'],
        sections: [
          {
            title: 'How the code would look',
            blocks: [
              {
                kind: 'files',
                data: [
                  { path: 'package.json', status: 'edited', hunks: [{ startLine: 2, endLine: 2, content: '  "name": "forecast",' }] },
                  { path: 'src/new-thing.ts', status: 'new', content: 'export {}' },
                  { path: '.env', status: 'removed' },
                  { path: 'not-there.txt', status: 'removed' },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  await tick();
  st = await snap(info);
  check('all dives ready, agent waiting again', st.dives.every((x) => x.status === 'ready') && st.agentWaiting === true, JSON.stringify(st.dives.map((x) => [x.optionId, x.status])) + ' waiting=' + st.agentWaiting);
  check('options can get different pages', st.dives.find((x) => x.optionId === 'stay-zustand').data.sections[0].title === 'How the code would look');

  // polling shortcut
  const same = await http('GET', `/api/decisions/${info.id}?v=${st.version}`, { token: info.token });
  check('?v=<current version> -> unchanged', same.json?.unchanged === true && same.json.request === undefined);
  const older = await http('GET', `/api/decisions/${info.id}?v=0`, { token: info.token });
  check('?v=<older version> -> full snapshot', older.json?.unchanged === undefined && Array.isArray(older.json?.dives));

  // project tree + current file content (only for files a ready deep dive lists)
  const treeRes = await http('GET', `/api/decisions/${info.id}/tree`, { token: info.token });
  check('tree lists the project files', treeRes.status === 200 && treeRes.json.files.includes('package.json'), JSON.stringify(treeRes.json).slice(0, 120));
  check('tree without token -> 404', (await http('GET', `/api/decisions/${info.id}/tree`)).status === 404);
  const fileGet = (p, token = info.token) => http('GET', `/api/decisions/${info.id}/file?path=${encodeURIComponent(p)}`, { token });
  const pkg = await fileGet('package.json');
  check('listed file -> its CURRENT content from disk', pkg.status === 200 && pkg.json.content.includes('"name": "reasonboard"'));
  check('file not listed in any deep dive -> 404', (await fileGet('tsconfig.json')).status === 404);
  check('a new file has no "today" version -> 404', (await fileGet('src/new-thing.ts')).status === 404);
  check('listed secrets file (.env) -> 403, never read', (await fileGet('.env')).status === 403);
  check('listed but missing file -> 404', (await fileGet('not-there.txt')).status === 404);
  check('traversal attempt -> 404', (await fileGet('../package.json')).status === 404);
  check('file without token -> 404', (await fileGet('package.json', null)).status === 404);

  // dive page route
  const page = await http('GET', `/d/${info.id}/options/jotai?t=${info.token}`);
  check('dive page for a real option -> 200', page.status === 200);
  check('dive page for an unknown option -> 404', (await http('GET', `/d/${info.id}/options/redux?t=${info.token}`)).status === 404);
  check('dive page without token -> 404', (await http('GET', `/d/${info.id}/options/jotai`)).status === 404);

  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
  const wr = await w;
  const mismatch = (wr.warnings ?? []).find((x) => x.includes("not in the decision's project"));
  check('files the deep dive changes but the project lacks -> the agent is warned (projectRoot)', !!mismatch && mismatch.includes('not-there.txt') && !mismatch.includes('package.json'), JSON.stringify(wr.warnings));
  check('dive request after close -> 409', (await dive('jotai')).status === 409);

  // 11. Editor links: workspace info, editor choice, symbol lookup (still work after close)
  const before = await snap(info);
  check('snapshot carries the project root and an editor', typeof before.workspace?.root === 'string' && before.workspace.root.length > 0 && typeof before.workspace.editor === 'string');
  const pick = await http('POST', `/api/decisions/${info.id}/editor`, { token: info.token, body: { editor: 'zed' } });
  check('choosing an editor -> 200 (even after close)', pick.status === 200);
  const afterPick = await snap(info);
  check('the choice shows in the snapshot and bumps the version', afterPick.workspace.editor === 'zed' && afterPick.version > before.version);
  check('unknown editor -> 400', (await http('POST', `/api/decisions/${info.id}/editor`, { token: info.token, body: { editor: 'notepad' } })).status === 400);
  const res = await http('POST', `/api/decisions/${info.id}/resolve`, { token: info.token, body: { symbols: ['runDecision', 'PendingDecision', 'noSuchSymbolXyz', 'bad name!'] } });
  check('resolve finds definitions', res.status === 200 && res.json.symbols.runDecision?.path === 'src/handoff.ts' && res.json.symbols.PendingDecision?.path === 'src/store.ts', JSON.stringify(res.json));
  check('resolve: unknown -> null, invalid names ignored', res.json.symbols.noSuchSymbolXyz === null && !('bad name!' in res.json.symbols));
  check('resolve: more than 60 names -> 400', (await http('POST', `/api/decisions/${info.id}/resolve`, { token: info.token, body: { symbols: Array(61).fill('a') } })).status === 400);
  check('resolve without token -> 404', (await http('POST', `/api/decisions/${info.id}/resolve`, { body: { symbols: ['runDecision'] } })).status === 404);
}

// 12. The main page overview: composed sections, per-option tabs, built-ins placed by the agent
{
  const mono = DecisionRequest.parse({ ...JSON.parse(readFileSync(new URL('../examples/monorepo-vs-split.json', import.meta.url), 'utf8')), projectRoot: process.cwd() });
  let ready;
  const readyP = new Promise((r) => (ready = r));
  const run = runDecision(mono, { onReady: ready });
  const info = await readyP;
  let st = await snap(info);
  check('a "before" section keeps its placement (the page shows it above the cards)', st.request.overview[0].title === 'Before you start' && st.request.overview[0].placement === 'before');
  const ov = st.request.overview.slice(1);
  check('snapshot carries the overview in the agent\'s order', ov.map((x) => x.title).join('|') === 'Where the friction is|How the code is organised|Repositories and CI|A change to an endpoint|How they score');
  check('per-option blocks keep their keys, "today" included', Object.keys(ov[1].blocks[0].perOption).join() === 'today,split-codegen,monorepo');
  check('built-ins are placed as their own sections', ov[2].blocks[0].kind === 'diagram' && ov[4].blocks[0].kind === 'comparison');
  const seqData = ov[3].blocks[0].perOption.monorepo;
  check('block data reaches the page validated', seqData.participants.length === 3 && seqData.messages[0].label === 'one PR: api + web');

  // a question so the agent can revise
  await ask(info, { topic: 'Q', text: 'Could we show build times?' });
  const { outcome: q } = await run;
  check('agent receives the question', q.status === 'question');
  const bad = await continueDecision({
    decisionId: info.id,
    answers: [{ threadId: 't1', answer: 'a' }],
    revise: { overview: [{ title: 'Build', blocks: [{ kind: 'chart', data: { series: ['a'], items: [{ label: 'x', values: [1, 2] }] } }] }] },
  });
  check('invalid overview in a revision -> error with the path and the expected format', !bad.ok && bad.error.includes('overview.0.blocks.0.data.items.0.values') && bad.error.includes('expected the chart format'), bad.error);
  const both = await continueDecision({
    decisionId: info.id,
    answers: [{ threadId: 't1', answer: 'a' }],
    revise: { overview: [{ title: 'Build', blocks: [{ kind: 'chart', data: { series: ['today', 'after'], items: [{ label: 'CI', values: [11, 7] }] } }, { kind: 'diagram' }] }] },
  });
  check('a built-in sharing a section -> rejected', !both.ok && both.error.includes('must be alone in its section'), both.error);
  const ok = continueDecision({
    decisionId: info.id,
    answers: [{ threadId: 't1', answer: 'a' }],
    revise: { overview: [{ title: 'Build', blocks: [{ kind: 'chart', data: { series: ['today', 'after'], items: [{ label: 'CI', values: [11, 7] }] } }] }] },
  });
  await tick();
  st = await snap(info);
  check('revise.overview replaces the overview (and the diagram it leaves out goes)', st.request.overview.length === 1 && st.request.overview[0].title === 'Build' && st.request.showDiagram === false && st.revisions.length === 1);
  const dupe = DecisionRequest.safeParse({ ...mono, overview: [{ title: 'a', blocks: [{ kind: 'diagram' }] }, { title: 'b', blocks: [{ kind: 'diagram' }] }] });
  check('a built-in placed twice -> rejected', !dupe.success && dupe.error.issues.some((i) => i.message.includes('placed twice')));
  const files = DecisionRequest.safeParse({ ...mono, overview: [{ title: 'a', blocks: [{ kind: 'files', data: [] }] }] });
  check('files blocks are for deep dives only', !files.success);
  const neither = DecisionRequest.safeParse({ ...mono, overview: [{ title: 'a', blocks: [{ kind: 'text' }] }] });
  check('a block without data or perOption -> rejected', !neither.success && neither.error.issues.some((i) => i.message.includes('either data')));
  const beforeTabs = DecisionRequest.safeParse({ ...mono, overview: [{ title: 'a', placement: 'before', blocks: [{ kind: 'text', perOption: { monorepo: { markdown: 'x' } } }] }] });
  check('a "before" section with per-option tabs -> rejected', !beforeTabs.success && beforeTabs.error.issues.some((i) => i.message.includes('use data, not perOption')));
  const beforeBuiltin = DecisionRequest.safeParse({ ...mono, overview: [{ title: 'a', placement: 'before', blocks: [{ kind: 'comparison' }] }] });
  check('a built-in in a "before" section -> rejected', !beforeBuiltin.success && beforeBuiltin.error.issues.some((i) => i.message.includes('goes below the cards')));
  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
  await ok;
}

// 12b. The diagram is one visual among others: shown where it is placed, or when there is nothing else to see
{
  const code = { title: 'In the code', blocks: [{ kind: 'code', perOption: { jotai: { before: 'a', after: 'b' }, 'stay-zustand': { after: 'a' } } }] };
  const note = { title: 'Before you start', placement: 'before', blocks: [{ kind: 'text', data: { markdown: 'x' } }] };
  const shown = async (overview) => {
    let ready;
    const readyP = new Promise((r) => (ready = r));
    const run = runDecision(DecisionRequest.parse({ projectRoot: process.cwd(), ...payload, overview }), { onReady: ready });
    const info = await readyP;
    return { info, run, diagram: (await snap(info)).request.showDiagram };
  };
  const end = async ({ info, run }) => (await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} }), run);
  const [none, other, before] = [await shown(undefined), await shown([code]), await shown([note])];
  check('the diagram shows without other visuals, and not when the agent chose others', none.diagram === true && other.diagram === false && before.diagram === true);
  await ask(none.info, { topic: 'Q', text: 'Show me the code' });
  const { outcome: q } = await none.run;
  const more = continueDecision({ decisionId: none.info.id, answers: [{ threadId: q.questions[0].threadId, answer: 'a' }], revise: { addOverview: [code] } });
  await tick();
  const st = await snap(none.info);
  check('a section added in the discussion does not take away a diagram on the page', st.request.overview.length === 1 && st.request.showDiagram === true);
  await Promise.all([end({ info: none.info, run: more }), end(other), end(before)]);
}

// 13. Suggested questions: the developer points at something, the agent writes two questions
{
  const { MAX_SUGGESTION_REQUESTS } = await import('../dist/store.js');
  const s = start();
  const info = await s.ready;
  const suggest = (context) => http('POST', `/api/decisions/${info.id}/question-suggestions`, { token: info.token, body: { context } });
  const line = '[Comparison › row “Derived state ergonomics” › column “Migrate to jotai”] “5”';

  const r1 = await suggest(line);
  check('suggestion request -> 200 with requestId s1, agent listening', r1.status === 200 && r1.json.requestId === 's1' && r1.json.agentListening === true, JSON.stringify(r1.json));
  const { outcome: q } = await s.run;
  check('the waiting agent receives it (no questions, no dives)', q.status === 'question' && q.suggestions[0]?.requestId === 's1' && q.suggestions[0].context === line && q.questions.length === 0);
  let st = await snap(info);
  check('snapshot shows it as being written', st.questionSuggestions[0]?.status === 'writing');
  check('a suggestion request does not use up a question', st.questionsAsked === 0);

  const none = await continueDecision({ decisionId: info.id });
  check('continue without the suggestions -> error naming the request', !none.ok && none.error.includes('suggested questions for s1'), none.error);
  const { ContinueDecision } = await import('../dist/schema.js');
  check('more than 2 questions -> rejected by the schema', !ContinueDecision.safeParse({ decisionId: info.id, suggestedQuestions: [{ requestId: 's1', questions: ['a', 'b', 'c'] }] }).success);
  check('a question over 160 chars -> rejected by the schema', !ContinueDecision.safeParse({ decisionId: info.id, suggestedQuestions: [{ requestId: 's1', questions: ['x'.repeat(161)] }] }).success);
  const unknown = await continueDecision({ decisionId: info.id, suggestedQuestions: [{ requestId: 's9', questions: ['a'] }] });
  check('unknown requestId -> error, nothing applied', !unknown.ok && unknown.error.includes('s9') && (await snap(info)).questionSuggestions[0].status === 'writing');

  const w = continueDecision({ decisionId: info.id, suggestedQuestions: [{ requestId: 's1', questions: ['Why does jotai score 5 on derived state?', 'What would lower that score?'] }] });
  await tick();
  st = await snap(info);
  check('the suggestions reach the page, agent waiting again', st.questionSuggestions[0].status === 'ready' && st.questionSuggestions[0].questions[1] === 'What would lower that score?' && st.agentWaiting === true);

  // a second pick while the agent is answering it: the first one is superseded, its answer dropped
  await suggest('[Architecture] “cartStore”');
  const { outcome: q2 } = await w;
  check('the next pick arrives as s2', q2.status === 'question' && q2.suggestions[0]?.requestId === 's2');
  await suggest('[Architecture] “uiStore”'); // s3 supersedes s2, which the agent already has
  st = await snap(info);
  check('a newer pick supersedes the one the agent is writing', st.questionSuggestions.find((x) => x.requestId === 's2')?.status === 'superseded' && st.questionSuggestions.find((x) => x.requestId === 's3')?.status === 'queued');
  const late = await continueDecision({ decisionId: info.id, suggestedQuestions: [{ requestId: 's2', questions: ['late'] }] });
  check('answering the superseded one: no error, dropped, and the newer pick comes back at once', late.ok && late.outcome.status === 'question' && late.outcome.suggestions[0]?.requestId === 's3');
  st = await snap(info);
  check('the superseded answer is not shown', st.questionSuggestions.find((x) => x.requestId === 's2').questions.length === 0);

  check('empty context -> 400', (await suggest('   ')).status === 400);
  check('context over 600 chars -> 400', (await suggest('x'.repeat(601))).status === 400);
  check('no token -> 404', (await http('POST', `/api/decisions/${info.id}/question-suggestions`, { body: { context: 'x' } })).status === 404);
  for (let i = 4; i <= MAX_SUGGESTION_REQUESTS; i++) await suggest(`[x] “${i}”`);
  check(`request #${MAX_SUGGESTION_REQUESTS + 1} -> 429`, (await suggest('[x] “one too many”')).status === 429);
  st = await snap(info);
  check('the page keeps only the latest picks', st.questionSuggestions.length <= 8);

  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
  check('suggestion request after close -> 409', (await suggest(line)).status === 409);
}

// 14. References: the picker puts "Reference: #N" in the message; what it points at comes alongside
{
  const s = start();
  const info = await s.ready;
  const where = '[Comparison › row “Derived state ergonomics” › column “Migrate to jotai”] “5”';
  const text = 'Reference: #7\nWhy is this so low?';

  const sent = await ask(info, { text, references: [{ key: '7', context: ` ${where} ` }] });
  check('message with a reference -> 200', sent.status === 200, JSON.stringify(sent.json));
  const { outcome: q } = await s.run;
  check('the agent gets the question with what #7 points at', q.status === 'question' && q.questions[0].text === text && q.questions[0].references?.[0]?.key === '7' && q.questions[0].references[0].context === where, JSON.stringify(q.questions));
  check('the topic is named from the question, not the reference line', q.questions[0].topic === 'Why is this so low?', q.questions[0].topic);
  const st = await snap(info);
  check('the page shows the message with its references', st.threads[0].messages[0].references?.[0]?.context === where);

  // the agent is working now, so this one waits: cancelling it gives the text and its references back
  const queuedSend = await ask(info, { text: 'Reference: #3\nFirst try', references: [{ key: '3', context: where }] });
  const back = await http('POST', `/api/decisions/${info.id}/withdraw`, { token: info.token, body: { threadId: queuedSend.json.threadId, messageId: queuedSend.json.messageId } });
  check('cancelling an undelivered message returns its references', back.json?.removed === true && back.json.references?.[0]?.key === '3' && back.json.references[0].context === where, JSON.stringify(back.json));

  const onlyRef = await ask(info, { text: 'Reference: #8', references: [{ key: '8', context: '[Architecture] “cartStore”' }] });
  const st2 = await snap(info);
  check('a message that is only a reference is named after what it points at', onlyRef.status === 200 && st2.threads.find((t) => t.id === onlyRef.json.threadId)?.topic.startsWith('[Architecture]'));

  check('reference with a non-numeric key -> 400', (await ask(info, { text: 'x', references: [{ key: 'a', context: 'y' }] })).status === 400);
  check('reference without context -> 400', (await ask(info, { text: 'x', references: [{ key: '1', context: '  ' }] })).status === 400);
  check('more than 10 references -> 400', (await ask(info, { text: 'x', references: Array.from({ length: 11 }, (_, i) => ({ key: String(i), context: 'y' })) })).status === 400);
  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
}

// 15. Deep dives in parts: the first section shows at once, the rest follows
{
  const s = start();
  const info = await s.ready;
  const dive = (optionId) => http('POST', `/api/decisions/${info.id}/dives`, { token: info.token, body: { optionId } });
  const T = (md) => ({ kind: 'text', data: { markdown: md } });
  await dive('jotai');
  const { outcome: q } = await s.run;
  check('the deep-dive request asks for parts', q.status === 'question' && q.dives[0]?.optionId === 'jotai');

  const noBenefits = await continueDecision({ decisionId: info.id, deepDives: [{ optionId: 'jotai', more: true, sections: [{ title: 'First', blocks: [T('a')] }] }] });
  check('first part without benefits -> error', !noBenefits.ok && noBenefits.error.includes('benefits are required in the first part'), noBenefits.error);

  const p1 = await continueDecision({ decisionId: info.id, deepDives: [{ optionId: 'jotai', benefits: ['Atoms'], more: true, sections: [{ title: 'First', blocks: [T('a')] }] }] });
  check('a part returns at once with a reminder for the rest', p1.ok && p1.outcome.status === 'question' && p1.outcome.reminder === true && p1.outcome.dives[0]?.sectionsSent === 1, JSON.stringify(p1.outcome?.dives));
  let st = await snap(info);
  const d1 = st.dives.find((x) => x.optionId === 'jotai');
  check('the page gets the first part right away (status partial)', d1.status === 'partial' && d1.data.sections.length === 1 && d1.data.benefits[0] === 'Atoms');

  const tooMany = await continueDecision({
    decisionId: info.id,
    deepDives: [{ optionId: 'jotai', sections: Array.from({ length: 8 }, (_, i) => ({ title: `S${i}`, blocks: [T('x')] })) }],
  });
  check('more than 8 sections across the parts -> error, nothing applied', !tooMany.ok && tooMany.error.includes('sections in the whole page') && (await snap(info)).dives.find((x) => x.optionId === 'jotai').data.sections.length === 1, tooMany.error);

  const w = continueDecision({ decisionId: info.id, deepDives: [{ optionId: 'jotai', sections: [{ title: 'Second', blocks: [T('b')] }, { title: 'Third', blocks: [T('c')] }] }] });
  await new Promise((r) => setTimeout(r, 50));
  st = await snap(info);
  const d2 = st.dives.find((x) => x.optionId === 'jotai');
  check('the last part completes the page, after the first', d2.status === 'ready' && d2.data.sections.map((x) => x.title).join() === 'First,Second,Third' && d2.data.benefits[0] === 'Atoms');
  check('then the agent waits again', st.agentWaiting === true);
  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
  await w;
}

// 16. UI on demand: the page each question was asked on, and additions to the page there
{
  const s = start();
  const info = await s.ready;
  const dive = (optionId) => http('POST', `/api/decisions/${info.id}/dives`, { token: info.token, body: { optionId } });
  const T = (md) => ({ kind: 'text', data: { markdown: md } });
  await dive('jotai');
  const { outcome: q0 } = await s.run;
  const w0 = continueDecision({ decisionId: info.id, deepDives: [{ optionId: 'jotai', benefits: ['Atoms'], sections: [{ title: 'First', blocks: [T('a')] }] }] });
  await tick();

  const sent = await ask(info, { text: 'Add a graph of the render cost', page: { kind: 'dive', optionId: 'jotai' } });
  const { outcome: q } = await w0;
  check('a question carries the page it was asked on', sent.status === 200 && q.status === 'question' && q.questions[0].page?.kind === 'dive' && q.questions[0].page.optionId === 'jotai', JSON.stringify(q.questions?.[0]));
  const st0 = await snap(info);
  check('the page shows where it was asked', st0.threads[0].messages[0].page?.optionId === 'jotai');

  const addNone = await continueDecision({ decisionId: info.id, answers: [{ threadId: q.questions[0].threadId, answer: 'ok' }], deepDives: [{ optionId: 'stay-zustand', add: true, sections: [{ title: 'X', blocks: [T('x')] }] }] });
  check('add to a deep dive that does not exist yet -> error', !addNone.ok && addNone.error.includes('add needs a deep dive already shown'), addNone.error);

  const w1 = continueDecision({
    decisionId: info.id,
    answers: [{ threadId: q.questions[0].threadId, answer: 'I added a render-cost graph to this deep dive.' }],
    deepDives: [{ optionId: 'jotai', add: true, sections: [{ title: 'Render cost', blocks: [T('graph here')] }] }],
    revise: { addOverview: [{ title: 'Asked on the main page', blocks: [T('o')] }] },
  });
  await tick();
  let st = await snap(info);
  const d1 = st.dives.find((x) => x.optionId === 'jotai');
  check('add appends to the deep dive already shown, which stays whole', d1.status === 'ready' && d1.data.sections.map((x) => x.title).join() === 'First,Render cost' && d1.data.benefits[0] === 'Atoms');
  check('addOverview appends to the main page overview', st.request.overview.at(-1)?.title === 'Asked on the main page' && st.request.overview.length === (parsed.overview?.length ?? 0) + 1);

  check('a page of an unknown option counts as the main page', (await ask(info, { text: 'x', page: { kind: 'dive', optionId: 'redux' } })).status === 200 && (await snap(info)).threads.at(-1).messages.at(-1).page?.kind === 'decision');
  check('a bad page -> 400', (await ask(info, { text: 'x', page: { kind: 'elsewhere' } })).status === 400);
  await http('POST', `/api/decisions/${info.id}/stop`, { token: info.token, body: {} });
  await w1;
}

// 17. Another option: the developer types it on the main page, the agent weighs it or says why not
{
  const { MAX_OPTION_REQUESTS } = await import('../dist/store.js');
  const { ContinueDecision } = await import('../dist/schema.js');
  const s = start();
  const info = await s.ready;
  const add = (name) => http('POST', `/api/decisions/${info.id}/options`, { token: info.token, body: { name } });
  const redux = { ...option('jotai', { id: 'redux', name: 'Redux Toolkit' }) };

  const r1 = await add('  Redux Toolkit ');
  check('option request -> 200 with requestId o1, agent listening', r1.status === 200 && r1.json.requestId === 'o1' && r1.json.agentListening === true, JSON.stringify(r1.json));
  const { outcome: q } = await s.run;
  check('the waiting agent receives it, trimmed', q.status === 'question' && q.newOptions[0]?.requestId === 'o1' && q.newOptions[0].name === 'Redux Toolkit' && q.questions.length === 0);
  let st = await snap(info);
  check('the page shows it being weighed, without using up a question', st.optionRequests[0]?.status === 'weighing' && st.questionsAsked === 0 && st.maxOptions === 6);

  check('the same one again, in any case -> 409', (await add('redux toolkit')).status === 409);
  check('one that is already on the page -> 409', (await add(parsed.options[0].name.toUpperCase())).status === 409);
  check('empty -> 400', (await add('   ')).status === 400);
  check('over 120 characters -> 400', (await add('x'.repeat(121))).status === 400);
  check('no token -> 404', (await http('POST', `/api/decisions/${info.id}/options`, { body: { name: 'x' } })).status === 404);

  const none = await continueDecision({ decisionId: info.id });
  check('continue without it -> error naming the request', !none.ok && none.error.includes('option to weigh o1'), none.error);
  const schema = (w) => ContinueDecision.safeParse({ decisionId: info.id, weighedOptions: [w] }).success;
  check('an entry takes either optionId or reason', schema({ requestId: 'o1', optionId: 'redux' }) && schema({ requestId: 'o1', reason: 'no' }) && !schema({ requestId: 'o1' }) && !schema({ requestId: 'o1', optionId: 'redux', reason: 'no' }));
  const ghost = await continueDecision({ decisionId: info.id, weighedOptions: [{ requestId: 'o1', optionId: 'redux' }] });
  check('optionId without adding the option -> error', !ghost.ok && ghost.error.includes('revise.addOptions'), ghost.error);
  const unknown = await continueDecision({ decisionId: info.id, revise: { addOptions: [redux] }, weighedOptions: [{ requestId: 'o9', optionId: 'redux' }] });
  check('unknown requestId -> error, nothing applied', !unknown.ok && unknown.error.includes('o9') && (await snap(info)).request.options.length === 2);
  const unlinked = await continueDecision({ decisionId: info.id, revise: { addOptions: [redux] } });
  check('an option added without weighedOptions -> still open', !unlinked.ok && unlinked.error.includes('option to weigh o1'), unlinked.error);

  const w = continueDecision({ decisionId: info.id, weighedOptions: [{ requestId: 'o1', optionId: 'redux' }] });
  await tick();
  st = await snap(info);
  check('the option reaches the page, linked to the request, agent waiting again', st.request.options.at(-1).id === 'redux' && st.optionRequests[0].status === 'added' && st.optionRequests[0].optionId === 'redux' && st.revisions[0].added[0] === 'redux' && st.agentWaiting === true);

  await add('Pray');
  const { outcome: q2 } = await w;
  await add('Signals'); // the agent is busy: this one waits
  st = await snap(info);
  check('one asked while the agent works is queued', q2.newOptions[0]?.requestId === 'o2' && st.optionRequests[2].status === 'queued');
  const c2 = await continueDecision({ decisionId: info.id, weighedOptions: [{ requestId: 'o2', reason: 'Not a way to manage state.' }] });
  st = await snap(info);
  check('one turned down shows why, adds nothing, and the queued one comes back at once', st.optionRequests[1].status === 'declined' && st.optionRequests[1].reason === 'Not a way to manage state.' && st.request.options.length === 3 && c2.outcome.newOptions[0]?.requestId === 'o3');

  await add('A');
  await add('B'); // 3 options + 3 open requests
  check('open requests hold a place: past 6 -> 429', (await add('C')).status === 429);
  const reasons = (ids) => ids.map((requestId) => ({ requestId, reason: 'no' }));
  await continueDecision({ decisionId: info.id, weighedOptions: reasons(['o3', 'o4', 'o5']) }, { sliceMs: 30 });
  for (let i = 6; i <= MAX_OPTION_REQUESTS; i++) {
    const r = await add(`Try ${i}`);
    await continueDecision({ decisionId: info.id, weighedOptions: reasons([r.json.requestId]) }, { sliceMs: 30 });
  }
  const over = await add('one too many');
  check(`request #${MAX_OPTION_REQUESTS + 1} -> 429`, over.status === 429 && over.json.error.includes('request limit'), JSON.stringify(over.json));

  await submit(info, 'redux');
  check('the option added can be chosen, and none added after that -> 409', (await snap(info)).decidedOptionId === 'redux' && (await add('late')).status === 409);
}

// 17b. The developer decides while the agent weighs an option: its late answer does no harm
{
  const s = start();
  const info = await s.ready;
  await http('POST', `/api/decisions/${info.id}/options`, { token: info.token, body: { name: 'Redux' } });
  await s.run;
  const reminder = await waitDecision(info.id);
  check('waiting again without delivering it -> a reminder', reminder.outcome.status === 'question' && reminder.outcome.reminder === true && reminder.outcome.newOptions[0]?.requestId === 'o1');
  await submit(info, 'jotai');
  const r = await continueDecision({ decisionId: info.id, revise: { addOptions: [option('jotai', { id: 'redux', name: 'Redux' })] }, weighedOptions: [{ requestId: 'o1', optionId: 'redux' }] });
  check('an option that comes after the decision -> decided, not added', r.ok && r.outcome.status === 'decided' && r.decision.request.options.length === 2 && r.warnings.some((x) => x.includes('closed')), JSON.stringify(r.error ?? r.warnings));
}

// 18. Metrics and risks: the developer adds to a block (the agent fills it in), and takes things off it
{
  const { MAX_ITEM_REQUESTS, MAX_ADDED_PER_BLOCK } = await import('../dist/store.js');
  const { ContinueDecision } = await import('../dist/schema.js');
  const { recordInstructions } = await import('../dist/record.js');
  const metric = (label, after = 5) => ({ label, unit: 'kB', today: 10, after, better: 'lower' });
  const risk = (name) => ({ risk: name, likelihood: 'low', impact: 'high' });
  const [A, B] = parsed.options.map((o) => o.id);
  const overview = [
    { title: 'Numbers', blocks: [{ kind: 'text', data: { markdown: 'hi' } }, { kind: 'metrics', title: 'Size', perOption: { [A]: [metric('Bundle')], [B]: [metric('Bundle', 3)] } }] },
    { title: 'Risks', blocks: [{ kind: 'risks', data: [risk('Lock-in')] }] },
  ];
  const open = async (opts) => {
    let ready;
    const readyP = new Promise((r) => (ready = r));
    const run = runDecision(DecisionRequest.parse({ ...parsed, overview }), { ...opts, onReady: ready });
    const info = await readyP;
    return { run, info, act: (body) => http('POST', `/api/decisions/${info.id}/block-items`, { token: info.token, body }) };
  };
  const page = { kind: 'decision' };
  const metrics = { page, section: 0, block: 1, kind: 'metrics' };
  const risks = { page, section: 1, block: 0, kind: 'risks' };
  const add = (target, text) => ({ action: 'add', target, text });
  const quick = { sliceMs: 30 };

  {
    const { run, info, act } = await open();
    const r1 = await act(add(metrics, '  memory use '));
    check('adding a metric -> 200 with requestId i1', r1.status === 200 && r1.json.requestId === 'i1', JSON.stringify(r1.json));
    const { outcome: q } = await run;
    const got = q.newItems?.[0];
    check('the agent gets it: trimmed, where, its tabs, what is listed', got?.text === 'memory use' && got.at.sectionTitle === 'Numbers' && got.at.title === 'Size' && got.tabs.join() === [A, B].join() && got.has.join() === 'Bundle', JSON.stringify(got));
    let st = await snap(info);
    check('the page shows it on its way, no question used', st.blockItems[0].status === 'working' && st.questionsAsked === 0);

    check('the same again, in any case -> 409', (await act(add(metrics, 'MEMORY use'))).status === 409);
    check('one the block lists -> 409', (await act(add(metrics, 'bundle'))).status === 409);
    check('empty, or over 120 characters -> 400', (await act(add(metrics, '  '))).status === 400 && (await act(add(metrics, 'x'.repeat(121)))).status === 400);
    check('a block that is not there any more -> 409', (await act(add({ ...metrics, block: 0 }, 'x'))).status === 409 && (await act(add({ ...metrics, section: 9 }, 'x'))).status === 409);
    check('a block that takes no items -> 400', (await act(add({ ...metrics, block: 0, kind: 'text' }, 'x'))).status === 400);
    check('a deep dive that is not there -> 409', (await act(add({ ...metrics, page: { kind: 'dive', optionId: A } }, 'x'))).status === 409);
    check('no token -> 404', (await http('POST', `/api/decisions/${info.id}/block-items`, { body: add(metrics, 'x') })).status === 404);

    const say = (entry, more = {}) => continueDecision({ decisionId: info.id, blockItems: [{ requestId: 'i1', ...entry }], ...more }, quick);
    const error = async (name, entry, text) => {
      const r = await say(entry);
      check(name, !r.ok && r.error.includes(text), r.error ?? 'accepted');
    };
    const none = await continueDecision({ decisionId: info.id });
    check('continue without it -> error naming it', !none.ok && none.error.includes('item to add i1'), none.error);
    await error('one item for a block with tabs -> error', { item: metric('Memory') }, 'perOption');
    await error('a metric for some options only -> error', { perOption: { [A]: metric('Memory') } }, `missing ${B}`);
    await error('an unknown tab -> error', { perOption: { [A]: metric('Memory'), [B]: metric('Memory'), nope: metric('Memory') } }, '"nope"');
    await error('data of the wrong shape -> error with the format', { perOption: { [A]: metric('Memory'), [B]: { label: 'Memory' } } }, 'One entry of');
    const unknown = await continueDecision({ decisionId: info.id, blockItems: [{ requestId: 'i9', reason: 'x' }] });
    check('unknown requestId -> error', !unknown.ok && unknown.error.includes('i9'));
    st = await snap(info);
    check('none of those changed the page', st.blockItems[0].status === 'working' && st.blockItems[0].items === null);
    const valid = (x) => ContinueDecision.safeParse({ decisionId: info.id, blockItems: [{ requestId: 'i1', ...x }] }).success;
    check('exactly one of item, perOption and reason', valid({ item: {} }) && valid({ perOption: {} }) && valid({ reason: 'no' }) && !valid({}) && !valid({ item: {}, reason: 'no' }));

    const ok = await say({ perOption: { [A]: metric('Memory'), [B]: metric('Memory', 7) } });
    st = await snap(info);
    check('the entry reaches the page, for each option', ok.ok && ok.outcome.status === 'waiting' && st.blockItems[0].status === 'added' && st.blockItems[0].items[B].after === 7);
    check("the agent's own data stays as it was", st.request.overview[0].blocks[1].perOption[A].length === 1 && st.revisions.length === 0);

    const others = JSON.stringify([st.request, st.dives]);
    const inBlock = (x) => x.section === 0 && x.block === 1;
    check('only that block has it', st.blockItems.every(inBlock) && st.request.recommendation.optionId === parsed.recommendation.optionId);
    // taking things off, and putting them back
    const off = await act({ action: 'remove', target: metrics, label: 'Bundle' });
    st = await snap(info);
    check('removing keeps the data and notes the name', off.status === 200 && st.removedItems[0].label === 'Bundle' && st.request.overview[0].blocks[1].perOption[A].length === 1);
    check('removing touches only that block', st.removedItems.every(inBlock) && JSON.stringify([st.request, st.dives]) === others);
    check('removing it twice is harmless', (await act({ action: 'remove', target: metrics, label: 'Bundle' })).status === 200 && (await snap(info)).removedItems.length === 1);
    check('removing what is not there -> 409', (await act({ action: 'remove', target: metrics, label: 'Ghost' })).status === 409);
    const back = await act(add(metrics, 'bundle'));
    check('asking for what was removed puts it back, without the agent', back.json.restored === true && (await snap(info)).removedItems.length === 0 && (await snap(info)).blockItems.length === 1);
    await act({ action: 'remove', target: metrics, label: 'Memory' });
    await act({ action: 'restore', target: metrics, label: 'Memory' });
    check('restore puts it back', (await snap(info)).removedItems.length === 0);

    // the agent hears of removals with the next thing it is asked, once
    await act({ action: 'remove', target: metrics, label: 'Memory' });
    const quiet = await waitDecision(info.id, quick);
    check('a removal alone does not call the agent', quiet.outcome.status === 'waiting');
    const w = waitDecision(info.id);
    await tick();
    await act(add(risks, 'Abandoned'));
    const told = (await w).outcome;
    check('the agent hears of it with the next request', told.removedItems?.join() === 'Memory' && told.newItems[0].tabs === null, JSON.stringify(told));
    await ask(info, { topic: 'T', text: 'q' });

    // the overview is sent again, with the blocks elsewhere: what was added and removed goes along
    const moved = [overview[1], { title: 'Numbers', blocks: [overview[0].blocks[1]] }];
    const r2 = await continueDecision({ decisionId: info.id, revise: { overview: moved }, blockItems: [{ requestId: 'i2', item: risk('Abandoned') }] });
    st = await snap(info);
    const at = (x) => `${x.section}.${x.block}`;
    check('items follow their blocks when the overview is replaced', r2.ok && at(st.blockItems[0]) === '1.0' && at(st.blockItems[1]) === '0.0' && st.blockItems[1].items[''].risk === 'Abandoned' && at(st.removedItems[0]) === '1.0', JSON.stringify(st.blockItems.map(at)));
    check('told once about the removal', r2.outcome.status === 'question' && r2.outcome.removedItems === undefined);
    await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }], revise: { overview: [{ title: 'Other', blocks: [{ kind: 'text', data: { markdown: 'x' } }] }] } }, quick);
    st = await snap(info);
    check('a block that is gone takes its items with it', st.blockItems.length === 0 && st.removedItems.length === 0);
    await submit(info, A);
    check('nothing more once it is closed -> 409', (await act(add(metrics, 'late'))).status === 409);
  }

  // 18b. cancelling, reasons, limits
  {
    const { run, info, act } = await open();
    await act(add(risks, 'One'));
    await run;
    await act(add(risks, 'Two')); // the agent is busy: queued
    check('one asked while the agent works is queued', (await snap(info)).blockItems[1].status === 'queued');
    check('cancelling a queued one drops it', (await act({ action: 'cancel', requestId: 'i2' })).status === 200 && (await snap(info)).blockItems.length === 1);
    check('cancelling one the agent has hides it', (await act({ action: 'cancel', requestId: 'i1' })).status === 200 && (await snap(info)).blockItems.length === 0);
    check('cancelling again -> 409', (await act({ action: 'cancel', requestId: 'i1' })).status === 409);
    const late = await continueDecision({ decisionId: info.id, blockItems: [{ requestId: 'i1', item: risk('One') }] }, quick);
    check('its late answer is dropped, with a note', late.ok && late.outcome.status === 'waiting' && late.warnings.some((x) => x.includes('cancelled')) && (await snap(info)).blockItems.length === 0);

    const w = waitDecision(info.id);
    await tick();
    await act(add(risks, 'Vibes'));
    await w;
    const reminder = await waitDecision(info.id);
    check('waiting without delivering it -> a reminder', reminder.outcome.reminder === true && reminder.outcome.newItems[0].requestId === 'i3');
    await continueDecision({ decisionId: info.id, blockItems: [{ requestId: 'i3', reason: 'Not a risk.' }] }, quick);
    const st = await snap(info);
    check('one turned down says why', st.blockItems[0].status === 'declined' && st.blockItems[0].reason === 'Not a risk.');

    for (let i = 0; i < MAX_ADDED_PER_BLOCK; i++) await act(add(risks, `R${i}`));
    const over = await act(add(risks, 'one more'));
    check(`more than ${MAX_ADDED_PER_BLOCK} in a block -> 429`, over.status === 429 && over.json.error.startsWith('item limit'), JSON.stringify(over.json));
    check('another block still takes some', (await act(add(metrics, 'CPU'))).status === 200);
    const q = (await waitDecision(info.id)).outcome;
    await continueDecision({ decisionId: info.id, blockItems: q.newItems.map((x) => ({ requestId: x.requestId, reason: 'no' })) }, quick);
    let last;
    for (let i = 0; i < MAX_ITEM_REQUESTS; i++) {
      last = await act(add(risks, `S${i}`));
      if (last.status !== 200) break;
      const { outcome } = await waitDecision(info.id);
      await continueDecision({ decisionId: info.id, blockItems: outcome.newItems.map((x) => ({ requestId: x.requestId, reason: 'no' })) }, quick);
    }
    check(`more than ${MAX_ITEM_REQUESTS} requests in all -> 429`, last.status === 429 && last.json.error.includes('request limit'), JSON.stringify(last.json));

    await act({ action: 'remove', target: risks, label: 'Lock-in' });
    await submit(info, A);
    const { outcome, decision } = await waitDecision(info.id);
    check('the decision record hears what was taken off', recordInstructions(decision, outcome).includes('not relevant: Lock-in'));
  }

  // 18c. on a deep dive, and deciding while the agent works on one
  {
    const { run, info, act } = await open();
    await http('POST', `/api/decisions/${info.id}/dives`, { token: info.token, body: { optionId: A } });
    await run;
    const dive = { page: { kind: 'dive', optionId: A }, section: 0, block: 0, kind: 'risks' };
    const part = { optionId: A, benefits: ['b'], sections: [{ title: 'Risks', blocks: [{ kind: 'risks', data: [risk('Dive risk')] }] }] };
    await continueDecision({ decisionId: info.id, deepDives: [{ ...part, more: true }] });
    check('an unfinished deep dive takes items too', (await act(add(dive, 'Extra'))).status === 200);
    const next = await continueDecision({ decisionId: info.id, deepDives: [{ optionId: A, sections: [{ title: 'More', blocks: [{ kind: 'text', data: { markdown: 'x' } }] }] }] });
    check('the agent gets it once the deep dive is whole', next.outcome.newItems?.[0]?.at.page.optionId === A);
    await continueDecision({ decisionId: info.id, blockItems: [{ requestId: 'i1', item: risk('Extra') }] }, quick);
    const before = (await snap(info)).dives[0].readyAt;
    await act({ action: 'remove', target: dive, label: 'Extra' });
    let st = await snap(info);
    check('added and removed there, without redrawing the deep dive', st.blockItems[0].page.optionId === A && st.blockItems[0].status === 'added' && st.removedItems[0].label === 'Extra' && st.dives[0].readyAt === before);
    await act({ action: 'restore', target: dive, label: 'Extra' });
    await continueDecision({ decisionId: info.id, deepDives: [{ ...part, sections: [{ title: 'Intro', blocks: [{ kind: 'text', data: { markdown: 'x' } }] }, ...part.sections] }] }, quick);
    st = await snap(info);
    check('items follow their block when the deep dive is replaced', st.blockItems[0].section === 1, JSON.stringify(st.blockItems));

    const w = waitDecision(info.id);
    await tick();
    await act(add(risks, 'Too late'));
    await w;
    await submit(info, A);
    const r = await continueDecision({ decisionId: info.id, blockItems: [{ requestId: 'i2', item: risk('Too late') }] });
    check('an item that comes after the decision -> decided, no error', r.ok && r.outcome.status === 'decided', r.error);
  }
}

// 19. The comparison: weights, criteria taken off, and criteria the agent scores
{
  const { MAX_CRITERION_REQUESTS } = await import('../dist/store.js');
  const { MAX_CRITERIA } = await import('../dist/schema.js');
  const { recordInstructions } = await import('../dist/record.js');
  const quick = { sliceMs: 30 };
  const [A, B] = parsed.options.map((o) => o.id);
  const [c0, c1] = parsed.criteria;
  const act = (info, body) => http('POST', `/api/decisions/${info.id}/criteria`, { token: info.token, body });
  const scored = (name, extra = {}) => ({ name, weight: 4, scores: { [A]: { score: 2, note: 'n' }, [B]: { score: 5 } }, ...extra });
  const reply = (info, entry, more = {}) => continueDecision({ decisionId: info.id, blockItems: [entry], ...more }, quick);
  const weightIn = (st, id) => st.request.criteria.find((c) => c.id === id)?.weight;

  {
    const s = start();
    const info = await s.ready;
    const w0 = c0.weight === 1 ? 2 : 1;
    const before = await snap(info);
    const r = await act(info, { action: 'weights', weights: { [c0.id]: w0 } });
    let st = await snap(info);
    check('new weights reach every page, the others stay', r.status === 200 && weightIn(st, c0.id) === w0 && weightIn(st, c1.id) === c1.weight && st.comparison.agentWeights[c0.id] === c0.weight);
    check('the scores and the rest of the decision stay as they were', JSON.stringify({ ...st.request, criteria: 0 }) === JSON.stringify({ ...before.request, criteria: 0 }) && st.revisions.length === 0);
    check('weights do not call the agent', st.agentWaiting === true);
    check('weights out of 1-5, or not whole -> 400', (await act(info, { action: 'weights', weights: { [c0.id]: 6 } })).status === 400 && (await act(info, { action: 'weights', weights: { [c0.id]: 0 } })).status === 400 && (await act(info, { action: 'weights', weights: { [c0.id]: 2.5 } })).status === 400);
    const ghost = await act(info, { action: 'weights', weights: { [c1.id]: 5, ghost: 2 } });
    check('a weight for an unknown criterion -> 409, none applied', ghost.status === 409 && weightIn(await snap(info), c1.id) === c1.weight);
    check('no token -> 404', (await http('POST', `/api/decisions/${info.id}/criteria`, { body: { action: 'remove', id: c0.id } })).status === 404);

    await act(info, { action: 'remove', id: c1.id });
    st = await snap(info);
    check('a criterion taken off leaves the comparison and waits aside', weightIn(st, c1.id) === undefined && st.comparison.removed[0].id === c1.id);
    check('taking off an unknown one -> 409', (await act(info, { action: 'remove', id: 'ghost' })).status === 409);
    const back = await act(info, { action: 'add', text: c1.name.toUpperCase() });
    check('asking for it puts it back, without the agent', back.json.restored === true && weightIn(await snap(info), c1.id) === c1.weight);
    await act(info, { action: 'remove', id: c1.id });
    await act(info, { action: 'restore', id: c1.id });
    check('restore puts it back', (await snap(info)).comparison.removed.length === 0);

    await act(info, { action: 'remove', id: c1.id });
    const add = await act(info, { action: 'add', text: ' Bundle weight ' });
    const { outcome: q } = await s.run;
    check('the agent gets the new criterion, and hears of the changes', add.json.requestId === 'c1' && q.newCriteria[0].text === 'Bundle weight' && q.weights.join() === `${c0.name}: ${c0.weight} -> ${w0}` && q.removedItems.includes(c1.name), JSON.stringify(q));
    check('one there already, or asked for -> 409', (await act(info, { action: 'add', text: c0.name })).status === 409 && (await act(info, { action: 'add', text: 'bundle WEIGHT' })).status === 409);
    check('empty or too long -> 400', (await act(info, { action: 'add', text: ' ' })).status === 400 && (await act(info, { action: 'add', text: 'x'.repeat(121) })).status === 400);

    const error = async (name, entry, text) => {
      const x = await reply(info, { requestId: 'c1', ...entry });
      check(name, !x.ok && x.error.includes(text), x.error ?? 'accepted');
    };
    const none = await continueDecision({ decisionId: info.id });
    check('continue without it -> error naming it', !none.ok && none.error.includes('criterion to add c1'), none.error);
    await error('an option without a score -> error', { item: { name: 'x', weight: 3, scores: { [A]: { score: 3 } } } }, `missing ${B}`);
    await error('a score for an unknown option -> error', { item: scored('x', { scores: { [A]: { score: 3 }, [B]: { score: 3 }, nope: { score: 3 } } }) }, '"nope"');
    await error('a score out of range -> error with the format', { item: scored('x', { scores: { [A]: { score: 9 }, [B]: { score: 3 } } }) }, 'Format:');
    await error('perOption -> error', { perOption: { [A]: {} } }, 'goes in "item"');
    check('nothing applied by those', (await snap(info)).comparison.requests[0].status === 'working');

    const ok = await reply(info, { requestId: 'c1', item: scored('Bundle size') });
    st = await snap(info);
    const id = st.comparison.requests[0].criterionId;
    const scoreOf = (snapshot, o) => snapshot.request.options.find((x) => x.id === o).scores.find((x) => x.criterionId === id)?.score;
    check('it joins the comparison with a score for each option', ok.ok && weightIn(st, id) === 4 && scoreOf(st, A) === 2 && scoreOf(st, B) === 5 && st.revisions.length === 0, ok.error);

    // the agent patches an option's scores without knowing of the added criterion
    await ask(info, { topic: 'T', text: 'q' });
    await waitDecision(info.id);
    const patch = parsed.options[0].scores.map((x) => ({ ...x, score: 1 }));
    const rev = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }], revise: { updateOptions: [{ id: A, scores: patch }] } }, quick);
    st = await snap(info);
    check("revised scores keep the added criterion's, and the developer's weights", rev.ok && scoreOf(st, A) === 2 && st.request.options[0].scores[0].score === 1 && weightIn(st, c0.id) === w0 && weightIn(st, c1.id) === undefined, rev.error);

    await submit(info, A);
    const { outcome, decision } = await waitDecision(info.id);
    const text = recordInstructions(decision, outcome);
    check("the record has the developer's criteria and weights", text.includes(`${c0.name}: ${c0.weight} -> ${w0}`) && text.includes('- Bundle size (importance 4/5)') && !text.includes(`- ${c1.name} (`) && text.includes(`not relevant: ${c1.name}`), text);
    check('nothing changes once it is closed -> 409', (await act(info, { action: 'weights', weights: { [c0.id]: 3 } })).status === 409);
  }

  // 19b. cancelling, reasons, the same criterion under another name, limits
  {
    const s = start();
    const info = await s.ready;
    check('decisions do not share changes', weightIn(await snap(info), c0.id) === c0.weight);
    await act(info, { action: 'add', text: 'One' });
    await s.run;
    await act(info, { action: 'cancel', requestId: 'c1' });
    const late = await reply(info, { requestId: 'c1', item: scored('One') });
    check('the late answer to a cancelled one is dropped, with a note', late.ok && late.warnings.some((x) => x.includes('cancelled')) && (await snap(info)).request.criteria.length === parsed.criteria.length);
    check('cancelling again -> 409', (await act(info, { action: 'cancel', requestId: 'c1' })).status === 409);
    await act(info, { action: 'add', text: 'Vibes' });
    await waitDecision(info.id);
    const reminder = await waitDecision(info.id);
    check('waiting without delivering it -> a reminder', reminder.outcome.reminder === true && reminder.outcome.newCriteria[0].requestId === 'c2');
    await reply(info, { requestId: 'c2', reason: 'Not measurable.' });
    check('one turned down says why', (await snap(info)).comparison.requests[0].reason === 'Not measurable.');
    await act(info, { action: 'remove', id: c0.id });
    await act(info, { action: 'add', text: 'the same thing' });
    await waitDecision(info.id);
    await reply(info, { requestId: 'c3', item: scored(c0.name) });
    const st = await snap(info);
    check('one that turns out to be there already is not doubled', st.request.criteria.length === parsed.criteria.length && st.comparison.requests[1].criterionId === c0.id && st.comparison.removed.length === 0);

    const room = MAX_CRITERIA - parsed.criteria.length;
    for (let i = 0; i < room; i++) await act(info, { action: 'add', text: `N${i}` });
    const over = await act(info, { action: 'add', text: 'one more' });
    check(`more than ${MAX_CRITERIA} criteria -> 429`, over.status === 429 && over.json.error.startsWith('criterion limit'), JSON.stringify(over.json));
    let last;
    for (let i = 0; i < MAX_CRITERION_REQUESTS; i++) {
      const { outcome } = await waitDecision(info.id, quick);
      if (outcome.newCriteria?.length) await continueDecision({ decisionId: info.id, blockItems: outcome.newCriteria.map((x) => ({ requestId: x.requestId, reason: 'no' })) }, quick);
      last = await act(info, { action: 'add', text: `M${i}` });
      if (last.status !== 200) break;
    }
    check(`more than ${MAX_CRITERION_REQUESTS} requests -> 429`, last.status === 429 && last.json.error.includes('request limit'), JSON.stringify(last.json));
  }

  // 19c. an option and a criterion asked for together: the criterion scores the new option too
  {
    const s = start();
    const info = await s.ready;
    await ask(info, { topic: 'T', text: 'q' });
    await s.run;
    await http('POST', `/api/decisions/${info.id}/options`, { token: info.token, body: { name: 'Redux' } });
    await act(info, { action: 'add', text: 'Size' });
    await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }] });
    const more = { revise: { addOptions: [option('jotai', { id: 'redux', name: 'Redux' })] }, weighedOptions: [{ requestId: 'o1', optionId: 'redux' }] };
    const short = await reply(info, { requestId: 'c1', item: scored('Size') }, more);
    check('a criterion that misses the option added with it -> error, nothing applied', !short.ok && short.error.includes('missing redux') && (await snap(info)).request.options.length === 2, short.error);
    const full = scored('Size');
    full.scores.redux = { score: 3 };
    const ok = await reply(info, { requestId: 'c1', item: full }, more);
    check('both at once', ok.ok && (await snap(info)).request.options.at(-1).scores.at(-1).score === 3, ok.error);
    await act(info, { action: 'add', text: 'Late' });
    await waitDecision(info.id);
    await submit(info, 'jotai');
    const r = await reply(info, { requestId: 'c2', item: full });
    check('a criterion that comes after the decision -> decided, no error', r.ok && r.outcome.status === 'decided', r.error);
  }
}

// 20. Changing a block from the discussion: in place, never as a new block
{
  const quick = { sliceMs: 30 };
  const [A, B] = parsed.options.map((o) => o.id);
  const decision = { kind: 'decision' };
  const metric = (label, extra = {}) => ({ label, today: 10, after: 5, better: 'lower', ...extra });
  const base = DecisionRequest.parse({
    ...payload,
    projectRoot: process.cwd(),
    overview: [
      { title: 'Numbers', blocks: [{ kind: 'metrics', title: 'Size', perOption: { [A]: [metric('Bundle')], [B]: [metric('Bundle', { after: 7 })] } }, { kind: 'text', data: { markdown: 'note' } }] },
      { title: 'Cost', blocks: [{ kind: 'table', data: { columns: ['a', 'b'], rows: [['1', '2']] } }] },
      { title: 'Dangers', blocks: [{ kind: 'risks', data: [{ risk: 'Lock-in', likelihood: 'low', impact: 'high' }, { risk: 'Churn', likelihood: 'low', impact: 'low' }] }] },
      { title: 'Structure', blocks: [{ kind: 'diagram' }] },
    ],
  });
  const block = (section, b, kind, page = decision) => ({ type: 'block', page, section, block: b, kind });
  const open = async () => {
    let ready;
    const p = new Promise((r) => (ready = r));
    const run = runDecision(base, { onReady: ready });
    const info = await p;
    let key = 0;
    /** Ask pointing at `target`; the agent gets it. */
    const point = async (target, text = 'Change this', extra = {}) => {
      const r = await ask(info, { topic: `T${++key}`, text: `Reference: #${key}\n${text}`, references: [{ key: String(key), context: '[x] “y”', ...(target && { target }) }], ...extra });
      const { outcome } = key === 1 ? await run : await waitDecision(info.id);
      return { status: r.status, q: outcome.questions?.[0], threadId: r.json.threadId };
    };
    const edit = (threadId, address, kind, change, more = {}) =>
      continueDecision({ decisionId: info.id, answers: [{ threadId, answer: 'Changed.' }], editBlocks: [{ threadId, block: address, kind, ...change }], ...more }, quick);
    return { info, point, edit };
  };
  const without = (st, i) => JSON.stringify({ ...st.request, overview: st.request.overview.filter((_, k) => k !== i) });

  {
    const { info, point, edit } = await open();
    const before = await snap(info);
    const p = await point(block(1, 0, 'table'));
    check('a question carries the block it points at', p.status === 200 && p.q.references[0].target.sectionTitle === 'Cost', JSON.stringify(p.q));
    const fails = async (name, address, kind, change, text) => {
      const r = await edit(p.threadId, address, kind, change);
      check(name, !r.ok && r.error.includes(text), r.error ?? 'accepted');
    };
    const table = { columns: ['a', 'b'], rows: [['1', '2'], ['3', '4']] };
    await fails('an unknown block -> error listing the blocks', 'decision/7.0', 'table', { data: table }, 'decision/1.0 table "Cost"');
    await fails('nonsense as an address -> error', '../x', 'table', { data: table }, 'no such block');
    await fails('a built-in has its own address', 'decision/3.0', 'diagram', { data: {} }, 'no such block');
    await fails('another kind -> error: a block keeps its kind', 'decision/1.0', 'chart', { data: table }, 'keeps its kind');
    await fails('data that does not fit -> its format, and to say so in the answer', 'decision/1.0', 'table', { data: { columns: ['a', 'b'], rows: [['1']] } }, 'tell them why in the answer');
    await fails('nothing to change -> error', 'decision/1.0', 'table', {}, 'nothing to change');
    await fails('tabs for a block without tabs -> error', 'decision/1.0', 'table', { perOption: { [A]: table } }, 'has no tabs');
    await fails('data for a block with tabs -> error', 'decision/0.0', 'metrics', { data: [metric('x')] }, 'has a tab per option');
    await fails('an unknown tab -> error', 'decision/0.0', 'metrics', { perOption: { ghost: [metric('x')] } }, '"ghost"');
    const alone = await continueDecision({ decisionId: info.id, editBlocks: [{ threadId: 't1', block: 'decision/1.0', kind: 'table', data: table }] }, quick);
    check('an edit without its answer -> error', !alone.ok && alone.error.includes('send the answer to t1'), alone.error);
    const twice = await continueDecision({ decisionId: info.id, answers: [{ threadId: 't1', answer: 'a' }], editBlocks: [1, 2].map(() => ({ threadId: 't1', block: 'decision/1.0', kind: 'table', data: table })) }, quick);
    check('the same block twice -> error', !twice.ok && twice.error.includes('twice'), twice.error);
    const both = await edit('t1', 'decision/1.0', 'table', { data: table }, { revise: { overview: [{ title: 'New', blocks: [{ kind: 'text', data: { markdown: 'x' } }] }] } });
    check('an edit along with its whole page -> error', !both.ok && both.error.includes('whole page'), both.error);
    let st = await snap(info);
    check('nothing applied by those', JSON.stringify(st.request) === JSON.stringify(before.request) && st.edits.length === 0 && st.threads[0].state === 'answering');

    const ok = await edit('t1', 'decision/1.0', 'table', { data: table, title: 'Prices' });
    st = await snap(info);
    const sec = st.request.overview[1];
    check('the block changes in place', ok.ok && sec.blocks.length === 1 && sec.blocks[0].data.rows.length === 2 && sec.blocks[0].title === 'Prices' && st.request.overview.length === 4, ok.error);
    check('no other block changes, and it is not a revision', without(st, 1) === without(before, 1) && st.revisions.length === 0);
    check('the discussion says which block changed', JSON.stringify(st.edits.map(({ at, ...x }) => x)) === JSON.stringify([{ block: 'decision/1.0', label: 'Prices', threadId: 't1' }]) && st.threads[0].messages.at(-1).text === 'Changed.');

    // pointing at a block and adding one: asked about once
    const p2 = await point(block(1, 0, 'table'), 'Add a row');
    const add = { decisionId: info.id, answers: [{ threadId: p2.threadId, answer: 'a' }], revise: { addOverview: [{ title: 'Another', blocks: [{ kind: 'text', data: { markdown: 'x' } }] }] } };
    const first = await continueDecision(add, quick);
    check('a new section for a question about a block -> error pointing at editBlocks', !first.ok && first.error.includes('pointed at decision/1.0') && (await snap(info)).request.overview.length === 4, first.error);
    const second = await continueDecision(add, quick);
    check('sent again, it was meant: added', second.ok && (await snap(info)).request.overview.length === 5, second.error);
    const p3 = await point(null, 'Add a chart');
    const free = await continueDecision({ ...add, answers: [{ threadId: p3.threadId, answer: 'a' }] }, quick);
    check('without pointing at a block, new sections go straight in', free.ok, free.error);
    const p4 = await point(block(1, 0, 'table'), 'Make it 3D');
    const no = await continueDecision({ decisionId: info.id, answers: [{ threadId: p4.threadId, answer: 'A table cannot do that.' }] }, quick);
    check('a change that does not fit: the answer alone is enough', no.ok && (await snap(info)).edits.length === 1, no.error);

    // cancelled meanwhile
    const p5 = await point(block(1, 0, 'table'));
    const m = (await snap(info)).threads.at(-1).messages[0];
    await http('POST', `/api/decisions/${info.id}/withdraw`, { token: info.token, body: { threadId: p5.threadId, messageId: m.id } });
    const late = await edit(p5.threadId, 'decision/1.0', 'table', { data: { columns: ['x', 'y'], rows: [['1', '2']] } });
    check('the edit of a cancelled question is dropped, with a note', late.ok && late.warnings.some((x) => x.includes('not changed either')) && (await snap(info)).request.overview[1].blocks[0].data.columns[0] === 'a', late.error);

    // closed meanwhile
    const p6 = await point(block(1, 0, 'table'));
    await submit(info, A);
    const after = await edit(p6.threadId, 'decision/1.0', 'table', { data: table });
    check('an edit after the decision -> decided, not applied', after.ok && after.outcome.status === 'decided' && after.warnings.some((x) => x.includes('blocks were not changed')), after.error);
  }

  // 20b. lists: what the developer added and took off goes with the block
  {
    const { currentText } = await import('../dist/edits.js');
    const { getById } = await import('../dist/store.js');
    const { info, point, edit } = await open();
    const items = (body) => http('POST', `/api/decisions/${info.id}/block-items`, { token: info.token, body });
    const risks = { page: decision, section: 2, block: 0, kind: 'risks' };
    const p = await point(block(2, 0, 'risks'));
    await continueDecision({ decisionId: info.id, answers: [{ threadId: p.threadId, answer: 'a' }] }, quick);
    await items({ action: 'add', target: risks, text: 'Outage' });
    await waitDecision(info.id, quick);
    await continueDecision({ decisionId: info.id, blockItems: [{ requestId: 'i1', item: { risk: 'Outage', likelihood: 'low', impact: 'high' } }] }, quick);
    await items({ action: 'remove', target: risks, label: 'Churn' });
    const p2 = await point(block(2, 0, 'risks'));
    const now = JSON.parse(currentText(getById(info.id), 'decision/2.0').text).data.map((x) => x.risk);
    check('the agent sees the block as the developer does', now.join() === 'Lock-in,Outage', now.join());
    const ok = await edit(p2.threadId, 'decision/2.0', 'risks', { data: [{ risk: 'Lock-in', likelihood: 'high', impact: 'high' }, { risk: 'Outages', likelihood: 'low', impact: 'high' }], sectionTitle: 'Risks' });
    let st = await snap(info);
    check('the added one is changed, not doubled; the removed one can still be put back', ok.ok && st.request.overview[2].blocks[0].data.map((x) => x.risk).join() === 'Lock-in,Outages,Churn' && st.blockItems.length === 0 && st.removedItems.map((x) => x.label).join() === 'Churn', JSON.stringify([ok.error, st.request.overview[2], st.blockItems, st.removedItems]));
    check('its section has the new title, and items still find it', st.request.overview[2].title === 'Risks' && (await items({ action: 'restore', target: risks, label: 'Churn' })).status === 200 && (await snap(info)).removedItems.length === 0);

    const p3 = await point(block(0, 0, 'metrics'));
    const tab = await edit(p3.threadId, 'decision/0.0', 'metrics', { perOption: { [B]: [metric('Bundle', { after: 1 })] } });
    st = await snap(info);
    const per = st.request.overview[0].blocks[0].perOption;
    check('only the tab sent changes', tab.ok && per[B][0].after === 1 && per[A][0].after === 5, tab.error);
  }

  // 20c. the comparison and the diagram
  {
    const { info, point, edit } = await open();
    const [c0, c1, ...rest] = parsed.criteria;
    const keep = rest.map(({ id, name }) => ({ id, name }));
    const p = await point({ type: 'comparison' });
    const e = (data) => edit(p.threadId, 'comparison', 'comparison', { data });
    const short = await e([{ id: c0.id, name: c0.name }, { name: 'New', scores: { [A]: { score: 3 } } }]);
    check('a new criterion misses an option -> error', !short.ok && short.error.includes(`missing ${B}`), short.error);
    const ghost = await e([{ id: 'ghost', name: 'x' }]);
    check('an unknown criterion id -> error', !ghost.ok && ghost.error.includes('"ghost"'), ghost.error);
    const ok = await e([{ id: c0.id, name: 'Renamed', scores: { [A]: { score: 1, note: 'n' } } }, ...keep, { name: 'New', weight: 5, scores: { [A]: { score: 3 }, [B]: { score: 4 } } }]);
    let st = await snap(info);
    const scoreOf = (o, id) => st.request.options.find((x) => x.id === o).scores.find((x) => x.criterionId === id)?.score;
    const was = parsed.options[1].scores.find((x) => x.criterionId === c0.id).score;
    check('criteria change in place: renamed, rescored, added; weights stay', ok.ok && st.request.criteria[0].name === 'Renamed' && st.request.criteria[0].weight === c0.weight && scoreOf(A, c0.id) === 1 && scoreOf(B, c0.id) === was && st.request.criteria.at(-1).name === 'New' && scoreOf(B, st.request.criteria.at(-1).id) === 4, ok.error);
    check('one left out is taken off, to be put back', st.comparison.removed.map((x) => x.id).join() === c1.id && st.edits[0].block === 'comparison');

    const p2 = await point({ type: 'diagram' });
    const bad = await edit(p2.threadId, 'diagram', 'diagram', { perOption: { [A]: { nodes: [], edges: [{ from: 'nope', to: 'nada' }] } } });
    check('a diagram that does not hold -> error', !bad.ok && bad.error.includes('is not a node'), bad.error);
    const good = await edit(p2.threadId, 'diagram', 'diagram', { perOption: { [A]: { nodes: [{ id: 'cache', label: 'Cache' }] } } });
    const nodes = (await snap(info)).request.options[0].topology.nodes;
    check('the diagram changes in place', good.ok && nodes.some((n) => n.id === 'cache' && n.change === 'added'), good.error);
  }

  // 20d. a deep dive, and a target that is not there
  {
    const { info, point, edit } = await open();
    const lost = await point(block(9, 0, 'table'));
    check('a target that is not on the page is dropped, the question goes through', lost.status === 200 && !lost.q.references[0].target);
    const bad = await ask(info, { text: 'x', references: [{ key: '9', context: 'c', target: { type: 'evil' } }] });
    check('a malformed target -> 400', bad.status === 400);
    await http('POST', `/api/decisions/${info.id}/dives`, { token: info.token, body: { optionId: A } });
    const sections = [{ title: 'One', blocks: [{ kind: 'timeline', data: [{ phase: 'Spike' }] }] }, { title: 'Two', blocks: [{ kind: 'text', data: { markdown: 'x' } }] }];
    await continueDecision({ decisionId: info.id, answers: [{ threadId: lost.threadId, answer: 'a' }] }, quick);
    await continueDecision({ decisionId: info.id, deepDives: [{ optionId: A, benefits: ['b'], sections }] }, quick);
    const readyAt = (await snap(info)).dives[0].readyAt;
    const page = { kind: 'dive', optionId: A };
    const p = await point(block(0, 0, 'timeline', page), 'Add a phase', { page });
    const again = await continueDecision({ decisionId: info.id, answers: [{ threadId: p.threadId, answer: 'a' }], deepDives: [{ optionId: A, add: true, sections: [sections[0]] }] }, quick);
    check('a new section on the deep dive instead -> error', !again.ok && again.error.includes(`dive:${A}/0.0`), again.error);
    const ok = await edit(p.threadId, `dive:${A}/0.0`, 'timeline', { data: [{ phase: 'Spike' }, { phase: 'Rollout' }] });
    const dive = (await snap(info)).dives[0];
    check('a deep dive block changes in place', ok.ok && dive.data.sections.length === 2 && dive.data.sections[0].blocks[0].data.length === 2 && dive.readyAt === readyAt, ok.error);
  }
}

// 21. Partial decisions: one part of an option in the project, with the decision still open
{
  const quick = { sliceMs: 40, openMs: 60_000 };
  const s = start({ ...quick, sliceMs: 0 });
  const info = await s.ready;
  await s.run;
  const A = parsed.options[0].id;
  const say = async (body) => {
    const r = await ask(info, body);
    const { outcome } = await waitDecision(info.id, quick);
    return { ...r, threadId: r.json.threadId, outcome };
  };
  const reply = (threadId, partialDecisions, more = {}) => continueDecision({ decisionId: info.id, answers: [{ threadId, answer: 'ok' }], partialDecisions, ...more }, quick);
  const part = async (id) => (await snap(info)).partialDecisions.find((x) => x.id === id);

  const q = await say({ text: 'Move the cart first' });
  const t = q.threadId;
  check('without the answer to its question -> error', (await continueDecision({ decisionId: info.id, partialDecisions: [{ threadId: t, part: 'Cart first' }] }, quick)).error?.includes('send the answer'));
  check('from an option that is not there -> error', (await reply(t, [{ threadId: t, part: 'Cart first', optionId: 'nope' }])).error?.includes('not an option id'));
  check('a new one without saying what it is -> error', (await reply(t, [{ threadId: t }])).error?.includes('"part" is missing'));
  await reply(t, [{ threadId: t, part: 'Cart first', optionId: A }]);
  const asked = await part('p1');
  check('not clear: the page asks, and nothing is applied', asked.status === 'asked' && asked.option === parsed.options[0].name && asked.threadId === t && !asked.files.length, JSON.stringify(asked));

  const other = await say({ text: 'x' });
  check('the agent cannot say yes for them', (await reply(other.threadId, [{ threadId: other.threadId, id: 'p1', applied: { files: [] } }])).error?.includes('have not said yes'));
  await reply(other.threadId, []);
  check('an answer to one that does not exist -> 409', (await ask(info, { threadId: t, text: 'x', partial: { id: 'p9', answer: 'apply' } })).status === 409);

  const before = (await snap(info)).questionsAsked;
  const yes = await say({ threadId: t, text: 'Apply it in the project: Cart first', partial: { id: 'p1', answer: 'apply' } });
  check('their yes reaches the agent, and is not one of their questions', yes.outcome.questions?.[0]?.partials?.[0]?.answer === 'apply' && (await snap(info)).questionsAsked === before && (await part('p1')).status === 'working', JSON.stringify(yes.outcome));
  check('and only once', (await ask(info, { threadId: t, text: 'x', partial: { id: 'p1', answer: 'show' } })).status === 409);
  const forgot = await reply(t, []);
  check('it cannot answer without saying how it went', !forgot.ok && forgot.error.includes('pressed "Apply it in the project" for p1'), forgot.error);
  await reply(t, [{ threadId: t, id: 'p1', applied: { files: ['src/cart.ts'], note: 'n' } }], { revise: { updateOptions: [{ id: A, summary: 'Less left to do.' }], addOptions: [] } });
  const done = await snap(info);
  check('applied: the files, the option up to date, and the decision still open', done.partialDecisions[0].status === 'applied' && done.partialDecisions[0].files[0] === 'src/cart.ts' && done.request.options[0].summary === 'Less left to do.' && done.status === 'pending' && !done.decidedOptionId, JSON.stringify(done.partialDecisions));

  const direct = await say({ threadId: t, text: 'Meanwhile, move the total too' });
  await reply(direct.threadId, [{ threadId: t, part: 'Total on top', applied: { files: [] } }]);
  check('clear from the start: done with the answer, without asking', (await part('p2')).status === 'applied' && (await part('p2')).option === null);

  const undo = await say({ threadId: t, text: 'Take the total out again' });
  await reply(undo.threadId, [{ threadId: t, id: 'p2', undone: true }]);
  check('taken out again', (await part('p2')).status === 'undone');

  const third = await say({ threadId: t, text: 'Move the menu' });
  await reply(third.threadId, [{ threadId: t, part: 'Menu left' }]);
  const only = await say({ threadId: t, text: 'Only show it here: Menu left', partial: { id: 'p3', answer: 'show' } });
  check('only show it: the agent hears it, and may not apply it', only.outcome.questions[0].partials[0].answer === 'show' && (await reply(t, [{ threadId: t, id: 'p3', applied: { files: [] } }])).error?.includes('have not said yes') && (await reply(t, [])).ok && (await part('p3')).status === 'shown');

  const fourth = await say({ threadId: t, text: 'Move the footer' });
  await reply(fourth.threadId, [{ threadId: t, part: 'Footer up' }]);
  const late = await say({ threadId: t, text: 'Apply it in the project: Footer up', partial: { id: 'p4', answer: 'apply' } });
  await http('POST', `/api/decisions/${info.id}/withdraw`, { token: info.token, body: { threadId: t, messageId: late.json.messageId } });
  check('cancelled: the page asks again', (await part('p4')).status === 'asked');
  const tooLate = await reply(t, [{ threadId: t, id: 'p4', applied: { files: ['src/footer.ts'] } }]);
  check('cancelled too late: the project changed, so the page says so', tooLate.ok && tooLate.warnings.some((w) => w.includes('had changed already')) && (await part('p4')).status === 'applied', JSON.stringify(tooLate));
  await submit(info, A);
}

await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
