// Smoke test for entire views and their elements (run after `npm run build`): sections that come in parts, one element
// changed alone, and the Component focus page. Plays the developer (raw HTTP, like the page) and the agent.
// Usage: node scripts/smoke-views.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.REASONBOARD_NO_OPEN = '1';
delete process.env.REASONBOARD_TIMEOUT_MS;
const { prepareRequest, runDecision, continueDecision, waitDecision } = await import('../dist/handoff.js');
const { getOrigin, stopServer } = await import('../dist/http.js');
const { ContinueDecision, DecisionInput, DecisionRequest } = await import('../dist/schema.js');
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

// 2b. What cannot run or load in a mockup: recreated and listed, or named as not drawn
{
  const map = { name: 'Store map', why: 'Google Maps draws it with a script' };
  const [hero, products, ...others] = tabs.today.sections;
  const today = { ...tabs.today, sections: [hero, { ...products, simulated: [map] }], more: others.map((x) => x.name) };
  check('an iframe -> told to put a stand-in and list it', problem({ ...tabs, today: { ...tabs.today, sections: [{ name: 'Hero', html: '<iframe></iframe>' }] } }).includes('"simulated"'));
  check('a simulated one without its reason -> rejected', problem({ ...tabs, today: { ...today, sections: [{ ...hero, simulated: [{ name: 'Map' }] }] } }) !== '');
  const info = await open(withTabs({ ...tabs, today, warm: { change: '.x{}' }, night: { sections: [{ ...products, html: '<p>None.</p>' }] } }));
  let b = await block(info);
  check('the page knows what is simulated, why and where', JSON.stringify(b.today.simulated) === JSON.stringify([{ ...map, in: products.name }]), JSON.stringify(b.today.simulated));
  check('an option that keeps that section has it; one with its own section does not', b.warm.simulated.length === 1 && b.night.simulated.length === 0);
  const r = await agent(info, { viewSections: [{ block: VIEW, perOption: { today: { sections: [{ ...others[0], simulated: [{ name: 'Rating widget', why: 'It comes from a service' }] }] } }, leftOut: others.slice(1).map((x) => x.name) }] });
  b = await block(info);
  check('one simulated in a later section joins the list, next to what is not drawn', r.ok && b.today.simulated.map((x) => x.name).join() === 'Store map,Rating widget' && b.today.view.leftOut.length === others.length - 1, r.error);
  const el = await element(info, 'warm', 'add');
  const q = await ask(info, 'Teal', el);
  const e = await agent(info, { answers: [{ threadId: q.threadId, answer: 'Done.' }], editElements: [{ threadId: q.threadId, ref: q.refs[0], css: 'color:teal' }] });
  check('an element changed in that section: still listed', e.ok && (await block(info)).warm.simulated.some((x) => x.name === 'Store map'), e.error);

  // the page has no text in French: the agent writes the warning
  const inFrench = (simulated, language = 'fr') => prepareRequest(DecisionRequest.parse({ ...withTabs({ today: { ...tabs.today, sections: [{ ...hero, simulated }], more: ['Footer'] } }), language }));
  const warning = 'Certaines parties sont simulées.';
  const asked = await inFrench([map]);
  check('a language without a catalog and no warning -> asked for it, with the sentence', !asked.ok && asked.error.includes('"fr"') && asked.error.includes('Some parts are simulated'), asked.error);
  const all = await Promise.all([inFrench([{ ...map, warning }]), inFrench([map], 'es-MX'), inFrench([map], 'en-GB')]);
  check('with it, or in a language the page has -> accepted', all.every((x) => x.ok), all.map((x) => x.error).join(' | '));
  const fr = await open(all[0].request);
  const later = (simulated) => agent(fr, { viewSections: [{ block: VIEW, perOption: { today: { sections: [{ name: 'Footer', html: '<p>x</p>', simulated }] } } }] });
  const refused = await later([map]);
  check('in a later section too: asked for it, nothing applied', !refused.ok && refused.error.includes('"warning"') && (await block(fr)).today.view.sections.length === 1, refused.error);
  const sent = await later([{ ...map, warning }]);
  check('the page gets the warning', sent.ok && (await block(fr)).today.simulated.every((x) => x.warning === warning), sent.error);

  const states = [{ name: 'Default', html: '<p>Pay</p>', simulated: [{ name: 'Card field', why: 'The payment service draws it' }] }, { name: 'Error', html: '<p>No</p>' }];
  const pay = await open(withTabs({ today: { width: 300, states, leftOut: ['Fraud badge'] }, warm: { change: 'p{color:red}' } }));
  b = await block(pay);
  check('a component too: simulated, and not drawn', [b.today, b.warm].every((x) => x.simulated[0]?.in === 'Default' && x.leftOut.join() === 'Fraud badge'), JSON.stringify(b));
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

// 4. Component focus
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

  // a change asked for on its page and saved shows in the view, and the page follows it
  const from = { tab: 'night', state: f2.tabs.night.state, n: f2.tabs.night.n, tag: 'li', cls: 'card' };
  const m = await http(info, 'POST', '/messages', { text: 'Darker', focus: 'f2', page: { kind: 'decision' }, references: [{ key: '77', context: 'c', target: target(from) }] });
  const heard = await waitDecision(info.id, quick);
  check('a message from its page says so', heard.outcome.questions[0].focus === 'f2');
  const dark = await agent(info, { answers: [{ threadId: m.json.threadId, answer: 'Done.' }], editElements: [{ threadId: m.json.threadId, ref: '77', html: '<li class="card is-dark"><b>x</b></li>' }] });
  await http(info, 'POST', '/tab', { focusId: 'f2', do: { action: 'save-draft', in: 'all' } });
  const f3 = (await snap(info)).focuses[1];
  const at = [...(await doc(info, 'night')).matchAll(/<li data-rb-n="(\d+)"[^>]*is-dark/g)].map((x) => Number(x[1]));
  check('changed there: the view has it, and it is still the one shown', dark.ok && f3.tabs.night.status === 'there' && f3.tabs.night.n === at[0], dark.error ?? `${JSON.stringify(f3.tabs.night)} ${at}`);
}

