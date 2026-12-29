// Smoke test for entire views and their elements (run after `npm run build`): sections that come in parts, one element
// changed alone, and one component on its own page. Plays the developer (raw HTTP, like the page) and the agent.
// Usage: node scripts/smoke-views.mjs
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.env.REASONBOARD_NO_OPEN = '1';
delete process.env.REASONBOARD_TIMEOUT_MS;
const { runDecision, continueDecision, waitDecision } = await import('../dist/handoff.js');
const { getOrigin, stopServer } = await import('../dist/http.js');
const { ContinueDecision, DecisionRequest } = await import('../dist/schema.js');
const { getById } = await import('../dist/store.js');
const { tagsOf, nameOf } = await import('../dist/markup.js');

let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : '  -> ' + extra}`);
  if (!ok) failed++;
};
const example = JSON.parse(readFileSync(new URL('../examples/landing-view.json', import.meta.url), 'utf8'));
const tabs = example.overview[0].blocks[0].perOption;
const names = tabs.today.sections.map((x) => x.name);
const VIEW = 'decision/0.0';
/** The example with other tabs. */
const withTabs = (perOption) => ({ projectRoot: process.cwd(), ...example, overview: [{ title: 'The home page', blocks: [{ kind: 'preview', perOption }] }] });
/** Only its first section, the rest still to come. */
const firstOnly = () => withTabs({ ...tabs, today: { ...tabs.today, sections: tabs.today.sections.slice(0, 1), more: names.slice(1) } });
const problem = (perOption) => DecisionRequest.safeParse(withTabs(perOption)).error?.issues.map((i) => i.message).join(' | ') ?? '';

const origin = await getOrigin();
const quick = { sliceMs: 40, openMs: 60_000 };
/** The agent's call, through the same schema as the tool. */
const agent = (info, reply) => continueDecision(ContinueDecision.parse({ decisionId: info.id, ...reply }), quick);
const http = async (info, method, path, body) => {
  const r = await fetch(`${origin}/api/decisions/${info.id}${path}`, { method, headers: { 'x-reasonboard-token': info.token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const snap = async (info) => (await http(info, 'GET', '')).json;
const block = async (info) => (await snap(info)).request.overview[0].blocks[0].perOption;
const doc = async (info, tab, state = 0) => (await fetch(`${origin}/d/${info.id}/preview?${new URLSearchParams({ t: info.token, at: VIEW, tab, state })}`)).text();
async function open(payload) {
  let ready;
  const p = new Promise((r) => (ready = r));
  const run = runDecision(DecisionRequest.parse(payload), { ...quick, sliceMs: 0, onReady: ready });
  const info = await p;
  await run;
  return info;
}
/** What the picker sends for the `k`th element with a class: it reads the number of the element from the document. */
async function element(info, tab, cls, k = 0) {
  const own = [...(await doc(info, tab)).matchAll(/<([a-z0-9]+) data-rb-n="(\d+)"[^>]*?\sclass="([^"]*)"/g)].filter((m) => m[3].split(' ').includes(cls))[k];
  return { tab, state: 0, n: Number(own[2]), tag: own[1], cls: own[3] };
}
const target = (el, kind = 'preview') => ({ type: 'block', page: { kind: 'decision' }, section: 0, block: 0, kind, ...(el && { element: el }) });
let key = 0;
/** The developer writes, pointing at elements; the agent gets it. */
async function ask(info, text, ...els) {
  const references = els.map((el) => ({ key: String(++key), context: '[x] “y”', target: target(el) }));
  const r = await http(info, 'POST', '/messages', { text, references });
  const w = await waitDecision(info.id, quick);
  return { threadId: r.json.threadId, refs: references.map((x) => x.key), outcome: w.outcome, status: r.status };
}
const buttons = (html) => [...html.matchAll(/<button [^>]*class="btn add"[^>]*>/g)].map((m) => m[0]);

// 1. The format
{
  check('an entire view, options as changes -> accepted', problem(tabs) === '', problem(tabs));
  check('states and sections at once, or none -> rejected', problem({ ...tabs, today: { ...tabs.today, states: [{ name: 'a', html: 'x' }] } }).includes('one of them') && problem({ today: { width: 'full' } }).includes('one of them'));
  check('"more" for a component -> rejected', problem({ today: { width: 300, states: [{ name: 'a', html: 'x' }], more: ['b'] } }).includes('entire view'));
  check('two sections with a name -> rejected', problem({ today: { ...tabs.today, sections: [tabs.today.sections[0], tabs.today.sections[0]] } }).includes('its own name'));
  check('a section that today does not have, without an order -> rejected', problem({ ...tabs, warm: { sections: [{ name: 'Map', html: 'x' }] } }).includes('"Map" is not a section'));
  check('with an order -> accepted', problem({ ...tabs, warm: { sections: [{ name: 'Map', html: 'x' }], order: ['Hero', 'Map', 'Footer'] } }) === '');
  check('an order with a section that nobody sends -> rejected', problem({ ...tabs, warm: { order: ['Hero', 'Map'] } }).includes('"Map" in "order"'));
  check('states for a view -> rejected', problem({ ...tabs, warm: { states: [{ name: 'a', html: 'x' }] } }).includes('entire view in sections'));
}

// 2. In parts: the page has the first section at once, and the agent is held to the rest
{
  const info = await open(firstOnly());
  let b = await block(info);
  check('the page knows what is there and what is to come', b.today.view.sections.join() === 'Hero' && b.today.view.more.join() === names.slice(1).join() && b.today.html === undefined && !JSON.stringify(b).includes('<section'), JSON.stringify(b.today));
  check('the first section is drawn', (await doc(info, 'today')).includes('Coffee roasted') && !(await doc(info, 'today')).includes('This week'));
  const w = await waitDecision(info.id, quick);
  check('waiting with sections owed -> told to send them', w.outcome.status === 'question' && w.outcome.reminder && w.outcome.views[0].block === VIEW && w.outcome.views[0].more.length === 4);
  const none = await agent(info, {});
  check('sending nothing -> error naming the sections', !none.ok && none.error.includes('Products, Benefits, Reviews, Footer'), none.error);
  const part = (i) => ({ [i]: { sections: [tabs.today.sections[i]] } })[i];
  const wrong = async (entry, text) => {
    const r = await agent(info, { viewSections: [{ block: VIEW, ...entry }] });
    return !r.ok && r.error.includes(text) ? '' : (r.error ?? 'accepted');
  };
  const problems = [
    await wrong({ perOption: { nope: part(1) } }, 'not an option id'),
    await wrong({ data: part(1) }, 'send perOption'),
    await wrong({}, 'no sections'),
    await wrong({ block: 'decision/7.0', perOption: { today: part(1) } }, 'no preview there'),
    await wrong({ perOption: { today: { sections: [{ name: 'Products', html: '<script>x</script>' }] } } }, 'no <script>'),
    await wrong({ perOption: { today: part(1) }, more: ['Reviews'] }, 'would follow'),
  ].filter(Boolean);
  check('sections that do not fit -> error, nothing applied', !problems.length && (await block(info)).today.view.sections.length === 1, problems.join(' | '));

  const rev = b.today.rev;
  // asked while the agent draws: it comes with the reminder of what is left
  await http(info, 'POST', '/messages', { text: 'Why this order?' });
  const r = await agent(info, { viewSections: [{ block: VIEW, perOption: { today: part(1) } }] });
  b = await block(info);
  check('the next section is on the page, for every option', r.ok && b.today.view.more.join() === names.slice(2).join() && b.today.rev !== rev && (await doc(info, 'night')).includes('This week'), r.error);
  check('a question asked meanwhile arrives, with what is left', r.outcome.status === 'question' && r.outcome.questions[0]?.text === 'Why this order?' && r.outcome.views[0].more.length === 3);
  check('the sections that came are not a change to announce', (await snap(info)).edits.length === 0);
  const last = await agent(info, { answers: [{ threadId: 't1', answer: 'Because.' }], viewSections: [{ block: VIEW, perOption: { today: { sections: tabs.today.sections.slice(2, 4) } }, leftOut: ['Footer'] }] });
  b = await block(info);
  check('the rest, and one left out: nothing owed, and the page says so', last.ok && last.outcome.status === 'waiting' && !b.today.view.more.length && b.today.view.leftOut.join() === 'Footer', JSON.stringify(last.outcome ?? last.error));
  check('an option with its own order shows its sections', b.night.view.sections.join() === 'Hero,Products,Benefits', b.night.view.sections.join());

  const { threadId } = await ask(info, 'Make the reviews shorter');
  const redo = await agent(info, { answers: [{ threadId, answer: 'Done.' }], viewSections: [{ block: VIEW, threadId, perOption: { warm: { sections: [{ name: 'Reviews', html: '<p>Short.</p>' }] } } }] });
  check('a section redone in one option', redo.ok && (await doc(info, 'warm')).includes('Short.') && !(await doc(info, 'today')).includes('Short.') && (await snap(info)).edits.length === 1, redo.error);
}

// 3. One element, changed alone
{
  const info = await open(withTabs(tabs));
  const docs = async () => ({ today: await doc(info, 'today'), warm: await doc(info, 'warm'), night: await doc(info, 'night') });
  const was = await docs();
  const second = await element(info, 'warm', 'add', 1);
  const q = await ask(info, 'Change this button to teal', second);
  const at = q.outcome.questions[0].references[0].element;
  check('the agent gets the element: which option, which section', q.status === 200 && at.tab === 'warm' && at.part === 'Products' && at.open.startsWith('<button class="btn add"'), JSON.stringify(at));
  const edit = (threadId, ref, change, more = {}) => agent(info, { answers: [{ threadId, answer: 'Done.' }], editElements: [{ threadId, ref, ...change }], ...more });
  check('without its answer -> error', (await agent(info, { editElements: [{ threadId: q.threadId, ref: q.refs[0], css: 'color:red' }] })).error?.includes('send the answer'));
  check('css that closes its own rule -> rejected', !ContinueDecision.safeParse({ decisionId: info.id, editElements: [{ threadId: 't1', ref: '1', css: 'color:red}.add{color:red' }] }).success);
  check('nothing to change -> error', (await edit(q.threadId, q.refs[0], {})).error?.includes('nothing to change'));
  check('a reference that is not there -> error', (await edit(q.threadId, '99', { css: 'color:red' })).error?.includes('not an element'));
  const done = await edit(q.threadId, `#${q.refs[0]}`, { css: 'background:#0a7;&:hover{background:#085}' });
  let now = await docs();
  check('only that element has the mark, and its rule', done.ok && buttons(now.warm).map((x) => /data-rb="/.test(x)).join() === 'false,true,false' && now.warm.includes('#component [data-rb="e1"]{background:#0a7;&:hover{background:#085}}'), done.error ?? buttons(now.warm).join());
  check('the other options are as they were', now.today === was.today && now.night === was.night);
  check('the change shows in the thread', (await snap(info)).edits[0]?.threadId === q.threadId);

  const again = await ask(info, 'Rounder', await element(info, 'warm', 'add', 1));
  await edit(again.threadId, again.refs[0], { css: 'border-radius:99px' });
  now = await docs();
  check('the same element again: the same mark', buttons(now.warm).filter((x) => x.includes('data-rb="e1"')).length === 1 && now.warm.includes('[data-rb="e1"]{border-radius:99px}') && !now.warm.includes('data-rb="e2"'));

  // two references in one message; the first change adds elements before the second
  const two = await ask(info, 'Both', await element(info, 'warm', 'card', 0), await element(info, 'warm', 'add', 2));
  const both = await agent(info, {
    answers: [{ threadId: two.threadId, answer: 'Done.' }],
    editElements: [
      { threadId: two.threadId, ref: two.refs[0], html: '<li class="card"><i>New</i><i>one</i><button class="btn add">Buy</button></li>' },
      { threadId: two.threadId, ref: two.refs[1], css: 'color:gold' },
    ],
  });
  now = await docs();
  check('markup of one and color of another, in one call', both.ok && now.warm.includes('<i') && buttons(now.warm).map((x) => /data-rb="(\w+)"/.exec(x)?.[1] ?? '-').join() === '-,e1,e2', both.error ?? buttons(now.warm).join());
  const old = getById(info.id).threads[0].messages[0].references[0].element;
  check('what was pointed at before still points at it', now.warm.includes('data-rb="e1"') && old.n !== at.n, `${old.n} ${at.n}`);
  const gone = await ask(info, 'Without it', await element(info, 'warm', 'bag', 0));
  const out = await edit(gone.threadId, gone.refs[0], { html: '' });
  check('an element taken out', out.ok && (await doc(info, 'warm')).match(/class="bag"/g).length === 1, out.error);
  const lost = await edit((await ask(info, 'And again')).threadId, gone.refs[0], { css: 'color:red' });
  check('pointing at what was taken out -> error', !lost.ok, lost.error);

  // the project as it is does not change
  await agent(info, { answers: getById(info.id).threads.filter((t) => t.messages.at(-1).from === 'developer').map((t) => ({ threadId: t.id, answer: 'a' })) });
  const real = await ask(info, 'Change this', await element(info, 'today', 'cta'));
  const refused = await edit(real.threadId, real.refs[0], { css: 'color:red' });
  check('an element of "today" -> refused, with what to do', !refused.ok && refused.error.includes('project as it is'), refused.error);
  const night = await edit(real.threadId, real.refs[0], {}, { editElements: [], editBlocks: [{ threadId: real.threadId, block: VIEW, kind: 'preview', perOption: { night: { ...tabs.night, change: `${tabs.night.change}.cta{color:gold}` } } }] });
  check('the whole block can still be changed', night.ok && (await doc(info, 'night')).includes('.cta{color:gold}'), night.error);
  const stale = await ask(info, 'x', { tab: 'warm', state: 0, n: 3, tag: 'video', cls: 'nope' });
  check('an element that is not there: the question goes through, pointing at the block', stale.status === 200 && !stale.outcome.questions[0].references[0].element && stale.outcome.questions[0].references[0].target.kind === 'preview');
  check('a malformed element -> 400', (await http(info, 'POST', '/messages', { text: 'x', references: [{ key: '9', context: 'c', target: target({ tab: 'warm', n: 'x' }) }] })).status === 400);
}

// 4. One component on its own
{
  const info = await open(withTabs(tabs));
  const url = (id, token = info.token) => fetch(`${origin}/d/${info.id}/focus/${id}?t=${token}`);
  const cta = target(await element(info, 'warm', 'buy'));
  const { type, ...own } = cta;
  check('its page is not there before', (await url('f1')).status === 404);
  const r = await http(info, 'POST', '/focus', { target: own });
  const same = await http(info, 'POST', '/focus', { target: own });
  check('opened, and once', r.status === 200 && r.json.focusId === 'f1' && same.json.focusId === 'f1' && (await snap(info)).focuses.length === 1, JSON.stringify(r.json));
  const page = await url('f1');
  check('its page: the same policy as the others, and only with the token', page.status === 200 && (await page.text()).includes('/assets/focus.js') && page.headers.get('content-security-policy').includes("default-src 'none'") && (await url('f1', 'x')).status === 404 && (await url('f2')).status === 404);
  check('a target that is not an element -> 400', (await http(info, 'POST', '/focus', { target: { ...own, element: undefined } })).status === 400 && (await http(info, 'POST', '/focus', { target: { ...own, kind: 'table' } })).status === 400);
  check('one that is gone -> 409', (await http(info, 'POST', '/focus', { target: { ...own, element: { ...own.element, cls: 'x', tag: 'p' } } })).status === 409);

  const got = await waitDecision(info.id, quick);
  const f = got.outcome.focuses?.[0];
  check('the agent is told', f?.focusId === 'f1' && f.title === 'Shop from $14' && f.source.startsWith('<button class="btn buy"'), JSON.stringify(got.outcome));
  const st = (await snap(info)).focuses[0];
  check('it shows where the server found it', st.tabs.warm.status === 'there' && st.from === 'warm' && f.unmatched.every((x) => st.tabs[x].status === 'finding') && f.found.every((x) => st.tabs[x].status === 'there'));
  const send = (entry) => agent(info, { focusViews: [{ focusId: 'f1', ...entry }] });
  check('a tag that is not there, or a tab -> error', (await send({ perOption: { night: { find: '<nav class="x">' } } })).error?.includes('no element') && (await send({ perOption: { nope: { note: 'x' } } })).error?.includes('not a tab') && (await send({ perOption: { night: { find: '<li class="card">' } } })).error?.includes('3 times'));
  const full = await send({ title: 'Main button', perOption: { today: { find: '<button class="btn cta" type="button">', note: 'An outline' }, night: { missing: true } } });
  const after = (await snap(info)).focuses[0];
  check('completed: title, notes, and where it is not', full.ok && full.outcome.status === 'waiting' && after.ready && after.title === 'Main button' && after.tabs.today.status === 'there' && after.tabs.today.note === 'An outline' && after.tabs.night.status === 'missing', full.error ?? JSON.stringify(after));

  // asked for in the discussion
  const card = await ask(info, "Let's focus on this component", await element(info, 'today', 'card', 1));
  const viaAgent = await agent(info, { answers: [{ threadId: card.threadId, answer: 'Open.' }], focusViews: [{ threadId: card.threadId, ref: card.refs[0], title: 'Product card' }] });
  const f2 = (await snap(info)).focuses[1];
  check('the agent opens one: found in every option, tied to the question', viaAgent.ok && f2.id === 'f2' && f2.threadId === card.threadId && f2.ready && Object.values(f2.tabs).every((x) => x.status === 'there') && f2.block === VIEW, viaAgent.error ?? JSON.stringify(f2));
  check('without a question -> error', (await agent(info, { focusViews: [{ title: 'x' }] })).error?.includes('give focusId'));

  // a change asked for on its page shows in the view, and the page follows it
  const from = { tab: 'night', state: f2.tabs.night.state, n: f2.tabs.night.n, tag: 'li', cls: 'card' };
  const m = await http(info, 'POST', '/messages', { text: 'Darker', focus: 'f2', page: { kind: 'decision' }, references: [{ key: '77', context: 'c', target: target(from) }] });
  const heard = await waitDecision(info.id, quick);
  check('a message from its page says so', heard.outcome.questions[0].focus === 'f2');
  const dark = await agent(info, { answers: [{ threadId: m.json.threadId, answer: 'Done.' }], editElements: [{ threadId: m.json.threadId, ref: '77', html: '<li class="card is-dark"><b>x</b></li>' }] });
  const f3 = (await snap(info)).focuses[1];
  const at = [...(await doc(info, 'night')).matchAll(/<li data-rb-n="(\d+)"[^>]*is-dark/g)].map((x) => Number(x[1]));
  check('changed there: the view has it, and it is still the one shown', dark.ok && f3.tabs.night.status === 'there' && f3.tabs.night.n === at[0], dark.error ?? `${JSON.stringify(f3.tabs.night)} ${at}`);
}

// 4b. A change asked for on the page of one component, in several options at once
{
  const info = await open(withTabs(tabs));
  const docs = async () => ({ today: await doc(info, 'today'), warm: await doc(info, 'warm'), night: await doc(info, 'night') });
  const cards = (html) => [...html.matchAll(/<li data-rb-n="\d+"[^>]*?>[\s\S]*?<\/li>/g)].map((m) => m[0].replace(/ data-rb-n="\d+"/g, ''));
  const { type, ...own } = target(await element(info, 'warm', 'card', 1));
  await http(info, 'POST', '/focus', { target: own });
  await waitDecision(info.id, quick);
  /** Written on its tab, without pointing at anything. */
  const askThere = async (text, focus = 'f1') => {
    const r = await http(info, 'POST', '/messages', { text, focus, page: { kind: 'decision' } });
    await waitDecision(info.id, quick);
    return r.json.threadId;
  };
  const reply = (threadId, entry, more = {}) => agent(info, { answers: [{ threadId, answer: 'Done.' }], editElements: [{ threadId, ...entry }], ...more });
  const was = await docs();
  const t = await askThere('Suggest other texts for each option');
  const html = (text, cls = 'card') => ({ html: `<li class="${cls}"><b>${text}</b></li>` });
  const says = async (name, entry, text) => {
    const r = await reply(t, entry);
    check(name, !r.ok && r.error.includes(text), r.error);
  };
  await says('neither ref nor focusId -> error', { css: 'color:red' }, 'give ref');
  await says('both -> error', { ref: '1', focusId: 'f1', perOption: { warm: html('x') } }, 'give ref');
  await says('a component that is not there -> error', { focusId: 'f9', perOption: { warm: html('x') } }, 'no component');
  await says('without saying where -> error', { focusId: 'f1', css: 'color:red' }, 'in which options');
  await says('an option that is not there -> error', { focusId: 'f1', perOption: { nope: html('x') } }, 'not a tab');
  await says('nothing to change in one -> error', { focusId: 'f1', perOption: { warm: {} } }, 'nothing to change');
  await says('"today" -> refused', { focusId: 'f1', perOption: { today: html('x') } }, 'project as it is');
  await says('perOption for a reference -> error', { ref: '1', perOption: { warm: html('x') } }, 'goes with focusId');
  await says('an image the project does not have -> error', { focusId: 'f1', perOption: { warm: { html: '<li class="card"><img src="nope/none.png"></li>' } } }, 'none.png');
  check('one that fails changes nothing', JSON.stringify(await docs()) === JSON.stringify(was));

  const done = await reply(t, { focusId: 'f1', perOption: { warm: html('Warm words'), night: html('Night words', 'tile') } }, { focusViews: [{ focusId: 'f1', perOption: { night: { note: 'Shorter' } } }] });
  let now = await docs();
  const only = (tab, text) => cards(now[tab]).length === cards(was[tab]).length && cards(now[tab]).every((x, i) => (i === 1 ? x.includes(text) : x === cards(was[tab])[i]));
  check('each option gets its own, and only that component changes', done.ok && only('warm', 'Warm words') && only('night', 'Night words') && now.today === was.today, done.error ?? cards(now.night).join());
  let s = await snap(info);
  const shown = (tab) => now[tab].includes(`<li data-rb-n="${s.focuses[0].tabs[tab].n}"`) && cards(now[tab].slice(now[tab].indexOf(`<li data-rb-n="${s.focuses[0].tabs[tab].n}"`)))[0];
  check('its page still shows it, even with another class, and with its new note', shown('warm').includes('Warm words') && shown('night').includes('Night words') && s.focuses[0].tabs.night.note === 'Shorter', JSON.stringify(s.focuses[0].tabs));
  check('one note in the thread', s.edits.length === 1 && s.edits[0].threadId === t);

  const again = await reply(await askThere('Other colors'), { focusId: 'f1', perOption: { warm: { css: 'color:teal' }, night: { css: 'color:gold' } } });
  now = await docs();
  s = await snap(info);
  check('and again, with css', again.ok && /data-rb="e\d+"[^>]*><b>Warm words/.test(shown('warm').replace(/ data-rb-n="\d+"/g, '')) && now.warm.includes('{color:teal}') && now.night.includes('{color:gold}') && !now.warm.includes('{color:gold}'), again.error ?? shown('warm'));

  // asked before the agent said where it is in the others: it says so and changes it in one call
  const { type: _, ...hero } = target(await element(info, 'warm', 'split-in'));
  const id = (await http(info, 'POST', '/focus', { target: hero })).json.focusId;
  const early = await askThere('Suggest other texts', id);
  const words = (text) => ({ html: `<div class="wrap"><h1>${text}</h1></div>` });
  const change = { focusId: id, perOption: { warm: words('Taste it'), night: words('Wake up') } };
  const lost = await reply(early, change);
  check('where it has not been found yet -> error, with what to do', !lost.ok && lost.error.includes('focusViews'), lost.error);
  const wrap = { find: '<div class="wrap">' };
  const both = await reply(early, change, { focusViews: [{ focusId: id, perOption: { today: wrap, night: wrap } }] });
  now = await docs();
  check('found and changed in one call', both.ok && now.warm.includes('Taste it') && now.night.includes('Wake up') && !now.today.includes('Wake up'), both.error);
  const without = await askThere('Take it out of one', id);
  await reply(without, { focusId: id, perOption: { night: { html: '' } } });
  const after = (await snap(info)).focuses[1].tabs;
  check('taken out of one option: its page says so, and it cannot change there', after.night.status === 'missing' && after.warm.status === 'there' && (await reply(await askThere('x', id), { focusId: id, perOption: { night: words('x') } })).error?.includes('does not have'), JSON.stringify(after));
}

// 4c. What was on screen when they wrote
{
  const T = (perOption) => ({ kind: 'text', perOption });
  const words = Object.fromEntries(['today', 'warm', 'night'].map((k) => [k, { markdown: k }]));
  const info = await open({ ...withTabs(tabs), overview: [...withTabs(tabs).overview, { title: 'Words', blocks: [T(words)] }] });
  const send = (screen) => http(info, 'POST', '/messages', { text: 'Shorter', page: { kind: 'decision' }, screen });
  const r = await send([{ at: 'decision/1.0', tab: 'night' }, { at: 'comparison' }, { at: VIEW, tab: 'nope', dark: true }, { at: 'dive:warm/0.0' }]);
  const { screen } = (await waitDecision(info.id, quick)).outcome.questions[0];
  check('the agent gets it: the tab of a block, and how a mockup was seen', r.status === 200 && screen.length === 3 && screen[0].block.sectionTitle === 'Words' && screen[0].tab === 'night' && screen[1].part === 'comparison' && screen[2].dark && !screen[2].tab, JSON.stringify(screen));
  check('the pages do not get it back', !('screen' in (await snap(info)).threads[0].messages[0]));
  check('a malformed one -> 400', (await send([{ at: '../x' }])).status === 400 && (await send('x')).status === 400);
  const { mapPlaces } = await import('../dist/edits.js');
  mapPlaces(getById(info.id), (p) => (p.section === 1 ? { ...p, section: 2 } : undefined));
  const kept = getById(info.id).threads[0].messages[0].screen;
  check('it follows its block when the page changes', kept.length === 2 && kept[0].block.section === 2 && kept[1].part === 'comparison', JSON.stringify(kept));

  // a component drawn in states: the agent is told that a change is for the one shown
  const { otherStates } = await import('../dist/focus.js');
  const card = JSON.parse(readFileSync(new URL('../examples/product-card-design.json', import.meta.url), 'utf8'));
  const inStates = await open({ projectRoot: process.cwd(), ...card });
  const d = getById(inStates.id);
  const [tab] = card.options.map((o) => o.id);
  const html = await doc(inStates, tab);
  const [, name, n, cls] = /<([a-z0-9]+) data-rb-n="(\d+)"[^>]*?\sclass="([^"]*)"/.exec(html);
  const { type, ...own } = target({ tab, state: 0, n: Number(n), tag: name, cls });
  await http(inStates, 'POST', '/focus', { target: own });
  const { states } = (await block(inStates))[tab];
  check('the other states of a component', d.focuses.length === 1 && otherStates(d, d.focuses[0]).join() === states.slice(1).map((s) => s.name).join() && states.length > 1, JSON.stringify(otherStates(d, d.focuses[0])));
}

