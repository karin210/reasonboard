// Smoke test for the options on the page (run after `npm run build`): how many there may be, taking one off with
// everything about it, putting it back, and giving a new one its tab in the blocks that are there.
// Plays the developer (raw HTTP, like the page) and the agent (continueDecision, like the MCP tool).
// Usage: node scripts/smoke-options.mjs
import { request } from 'node:http';

process.env.REASONBOARD_NO_OPEN = '1';
delete process.env.REASONBOARD_TIMEOUT_MS;
const { prepareRequest, runDecision, continueDecision, waitDecision, closeDecision } = await import('../dist/handoff.js');
const { getOrigin, stopServer } = await import('../dist/http.js');
const { getById } = await import('../dist/store.js');
const { DecisionInput } = await import('../dist/schema.js');
const { recordInstructions } = await import('../dist/record.js');
const { port } = new URL(await getOrigin());

let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : `  -> ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`}`);
  if (!ok) failed++;
};
const http = (method, path, token, body) =>
  new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, 'content-type': 'application/json', 'x-reasonboard-token': token } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let json;
        try { json = JSON.parse(text); } catch { /* a page */ }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
const tick = () => new Promise((r) => setTimeout(r, 20));

const option = (id, name, more = {}) => ({ id, name, summary: `About ${name}`, pros: ['good'], cons: ['bad'], effort: 'low', risk: 'low', reversibility: 'easy', ...more });
const score = (n) => ({ scores: [{ criterionId: 'size', score: n }] });
const base = (over = {}) => ({ title: 'Choose the store', context: 'c', options: [option('zustand', 'Stay on Zustand', score(4)), option('jotai', 'Jotai', score(3)), option('redux', 'Redux Toolkit', score(2))], criteria: [{ id: 'size', name: 'Size', weight: 3 }], projectRoot: process.cwd(), ...over });
const prepare = (input) => {
  const p = DecisionInput.safeParse(input);
  return p.success ? prepareRequest(p.data) : { ok: false, error: p.error.issues.map((i) => i.message).join('; ') };
};

async function open(over) {
  const ready = await prepare(base(over));
  if (!ready.ok) throw new Error(ready.error);
  let info;
  const run = runDecision(ready.request, { onReady: (x) => (info = x) });
  while (!info) await tick();
  const api = `/api/decisions/${info.id}`;
  return {
    ...info,
    run,
    d: getById(info.id),
    snap: async () => (await http('GET', api, info.token)).json,
    post: (path, body) => http('POST', `${api}${path}`, info.token, body),
    remove: (id) => http('POST', `${api}/options`, info.token, { action: 'remove', id }),
    restore: (id) => http('POST', `${api}/options`, info.token, { action: 'restore', id }),
    stop: () => http('POST', `${api}/stop`, info.token, {}),
    status: (path) => http('GET', `/d/${info.id}${path}?t=${info.token}`, info.token).then((r) => r.status),
  };
}
const block = (s, i, j = 0) => s.request.overview[i].blocks[j];

// 1. How many options there may be
{
  const many = (n) => Array.from({ length: n }, (_, i) => option(`o${i + 1}`, `Option ${i + 1}`));
  const plain = (n, more) => prepare(base({ options: many(n), criteria: [], ...more }));
  check('6 options without being asked for a number', (await plain(6)).ok);
  const seven = await plain(7);
  check('7 -> error that says how to send them if the developer asked', !seven.ok && seven.error.includes('askedOptions'), seven.error);
  check('7 when they asked for 7', (await plain(7, { askedOptions: 7 })).ok);

  const view = (n, today, own = { change: 'h1{color:red}' }, more = {}) =>
    plain(n, { overview: [{ title: 'Page', blocks: [{ kind: 'preview', perOption: { today, ...Object.fromEntries(many(n).map((o, i) => [o.id, i || !more.keep ? own : {}])) } }] }], ...(more.asked ? { askedOptions: more.asked } : {}) });
  const page = { width: 'full', css: '', sections: [{ name: 'Hero', html: '<h1>Hi</h1>' }] };
  const hero = { width: 'full', css: '', states: [{ name: 'Default', html: '<h1>Hi</h1>' }] };
  const card = { width: 300, css: '', states: [{ name: 'Default', html: '<p>Hi</p>' }] };
  check('an entire view: 2 new designs', (await view(2, page)).ok);
  const three = await view(3, page);
  check('an entire view: 3 new designs -> error', !three.ok && three.error.includes('at most 2'), three.error);
  check('a section that spans the window: 3 -> error', !(await view(3, hero)).ok);
  check('an entire view: 2 new designs and the current one as an option', (await view(3, page, undefined, { keep: true })).ok);
  check('an entire view: 4 when they asked for 4', (await view(4, page, undefined, { asked: 4 })).ok);
  check('a smaller component keeps the usual limit', (await view(4, card)).ok);
}

// 2. Taking an option off takes everything about it along, and putting it back is exact
{
  const s = await open({
    recommendation: { optionId: 'zustand', rationale: 'r' },
    currentTopology: { nodes: [{ id: 'app', label: 'App' }], edges: [] },
    options: [option('zustand', 'Stay on Zustand', score(4)), option('jotai', 'Jotai', { ...score(3), topology: { nodes: [{ id: 'atom', label: 'Atom' }], edges: [] } }), option('redux', 'Redux Toolkit', score(2))],
    overview: [
      { title: 'Numbers', blocks: [{ kind: 'chart', data: { series: ['Zustand', 'Jotai', 'Redux Toolkit'], items: [{ label: 'kB', values: [1, 2, 3] }] } }, { kind: 'chart', data: { series: ['size'], items: [{ label: 'Zustand', values: [1] }, { label: 'Jotai', values: [2] }] } }] },
      { title: 'Table', blocks: [{ kind: 'table', data: { columns: ['What', 'Stay on Zustand', 'Jotai', 'Other'], rows: [['API', 'a', 'b', 'c']] } }, { kind: 'metrics', data: [{ label: 'Zustand', after: 1, better: 'lower' }, { label: 'Jotai', after: 2, better: 'lower' }] }] },
      { title: 'Flow', blocks: [{ kind: 'text', perOption: { today: { markdown: 't' }, zustand: { markdown: 'z' }, jotai: { markdown: 'j' } } }, { kind: 'text', perOption: { today: { markdown: 't' }, jotai: { markdown: 'only jotai' } } }] },
      { title: 'Design', blocks: [{ kind: 'preview', perOption: { today: { width: 300, css: '', states: [{ name: 'Default', html: '<p>Hi</p>' }] }, jotai: { change: 'p{color:red}' }, redux: { change: 'p{color:blue}' } } }] },
    ],
  });
  const before = await s.snap();
  let settled = false;
  s.run.then(() => (settled = true));
  check('remove -> 200', (await s.remove('jotai')).status === 200);
  const st = await s.snap();
  check('its card and its scores', st.request.options.map((o) => o.id).join() === 'zustand,redux' && !JSON.stringify(st.request.options).includes('atom'));
  check('the page can put it back', st.removedOptions.length === 1 && st.removedOptions[0].name === 'Jotai');
  check('its series in a chart', block(st, 0).data.series.join() === 'Zustand,Redux Toolkit' && block(st, 0).data.items[0].values.join() === '1,3', block(st, 0));
  check('its bars in a chart of the options', block(st, 0, 1).data.items.map((x) => x.label).join() === 'Zustand');
  check('its column in a table', block(st, 1).data.columns.join() === 'What,Stay on Zustand,Other' && block(st, 1).data.rows[0].join() === 'API,a,c', block(st, 1));
  check('its row in a list of the options', block(st, 1, 1).data.map((x) => x.label).join() === 'Zustand');
  check('its tab', Object.keys(block(st, 2).perOption).join() === 'today,zustand');
  check('a block with only its tab goes away, and keeps its place', block(st, 2, 1).hidden === true && st.request.overview[2].blocks.length === 2);
  check('its mockup', Object.keys(block(st, 3).perOption).join() === 'today,redux');
  check('the diagram that only it changed', st.request.currentTopology === undefined);
  await tick();
  check('the agent is not called for it', !settled);
  check('it cannot be chosen', (await s.post('/submit', { optionId: 'jotai' })).status === 400);
  check('nor dived into', (await s.post('/dives', { optionId: 'jotai' })).status === 400);
  check('its page still opens, to put it back from there', (await s.status('/options/jotai')) === 200);
  check('twice is harmless', (await s.remove('jotai')).status === 200 && (await s.snap()).removedOptions.length === 1);
  check('an unknown one -> 400', (await s.remove('nope')).status === 400);
  const back = await s.restore('jotai');
  const after = await s.snap();
  check('put back exactly as it was', back.status === 200 && JSON.stringify(after.request) === JSON.stringify(before.request) && !after.removedOptions.length);
  await s.remove('jotai');
  check('typing its name puts it back too', (await s.post('/options', { name: ' jotai ' })).json.restored === true && (await s.snap()).request.options.length === 3);
  await s.remove('jotai');
  check('one option has to stay', (await s.remove('redux')).status === 200 && (await s.remove('zustand')).status === 409);
  await s.stop();
}

{
  const text = [{ kind: 'text', data: { markdown: 'x' } }];
  const s = await open({
    overview: [
      { title: 'Before Jotai', placement: 'before', blocks: text },
      { title: 'What Jotai needs', blocks: text },
      { title: 'Jotai or Redux Toolkit', blocks: text },
      { title: 'What is there', blocks: [{ kind: 'table', data: { columns: ['Library', 'Used'], rows: [['Jotai', 'yes'], ['Vite', 'yes']] } }] },
      { title: 'Today and Jotai', blocks: [{ kind: 'chart', data: { series: ['today', 'Jotai'], items: [{ label: 'kB', values: [1, 2] }] } }] },
    ],
  });
  await s.remove('jotai');
  const st = await s.snap();
  check('a section about it goes away; one about two options, or for any of them, stays', [0, 1, 2].map((i) => !!block(st, i).hidden).join() === 'false,true,false');
  check('the same name in a list of other things stays', block(st, 3).data.rows.length === 2);
  check('a chart left with only today goes away', block(st, 4).hidden === true);
  await s.stop();
}

// 3. What the agent hears, and what it is still asked for
{
  const s = await open({ recommendation: { optionId: 'zustand', rationale: 'r' }, overview: [{ title: 'Numbers', blocks: [{ kind: 'metrics', perOption: { zustand: [{ label: 'kB', after: 1, better: 'lower' }], jotai: [{ label: 'kB', after: 2, better: 'lower' }], redux: [{ label: 'kB', after: 3, better: 'lower' }] } }] }] });
  await s.remove('jotai');
  await s.post('/messages', { text: 'Why?' });
  const q = (await s.run).outcome;
  check('told with the next thing it is asked', q.removedOptions?.join() === 'Jotai' && q.pick.length === 0);
  let next = continueDecision({ decisionId: s.id, answers: [{ threadId: 't1', answer: 'a' }] });
  await tick();
  await s.post('/criteria', { action: 'add', text: 'Learning' });
  let r = await next;
  check('told once', r.outcome.removedOptions === undefined);
  const item = (scores) => ({ requestId: r.outcome.newCriteria[0].requestId, item: { name: 'Learning', weight: 2, scores } });
  check('a new criterion needs the options on the page', !(await continueDecision({ decisionId: s.id, blockItems: [item({ zustand: { score: 3 } })] })).ok);
  next = continueDecision({ decisionId: s.id, blockItems: [item({ zustand: { score: 3 }, redux: { score: 2 } })] });
  await tick();
  await s.post('/block-items', { action: 'add', target: { page: { kind: 'decision' }, section: 0, block: 0, kind: 'metrics' }, text: 'Speed' });
  r = await next;
  check('and so does a metric', r.ok && r.outcome.newItems[0].tabs.join() === 'zustand,redux', r.error);
  const m = (n) => ({ label: 'Speed', after: n, better: 'lower' });
  next = continueDecision({ decisionId: s.id, blockItems: [{ requestId: r.outcome.newItems[0].requestId, perOption: { zustand: m(1), redux: m(2) } }] });
  await tick();

  await s.remove('zustand');
  const st = await s.snap();
  check('with one option left there is nothing to recommend', st.request.recommendation === undefined && st.newPick === null && st.agentWaiting);
  await s.stop();
}
{
  const s = await open({ recommendation: { optionId: 'zustand', rationale: 'r' } });
  await s.remove('zustand');
  const q = (await s.run).outcome;
  let st = await s.snap();
  check('the recommendation goes with its option, and the agent is asked for another', q.status === 'question' && q.pick.join() === 'Stay on Zustand' && st.request.recommendation === undefined && st.newPick === 'working');
  const again = await waitDecision(s.id);
  check('it is reminded if it only waits', again.outcome.reminder === true && again.outcome.pick.length === 1);
  const same = await continueDecision({ decisionId: s.id, revise: { recommendation: { optionId: 'zustand', rationale: 'x' } } });
  check('not the one that is off the page', !same.ok && same.error.includes('jotai, redux'), same.error);
  let next = continueDecision({ decisionId: s.id, revise: { recommendation: { optionId: 'jotai', rationale: 'best left' } } });
  await tick();
  st = await s.snap();
  check('the new one is shown', st.request.recommendation?.optionId === 'jotai' && st.newPick === null && st.agentWaiting);

  // a deep dive that was asked for, removed and put back
  await s.post('/dives', { optionId: 'redux' });
  let r = await next;
  await s.remove('redux');
  next = waitDecision(s.id);
  await tick();
  check('a deep dive of an option taken off is not owed', (await s.snap()).agentWaiting === true && (await s.snap()).dives.length === 0);
  await s.restore('redux');
  r = await next;
  check('put back, it is asked for again', r.outcome.dives?.[0]?.optionId === 'redux');
  const dive = { optionId: 'redux', benefits: ['b'], sections: [{ title: 'One', blocks: [{ kind: 'chart', data: { series: ['Jotai', 'Redux Toolkit'], items: [{ label: 'kB', values: [1, 2] }] } }] }] };
  next = continueDecision({ decisionId: s.id, deepDives: [dive] });
  await tick();
  await s.remove('jotai');
  r = await next;
  check('a deep dive of another option loses it too', (await s.snap()).dives[0].data.sections[0].blocks[0].data.series.join() === 'Redux Toolkit');

  // chosen in the chat after all
  const closed = closeDecision({ decisionId: s.id, optionId: 'redux', developerWords: 'redux' });
  const record = recordInstructions(closed.decision, closed.outcome);
  check('the record says which were ruled out', record.includes('ruled out: Stay on Zustand; Jotai') && !record.includes('Not chosen'), record.match(/<comparison>[^]*/)?.[0]);
}

// 4. Another design: its mockup joins the others, without sending the page again
{
  const today = { width: 'full', css: '', sections: [{ name: 'Hero', html: '<h1>Hi</h1>' }] };
  const s = await open({ criteria: [], options: [option('warm', 'Warm'), option('night', 'Night')], overview: [{ title: 'Page', blocks: [{ kind: 'preview', perOption: { today, warm: { change: 'h1{color:red}' }, night: { change: 'h1{color:navy}' } } }] }] });
  await s.post('/options', { name: 'Minimal' });
  const q = (await s.run).outcome;
  const add = (more) => continueDecision({ decisionId: s.id, revise: { addOptions: [option('minimal', 'Minimal')] }, weighedOptions: [{ requestId: q.newOptions[0].requestId, optionId: 'minimal' }], ...more });
  const stray = await add({ editBlocks: [{ block: 'decision/0.0', kind: 'preview', perOption: { warm: { change: 'h1{color:pink}' } } }] });
  check('a change to another tab needs the question that asked for it', !stray.ok && stray.error.includes('threadId'), stray.error);
  void add({ editBlocks: [{ block: 'decision/0.0', kind: 'preview', perOption: { minimal: { change: 'h1{color:gray}' } } }] });
  await tick();
  const st = await s.snap();
  check('a third design the developer asked for on the page', st.request.options.length === 3 && Object.keys(block(st, 0).perOption).join() === 'today,warm,night,minimal');
  check('removed and added within the limit of the page', st.maxOptions === 6);
  await s.stop();
}

// 5. Taken off while the agent is still sending the page
{
  const ready = await prepare(base({ criteria: [], options: [option('a1', 'Alpha'), option('b1', 'Beta'), option('c1', 'Gamma')], more: ['One', 'Two'] }));
  let info;
  await runDecision(ready.request, { sliceMs: 0, onReady: (x) => (info = x) });
  await http('POST', `/api/decisions/${info.id}/options`, info.token, { action: 'remove', id: 'b1' });
  const section = (title, perOption) => ({ sections: [{ title, blocks: [{ kind: 'text', perOption }] }] });
  const r = await continueDecision({ decisionId: info.id, nextSections: section('One', { a1: { markdown: 'a' }, b1: { markdown: 'b' } }) });
  check('told along with the sections still to send', r.ok && r.outcome.reminder && r.outcome.removedOptions?.join() === 'Beta' && r.outcome.sections.join() === 'Two', r.error);
  const st = (await http('GET', `/api/decisions/${info.id}`, info.token)).json;
  check('what it had already written for it is kept, off the page', Object.keys(block(st, 0).perOption).join() === 'a1');
  await http('POST', `/api/decisions/${info.id}/stop`, info.token, {});
}

await tick();
stopServer?.();
console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);