// 4b. A change asked for on the Component focus page, in several options at once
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

  // what is asked for there is a draft of that page, until it is saved or discarded
  const act = (body, focusId = 'f1') => http(info, 'POST', '/tab', { focusId, do: body });
  const save = (focusId = 'f1', scope = 'all') => act({ action: 'save-draft', in: scope }, focusId);
  const there = async (tab, id = 'f1') => ((await fetch(`${origin}/d/${info.id}/preview?${new URLSearchParams({ t: info.token, at: `${id}@draft`, tab, state: 0 })}`)).text());
  check('nothing to save or discard yet -> 409', (await save()).status === 409 && (await act({ action: 'discard-draft' })).status === 409);
  const block = await agent(info, { answers: [{ threadId: t, answer: 'x' }], viewSections: [{ threadId: t, block: VIEW, perOption: { warm: { change: 'body{color:red}' } } }] });
  check('the main mockups cannot change from there -> error, with what to do', !block.ok && block.error.includes('draft') && block.error.includes('"focusId":"f1"'), block.error);
  const tried = await reply(t, { focusId: 'f1', perOption: { warm: html('Tried'), night: html('Tried too') } }, { focusViews: [{ focusId: 'f1', perOption: { night: { note: 'A try' } } }] });
  let page = (await snap(info)).focuses[0];
  check('a change there is a draft: only its page has it', tried.ok && JSON.stringify(await docs()) === JSON.stringify(was) && Object.keys(page.drafts).join() === 'warm,night' && page.tabs.night.note === 'A try' && (await there('warm')).includes('Tried') && !(await snap(info)).edits.length, tried.error ?? JSON.stringify(page));
  const inner = /<b data-rb-n="(\d+)"[^>]*>Tried</.exec(await there('warm'))[1];
  const r2 = await http(info, 'POST', '/messages', { text: 'Reference: #9\nRed', focus: 'f1', page: { kind: 'decision' }, references: [{ key: '9', context: 'c', target: target({ tab: 'warm', state: 0, n: Number(inner), tag: 'b', cls: '' }) }] });
  await waitDecision(info.id, quick);
  const red = await reply(r2.json.threadId, { ref: '9', css: 'color:crimson' });
  check('pointing at something inside a draft changes only that, in the draft', red.ok && /<b data-rb-n="\d+" data-rb="f1-1">Tried/.test(await there('warm')) && (await there('warm')).includes('[data-rb="f1-1"]{color:crimson}') && !(await docs()).warm.includes('crimson'), red.error ?? (await there('warm')));
  await save('f1', ['warm']);
  page = (await snap(info)).focuses[0];
  let mid = await docs();
  check('saved in the option they picked, and dropped in the other', mid.warm.includes('Tried') && mid.warm.includes('crimson') && mid.night === was.night && !Object.keys(page.drafts).length && page.tabs.night.note !== 'A try', JSON.stringify(Object.keys(page.drafts)));
  await reply(await askThere('Again'), { focusId: 'f1', perOption: { night: html('Tried again') } });
  const back = (await snap(info)).focuses[0];
  check('the next change is a draft again', Object.keys(back.drafts).join() === 'night' && (await there('night')).includes('Tried again'));
  await act({ action: 'discard-draft' });
  page = (await snap(info)).focuses[0];
  check('discarded: as the main option has it', !Object.keys(page.drafts).length && page.tabs.night.note !== 'A try' && (await docs()).night === was.night);

  const t2 = await askThere('Other words');
  const done = await reply(t2, { focusId: 'f1', perOption: { warm: html('Warm words'), night: html('Night words', 'tile') } }, { focusViews: [{ focusId: 'f1', perOption: { night: { note: 'Shorter' } } }] });
  await save();
  let now = await docs();
  const only = (tab, text) => cards(now[tab]).length === cards(was[tab]).length && cards(now[tab]).every((x, i) => (i === 1 ? x.includes(text) : x === cards(was[tab])[i]));
  check('each option gets its own, and only that component changes', done.ok && only('warm', 'Warm words') && only('night', 'Night words') && now.today === was.today, done.error ?? cards(now.night).join());
  let s = await snap(info);
  const shown = (tab) => now[tab].includes(`<li data-rb-n="${s.focuses[0].tabs[tab].n}"`) && cards(now[tab].slice(now[tab].indexOf(`<li data-rb-n="${s.focuses[0].tabs[tab].n}"`)))[0];
  check('its page still shows it, even with another class, and with its new note', shown('warm').includes('Warm words') && shown('night').includes('Night words') && s.focuses[0].tabs.night.note === 'Shorter', JSON.stringify(s.focuses[0].tabs));
  check('one note in the thread', s.edits.length === 2 && s.edits[1].threadId === t2);

  const again = await reply(await askThere('Other colors'), { focusId: 'f1', perOption: { warm: { css: 'color:teal' }, night: { css: 'color:gold' } } });
  await save();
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
  await save(id);
  now = await docs();
  check('found and changed in one call', both.ok && now.warm.includes('Taste it') && now.night.includes('Wake up') && !now.today.includes('Wake up'), both.error);
  const without = await askThere('Take it out of one', id);
  await reply(without, { focusId: id, perOption: { night: { html: '' } } });
  await save(id);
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