// 5. A component in states, and a mockup without tabs (a deep dive)
{
  const card = JSON.parse(readFileSync(new URL('../examples/product-card-design.json', import.meta.url), 'utf8'));
  const info = await open({ projectRoot: process.cwd(), ...card });
  const [a, b] = card.options.map((o) => o.id);
  await http(info, 'POST', '/dives', { optionId: a });
  await waitDecision(info.id, quick);
  const data = { width: 300, css: '', states: [{ name: 'Default', html: '<b class="x">one</b><b class="x">two</b>' }] };
  await agent(info, { deepDives: [{ optionId: a, benefits: ['b'], sections: [{ title: 'Look', blocks: [{ kind: 'preview', data }] }] }] });
  const ref = { key: '500', context: 'c', target: { type: 'block', page: { kind: 'dive', optionId: a }, section: 0, block: 0, kind: 'preview', element: { tab: '', state: 0, n: 1, tag: 'b', cls: 'x' } } };
  const r = await http(info, 'POST', '/messages', { text: 'Red', page: { kind: 'dive', optionId: a }, references: [ref] });
  await waitDecision(info.id, quick);
  const ok = await agent(info, { answers: [{ threadId: r.json.threadId, answer: 'a' }], editElements: [{ threadId: r.json.threadId, ref: '500', css: 'color:red' }] });
  const html = await (await fetch(`${origin}/d/${info.id}/preview?${new URLSearchParams({ t: info.token, at: `dive:${a}/0.0`, tab: '', state: 0 })}`)).text();
  check('an element of a deep dive mockup', ok.ok && /<b[^>]*>one<\/b><b[^>]*data-rb="e1"[^>]*>two/.test(html) && !/data-rb="e1"[^>]*>one/.test(html), ok.error ?? html.slice(-200));
  const sections = await agent(info, { viewSections: [{ block: 'decision/0.0', perOption: { [b]: { change: 'b{}' } } }] });
  check('sections for a component -> error', !sections.ok && sections.error.includes('not an entire view'), sections.error);
}

