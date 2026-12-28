// Smoke test for a decision that costs the agent less to write: the page that opens before all of it is there
// (src/sections.ts), mockups whose code is copied from the project (src/source.ts), and the option format told once.
// Run after `npm run build`. Usage: node scripts/smoke-parts.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.REASONBOARD_NO_OPEN = '1';
const { toHtml, withSources } = await import('../dist/source.js');
const { continueDecision, prepareRequest, runDecision, waitDecision } = await import('../dist/handoff.js');
const { addDeveloperMessage, changeCriteria, snapshot } = await import('../dist/store.js');
const { stopServer } = await import('../dist/http.js');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === '' ? '' : `\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failed++;
};

// ---------- a project to copy from ----------
const root = mkdtempSync(join(tmpdir(), 'reasonboard-parts-'));
const put = (rel, text) => (mkdirSync(dirname(join(root, rel)), { recursive: true }), writeFileSync(join(root, rel), text));
put('src/components/Card.tsx', `import shoe from '../assets/shoe.png';
import styles from './Card.module.css';
import { Button } from './Button';

export function Card({ product, onAdd, tags }: Props) {
  const label = \`\${product.price} €\`;
  return (
    <article className={styles.card} onClick={() => onAdd(product.id > 0)} key={product.id}>
      {/* the photo */}
      <img src={shoe} alt={product.name} loading="lazy" />
      <h3 className={\`\${styles.title} big\`} style={{ marginTop: 8, fontWeight: 600 }}>
        {product.name}
      </h3>
      <svg viewBox="0 0 24 24" strokeWidth={2} fill="none"><path strokeLinecap="round" d="M4 4h16" /></svg>
      <ul>
        {tags.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <label htmlFor="q">Qty{" "}<input id="q" disabled={false} /></label>
      <div className="spacer" />
      <Button variant="primary" onClick={() => onAdd(product)}>Add</Button>
    </article>
  );
}
`);
put('src/components/Card.module.css', `@import "../styles/tokens.css";
@import url("https://fonts.example.com/inter.css");
.card { color: var(--ink); background: url(../assets/shoe.png) } /* a comment */
:global(.big) .title { background: url("https://cdn.example.com/x.png") }
.none { background: url(../assets/gone.png); mask: url('data:image/svg+xml,<svg xmlns="x"><path/></svg>') }
@media (max-width: 600px) { .card { padding: 4px } }
`);
put('src/styles/tokens.css', ':root{--ink:#123}\n');
put('src/assets/shoe.png', Buffer.from('89504e47', 'hex'));
put('src/tailwind.css', '@import "tailwindcss";\n.btn { @apply px-4 }\n');
put('dist/assets/app-1.css', '.px-4{padding:0 16px}');
put('src/theme.scss', '$a: red;');
put('src/Hero.svelte', `<script>let open = false;</script>
<section class="hero" class:open on:click={toggle}>
  <h1>{title}</h1>
  {#if open}<p>Open</p>{/if}
</section>
<style>
  .hero :global(h1) { color: red }
</style>
`);
put('src/Nav.vue', `<template>
  <nav class="nav" @click="go">
    <RouterLink to="/shop" :class="{ on: active }">Shop</RouterLink>
    <span v-if="user">{{ user.name }}</span>
  </nav>
</template>
<script setup>const active = true</script>
<style scoped>.nav { color: blue }</style>
`);
put('index.html', '<!doctype html><html><head><title>x</title></head><body><main onclick="go()"><img src="./src/assets/shoe.png" srcset="a 2x"><p>Hi</p></main><script>go()</script></body></html>');
put('.env', 'SECRET=1');