// 4d. A tab with a decision of its own: asked about, sent, chosen, carried out while the main decision is open
{
  const info = await open(withTabs(tabs));
  const { type, ...own } = target(await element(info, 'warm', 'card', 1));
  await http(info, 'POST', '/focus', { target: own });
  await waitDecision(info.id, quick);
  await agent(info, { focusViews: [{ focusId: 'f1', perOption: {} }] });
  const tab = (body, focusId = 'f1') => http(info, 'POST', '/tab', { focusId, do: body });
  const askThere = async (text) => {
    const r = await http(info, 'POST', '/messages', { text, focus: 'f1', page: { kind: 'decision' }, screen: [{ at: VIEW, tab: 'warm' }] });
    await waitDecision(info.id, quick);
    return r.json.threadId;
  };
  const say = (threadId, entry) => agent(info, { ...(threadId ? { answers: [{ threadId, answer: 'Done.' }] } : {}), tabDecisions: [{ focusId: 'f1', ...(threadId ? { threadId } : {}), ...entry }] });
  const f = async () => (await snap(info)).focuses[0];
  const fonts = {
    title: 'Choose the font of the card',
    options: [
      { id: 'georgia', name: 'Georgia', summary: 'A serif', pros: ['Classic'], cons: ['Old'], css: 'font-family:Georgia,serif' },
      { id: 'mono', name: 'Mono', summary: 'A mono', css: 'font-family:monospace', perOption: { night: { html: '<li class="card is-mono"><b>Mono at night</b></li>' } } },
    ],
    criteria: [{ name: 'Readability', scores: { georgia: { score: 5 }, mono: { score: 2, note: 'Wide' } } }],
    recommendation: { optionId: 'georgia', rationale: 'Easy to read' },
    more: [], // its blocks: 4f
  };
  const was = JSON.stringify([await doc(info, 'today'), await doc(info, 'warm'), await doc(info, 'night')]);

  // the question
  const t1 = await askThere('What fonts could work here?');
  check('asking without the answer to a question -> error', (await say(null, { ask: 'its font' })).error?.includes('threadId'));
  check('two things in one -> error', (await say(t1, { ask: 'its font', blocked: 'x' })).error?.includes('one thing'));
  const asked = await say(t1, { ask: 'the font of this card' });
  let now = await f();
  check('the page asks, and nothing changes until they answer', asked.ok && now.asks.length === 1 && now.asks[0].answer === null && now.asks[0].threadId === t1 && now.about === null && now.preparing === null, asked.error ?? JSON.stringify(now));
  await tab({ action: 'answer', answer: 'no' });
  check('no: the tab stays, and the agent is not woken', (await f()).asks[0].answer === 'no' && (await f()).about === null && (await waitDecision(info.id, quick)).outcome.status === 'waiting');
  check('answered already -> 409', (await tab({ action: 'answer', answer: 'yes' })).status === 409);
  const again = await say(await askThere('And which font is more modern?'), { ask: 'The font of this card' });
  check('the same question is not asked again', again.warnings?.some((w) => w.includes('already said no')) && (await f()).asks.length === 1, JSON.stringify(again.warnings));
  await say(await askThere('Other fonts?'), { ask: 'its typeface' });
  await tab({ action: 'answer', answer: 'yes' });
  const yes = (await waitDecision(info.id, quick)).outcome;
  check('yes: the agent is asked for the options, and the page says that they are coming', yes.switches.length === 1 && yes.switches[0].subject === 'its typeface' && (await f()).preparing === 'its typeface', JSON.stringify(yes.switches));
  check('and it cannot wait without sending them', (await waitDecision(info.id, quick)).outcome.reminder === true && (await agent(info, {})).error?.includes('its typeface'));

  // the options
  const wrong = async (name, entry, text) => {
    const r = await say(null, { ...fonts, ...entry });
    check(name, !r.ok && r.error.includes(text), r.error);
  };
  const [g, m] = fonts.options;
  await wrong('one option -> error', { options: [g], criteria: [] }, 'from 2 to 6');
  await wrong('the id of a main option -> error', { options: [g, { ...m, id: 'warm' }], criteria: [] }, 'is taken');
  await wrong('an option that changes nothing -> error', { options: [g, { id: 'x', name: 'X', summary: 'x' }], criteria: [] }, 'nothing to see');
  await wrong('a change in an option that is not there -> error', { options: [g, { ...m, perOption: { nope: { css: 'color:red' } } }] }, 'not a tab');
  await wrong('scores of another option -> error', { criteria: [{ name: 'x', scores: { nope: { score: 1 } } }] }, 'not one of its options');
  await wrong('a file the project does not have -> error', { styles: '@font-face{font-family:X;src:url(nope/none.woff2)}' }, 'none.woff2');
  await wrong('a file of an option -> error', { options: [g, { ...m, css: 'background:url(nope/other.png)' }] }, 'other.png');
  const refused = (o) => !ContinueDecision.safeParse({ decisionId: info.id, tabDecisions: [{ focusId: 'f1', ...fonts, options: [g, { ...m, ...o }] }] }).success;
  check('css that would leave its rule, or the style, and scripts -> refused', refused({ css: 'color:red}*{color:red' }) && refused({ css: 'color:red;/*</style>*/' }) && refused({ css: 'background:url(https://x.io/a.png)' }) && refused({ html: '<script>1</script>' }) && !refused({}));
  const sent = await say(null, fonts);
  now = await f();
  check('the tab is about that now', sent.ok && now.about.id === 'f1.1' && now.about.title === fonts.title && now.preparing === null && now.about.options.map((o) => o.id).join() === 'georgia,mono' && !('css' in now.about.options[0]) && now.decisions.length === 1, sent.error ?? JSON.stringify(now));
  check('seen in every main option that has it, first the one it was opened from', Object.keys(now.about.bases).join() === 'today,warm,night' && now.about.base === 'warm', JSON.stringify(now.about.bases));
  const own1 = async (base, id) => (await fetch(`${origin}/d/${info.id}/preview?${new URLSearchParams({ t: info.token, at: `f1.1@${base}`, tab: id, state: 0 })}`)).text();
  const cardIn = (html, n) => new RegExp(`<li data-rb-n="${n}"[^>]*>`).exec(html)?.[0] ?? '';
  const warm = await own1('warm', 'georgia');
  check('drawn on that component alone, where the page looks for it', warm.includes('{font-family:Georgia,serif}') && cardIn(warm, now.about.bases.warm.n).includes('data-rb="tab"') && warm.match(/<[^>]* data-rb="tab"/g).length === 1);
  check('and another way where it says so', (await own1('night', 'mono')).includes('Mono at night') && cardIn(await own1('night', 'mono'), now.about.bases.night.n).includes('is-mono') && !(await own1('today', 'mono')).includes('Mono at night'));
  check('what is not there -> 404', (await fetch(`${origin}/d/${info.id}/preview?${new URLSearchParams({ t: info.token, at: 'f1.1@nope', tab: 'mono', state: 0 })}`)).status === 404 && (await fetch(`${origin}/d/${info.id}/preview?${new URLSearchParams({ t: info.token, at: 'f1.1@warm', tab: 'nope', state: 0 })}`)).status === 404);
  check('the main mockups stay as they were', JSON.stringify([await doc(info, 'today'), await doc(info, 'warm'), await doc(info, 'night')]) === was);

  // changed, left and gone back to
  const revs = now.about.bases.warm.revs;
  const patched = await say(await askThere('Make Georgia bigger'), { options: [{ id: 'georgia', css: 'font-family:Georgia,serif;font-size:2em' }] });
  now = await f();
  check('one option changed: the rest stays, and only its mockup loads again', patched.ok && now.about.options[0].summary === 'A serif' && now.about.bases.warm.revs.georgia !== revs.georgia && now.about.bases.warm.revs.mono === revs.mono, patched.error);
  await tab({ action: 'show', id: null });
  check('back to the main options, and to these again', (await f()).about === null && (await f()).decisions.length === 1 && (await tab({ action: 'show', id: 'f1.1' })).status === 200 && (await f()).about.id === 'f1.1');

  // chosen
  check('malformed, unknown or elsewhere -> refused', (await tab({ action: 'x' })).status === 400 && (await tab({ action: 'choose', id: 'f1.1', optionId: 'nope', base: 'warm', in: 'all' })).status === 409 && (await tab({ action: 'choose', id: 'f1.1', optionId: 'mono', base: 'nope', in: 'all' })).status === 409 && (await tab({ action: 'drop', id: 'f1.1', optionId: 'mono' })).status === 409 && (await tab({ action: 'save', id: 'f1.1', optionId: 'mono', in: [] })).status === 400 && (await tab({ action: 'save', id: 'f1.1', optionId: 'mono', in: ['today'] })).status === 409 && (await tab({ action: 'show', id: null }, 'f9')).status === 400);
  await tab({ action: 'choose', id: 'f1.1', optionId: 'georgia', base: 'warm', in: 'all' });
  check('chosen while the agent is busy: it waits its turn, and can change', (await f()).about.choice.status === 'queued' && (await tab({ action: 'choose', id: 'f1.1', optionId: 'mono', base: 'night', in: 'all' })).status === 200);
  const todo = (await waitDecision(info.id, quick)).outcome;
  check('the agent gets it, as seen in which option, and the main decision is open', todo.choices.length === 1 && todo.choices[0].choice.optionId === 'mono' && todo.choices[0].choice.base === 'night' && (await f()).about.choice.status === 'working' && (await snap(info)).status === 'pending', JSON.stringify(todo));
  check('another one meanwhile -> 409', (await tab({ action: 'choose', id: 'f1.1', optionId: 'georgia', base: 'warm', in: 'all' })).status === 409);
  check('it says how it went before it waits again', (await waitDecision(info.id, quick)).outcome.choices?.length === 1);
  await say(null, { blocked: 'The card is not in the project.' });
  now = await f();
  const whole = (optionId, id = 'f1.1') => http(info, 'POST', '/submit', { optionId, tab: { focusId: 'f1', id } });
  check('it needs nearly all of the main option: the page offers that one, and nothing smaller', now.about.choice.main?.id === 'night' && now.about.choice.least === null && (await tab({ action: 'least', id: 'f1.1' })).status === 409, JSON.stringify(now.about.choice));
  check('"apply all of" another option, or for nothing -> 409, and the decision stays open', (await whole('warm')).status === 409 && (await whole('night', 'f1.2')).status === 409 && (await snap(info)).status === 'pending');
  check('it could not be done alone: the page says why, and they decide', now.about.choice.status === 'blocked' && now.about.choice.reason === 'The card is not in the project.' && (await tab({ action: 'save', id: 'f1.1', optionId: 'mono', in: ['night'] })).status === 200 && (await f()).about.choice === null && (await f()).about.saved[0].in.join() === 'night');
  await tab({ action: 'choose', id: 'f1.1', optionId: 'georgia', base: 'warm', in: 'all' });
  await waitDecision(info.id, quick);
  check('"least" without "blocked" -> error', (await say(null, { least: 'x' })).error?.includes('goes with "blocked"'));
  await say(null, { blocked: 'There is no grid.', least: 'Adds the grid only.' });
  check('what the least would be reaches the page', (await f()).about.choice.least === 'Adds the grid only.' && (await f()).about.choice.main.id === 'warm');
  const least = await tab({ action: 'least', id: 'f1.1' });
  const only = (await waitDecision(info.id, quick)).outcome;
  check('only what it needs: back to the agent as that, with the main decision open', least.status === 200 && only.choices[0]?.choice.only === 'Adds the grid only.' && only.choices[0].choice.optionId === 'georgia' && (await snap(info)).status === 'pending', JSON.stringify(only));
  check('it cannot ask the same again', (await say(null, { blocked: 'x', least: 'y' })).error?.includes('already said yes'));
  check('not part of the main options until it is applied', !(await doc(info, 'warm')).includes('data-rb="f1.1"'));
  const applied = await say(null, { applied: { files: ['app/card.tsx'] } });
  const list = (await snap(info)).tabChoices;
  check('applied: the files, on the tab and on the main page', applied.ok && applied.outcome.refreshes?.length === 1 && (await f()).about.choice.status === 'applied' && list.length === 1 && list[0].files.join() === 'app/card.tsx' && list[0].baseName === example.options[0].name && list[0].name === 'Georgia' && list[0].in === 'all', JSON.stringify(list));
  check('the mockups are not changed by that: they come from the code, and the agent is asked for them', !(await doc(info, 'warm')).includes('data-rb="f1.1"') && (await doc(info, 'today')) === JSON.parse(was)[0] && (await doc(info, 'night')).includes('Mono at night'));
  await agent(info, { editBlocks: [{ block: VIEW, kind: 'preview', perOption: { today: { ...tabs.today, css: `${tabs.today.css}.card{font-family:Georgia}` } } }], updatedMockups: { requestId: 'u1' } });
  check('up to date: every main option has it, in place of what was saved', (await doc(info, 'warm')).includes('.card{font-family:Georgia}') && !(await doc(info, 'night')).includes('Mono at night'));
  check('as it was applied: nothing to choose again', (await f()).about.choice.changed === false);
  await say(await askThere('Smaller'), { options: [{ id: 'georgia', css: 'font-family:Georgia,serif;font-size:1em' }] });
  check('changed after it was applied: the page says so, to choose it again', (await f()).about.choice.changed === true && (await f()).about.choice.status === 'applied');
  check('nothing to report twice -> error', (await say(null, { applied: { files: [] } })).error?.includes('no choice'));

  // decided while the agent was at it: what it reports still counts
  await tab({ action: 'choose', id: 'f1.1', optionId: 'mono', base: 'today', in: 'all' });
  await waitDecision(info.id, quick);
  await http(info, 'POST', '/submit', { optionId: 'night' });
  const late = await say(null, { applied: { files: ['app/other.tsx'] } });
  check('decided meanwhile: it is noted as applied', late.ok && late.outcome.status === 'decided' && (await snap(info)).tabChoices[0].status === 'applied', late.error);
  check('closed: nothing else can be chosen', (await tab({ action: 'choose', id: 'f1.1', optionId: 'mono', base: 'warm', in: 'all' })).status === 409);
}