// 6. The HTML reader
{
  const names = (html) => tagsOf(html).map((t) => t.name).join();
  check('comments, quotes and raw text do not confuse it', names('<!-- <p> --><a title="a > b"><br><img src=x>t</a><textarea><b></textarea><i/>') === 'a,br,img,textarea,i', names('<!-- <p> --><a title="a > b"><br><img src=x>t</a><textarea><b></textarea><i/>'));
  check('a component is named by its text, its heading or its class', nameOf('<button class="x"> Buy <b>now</b></button>') === 'Buy now' && nameOf(`<li><h3>Huila</h3><p>${'word '.repeat(20)}</p></li>`) === 'Huila' && nameOf(`<ul class="grid big"><li><h3>A</h3></li><li><h3>B</h3>${'word '.repeat(20)}</li></ul>`) === 'grid');
}

// 7. What the agent reads, through the real server
{
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url))], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, REASONBOARD_NO_OPEN: '1', REASONBOARD_WAIT_SLICE_MS: '300' } });
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (c) => {
    buf += c;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const msg = JSON.parse(buf.slice(0, i));
      waiting.get(msg.id)?.(msg.result ?? msg.error);
    }
  });
  let id = 0;
  const call = (method, params) => new Promise((r) => (waiting.set(++id, r), child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)));
  const tool = async (name, args) => (await call('tools/call', { name, arguments: args })).content.map((c) => c.text).join('\n');
  await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const opened = await tool('request_decision', firstOnly());
  const [, base, decisionId, token] = /Decision view: (http:\/\/[^/]+)\/d\/(\w+)\?t=(\S+)/.exec(opened) ?? [];
  check('opened: the link, and the rest of the view before any waiting', !!token && opened.includes('REST OF THE VIEW') && opened.includes('"Products", "Benefits", "Reviews", "Footer"') && opened.includes('viewSections'), opened);
  const rest = await tool('continue_decision', { decisionId, viewSections: [{ block: VIEW, perOption: { today: { sections: tabs.today.sections.slice(1) } } }] });
  check('all there: nothing more is asked for', !rest.includes('REST OF THE VIEW'), rest);
  const post = (path, body) => fetch(`${base}/api/decisions/${decisionId}${path}`, { method: 'POST', headers: { 'x-reasonboard-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const html = await (await fetch(`${base}/d/${decisionId}/preview?${new URLSearchParams({ t: token, at: VIEW, tab: 'warm', state: 0 })}`)).text();
  const el = { tab: 'warm', state: 0, n: Number(/<button data-rb-n="(\d+)" class="btn buy"/.exec(html)[1]), tag: 'button', cls: 'btn buy' };
  await post('/messages', { text: 'Reference: #1\nGreen', references: [{ key: '1', context: '[Hero] “Shop”', target: target(el) }] });
  const question = await tool('wait_decision', { decisionId });
  check('the question has the element, and how to change only it', question.includes('<element ref="#1"><button class="btn buy" type="button">Shop from $14</button></element>') && question.includes('option "Warm and direct" (warm), "Hero"') && question.includes('editElements') && question.includes('focusViews') && !question.includes('<current'), question);
  await tool('continue_decision', { decisionId, answers: [{ threadId: 't1', answer: 'Done.' }], editElements: [{ threadId: 't1', ref: '1', css: 'background:green' }] });
  const { type, ...own } = target(el);
  await post('/focus', { target: own });
  const focus = await tool('wait_decision', { decisionId });
  check('a component on its own: what to send', focus.includes('COMPONENTS ON THEIR OWN') && focus.includes('[focusId: f1]') && focus.includes('focusViews') && focus.includes('The page shows it in: "today", "warm", "night"'), focus);
  check('how to tell a change from a question, once', question.split('WHAT THEY MEAN').length === 2 && question.includes('how would it look with') && question.includes('- AN ANSWER: why'), question);
  check('no word of its tab before it is asked on it', !question.includes('ASKED ON THE TAB') && !focus.includes('ASKED ON THE TAB'));
  await tool('continue_decision', { decisionId, focusViews: [{ focusId: 'f1', perOption: {} }] });
  await post('/messages', { text: 'How would it look bigger?', focus: 'f1', page: { kind: 'decision' }, screen: [{ at: VIEW, phone: true, dark: true }] });
  const there = await tool('wait_decision', { decisionId });
  check('asked on its tab: its markup in every option, how to change it in several, and how they were looking at it', there.includes('ASKED ON THE TAB OF ONE COMPONENT') && there.includes('Shop from $14</button></component>') && ['today', 'warm', 'night'].every((x) => new RegExp(`(in="[^"]*|is not in: .*)\\b${x}\\b`).test(there)) && there.includes('"focusId":"f1","perOption"') && there.includes('(f1), seen in: phone width, dark theme') && there.includes(`in its block (${VIEW})`), there);
  const bigger = await tool('continue_decision', { decisionId, answers: [{ threadId: 't2', answer: 'Bigger.' }], editElements: [{ threadId: 't2', focusId: 'f1', perOption: { warm: { css: 'font-size:2em;.dark &{color:gold}@media(max-width:600px){font-size:3em}' } } }] });
  const styled = await (await fetch(`${base}/d/${decisionId}/preview?${new URLSearchParams({ t: token, at: VIEW, tab: 'warm', state: 0 })}`)).text();
  check('its css can be for the dark theme and the phone alone', styled.includes('{font-size:2em;.dark &{color:gold}@media(max-width:600px){font-size:3em}}'), bigger);
  await post('/messages', { text: 'Make this shorter', page: { kind: 'decision' }, screen: [{ at: 'options' }, { at: VIEW, phone: true }, { at: 'decision/9.0' }] });
  const seen = await tool('wait_decision', { decisionId });
  check('asked on the page without pointing: what was on screen, without what is not there', seen.includes('asked on: the decision page · on screen: the option cards; decision/0.0 preview "The home page" (phone width)\n'), seen);
  child.kill();
}

await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