// ---------- markup ----------
{
  const t = (source, flavor, given) => toHtml(source, flavor, given);
  check('JSX line breaks between elements draw nothing', t('<b>a</b>\n  <i>b</i>', 'jsx').html === '<b>a</b><i>b</i>');
  check('a self-closed div is closed', t('<div className="x" />', 'jsx').html === '<div class="x"></div>');
  check('text with an apostrophe inside an expression', t("{open && <p>Don't</p>}<b>x</b>", 'jsx', { '{open': '' }).html === '<b>x</b>', t("{open && <p>Don't</p>}<b>x</b>", 'jsx', { '{open': '' }));
  check('clsx with plain strings', t('<a className={clsx("a", "b")} href="/x">y</a>', 'jsx').html === '<a class="a b" href="/x">y</a>');
  check('a condition is asked for', t('<a className={on ? "a" : "b"}>y</a>', 'jsx').left.join() === 'className={on ? "a" : "b"}');
  const cond = t('<a className={on ? "a" : "b"}>y</a>', 'jsx', { '{on ?': 'a' });
  const each = '<ul>{#each xs as x}{#if x}<li>{x}</li>{/if}{/each}</ul>{#if a}<b>{n}</b>{:else}<i>no</i>{/if}{#snippet s()}<u>{z}</u>{/snippet}<svelte:window onscroll={f} />';
  check('Svelte: a loop is asked for once, a snippet is not', t(each, 'svelte').left.join() === '{#each xs as x},{#if a},{n},{:else},{/if}', t(each, 'svelte').left);
  const kept = t(each, 'svelte', { '{n}': 'yes', '{#each xs': '<li>1</li>', '{#if a}': true });
  check('Svelte: a block whole, and what a condition holds', kept.html === '<ul><li>1</li></ul><b>yes</b>' && !kept.left.length, kept);
  const wrapped = t('<Box a={() => 1}><p>{open && (<b>x</b>)}</p></Box>', 'jsx', { '<Box': true, '{open': true });
  check('true keeps what a wrapper and a condition hold', wrapped.html === '<p><b>x</b></p>' && !wrapped.left.length, wrapped);
  check('put on an attribute', cond.html === '<a class="a">y</a>' && !cond.left.length, cond);
  check('put with quotes in it stays one attribute', t('<p title={x}>y</p>', 'jsx', { x: 'say "hi"' }).html === '<p title="say &quot;hi&quot;">y</p>');
  check('a key that is not there is named', t('<p>y</p>', 'jsx', { '{nope}': '1' }).unknown.join() === '{nope}');
  check('scripts and handlers of a page go', t('<p onclick="x()">a<script>1<2</script></p>', 'html').html === '<p>a</p>');
  check('a template of another language is asked for', t('<p>{{ name }}</p><?php echo 1 ?>', 'html').left.length === 2);
  check('braces in a plain page are text', t('<p>{a}</p>', 'html').html === '<p>{a}</p>');
}