// 4e. Saved instead of applied: part of the main options the developer picks, drawn over what the agent sent
{
  const info = await open(withTabs(tabs));
  const { type, ...own } = target(await element(info, 'warm', 'card', 1));
  await http(info, 'POST', '/focus', { target: own });
  await waitDecision(info.id, quick);
  await agent(info, { focusViews: [{ focusId: 'f1', perOption: {} }] });
  const tab = (body, focusId = 'f1') => http(info, 'POST', '/tab', { focusId, do: body });
  const f = async (i = 0) => (await snap(info)).focuses[i];
  const decide = async (title, options, focusId = 'f1') => {
    const r = await http(info, 'POST', '/messages', { text: title, focus: focusId, page: { kind: 'decision' }, screen: [] });
    await waitDecision(info.id, quick);
    return agent(info, { answers: [{ threadId: r.json.threadId, answer: 'Done.' }], tabDecisions: [{ focusId, threadId: r.json.threadId, title, more: [], options: options.map((o) => ({ name: o.id, summary: o.id, ...o })) }] });
  };
  const at = async (base, id, own = 'f1.1') => (await fetch(`${origin}/d/${info.id}/preview?${new URLSearchParams({ t: info.token, at: `${own}@${base}`, tab: id, state: 0 })}`)).text();
  const [today, warm, night] = [await doc(info, 'today'), await doc(info, 'warm'), await doc(info, 'night')];
  const revs = async () => Object.fromEntries(Object.entries(await block(info)).map(([k, m]) => [k, m.rev]));
  const before = await revs();
  const sent = JSON.stringify(getById(info.id).request.overview);
  await decide('Choose the font', [{ id: 'serif', css: 'font-family:serif' }, { id: 'short', html: '<li class="card short"><b>Short</b></li>' }]);
  check('the main options it can go in, not today', (await f()).about.scope.join() === 'warm,night');

  // some, all, moved and taken out
  await tab({ action: 'save', id: 'f1.1', optionId: 'serif', in: ['warm'] });
  let now = await revs();
  check('saved in one: its mockup has it and loads again, the others stay', (await doc(info, 'warm')).includes('[data-rb="f1.1"]{font-family:serif}') && (await doc(info, 'night')) === night && (await doc(info, 'today')) === today && now.warm !== before.warm && now.night === before.night, JSON.stringify([before, now]));
  check('the agent has nothing to do for it, and what it sent is as it was', (await waitDecision(info.id, quick)).outcome.status === 'waiting' && JSON.stringify(getById(info.id).request.overview) === sent);
  check('the tab still compares with the component without it', !(await at('warm', 'now')).includes('font-family:serif') && (await at('warm', 'serif')).includes('font-family:serif'));
  check('the page lists it, and where it is', (await snap(info)).tabChoices.map((x) => `${x.name} ${x.status} ${x.in}`).join() === `serif saved ${example.options[0].name}`);
  await tab({ action: 'save', id: 'f1.1', optionId: 'short', in: ['night'] });
  check('another one in another option: each has its own', (await doc(info, 'night')).includes('<b data-rb-n=') && (await doc(info, 'night')).includes('>Short</b>') && (await doc(info, 'warm')).includes('font-family:serif') && (await f()).about.saved.length === 2);

  // the markup that was saved is shorter: what comes after it has other numbers on the page
  const { type: _, ...after } = target(await element(info, 'night', 'card', 2));
  await http(info, 'POST', '/focus', { target: after });
  const second = (await waitDecision(info.id, quick)).outcome.focuses?.[0];
  const third = await element({ ...info }, 'warm', 'card', 2);
  check('pointing at what comes after it still finds the right one', second?.focusId === 'f2' && second.source.includes('Antigua') && second.from.open === '<li class="card">' && (await f(1)).tabs.night.n === after.element.n && (await f(1)).tabs.warm.n === third.n, JSON.stringify([second, third, (await f(1)).tabs]));
  await agent(info, { focusViews: [{ focusId: 'f2', perOption: {} }] });

  // a second decision on the same component goes on top; the agent changes it after that
  await decide('Choose the color', [{ id: 'red', css: 'color:red' }, { id: 'blue', css: 'color:blue' }]);
  check('the next decision of the tab is seen with what was saved', (await at('warm', 'now', 'f1.2')).includes('font-family:serif') && (await at('warm', 'red', 'f1.2')).includes('color:red'));
  await tab({ action: 'save', id: 'f1.2', optionId: 'red', in: 'all' });
  const both = await doc(info, 'warm');
  check('both are part of the option', both.includes('font-family:serif') && both.includes('color:red') && (await doc(info, 'night')).includes('color:red'));
  await http(info, 'POST', '/tab', { focusId: 'f1', do: { action: 'show', id: null } });
  const q = await http(info, 'POST', '/messages', { text: 'Make it green', focus: 'f1', page: { kind: 'decision' }, screen: [] });
  await waitDecision(info.id, quick);
  await agent(info, { answers: [{ threadId: q.json.threadId, answer: 'x' }], editElements: [{ threadId: q.json.threadId, focusId: 'f1', perOption: { warm: { css: 'color:green' }, night: { html: '<li class="card"><b>Night again</b></li>' } } }] });
  check('until it is saved, the main options stay as they were', (await doc(info, 'warm')) === both);
  await tab({ action: 'save-draft', in: 'all' });
  const green = await doc(info, 'warm');
  check('changed by the agent after that: the last one wins', green.lastIndexOf('color:green') > green.lastIndexOf('color:red') && (await doc(info, 'night')).includes('Night again') && !(await doc(info, 'night')).includes('>Short</b>'));

  // an option that comes later
  await http(info, 'POST', '/options', { name: 'Third' });
  const asked = (await waitDecision(info.id, quick)).outcome.newOptions?.[0];
  const base = example.options[0];
  const added = asked && (await agent(info, { weighedOptions: [{ requestId: asked.requestId, optionId: 'third' }], revise: { addOptions: [{ ...base, id: 'third', name: 'Third' }] }, editBlocks: [{ block: VIEW, kind: 'preview', perOption: { third: { change: 'body{color:navy}' } } }] }));
  const third2 = await doc(info, 'third');
  check('an option added later has what was saved in all, and only that', added?.ok && third2.includes('color:red') && !third2.includes('font-family:serif'), added?.error ?? JSON.stringify(asked));

  // taken out
  await tab({ action: 'drop', id: 'f1.2', optionId: 'red' });
  await tab({ action: 'drop', id: 'f1.1', optionId: 'serif' });
  await tab({ action: 'drop', id: 'f1.1', optionId: 'short' });
  check('taken out: gone from the main options', !(await doc(info, 'warm')).includes('data-rb="f1') && !(await doc(info, 'third')).includes('color:red') && (await snap(info)).tabChoices.length === 0 && (await tab({ action: 'drop', id: 'f1.1', optionId: 'short' })).status === 409);
  await http(info, 'POST', '/submit', { optionId: 'warm' });
}

