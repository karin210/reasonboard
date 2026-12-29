// Smoke test for the local HTTP server (run after `npm run build`).
// Usage: node scripts/smoke-http.mjs
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { createPending, removePending } from '../dist/store.js';
import { getOrigin, stopServer } from '../dist/http.js';

const payload = JSON.parse(readFileSync(new URL('../examples/zustand-to-jotai.json', import.meta.url), 'utf8'));
const d = createPending(payload);
const origin = await getOrigin();
const { port } = new URL(origin);

// Raw http.request so we can control the Host header (fetch forbids it).
const get = (path, headers = {}, method = 'GET') =>
  new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });

let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failed++;
};

const page = await get(`/d/${d.id}?t=${d.token}`);
check('page with valid token -> 200 html', page.status === 200 && page.headers['content-type'].startsWith('text/html'));
const csp = page.headers['content-security-policy'] ?? '';
check("page CSP: script-src 'self', no unsafe-inline", /script-src 'self'/.test(csp) && !csp.includes('unsafe-inline'));
check('page loads app.js + styles.css', page.body.includes('/assets/app.js') && page.body.includes('/assets/styles.css'));
const js = await get('/assets/app.js');
check('app.js served as javascript', js.status === 200 && js.headers['content-type'].startsWith('text/javascript'));
check('styles.css served as css', (await get('/assets/styles.css')).headers['content-type']?.startsWith('text/css') === true);
check('app.js never uses innerHTML', !/\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML\s*\(|document\.write\s*\(|setAttribute\(\s*['"]style/.test(js.body));
for (const name of ['shared.js', 'dive.js', 'focus.js', 'blocks.js', 'panel.js', 'export.js', 'items.js', 'matrix.js', 'preview.js', 'isolate.js', 'picker.js', 'decision-bar.js', 'i18n.js', 'zoom.js']) {
  const a = await get(`/assets/${name}`);
  check(`${name} served as javascript, no HTML assignment`, a.status === 200 && a.headers['content-type'].startsWith('text/javascript') && !/\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML\s*\(|document\.write\s*\(|setAttribute\(\s*['"]style/.test(a.body));
}
const logo = await get('/assets/logo.svg');
check('logo.svg served as an image', logo.status === 200 && logo.headers['content-type'] === 'image/svg+xml' && page.body.includes('/assets/logo.svg'));
const fonts = [...(await get('/assets/styles.css')).body.matchAll(/url\("([^"]+\.woff2)"\)/g)].map((m) => m[1]);
const bytes = await Promise.all(fonts.map(async (f) => Buffer.from(await (await fetch(origin + f)).arrayBuffer())));
check('the fonts in styles.css are served intact', fonts.length === 4 && bytes.every((b, i) => b.equals(readFileSync(new URL(`../ui/${fonts[i].slice('/assets/'.length)}`, import.meta.url)))));
check('page CSP: fonts only from here', /font-src 'self'/.test(csp));
check('dive.html is not served as an asset', (await get('/assets/dive.html')).status === 404);
check('unknown asset -> 404', (await get('/assets/evil.js')).status === 404);
check('asset traversal -> 404', (await get('/assets/../src/index.ts')).status === 404);
check('index.html not served as asset', (await get('/assets/index.html')).status === 404);
check('page is no-store', page.headers['cache-control'] === 'no-store');
check('page has no CORS header', page.headers['access-control-allow-origin'] === undefined);

const api = await get(`/api/decisions/${d.id}`, { 'x-reasonboard-token': d.token });
check('api with valid token -> 200 json', api.status === 200 && JSON.parse(api.body).request.title === payload.title);

check('page without token -> 404', (await get(`/d/${d.id}`)).status === 404);
check('page with wrong token -> 404', (await get(`/d/${d.id}?t=${'x'.repeat(d.token.length)}`)).status === 404);
check('page with short token -> 404', (await get(`/d/${d.id}?t=abc`)).status === 404);
check('api without token -> 404', (await get(`/api/decisions/${d.id}`)).status === 404);
check('api with wrong token -> 404', (await get(`/api/decisions/${d.id}`, { 'x-reasonboard-token': 'nope' })).status === 404);
check('unknown id -> 404', (await get(`/d/${'0'.repeat(16)}?t=${d.token}`)).status === 404);
check('unknown vs wrong-token bodies identical (no oracle)',
  (await get(`/d/${'0'.repeat(16)}?t=${d.token}`)).body === (await get(`/d/${d.id}?t=wrong`)).body);
check('foreign Host header -> 403 (DNS rebinding)', (await get(`/d/${d.id}?t=${d.token}`, { Host: 'evil.example:80' })).status === 403);
check('localhost Host header allowed', (await get(`/d/${d.id}?t=${d.token}`, { Host: `localhost:${port}` })).status === 200);
check('POST -> 405', (await get(`/d/${d.id}?t=${d.token}`, {}, 'POST')).status === 405);
check('unknown path -> 404', (await get('/nope')).status === 404);
check('path traversal -> 404', (await get('/d/../../etc/passwd')).status === 404);

// Mockups of components: the agent's HTML, in documents of their own that run and load nothing
{
  const { DecisionRequest } = await import('../dist/schema.js');
  const { BLOCKS } = await import('../dist/blocks.js');
  const example = { projectRoot: process.cwd(), ...JSON.parse(readFileSync(new URL('../examples/product-card-design.json', import.meta.url), 'utf8')) };
  const p = createPending(DecisionRequest.parse(example));
  const url = (q = {}) => `/d/${p.id}/preview?${new URLSearchParams({ t: p.token, at: 'decision/0.0', tab: 'elevated', state: '0', ...q })}`;
  const ok = await get(url());
  const policy = ok.headers['content-security-policy'] ?? '';
  check('mockup -> 200 html, with its component', ok.status === 200 && ok.body.includes('id="component"') && ok.body.includes('Trail runner'));
  check('mockup CSP: nothing but its own styles and data: images', policy.startsWith("default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:") && !/script-src|connect-src|https?:|\*/.test(policy));
  check('mockup CSP: sandboxed without scripts, framed only by us', /sandbox allow-same-origin$/.test(policy) && policy.includes("frame-ancestors 'self'") && !policy.includes('allow-scripts') && ok.headers['x-frame-options'] === 'SAMEORIGIN');
  check('page CSP: frames only from here', /frame-src 'self'/.test(csp));
  check('mockup without or with a wrong token -> 404', (await get(url({ t: '' }))).status === 404 && (await get(url({ t: 'x'.repeat(p.token.length) }))).status === 404);
  check('a block, tab or state that is not there -> 404', (await get(url({ at: 'decision/9.0' }))).status === 404 && (await get(url({ tab: 'constructor' }))).status === 404 && (await get(url({ state: '9' }))).status === 404 && (await get(url({ state: 'x' }))).status === 404 && (await get(url({ at: '../x' }))).status === 404);
  check('mockup: POST -> 405', (await get(url(), {}, 'POST')).status === 405);
  removePending(p.id);

  const { previewDocument } = await import('../dist/preview.js');
  const why = (html, css = '') => BLOCKS.preview.schema.safeParse({ width: 300, css, states: [{ name: 'a', html }] }).error?.issues[0].message ?? '';
  for (const tag of ['<script>x</script>', '<iframe src="#">', '<object>', '<embed>', '<link rel="x">', '<META http-equiv="refresh">', '<base href="/">', '< script >'])
    check(`mockup: ${tag} -> rejected`, why(`<p>a</p>${tag}`).startsWith('no <'), why(tag));
  check('mockup: event handlers and JSX -> rejected', why('<b\nonclick="x()">a</b>').includes('event handlers') && why('<b onClick={x}>a</b>').includes('event handlers') && why('<b className="x">a</b>').includes('not JSX'));
  check('mockup: files from elsewhere -> rejected', why('<img alt="" src="https://x.y/a.png">').includes('images') && why('<img src=//x.y/a.png>').includes('images') && why('<img src="file:///C:/a.png">').includes('images') && why('<b style="background:url(https://x.y/a.png)">a</b>').includes('url()') && why('<b>a</b>', '@import "x.css";').includes('no @import') && why('<b>a</b>', 'b{background:url( "https://x.y/a.png")}').includes('url()') && why('<b>a</b>', 'b{background:url(//x.y/a.png)}').includes('url()') && why('<img srcset="a.png 2x">').includes('srcset'));
  check('mockup: images of the project, as the code names them -> accepted', why('<img src="public/a.png"><img src=/a.png>', 'b{background:url("/a.png")}') === '');
  check('mockup: tags in the CSS -> rejected', why('<b>a</b>', 'b{}</style><script>x</script>').includes('only CSS'));
  check('mockup: ordinary markup, inline SVG and data: images -> accepted', why('<header><button disabled>on = off</button><svg><use href="#a"/></svg><img src="data:image/png;base64,AA=="></header>', 'b{background:url(data:image/png;base64,AA==);fill:url(#g)}') === '');
  check('mockup: links lead nowhere', previewDocument({ width: 300, css: '', states: [{ name: 'a', html: '<a class="x" href="https://evil.example/">a</a><a href=/cart>b</a>' }] }, 0).includes('<a data-rb-n="0" class="x" href="#">a</a><a data-rb-n="1" href="#">b</a>'));
}

// A mockup is the project's own component: its images are read from the project, and an option sends only its change
{
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { DecisionRequest } = await import('../dist/schema.js');
  const { mediaErrors, previewDocument, wholePreviews } = await import('../dist/preview.js');
  const { readProjectMedia } = await import('../dist/files.js');
  const { snapshot } = await import('../dist/store.js');
  const { continueDecision } = await import('../dist/handoff.js');
  const root = mkdtempSync(join(tmpdir(), 'reasonboard-media-'));
  const outside = mkdtempSync(join(tmpdir(), 'reasonboard-outside-'));
  mkdirSync(join(root, 'public'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const uri = `data:image/png;base64,${png.toString('base64')}`;
  for (const f of ['hero.jpg', 'my logo.png', 'x(1).png']) writeFileSync(join(root, 'public', f), png);
  writeFileSync(join(root, '.env'), 'SECRET=1');
  writeFileSync(join(root, 'public', 'notes.txt'), 'x');
  writeFileSync(join(root, 'public', 'heavy.png'), Buffer.alloc(6_000_001));
  writeFileSync(join(outside, 'photo.png'), png);

  const media = async (ref) => (await readProjectMedia(root, ref)).uri ?? (await readProjectMedia(root, ref)).error;
  check('image by its path, or as the site serves it', (await media('public/my logo.png')) === uri && (await media('/my%20logo.png?v=2')) === uri && (await media('~/public/x(1).png')) === uri && (await media('./public/my logo.png')) === uri);
  check('image outside the project -> refused', (await media('../' + outside.split(/[\\/]/).pop() + '/photo.png')).includes('outside') && (await media('public/../../x.png')).includes('outside'));
  check('not an image, a secrets file, missing, too heavy -> refused', (await media('.env')).includes('not an image') && (await media('public/notes.txt')).includes('not an image') && (await media('nope.png')).includes('not in the project') && (await media('/heavy.png')).includes('too heavy'));
  let linked = true;
  try {
    symlinkSync(outside, join(root, 'public', 'link'), 'junction');
  } catch {
    linked = false;
  }
  if (linked) check('image through a link that leaves the project -> refused', (await media('public/link/photo.png')).includes('outside'));

  const today = {
    width: 'full',
    css: '.hero{height:90vh;background:url("/hero.jpg")}.logo{background:#535353}@media(max-width:768px){.hero{height:auto}}',
    states: [{ name: 'Default', html: '<section class="hero"><div class="logo"><img alt="a > b" src="/my logo.png"></div></section>' }],
  };
  const base = JSON.parse(readFileSync(new URL('../examples/product-card-design.json', import.meta.url), 'utf8'));
  const [a, b] = base.options.map((o) => o.id);
  const ask = (perOption) => ({ ...base, projectRoot: root, overview: [{ title: 'Look', blocks: [{ kind: 'preview', perOption }] }] });
  const problem = (perOption) => DecisionRequest.safeParse(ask(perOption)).error?.issues.map((i) => i.message).join(' | ') ?? '';
  const good = { today, [a]: { change: '.logo{background:none}' }, [b]: {} };
  check('an option as a change of today -> accepted', problem(good) === '', problem(good));
  check('a change without today -> rejected', problem({ [a]: { change: 'b{}' } }).includes('no "today"'));
  check('a change with a state today does not have -> rejected', problem({ today, [a]: { states: [{ name: 'Open', html: 'x' }] } }).includes('not a state of "today"'));
  check('a change with more than a change -> rejected', problem({ today, [a]: { ...today, change: 'b{}' } }).includes('change goes without') && problem({ today, [a]: { chnage: 'b{}' } }) !== '');
  check('screen sizes as states -> rejected', ['Desktop', 'mobile', 'Phone (390px)', 'Móvil'].every((name) => problem({ today: { ...today, states: [{ name, html: 'x' }] } }).includes('not a screen size')));
  check('states that only mention one -> accepted', problem({ today: { ...today, states: [{ name: 'Mobile menu open', html: 'x' }] } }) === '');

  const p = createPending(DecisionRequest.parse(ask(good)), undefined, root);
  const doc = async (tab) => (await get(`/d/${p.id}/preview?${new URLSearchParams({ t: p.token, at: 'decision/0.0', tab, state: '0' })}`)).body;
  const [was, now] = [await doc('today'), await doc(a)];
  check('the images are in the document, and nothing else is asked for', was.includes(`src="${uri}"`) && was.includes(`background:url(data:image/jpeg;base64,`) && !/(src="|url\(["']?)(?!data:)/.test(was));
  check('an option differs from today only by its change', was !== now && now.replace('\n.logo{background:none}', '') === was);
  check('a "full" one has no padding, and vh goes by a window', was.includes('padding:0px') && was.includes('#component{width:100%') && was.includes('height:calc(90 * var(--rb-vh))'));
  const shown = snapshot(p).request.overview[0].blocks[0].perOption;
  check('the page gets whole mockups, and which one looks like today', shown[a].states.length === 1 && shown[a].width === 'full' && !shown[a].same && shown[b].same === true);
  check('vh: only lengths, in the CSS and in style', (() => {
    const html = previewDocument({ width: 300, css: '.h-50vh{top:-10vh;height:clamp(1px,1.5dvh,2px)}.h-\\[90vh\\]{margin:0}b{background:url(data:image/png;base64,9vh=)}', states: [{ name: 'a', html: '<b style="height:5vh">90vh</b>' }] }, 0);
    return html.includes('.h-50vh{top:calc(-10 * var(--rb-vh));height:clamp(1px,calc(1.5 * var(--rb-vh)),2px)}.h-\\[90vh\\]') && html.includes('base64,9vh=') && html.includes('style="height:calc(5 * var(--rb-vh))">90vh<');
  })());
  check('changed markup: only the states sent', (() => {
    const two = { width: 300, css: '', states: [{ name: 'A', html: 'a' }, { name: 'B', html: 'b' }] };
    return wholePreviews({ today: two, x: { states: [{ name: 'B', html: 'c' }] } }).x.states.map((s) => s.html).join() === 'a,c';
  })());

  check('files that are not there are told to the agent', (await mediaErrors(good && ask(good), root)).length === 0 && (await mediaErrors(ask({ today, [a]: { change: '.logo{background:url(gone.png)}' } }), root)).join().startsWith('gone.png: not in the project'));
  const edit = (perOption) => continueDecision({ decisionId: p.id, revise: { updateOptions: [], addOptions: [], addOverview: [{ title: 'More', blocks: [{ kind: 'preview', perOption }] }] } });
  const refused = await edit({ today: { ...today, css: 'b{background:url(/gone.png)}' } });
  check('a later preview with a missing file -> nothing applied', !refused.ok && refused.error.includes('gone.png') && p.request.overview.length === 1, refused.error);
  removePending(p.id);
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}

removePending(d.id);
check('removed decision -> 404', (await get(`/d/${d.id}?t=${d.token}`)).status === 404);

const expired = createPending(payload, -1);
check('expired decision -> 404', (await get(`/d/${expired.id}?t=${expired.token}`)).status === 404);

check('bound to 127.0.0.1 only', origin.startsWith('http://127.0.0.1:'));

// A decision about another project than the session's (projectRoot): its files, its editor links
{
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs');
  const { tmpdir, homedir } = await import('node:os');
  const { join, parse } = await import('node:path');
  const { resolveProjectRoot, DEFAULT_ROOT } = await import('../dist/files.js');
  const other = mkdtempSync(join(tmpdir(), 'reasonboard-other-'));
  mkdirSync(join(other, 'server'));
  writeFileSync(join(other, 'server', 'db.ts'), 'export const db = 1;\n');
  writeFileSync(join(other, '.env'), 'SECRET=1\n');

  check('no projectRoot -> the default root', (await resolveProjectRoot()).ok && (await resolveProjectRoot()).root === DEFAULT_ROOT);
  check('projectRoot: an existing folder -> ok', (await resolveProjectRoot(other)).ok);
  check('projectRoot: relative path -> error', !(await resolveProjectRoot('dental-site')).ok);
  check('projectRoot: missing folder -> error', !(await resolveProjectRoot(join(other, 'nope'))).ok);
  check('projectRoot: a file -> error', !(await resolveProjectRoot(join(other, 'server', 'db.ts'))).ok);
  check('projectRoot: drive root -> error', !(await resolveProjectRoot(parse(other).root)).ok);
  check('projectRoot: home folder -> error', !(await resolveProjectRoot(homedir())).ok);

  const od = createPending(payload, undefined, other);
  const tok = { 'x-reasonboard-token': od.token };
  const json = async (path, headers) => JSON.parse((await get(path, headers)).body);
  const ws = (await json(`/api/decisions/${od.id}`, tok)).workspace;
  check('the page gets the decision\'s own project as workspace root', ws?.root === other.replace(/\\/g, '/'), JSON.stringify(ws));
  const tree = await json(`/api/decisions/${od.id}/tree`, tok);
  check('the file tree is the other project\'s', tree?.files?.includes('server/db.ts') && !tree.files.includes('package.json'), JSON.stringify(tree));
  const sd = createPending(payload); // no projectRoot: the session's project
  const own = await json(`/api/decisions/${sd.id}/tree`, { 'x-reasonboard-token': sd.token });
  removePending(sd.id);
  check('another decision keeps the session\'s project', own?.files?.includes('package.json'));
  removePending(od.id);
  rmSync(other, { recursive: true, force: true });
}

await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
