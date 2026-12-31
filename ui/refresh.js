// reasonBoard: keeping the mockups up to date with the code (src/refresh.ts). The "Update mockups" button by the
// controls of a preview, and a line under them that says how it is going: also when the agent starts on its own, after
// a change it applied. Nothing is compared until the button is pressed. The mockups stay as they are until the new ones
// are there.
// SECURITY: the note and the names were written by an LLM: text nodes only, never HTML.
import { h, api, queuedHint, withHelp } from './shared.js';
import { serverText, tr } from './i18n.js';

const MAX_FILES = 4; // named in the line; the rest as a number

const controls = new Set(); // one for each preview on the page
let snap = null;
let asking = false;
let said = null; // the answer to the button, until something else happens: { kind: 'asked' | 'unchanged' | 'error', error }
let followed = null; // the update that this page saw going on: it says how that one ended

/** A new snapshot: the line under every preview says what it says now. */
export function updateRefresh(data) {
  snap = data;
  const { id, last } = data.mockupUpdate;
  if (said?.kind === 'asked' && !id) followed = last?.id ?? null; // it ended before this page saw it going on
  followed = id ?? followed;
  if (id || said?.kind === 'asked') said = null;
  drawAll();
}
function drawAll() {
  for (const c of controls) {
    if (c.placed && !c.el.isConnected) controls.delete(c); // its preview was drawn again
    else c.draw();
    c.placed ||= c.el.isConnected;
  }
}

async function ask(force) {
  if (asking) return;
  asking = true;
  said = null;
  drawAll();
  try {
    const r = await api('/mockups', { method: 'POST', body: JSON.stringify({ force }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    said = { kind: j.status }; // the page hears of the rest in the next snapshot
  } catch (e) {
    said = { kind: 'error', error: serverText(e.message ?? e) };
  }
  asking = false;
  drawAll();
}

const dots = () => h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
const files = (list) => [' ', tr('refresh.files'), ' ', ...list.slice(0, MAX_FILES).flatMap((f, i) => [i ? ', ' : '', h('code', {}, f)]), list.length > MAX_FILES ? ` +${list.length - MAX_FILES}` : ''];

/** What the line says, and what it goes by: the same again is not read out again. */
function news() {
  const { status, files: changed, last } = snap.mockupUpdate;
  if (said?.kind === 'error') return { key: said, content: [tr('refresh.error', { error: said.error })], kind: 'is-error' };
  if (status || said?.kind === 'asked') {
    const away = snap.agentAway && status !== 'working' ? queuedHint(snap.agentSilent) : null;
    const content = away ? [dots(), h('span', {}, away)] : status === 'working' ? [dots(), h('span', {}, tr('refresh.working'), ...(changed.length ? files(changed) : []))] : [dots(), h('span', {}, tr('refresh.queued'))];
    return { key: [status, away, changed], content };
  }
  if (said?.kind === 'unchanged') return { key: said, content: [h('span', {}, tr('refresh.unchanged')), h('button', { type: 'button', class: 'linkbtn pv-check', onclick: () => ask(true) }, tr('refresh.anyway'))] };
  if (last && last.id === followed) return { key: last, content: [h('span', {}, last.drew ? `✓ ${tr('refresh.done')}` : tr('refresh.same'), last.note ? ` ${last.note}` : '')], kind: 'is-done' };
  return { key: null, content: [] };
}
/** What they had saved or were trying in a component that is not in the mockups any more. */
const lost = () =>
  snap.mockupUpdate.unplaced.map(({ name, component, options }) => {
    const where = options.join(', '); // none in a mockup without tabs
    const says = name ? (where ? 'refresh.lost.in' : 'refresh.lost') : where ? 'refresh.lost.draft.in' : 'refresh.lost.draft';
    return h('p', {}, tr(says, { change: name, component, options: where }));
  });

/** `button`: not on a Component focus page, where only one component shows. */
export function refreshControl({ button = true } = {}) {
  const press = button ? h('button', { type: 'button', class: 'pv-btn', title: tr('refresh.tip'), onclick: () => ask(false) }) : null;
  const line = h('p', { class: 'pv-news pv-refresh', role: 'status', 'data-noexport': '', hidden: true });
  const warning = h('div', { class: 'callout tone-warning pv-lost', role: 'status', 'data-noexport': '', hidden: true });
  const shown = {};
  const put = (name, el, key, content, kind = '') => {
    const now = JSON.stringify([key, kind]);
    if (shown[name] === now) return;
    shown[name] = now;
    el.hidden = !content.length;
    el.classList.remove('is-done', 'is-error');
    if (kind) el.classList.add(kind);
    el.replaceChildren(...content);
  };
  const c = {
    el: line,
    placed: false,
    draw() {
      if (!snap) return;
      const busy = asking || !!snap.mockupUpdate.status || said?.kind === 'asked';
      if (press) {
        press.disabled = busy;
        press.textContent = tr(asking ? 'refresh.checking' : busy ? 'refresh.updating' : 'refresh.button');
      }
      const { key, content, kind } = asking ? { key: 'asking', content: [] } : news();
      put('line', line, key, content, kind);
      put('warning', warning, snap.mockupUpdate.unplaced, lost());
    },
  };
  if (press) press.textContent = tr('refresh.button');
  controls.add(c);
  c.draw();
  return { button: press && withHelp(press, 'update', 'pv-group pv-update'), line, warning };
}