// 4e2. The mockups follow the code: after something is applied, and when the developer asks because they changed it
{
  const root = mkdtempSync(join(tmpdir(), 'reasonboard-code-'));
  const put = (rel, text) => writeFileSync(join(root, rel), text);
  const css = '.site{display:flex}.lang{color:#111}';
  const html = (button, extra = '') => `<header class="site">\n<b class="brand">Tueste</b>${extra}\n${button}\n</header>\n`;
  const english = '<button class="lang">English</button>';
  put('header.css', css);
  put('header.html', html(english));
  put('theme.ts', 'export const ink = "#111"');
  const today = { width: 'full', css: [{ file: 'header.css' }, '.brand{color:#111}'], sources: ['theme.ts', 'nope.ts'], states: [{ name: 'Default', html: { file: 'header.html' } }] };
  const own = { change: '.site{gap:9px}', states: [{ name: 'Default', html: html(english, '<i>new</i>') }] };
  const options = ['current', 'dark', 'own'].map((id) => ({ ...example.options[0], id, name: id, scores: [] }));
  const payload = { projectRoot: root, title: 'Choose the header', context: 'x', options, recommendation: { optionId: 'dark', rationale: 'x' }, overview: [{ title: 'The header', blocks: [{ kind: 'preview', perOption: { today, current: {}, dark: { change: '.site{background:#111}' }, own } }] }] };
  const start = async () => {
    const ready = await prepareRequest(DecisionInput.parse(payload));
    if (!ready.ok) throw new Error(ready.error);
    let info;
    await runDecision(ready.request, { ...quick, sliceMs: 0, projectRoot: ready.root, sources: ready.sources, onReady: (x) => (info = x) });
    return { info, ready };
  };
  const { info, ready } = await start();
  check('the files of the mockups are known, also the ones only named', Object.keys(ready.sources ?? {}).sort().join() === 'header.css,header.html,theme.ts' && ready.notes.some((n) => n.includes('nope.ts')), JSON.stringify([ready.sources, ready.notes]));
  const update = (body = {}) => http(info, 'POST', '/mockups', body);
  const state = async () => (await snap(info)).mockupUpdate;
  const got = async () => (await waitDecision(info.id, quick)).outcome;
  const block0 = (perOption) => [{ block: VIEW, kind: 'preview', perOption }];
  const same = async () => Object.entries(await block(info)).filter(([, m]) => m.same).map(([k]) => k).join();

  check('nothing changed: the page says so, and the agent hears nothing', (await update()).json.status === 'unchanged' && (await state()).status === null && (await got()).status === 'waiting');
  check('malformed -> 400', (await update({ force: 'x' })).status === 400 && (await update({ x: 1 })).status === 400);
  check('without the token -> 404', (await http({ ...info, token: 'x' }, 'POST', '/mockups', {})).status === 404);
  put('header.html', html(english).replace(/\n/g, '\r\n'));
  check('other line endings are no change', (await update()).json.status === 'unchanged');
  put('header.html', html(english));
  await update({ force: true });
  const all = (await got()).refreshes;
  check('"check everything anyway": all of it, with no file to blame', all.length === 1 && all[0].full && !all[0].files.length && all[0].requestId === 'u1' && (await state()).status === 'working', JSON.stringify(all));
  check('it cannot be left there', (await agent(info, {})).error?.includes('mockups to bring up to date') && (await got()).refreshes[0].again === true);
  check('an update that nobody asked for -> error', (await agent(info, { updatedMockups: { requestId: 'u7' } })).error?.includes('unknown requestId'));
  await agent(info, { updatedMockups: { requestId: 'u1' } });
  check('nothing to draw again: said, and over', (await state()).status === null && (await state()).last.drew === false);
  check('a preview without a question, and without an update -> error', (await agent(info, { editBlocks: block0({ today }) })).error?.includes('threadId'));

  // they changed the code: only what changed, and the options follow
  put('theme.ts', 'export const ink = "#222"');
  put('header.html', html(english, '<em>New</em>'));
  check('changed: the agent is asked', (await update()).json.status === 'asked' && (await state()).status === 'queued');
  const changed = (await got()).refreshes[0];
  check('with the files that did, and only those', !changed.full && changed.files.sort().join() === 'header.html,theme.ts', JSON.stringify(changed));
  check('pressed again meanwhile: nothing new for the agent', (await update()).json.status === 'asked' && (await state()).status === 'working');
  const was = await block(info);
  put('header.css', css.replace('#111', '#333')); // while the agent is at it
  await update();
  const more = await agent(info, { editBlocks: block0({ today }), updatedMockups: { requestId: 'u2' } });
  check('changed again meanwhile: that one is not over, and it goes on with the rest', more.warnings?.some((w) => w.includes('u3')) && more.outcome.refreshes[0].requestId === 'u3' && more.outcome.refreshes[0].files.includes('header.css') && (await state()).status === 'working', JSON.stringify([more.warnings, more.outcome]));
  const now = await block(info);
  check('today is the code, and the options that only change it follow', now.today.rev !== was.today.rev && now.dark.rev !== was.dark.rev && (await doc(info, 'dark')).includes('New') && (await doc(info, 'dark')).includes('#333'));
  check('the one with its own copy stays until the agent changes it', !(await doc(info, 'own')).includes('New'));
  await agent(info, { editBlocks: block0({ own: { change: '.site{gap:9px}' } }), updatedMockups: { requestId: 'u3', note: 'A word more' } });
  check('over: what it says of it, and nothing has changed since', (await state()).last.note === 'A word more' && (await state()).last.drew && (await update()).json.status === 'unchanged');
  check('the option that is as today is one with it', (await same()) === 'current');

  // the case it was made for: a change applied from a Component focus page
  const button = target(await element(info, 'dark', 'lang'));
  const { type, ...place } = button;
  await http(info, 'POST', '/focus', { target: place });
  await waitDecision(info.id, quick);
  await agent(info, { focusViews: [{ focusId: 'f1', perOption: {} }] });
  const tab = (body) => http(info, 'POST', '/tab', { focusId: 'f1', do: body });
  const f = async () => (await snap(info)).focuses[0];
  const at = async (base, id) => (await fetch(`${origin}/d/${info.id}/preview?${new URLSearchParams({ t: info.token, at: `f1.1@${base}`, tab: id, state: 0 })}`)).text();
  const r = await http(info, 'POST', '/messages', { text: 'compare toggles', focus: 'f1', page: { kind: 'decision' }, screen: [] });
  await waitDecision(info.id, quick);
  const toggle = '<div class="toggle"><b>EN</b><i>ES</i></div>';
  const sent = await agent(info, {
    answers: [{ threadId: r.json.threadId, answer: 'x' }],
    tabDecisions: [{ focusId: 'f1', threadId: r.json.threadId, title: 'Choose the switch', more: [], options: [{ id: 'toggle', name: 'Toggle', summary: 'x', perOption: { dark: { html: toggle }, own: { html: toggle }, today: { html: toggle } } }, { id: 'flag', name: 'Flag', summary: 'x', perOption: { dark: { css: 'color:gold' } } }] }],
  });
  check('an option that says nothing for some of them: the agent is told', sent.warnings?.some((w) => w.includes('"flag" on') && w.includes('"own"') && !w.includes('"toggle"')), JSON.stringify(sent.warnings));

  // saved: the same change in all may not split the one that looks like today
  await tab({ action: 'save', id: 'f1.1', optionId: 'toggle', in: 'all' });
  check('saved in all: the option that looks like today has it too, as today would', (await doc(info, 'current')).includes('class="toggle"') && (await same()) === '');
  await tab({ action: 'drop', id: 'f1.1', optionId: 'toggle' });
  await tab({ action: 'save', id: 'f1.1', optionId: 'flag', in: 'all' });
  check('one that changes nothing there: still one with today', (await same()) === 'current' && (await doc(info, 'dark')).includes('color:gold'));

  await tab({ action: 'choose', id: 'f1.1', optionId: 'toggle', base: 'dark', in: 'all' });
  await waitDecision(info.id, quick);
  const before = await at('dark', 'now');
  put('header.html', html('<div class="toggle"><b>EN</b><i>ES</i></div>', '<em>New</em>'));
  const applied = await agent(info, { tabDecisions: [{ focusId: 'f1', applied: { files: ['./header.html', 'switch.ts'] } }] });
  const asks = applied.outcome.refreshes?.[0];
  check('applied: the agent is asked at once for the mockups, with what it did and where', applied.outcome.status === 'question' && asks?.done[0].includes('"Toggle"') && asks.files.join() === 'header.html,switch.ts' && !asks.full, JSON.stringify(applied.error ?? applied.outcome.refreshes));
  check('until they are there, they stay as they were', (await doc(info, 'dark')).includes('color:gold') && (await doc(info, 'today')).includes('English') && (await state()).status === 'working');
  const chosen = (await snap(info)).tabChoices;
  check('it is in the project, so in every option, and what was saved before gave way', chosen.length === 1 && chosen[0].status === 'applied' && chosen[0].in === 'all' && !(await f()).about.saved.length && (await f()).about.inProject === 'toggle', JSON.stringify(chosen));
  check('and it is not to be taken out as something saved', (await tab({ action: 'drop', id: 'f1.1', optionId: 'toggle' })).status === 409 && (await tab({ action: 'drop', id: 'f1.1', optionId: 'flag' })).status === 409);
  const done = await agent(info, { editBlocks: block0({ today }), updatedMockups: { requestId: asks.requestId } });
  check('drawn from the code: today, and every option once', done.outcome?.status === 'waiting' && (await Promise.all(['today', 'current', 'dark', 'own'].map((x) => doc(info, x)))).every((x) => x.split('class="toggle"').length === 2 && !x.includes('English') && !x.includes('color:gold')), done.error);
  check('no two that look the same', (await same()) === 'current');
  const page = await f();
  check('the tab still compares with how it was before', (await at('dark', 'now')) === before && before.includes('English') && (await at('dark', 'flag')).includes('English') && page.about.choice.status === 'applied' && !page.about.choice.changed);
  check('the component is found under its new tag, without asking', page.ready && ['today', 'dark', 'own'].every((x) => page.tabs[x].status === 'there') && page.tabs.dark.n === Number(/<div data-rb-n="(\d+)" class="toggle"/.exec(await doc(info, 'dark'))[1]), JSON.stringify(page.tabs));

  // saved after that, over the code as it is now, and lost when the code takes the component out
  await tab({ action: 'save', id: 'f1.1', optionId: 'flag', in: ['dark'] });
  check('saved later: over the new one', (await doc(info, 'dark')).includes('color:gold') && (await snap(info)).tabChoices.map((x) => x.status).join() === 'applied,saved');
  put('header.html', html(''));
  await update();
  const gone = (await got()).refreshes[0];
  const out = await agent(info, { editBlocks: block0({ today }), updatedMockups: { requestId: gone.requestId } });
  check('not found any more: the agent is asked where it is', out.outcome.focuses?.[0]?.unmatched.includes('dark') && !(await state()).unplaced.length, out.error ?? JSON.stringify(out.outcome));
  await agent(info, { focusViews: [{ focusId: 'f1', perOption: Object.fromEntries(['today', 'current', 'dark', 'own'].map((x) => [x, { missing: true }])) }] });
  const lost = (await state()).unplaced;
  check('it is nowhere: the page says what they saved and does not show', lost.length === 1 && lost[0].name === 'Flag' && lost[0].options.join() === 'dark', JSON.stringify(lost));
  await http(info, 'POST', '/submit', { optionId: 'dark' });
  check('decided: nothing to update', (await update()).status === 409);

  // the same elements in a list: the one that was, by its place among them
  const { findAgain } = await import('../dist/markup.js');
  const li = '<li class="card"><b>x</b></li>';
  const loc = { tab: 'a', part: 'p', n: 3, open: '<li class="card">' };
  check('found again among others like it, by its place', findAgain(`<ul>${li}${li}${li}</ul>`, `<ul><li class="card"><b>x</b><i>n</i></li>${li}${li}</ul>`, loc)?.n === 4);
  check('one more, or one less: not guessed', findAgain(`<ul>${li}${li}${li}</ul>`, `<ul>${li}${li}</ul>`, loc) === undefined);
  rmSync(root, { recursive: true, force: true });
}