const copy = (tab) => withSources({ kind: 'preview', perOption: { today: { width: 320, ...tab } } }, root);
const state = (html) => ({ css: '', states: [{ name: 'Default', html }] });
const card = { file: 'src/components/Card.tsx', lines: [8, 23] };
const given = { 'product.name': 'Trail runner', '{tags.map(': '<li>New</li><li>Sale</li>', '<Button': '<button class="btn">Add</button>' };
{
  const r = await copy({ ...state({ ...card, put: given }), css: [{ file: 'src/components/Card.module.css' }, '.extra{}'] });
  const { css, states } = r.value.perOption.today;
  const html = states[0].html;
  check('JSX: copied without errors', !r.errors.length, r.errors);
  check('JSX: classes, style, SVG and labels as HTML', ['<article class="card">', '<h3 class="title big" style="margin-top:8px;font-weight:600">Trail runner</h3>', 'stroke-width="2"', 'stroke-linecap="round"', '<label for="q">Qty <input id="q"></label>', '<div class="spacer"></div>'].every((x) => html.includes(x)), html);
  check('JSX: an imported image by its path', html.includes('<img src="src/assets/shoe.png" alt="Trail runner" loading="lazy">'), html);
  check('JSX: a loop and a component from put', html.includes('<ul><li>New</li><li>Sale</li></ul>') && html.includes('<button class="btn">Add</button></article>'), html);
  check('CSS: its own imports are put in, the web is not', css.includes('--ink:#123') && !css.includes('https:') && r.notes.some((n) => n.includes('fonts.example.com')), css);
  check('CSS: files by their path, and one that is gone is no error', css.includes('url("src/assets/shoe.png")') && css.includes('.none { background: url(data:,)'), css);
  check('CSS: :global and an inline svg', css.includes('.big .title') && css.includes('%3Csvg') && !/<\s*\//.test(css) && css.endsWith('.extra{}'), css);
}
{
  const r = await copy(state(card));
  check('what only the agent knows is asked for, all at once', r.errors.length === 1 && ['alt={product.name}', '{product.name}', '{tags.map(', '<Button variant'].every((x) => r.errors[0].includes(x)) && r.errors[0].includes('src/components/Card.tsx:8-23'), r.errors);
  const cut = await copy(state({ ...card, lines: [8, 22], put: given }));
  check('a piece cut a line short is caught', cut.errors.join().includes('<article> is not closed'), cut.errors);
  const past = await copy(state({ ...card, lines: [8, 99] }));
  check('lines past the end', past.errors.join().includes('lines, and the first one goes first'), past.errors);
  const lost = await copy(state({ file: 'src/Card.tsx', lines: [1, 2] }));
  check('a wrong path: the right one is named', lost.errors.join().includes('src/components/Card.tsx'), lost.errors);
  const secret = await copy(state({ file: '.env' }));
  check('a secrets file is never copied', secret.errors.join().includes('secrets') && !JSON.stringify(secret).includes('SECRET=1'), secret.errors);
  const out = await copy(state({ file: '../x.html' }));
  check('nothing from outside the project', out.errors.length === 1, out.errors);
  const tw = await copy({ ...state('<p>x</p>'), css: { file: 'src/tailwind.css' } });
  check('Tailwind source: the built stylesheet is named', tw.errors.join().includes('dist/assets/app-1.css'), tw.errors);
  check('Sass is not CSS', (await copy({ ...state('<p>x</p>'), css: { file: 'src/theme.scss' } })).errors.join().includes('scss is not CSS'));
  const s = await copy({ ...state({ file: 'src/Hero.svelte', put: { '{title}': 'Hello', '{#if': true } }), css: { file: 'src/Hero.svelte' } });
  check('Svelte: markup and style from one file', !s.errors.length && s.value.perOption.today.states[0].html.replace(/\s+/g, ' ') === '<section class="hero"> <h1>Hello</h1> <p>Open</p> </section>' && s.value.perOption.today.css.includes('.hero h1 { color: red }'), s);
  const v = await copy({ ...state({ file: 'src/Nav.vue', put: { ':class="{ on: active }"': 'class="on"', '{{ user.name }}': 'Ana' } }), css: { file: 'src/Nav.vue' } });
  check('Vue: links, directives and put', !v.errors.length && v.value.perOption.today.states[0].html === '<nav class="nav"><a href="/shop" class="on">Shop</a><span>Ana</span></nav>', v);
  const page = await copy(state({ file: 'index.html' }));
  check('a page: its body, nothing that runs', page.value.perOption.today.states[0].html === '<main><img src="src/assets/shoe.png"><p>Hi</p></main>', page);
  const pieces = await copy(state(['<ul>', { file: 'src/components/Card.tsx', lines: [17, 17], put: { t: 'One' } }, { file: 'src/components/Card.tsx', lines: [17, 17], put: { t: 'Two' } }, '</ul>']));
  check('the same lines twice, for a loop', pieces.value.perOption.today.states[0].html.replace(/\n/g, '') === '<ul><li>One</li><li>Two</li></ul>', pieces);
  const plain = { kind: 'preview', perOption: { today: { width: 1, ...state('<p>x</p>') } } };
  check('text is left alone', JSON.stringify((await withSources(plain, root)).value) === JSON.stringify(plain));
}

// ---------- the page in parts ----------
const option = (id) => ({ id, name: `Option ${id}`, summary: 's', pros: ['p'], cons: ['c'], effort: 'low', risk: 'low', reversibility: 'easy' });
const first = (more, extra = {}) => ({ title: 'Choose a card', context: 'c', options: [option('a'), option('b')].map((o) => ({ ...o, scores: [] })), criteria: [], recommendation: { optionId: 'a', rationale: 'r' }, projectRoot: root, more, ...extra });
const text = (title) => ({ title, blocks: [{ kind: 'text', data: { markdown: `About ${title}` } }] });
const quick = { sliceMs: 50, openMs: 10_000 };
{
  const ready = await prepareRequest(first(['Look', 'Comparison', 'Parts']));
  check('options and titles are enough to open', ready.ok, ready.error);
  const { decision: d, outcome } = await runDecision(ready.request, { projectRoot: ready.root, sliceMs: 0 });
  const id = d.id;
  check('the page says what is coming', outcome.status === 'waiting' && snapshot(d).request.more.join() === 'Look,Comparison,Parts' && snapshot(d).request.showDiagram === false);
  const w = await waitDecision(id, quick);
  check('waiting before all of it is there: a reminder', w.outcome.reminder && w.outcome.sections.length === 3, w.outcome);

  const look = { title: 'Look', blocks: [{ kind: 'preview', perOption: { today: { width: 320, css: { file: 'src/components/Card.module.css' }, states: [{ name: 'Default', html: { ...card, put: given } }] }, a: { change: '.card{color:red}' } } }] };
  const one = await continueDecision({ decisionId: id, nextSections: { sections: [look] } }, quick);
  check('a section with a mockup copied from the project', one.ok && one.outcome.sections.join() === 'Comparison,Parts' && snapshot(d).request.overview.length === 1, one.error ?? one.outcome);
  check('it is no revision: the page only adds it', snapshot(d).revisions.length === 0);

  addDeveloperMessage(d, { text: 'And the price?' });
  const bad = await continueDecision({ decisionId: id, nextSections: { sections: [{ title: 'Comparison', blocks: [{ kind: 'comparison', data: [{ name: 'Cost', scores: { a: { score: 3 } } }] }] }] } }, quick);
  check('a comparison that leaves an option out', !bad.ok && bad.error.includes('missing b'), bad.error);
  const scores = { a: { score: 3 }, b: { score: 5, note: 'n' } };
  const two = await continueDecision({ decisionId: id, nextSections: { sections: [{ title: 'Comparison', blocks: [{ kind: 'comparison', data: [{ id: 'cost', name: 'Cost', weight: 4, scores }, { name: 'Speed', scores }] }] }] } }, quick);
  check('a question meanwhile comes along, and the rest is not forgotten', two.ok && two.outcome.questions.length === 1 && two.outcome.sections.join() === 'Parts', two.error ?? two.outcome);
  const { request, comparison } = snapshot(d);
  check('the comparison has its criteria, weights and scores', request.criteria.map((c) => `${c.name} ${c.weight}`).join() === 'Cost 4,Speed 3' && request.options[1].scores.length === 2 && comparison.agentWeights.cost === 4, request.criteria);

  const wrong = await continueDecision({ decisionId: id, nextSections: { sections: [{ title: 'Parts', blocks: [{ kind: 'text', data: {} }] }] } }, quick);
  check('an error names the section as it was sent', !wrong.ok && wrong.error.includes('nextSections.sections.0.blocks.0.data.markdown'), wrong.error);
  const graph = { nodes: [{ id: 'web', label: 'Web' }], edges: [] };
  const three = await continueDecision({ decisionId: id, answers: [{ threadId: 't1', answer: 'x' }], nextSections: { sections: [{ title: 'Parts', blocks: [{ kind: 'diagram', perOption: { today: graph, a: { nodes: [{ id: 'db', label: 'DB' }], edges: [{ from: 'web', to: 'db' }] } } }] }] } }, quick);
  const done = snapshot(d).request;
  check('the diagram comes with its section, and that is all', three.ok && three.outcome.status === 'waiting' && !done.more && done.options[0].topology.nodes.length === 2, three.error ?? three.outcome);
}
{
  const ready = await prepareRequest(first(['One', 'Two']));
  const { decision: d } = await runDecision(ready.request, { projectRoot: ready.root, sliceMs: 0 });
  const r = await continueDecision({ decisionId: d.id, nextSections: { sections: [text('Another title')], more: [] } }, quick);
  check('"more": [] ends it, whatever the titles', r.ok && r.outcome.status === 'waiting' && !snapshot(d).request.more, r.error);
  const s = Object.fromEntries(['a', 'b', 'c'].map((o) => [o, { score: 4 }]));
  const both = await continueDecision({ decisionId: d.id, revise: { addOptions: [{ ...option('c'), scores: [] }] }, nextSections: { sections: [{ title: 'Comparison', blocks: [{ kind: 'comparison', data: [{ name: 'Cost', scores: s }] }] }] } }, quick);
  check('a new option and the comparison that scores it, in one call', both.ok && snapshot(d).request.options.length === 3 && snapshot(d).request.options[2].scores.length === 1 && snapshot(d).revisions.length === 1, both.error);
  changeCriteria(d, { action: 'weights', weights: { c1: 5 } });
  await continueDecision({ decisionId: d.id, nextSections: { sections: [{ title: 'Again', blocks: [{ kind: 'comparison', data: [{ name: 'Cost', weight: 1, scores: s }] }] }] } }, quick);
  check('the weight that the developer gave stays', snapshot(d).request.criteria.length === 1 && snapshot(d).request.criteria[0].weight === 5, snapshot(d).request.criteria);
  const missing = await prepareRequest(first(undefined, { overview: [{ title: 'Look', blocks: [{ kind: 'preview', data: { width: 10, css: '', states: [{ name: 'x', html: { file: 'nope.html' } }] } }] }] }));
  check('a file that is not there: nothing opens', !missing.ok && missing.error.includes('nope.html') && missing.error.includes('Nothing was opened'), missing);
}

// ---------- as an agent sees it ----------
{
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url))], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, REASONBOARD_WAIT_SLICE_MS: '200' } });
  const waiting = new Map();
  let buf = '';
  child.stdout.on('data', (c) => {
    buf += c;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const msg = JSON.parse(buf.slice(0, i));
      waiting.get(msg.id)?.(msg.result ?? msg.error);
    }
  });
  let n = 0;
  const call = (method, params) => new Promise((r) => (waiting.set(++n, r), child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`)));
  const tool = async (name, args) => (await call('tools/call', { name, arguments: args })).content.map((c) => c.text).join('\n');
  await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const { tools } = await call('tools/list', {});
  const size = JSON.stringify(tools).length;
  const revise = tools.find((t) => t.name === 'continue_decision').inputSchema.properties.revise;
  check(`the tools stay small (${size} characters)`, size < 23_500);
  check('the option format is told once', !JSON.stringify(revise).includes('reversibility') && JSON.stringify(tools.find((t) => t.name === 'request_decision')).includes('reversibility'));
  const { more, ...rest } = first(['Look', 'Comparison']);
  const opened = await tool('request_decision', { ...rest, more, options: [option('a'), option('b')] });
  const decisionId = /decisionId: (\w+)/.exec(opened)?.[1];
  check('opened: the link, then the sections to send, with the formats', opened.includes('Decision view: http') && opened.includes('REST OF THE PAGE to send: "Look", "Comparison"') && opened.includes('nextSections') && opened.includes('block catalog'), opened.slice(0, 900));
  const next = await tool('continue_decision', { decisionId, nextSections: { sections: [text('Look')] } });
  check('the reminder does not repeat them', next.includes('still to send: "Comparison"') && !next.includes('block catalog') && next.length < 1500, next);
  const bad = await tool('continue_decision', { decisionId, nextSections: { more: [] }, revise: { addOptions: [{ ...option('c'), effort: 'huge' }] } });
  check('an option is still checked whole', bad.includes('effort'), bad);
  child.kill();
}

rmSync(root, { recursive: true, force: true });
await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