// 4f. The blocks that assess what a tab is about now: chosen for it, after its options, and like those of any other page
{
  const info = await open(withTabs(tabs));
  const { type, ...own } = target(await element(info, 'warm', 'card', 1));
  await http(info, 'POST', '/focus', { target: own });
  await waitDecision(info.id, quick);
  await agent(info, { focusViews: [{ focusId: 'f1', perOption: {} }] });
  const ask = async (text, more = {}) => {
    const r = await http(info, 'POST', '/messages', { text, focus: 'f1', page: { kind: 'decision' }, ...more });
    return { threadId: r.json.threadId, got: (await waitDecision(info.id, quick)).outcome, status: r.status };
  };
  const about = async () => (await snap(info)).focuses[0].about;
  const send = (entry, rest = {}) => agent(info, { tabDecisions: [{ focusId: 'f1', ...entry }], ...rest });
  const option = (id) => ({ id, name: id, summary: id, css: `font-family:${id}` });
  const size = (after) => [{ label: 'Font files', unit: 'KB', today: 0, after, better: 'lower' }];
  const loads = { title: 'What loads', blocks: [{ kind: 'metrics', perOption: { serif: size(0), mono: size(40) } }] };
  const risks = { title: 'Risks', blocks: [{ kind: 'risks', data: [{ risk: 'It blinks', likelihood: 'low', impact: 'low' }] }] };

  // the options first, then the blocks
  const first = await ask('Let us compare fonts');
  const opened = await agent(info, { answers: [{ threadId: first.threadId, answer: 'x' }], tabDecisions: [{ focusId: 'f1', threadId: first.threadId, title: 'Choose the font', options: [option('serif'), option('mono')] }] });
  check('options without blocks: they show, and the blocks are asked for', opened.ok && opened.outcome.reminder && opened.outcome.tabBlocks?.[0]?.id === 'f1.1' && (await about()).coming.join() === '' && (await about()).coming.length === 1 && (await about()).sections.length === 0, opened.error ?? JSON.stringify(opened.outcome));
  check('and it cannot wait without them', (await agent(info, {})).error?.includes('the blocks for the tab f1'));
  await send({ more: ['What loads', 'Risks'] });
  check('the page says which are coming', (await about()).coming.join() === 'What loads,Risks');

  const wrong = async (name, sections, text) => {
    const r = await send({ sections });
    check(name, !r.ok && r.error.includes(text), r.error);
  };
  await wrong('a tab of a main option -> error', [{ title: 'x', blocks: [{ kind: 'metrics', perOption: { warm: size(1) } }] }], '"warm" is not an option id');
  await wrong('data of another shape -> error, with the format', [{ title: 'x', blocks: [{ kind: 'metrics', data: { nope: 1 } }] }], 'numbers today vs with this option');
  await wrong('what the page draws already -> error', [{ title: 'x', blocks: [{ kind: 'comparison' }] }], 'no "comparison" here');
  await wrong('a mockup -> error', [{ title: 'x', blocks: [{ kind: 'preview', data: {} }] }], 'no "preview" here');
  await wrong('too many blocks -> error', [1, 2, 3].map((i) => ({ title: `x${i}`, blocks: Array(3).fill(risks.blocks[0]) })), 'at most');

  const part = await send({ sections: [loads] });
  check('one section: the other one is still to come', part.ok && part.outcome.tabBlocks?.[0]?.more.join() === 'Risks' && (await about()).sections.length === 1 && (await about()).coming.join() === 'Risks', part.error);
  await http(info, 'POST', '/tab', { focusId: 'f1', do: { action: 'show', id: null } });
  const rest = await send({ sections: [risks] });
  check('the rest does not bring them back from the main options', rest.ok && rest.outcome.status === 'waiting' && (await about()) === null);
  await http(info, 'POST', '/tab', { focusId: 'f1', do: { action: 'show', id: 'f1.1' } });
  check('all there when they go back, and the main page has none of it', (await about()).sections.map((s) => s.title).join() === 'What loads,Risks' && (await about()).coming.length === 0 && !JSON.stringify((await snap(info)).request.overview).includes('Font files'));

  // changed in place, where they point
  const at = { page: { kind: 'tab', id: 'f1.1' }, section: 0, block: 0, kind: 'metrics' };
  const point = await ask('Reference: #1\nFix it', { references: [{ key: '1', context: '[What loads] “40”', target: { type: 'block', ...at } }], screen: [{ at: VIEW, tab: 'warm' }, { at: 'tab:f1.1/0.0', tab: 'mono' }, { at: 'tab:f1.1/1.0', tab: 'warm' }] });
  const [{ references, screen } = {}] = point.got.questions ?? [];
  check('pointing at one of them, and what was on screen', point.status === 200 && references?.[0].target?.sectionTitle === 'What loads' && screen.map((x) => x.tab).join() === 'warm,mono,', JSON.stringify(point));
  const edited = await agent(info, { answers: [{ threadId: point.threadId, answer: 'x' }], editBlocks: [{ threadId: point.threadId, block: 'tab:f1.1/0.0', kind: 'metrics', perOption: { mono: size(30) } }] });
  check('edited in place: only that tab', edited.ok && (await about()).sections[0].blocks[0].perOption.mono[0].after === 30 && (await about()).sections[0].blocks[0].perOption.serif[0].after === 0 && (await snap(info)).edits.at(-1).block === 'tab:f1.1/0.0', edited.error);

  // what the developer adds and takes off
  const items = (body) => http(info, 'POST', '/block-items', body);
  const added = await items({ action: 'add', target: at, text: 'Delay' });
  const [item] = (await waitDecision(info.id, quick)).outcome.newItems ?? [];
  check('a metric added there: the agent is told the tabs it needs', added.status === 200 && item?.tabs.join() === 'serif,mono' && item.at.page.id === 'f1.1', JSON.stringify([added, item]));
  const delay = (after) => ({ label: 'Delay', unit: 'ms', after, better: 'lower' });
  check('a tab missing -> error', (await agent(info, { blockItems: [{ requestId: item.requestId, perOption: { mono: delay(9) } }] })).error?.includes('missing serif'));
  // with the decision of the tab in the same call
  const filled = await send({ options: [{ id: 'mono', summary: 'Changed' }] }, { blockItems: [{ requestId: item.requestId, perOption: { serif: delay(0), mono: delay(9) } }] });
  const shown = await snap(info);
  check('it arrives in that block', filled.ok && shown.blockItems[0].status === 'added' && shown.blockItems[0].page.id === 'f1.1' && shown.focuses[0].about.options[1].summary === 'Changed', filled.error);
  check('taken off, and put back', (await items({ action: 'remove', target: at, label: 'Font files' })).status === 200 && (await snap(info)).removedItems[0].page.id === 'f1.1' && (await items({ action: 'restore', target: at, label: 'Font files' })).status === 200 && (await snap(info)).removedItems.length === 0);

  // a section again, and an option that comes later
  await agent(info, { tabDecisions: [{ focusId: 'f1', sections: [{ ...loads, title: 'what loads' }, { title: 'Licence', blocks: [{ kind: 'risks', data: [{ risk: 'Paid', likelihood: 'low', impact: 'high' }] }] }] }] });
  check('a section with the same title takes its place, and keeps what they added', (await about()).sections.map((s) => s.title).join() === 'what loads,Risks,Licence' && (await snap(info)).blockItems[0]?.status === 'added');
  const third = await ask('Add Georgia');
  const late = await agent(info, { answers: [{ threadId: third.threadId, answer: 'x' }], tabDecisions: [{ focusId: 'f1', threadId: third.threadId, options: [option('georgia')] }] });
  check('a new option: the agent hears which blocks lack it', late.ok && late.warnings.some((w) => w.includes('tab:f1.1/0.0 (metrics)') && w.includes('"georgia"')), JSON.stringify(late.warnings));
  const fill = (tab) => agent(info, { editBlocks: [{ block: 'tab:f1.1/0.0', kind: 'metrics', perOption: { [tab]: size(5) } }] });
  check('and gives it its tab, without a question; a change to another one needs it', (await fill('mono')).error?.includes('threadId') && (await fill('georgia')).ok && (await about()).sections[0].blocks[0].perOption.georgia[0].after === 5);

  // another subject has blocks of its own
  const other = await ask('And its colors?');
  const colors = await agent(info, { answers: [{ threadId: other.threadId, answer: 'x' }], tabDecisions: [{ focusId: 'f1', threadId: other.threadId, title: 'Choose the color', options: [option('red'), option('blue')], more: ['Contrast'] }] });
  check('another subject: none of the blocks of the one before', colors.ok && (await about()).id === 'f1.2' && (await about()).sections.length === 0 && (await about()).coming.join() === 'Contrast', colors.error);
  check('no longer needed: nothing is asked for', (await send({ more: [] })).outcome?.status === 'waiting' && (await about()).coming.length === 0);
  await http(info, 'POST', '/tab', { focusId: 'f1', do: { action: 'show', id: 'f1.1' } });
  check('each keeps its own', (await about()).sections.length === 3);
  await http(info, 'POST', '/submit', { optionId: 'warm' });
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
  check('opened: the link, and the rest of the view before any waiting', !!token && opened.includes('REST OF THE VIEW') && opened.includes('"Products", "Benefits", "Reviews", "Footer"') && opened.includes('viewSections') && opened.includes('"simulated"'), opened);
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
  check('no word of its tab before it is asked on it', !question.includes('ASKED ON THE COMPONENT FOCUS') && !focus.includes('ASKED ON THE COMPONENT FOCUS'));
  await tool('continue_decision', { decisionId, focusViews: [{ focusId: 'f1', perOption: {} }] });
  await post('/messages', { text: 'How would it look bigger?', focus: 'f1', page: { kind: 'decision' }, screen: [{ at: VIEW, phone: true, dark: true }] });
  const there = await tool('wait_decision', { decisionId });
  check('asked on its tab: its markup in every option, how to change it in several, and how they were looking at it', there.includes('ASKED ON THE COMPONENT FOCUS PAGE') && there.includes('Shop from $14</button></component>') && ['today', 'warm', 'night'].every((x) => new RegExp(`(in="[^"]*|is not in: .*)\\b${x}\\b`).test(there)) && there.includes('"focusId":"f1","perOption"') && there.includes('(f1), seen in: phone width, dark theme') && there.includes('DRAFT that only this page shows'), there);
  const bigger = await tool('continue_decision', { decisionId, answers: [{ threadId: 't2', answer: 'Bigger.' }], editElements: [{ threadId: 't2', focusId: 'f1', perOption: { warm: { css: 'font-size:2em;.dark &{color:gold}@media(max-width:600px){font-size:3em}' } } }] });
  await post('/tab', { focusId: 'f1', do: { action: 'save-draft', in: 'all' } });
  const styled = await (await fetch(`${base}/d/${decisionId}/preview?${new URLSearchParams({ t: token, at: VIEW, tab: 'warm', state: 0 })}`)).text();
  check('its css can be for the dark theme and the phone alone', styled.includes('{font-size:2em;.dark &{color:gold}@media(max-width:600px){font-size:3em}}'), bigger);
  await post('/messages', { text: 'Make this shorter', page: { kind: 'decision' }, screen: [{ at: 'options' }, { at: VIEW, phone: true }, { at: 'decision/9.0' }] });
  const seen = await tool('wait_decision', { decisionId });
  check('the agent is told what was saved, once', seen.includes('DRAFTS OF COMPONENT FOCUS') && seen.includes('(f1), in: warm'), seen);
  check('asked on the page without pointing: what was on screen, without what is not there', seen.includes('asked on: the main page of the view · on screen: the option cards; decision/0.0 preview "The home page" (phone width)\n'), seen);
  // the decision of its tab
  await tool('continue_decision', { decisionId, answers: [{ threadId: 't3', answer: 'x' }] });
  await post('/messages', { text: 'What fonts could work here?', focus: 'f1', page: { kind: 'decision' } });
  const moved = await tool('wait_decision', { decisionId });
  check('asked on a tab: how to tell that they moved on, and to ask', moved.includes('WHAT THE COMPONENT FOCUS PAGE f1 IS ABOUT: the main decision') && moved.includes('"ask":"the font of this headline"') && moved.includes('Never change the focus on your own guess') && !seen.includes('WHAT THE COMPONENT FOCUS PAGE'), moved);
  await tool('continue_decision', { decisionId, answers: [{ threadId: 't4', answer: 'x' }], tabDecisions: [{ focusId: 'f1', threadId: 't4', ask: 'the font of this button' }] });
  await post('/tab', { focusId: 'f1', do: { action: 'answer', answer: 'yes' } });
  const go = await tool('wait_decision', { decisionId });
  check('they said yes: what to send', go.includes('NEW FOCUS FOR A TAB') && go.includes('the font of this button') && go.includes('"options":[{"id"'), go);
  const option = (id, css) => ({ id, name: id, summary: id, css });
  const owed = await tool('continue_decision', { decisionId, tabDecisions: [{ focusId: 'f1', title: 'Choose the font', options: [option('serif-one', 'font-family:serif'), option('mono-one', 'font-family:monospace')], more: ['What loads'] }] });
  check('its options sent: the blocks that assess the new subject, chosen for it', go.includes('"more":["What loads"') && owed.includes('BLOCKS FOR THE COMPONENT FOCUS PAGE') && owed.includes('f1, "Choose the font": "What loads"') && owed.includes('Do not repeat or adapt the blocks of the main decision') && owed.includes('- metrics: '), owed);
  const complete = await tool('continue_decision', { decisionId, tabDecisions: [{ focusId: 'f1', sections: [{ title: 'What loads', blocks: [{ kind: 'metrics', perOption: { 'serif-one': [{ label: 'Files', after: 0, better: 'lower' }], 'mono-one': [{ label: 'Files', after: 1, better: 'lower' }] } }] }] }] });
  check('all there: not asked for again', !complete.includes('BLOCKS FOR THE TAB'), complete);
  await post('/messages', { text: 'Bigger', focus: 'f1', page: { kind: 'decision' }, screen: [{ at: VIEW, tab: 'warm' }, { at: 'tab:f1.1/0.0', tab: 'mono-one' }] });
  const inTab = await tool('wait_decision', { decisionId });
  check('asked there after: the options of the tab, not how to change the main ones', inTab.includes('which is about "Choose the font"') && inTab.includes('serif-one "serif-one": {"css":"font-family:serif"}') && !inTab.includes('ASKED ON THE COMPONENT FOCUS PAGE') && inTab.includes('seen in: tab "Warm and direct" (warm)'), inTab);
  check('and its blocks: which there are, which was on screen, and where a new one goes', inTab.includes('The blocks on this tab, by address: tab:f1.1/0.0 metrics "What loads"') && inTab.includes('on screen: tab:f1.1/0.0 metrics "What loads" (tab "mono-one" (mono-one))') && inTab.includes('goes on this tab, not in the overview'), inTab);
  await tool('continue_decision', { decisionId, answers: [{ threadId: 't5', answer: 'x' }] });
  await post('/tab', { focusId: 'f1', do: { action: 'choose', id: 'f1.1', optionId: 'mono-one', base: 'warm', in: ['warm'] } });
  const carry = await tool('wait_decision', { decisionId });
  check('chosen: carry it out for that component, without asking, with the main decision open', carry.includes('CARRY IT OUT NOW') && carry.includes('they chose "mono-one", on the component as in option "Warm and direct" (warm)') && carry.includes('<element-css>font-family:monospace</element-css>') && carry.includes('<element><button class="btn buy"') && carry.includes('"blocked"') && carry.includes('NOT made and stays open'), carry);
  await tool('continue_decision', { decisionId, tabDecisions: [{ focusId: 'f1', blocked: 'There is no hero.', least: 'Adds the hero box only.' }] });
  await post('/tab', { focusId: 'f1', do: { action: 'least', id: 'f1.1' } });
  const only = await tool('wait_decision', { decisionId });
  check('it is asked what the least would be, and told when they want just that', carry.includes('"least"') && !carry.includes('Marked ONLY') && only.includes('ONLY WHAT IT NEEDS: "Adds the hero box only."') && only.includes('Marked ONLY WHAT IT NEEDS'), only);
  const redraw = await tool('continue_decision', { decisionId, tabDecisions: [{ focusId: 'f1', applied: { files: ['app/hero.tsx'] } }] });
  check('applied: the mockups again, from the code, with what holds its own copy', redraw.includes('MOCKUPS TO BRING UP TO DATE') && redraw.includes('[requestId: u1]') && redraw.includes('You changed the project: "mono-one"') && redraw.includes('app/hero.tsx') && redraw.includes('"warm" has its own copy of "Hero"') && redraw.includes('<current block="decision/0.0" tab="warm">') && redraw.includes('updatedMockups {"requestId":"u1"'), redraw);
  check('told once in full', (await tool('wait_decision', { decisionId })).includes('MOCKUPS STILL TO BRING UP TO DATE') && !(await tool('wait_decision', { decisionId })).includes('<current block'));
  await tool('continue_decision', { decisionId, updatedMockups: { requestId: 'u1' } });
  await post('/tab', { focusId: 'f1', do: { action: 'save', id: 'f1.1', optionId: 'serif-one', in: ['night'] } });
  await post('/messages', { text: 'Why?', page: { kind: 'decision' } });
  const told = await tool('wait_decision', { decisionId });
  check('saved: the agent knows with the next question, once', told.includes('SAVED FROM COMPONENT FOCUS') && told.includes('serif-one, in "After dark" (night), not applied. {"css":"font-family:serif"}'), told);
  await tool('continue_decision', { decisionId, answers: [{ threadId: 't6', answer: 'x' }] });
  await post('/messages', { text: 'And?', page: { kind: 'decision' }, threadId: 't6' });
  check('and not again', !(await tool('wait_decision', { decisionId })).includes('SAVED FROM'));
  await tool('continue_decision', { decisionId, answers: [{ threadId: 't6', answer: 'x' }] });
  await post('/messages', { text: 'Meanwhile, move the products up', page: { kind: 'decision' }, threadId: 't6' });
  const early = await tool('wait_decision', { decisionId });
  check('partial decisions: the agent knows what to do, and in which format', early.includes('- SOMETHING DONE') && early.includes('PARTIAL DECISIONS: the developer may want one part') && early.includes('"applied":{"files"') && !early.includes('already in the project:'), early);
  const listed = await tool('continue_decision', { decisionId, answers: [{ threadId: 't6', answer: 'Done.' }], partialDecisions: [{ threadId: 't6', part: 'Products first', optionId: 'warm', applied: { files: ['app/page.tsx'] } }] });
  check('and the tool takes it', !/invalid|error/i.test(listed), listed);
  await post('/messages', { text: 'And now?', page: { kind: 'decision' }, threadId: 't6' });
  const knows = await tool('wait_decision', { decisionId });
  check('with the next question, it knows what is in the project already', knows.includes('PARTIAL DECISIONS already in the project:\n- p1: "Products first", from option "Warm and direct" (warm), in app/page.tsx') && knows.includes('"undone":true'), knows);
  await tool('continue_decision', { decisionId, answers: [{ threadId: 't6', answer: 'x' }] });
  await post('/submit', { optionId: 'night' });
  const end = await tool('wait_decision', { decisionId });
  const [part, other] = [end.indexOf('PART OF "After dark"'), end.indexOf('NOT part of "After dark"')];
  check('decided: what was saved in that option is part of it', part > 0 && end.slice(part, other).includes('serif-one. Not applied yet. {"css":"font-family:serif"}') && end.includes('ASK BEFORE BUILDING'), end);
  check('and it wins over what was applied for others', other > part && end.slice(other).includes('mono-one, as in option "Warm and direct" (warm). You applied it, in app/hero.tsx'), end);
  check('they went another way: what was added ahead is adapted, and removed only as a last resort', end.includes('ALREADY IN THE PROJECT') && end.includes('for mono-one, from option "Warm and direct": Adds the hero box only.') && end.includes('ADAPT it') && end.includes('Remove it only if the two clash so hard'), end);
  const partial = end.slice(end.indexOf('as partial decisions, made before this one'));
  check('a partial decision is built on or adapted, removed only as a last resort, and recorded', partial.includes('p1: "Products first"') && partial.includes('build the rest around it') && partial.includes('ADAPT it') && partial.includes('Remove it only if') && partial.includes('Put the partial decisions in the record') && end.includes('ASK BEFORE BUILDING'), end);
  child.kill();
}

// 9b. "Apply all of <option>": the main decision, made from a Component focus page
{
  const info = await open(withTabs(tabs));
  const { type, ...own } = target(await element(info, 'warm', 'card', 1));
  await http(info, 'POST', '/focus', { target: own });
  await waitDecision(info.id, quick);
  await agent(info, { focusViews: [{ focusId: 'f1', perOption: {} }] });
  const r = await http(info, 'POST', '/messages', { text: 'fonts', focus: 'f1', page: { kind: 'decision' }, screen: [] });
  await waitDecision(info.id, quick);
  const option = (id) => ({ id, name: id, summary: id, css: `font-family:${id}` });
  await agent(info, { answers: [{ threadId: r.json.threadId, answer: 'x' }], tabDecisions: [{ focusId: 'f1', threadId: r.json.threadId, title: 'Choose the font', more: [], options: [option('serif'), option('mono')] }] });
  await http(info, 'POST', '/tab', { focusId: 'f1', do: { action: 'choose', id: 'f1.1', optionId: 'serif', base: 'warm', in: ['night'] } });
  await waitDecision(info.id, quick);
  await agent(info, { tabDecisions: [{ focusId: 'f1', blocked: 'There is no card.', least: 'Adds the card.' }] });
  const done = await http(info, 'POST', '/submit', { optionId: 'warm', rationale: 'Warmer', tab: { focusId: 'f1', id: 'f1.1' } });
  const { outcome } = getById(info.id);
  const chosen = (await snap(info)).tabChoices;
  check('all of it: the main decision is that option, as with "Submit decision"', done.status === 200 && outcome.status === 'decided' && outcome.optionId === 'warm' && outcome.rationale === 'Warmer', JSON.stringify([done, outcome]));
  check('with what they chose as part of it, also if they had left it out', chosen.length === 1 && chosen[0].status === 'saved' && chosen[0].in.includes(example.options[0].name), JSON.stringify(chosen));
}

await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
