// reasonBoard interactive blocks: the developer adds a metric or a risk to a block, and takes off what doesn't matter
// to them. They type a few words in place; the agent sends that one entry, never the block again. Used by the decision
// page (app.js), the deep dives (dive.js) and the tab of a component (tab-decision.js). The agent's data and the developer's changes come apart in the snapshot
// (src/items.ts) and are put together here, so only the blocks that changed are drawn again.
// SECURITY: text nodes only, as everywhere.
import { h, api, queuedHint, enhanceRefs } from './shared.js';
import { tr, serverText } from './i18n.js';
import { renderBlock } from './blocks.js';
import { updatePreview } from './preview.js';

const LABEL = { metrics: 'label', risks: 'risk' }; // the field that names an item (src/items.ts)
const [, , , place, name] = location.pathname.split('/');
const diveOption = place === 'options' ? name : null;
let page = diveOption ? { kind: 'dive', optionId: decodeURIComponent(diveOption) } : { kind: 'decision' };
/** The page of one component shows the blocks of its own decision, and that can be another one later. */
export function setBlocksPage(next) {
  page = next;
}

let snap = {};
let refresh = async () => {};
const views = new Set(); // the blocks on the page (one per open tab)
const forms = new Map(); // "section.block" -> what is being typed there: it outlives a redraw of the page
const dismissed = new Set(); // reasons the developer has read and closed

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const onThisPage = (x) => x.page.kind === page.kind && x.page.optionId === page.optionId && x.page.id === page.id;
export const isOpen = (x) => x.status === 'queued' || x.status === 'working';

/** Is the agent still to send something for this page's blocks? */
export const itemsPending = () => (snap.blockItems ?? []).some((x) => onThisPage(x) && isOpen(x)) || (page.kind === 'decision' && !!snap.comparison?.requests.some(isOpen));

/** What the row of a request says until the agent answers. */
export const asWaiting = (x, kind, { agentAway, agentSilent }) => ({
  id: x.requestId,
  text: x.text,
  status: x.status === 'working' ? tr(`items.${kind}.working`) : agentAway ? queuedHint(agentSilent) : tr('options.add.queued'),
});

export function setupItems(opts) {
  refresh = () => opts.refresh().catch(() => {}); // the poll tries again
}

/** Like renderBlock, but metrics and risks come with their controls. `at`: { section, block, tab? }, as the agent sent them. */
export function drawBlock(b, data, at) {
  if (!LABEL[b.kind] || !Array.isArray(data)) return renderBlock(b, data);
  const view = { b, data, at, key: `${page.id ? `${page.id}/` : ''}${at.section}.${at.block}`, body: h('div'), foot: h('div', { class: 'items-foot', 'data-noexport': '' }), says: h('p', { class: 'visually-hidden', role: 'status', 'data-noexport': '' }), drawn: null };
  Object.assign(view, {
    kind: b.kind,
    path: '/block-items',
    addBody: (text) => ({ action: 'add', target: target(view), text }),
    restore: ({ label }) => restore(view, label),
    redraw: () => draw(view),
  });
  view.el = h('div', { class: 'items' }, view.body, view.foot, view.says);
  views.add(view);
  draw(view);
  return view.el;
}

// ---------- the agent's blocks ----------
const drawnAs = new WeakMap(); // the element of a block -> its data when it was drawn

/**
 * A block per option (and maybe one for how it is today), as tabs. `at`: { section, block }; `names`: option id -> name;
 * `chosen()`: the option the developer has chosen, marked on its tab; `onTab`: the tab they are on now. Null: no tabs.
 */
export function tabbedBlock(b, at, { names, today, first, chosen, onTab }) {
  const keys = ['today', ...names.keys()].filter((k) => b.perOption[k] !== undefined);
  if (!keys.length) return null;
  const label = (k) => (k === 'today' ? today : names.get(k));
  const el = h('div', { class: 'tabbed' });
  const show = (sel) => {
    onTab(sel);
    const tabs = h(
      'nav',
      { class: 'tabs', role: 'tablist', 'aria-label': b.title ?? tr('overview.tabs') },
      keys.map((k) =>
        h(
          'button',
          { type: 'button', class: 'tab', role: 'tab', 'data-key': k, 'aria-selected': String(k === sel), title: label(k), onclick: () => show(k) },
          k === chosen() ? h('span', { class: 'tab-sel', 'aria-label': tr('tab.choice') }) : null,
          label(k)
        )
      )
    );
    el.replaceChildren(tabs, h('div', { class: 'tab-body', role: 'tabpanel' }, drawBlock(b, b.perOption[sel], { ...at, tab: sel })));
  };
  show(keys.includes(first) ? first : keys.includes(chosen()) ? chosen() : (keys.find((k) => k !== 'today') ?? keys[0]));
  return { el, keys, draw: show };
}

/** Sections that the agent said would follow: their titles, and that it is at it. */
export const comingSections = (titles, says) =>
  titles.map((title, i) =>
    h(
      'section',
      { class: 'section-coming', 'data-noexport': '' },
      h('h2', {}, title),
      i ? null : h('p', { class: 'card-asked-status', role: 'status' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', {}, says)),
      i ? null : h('ul', { class: 'skeleton', 'aria-hidden': 'true' }, h('li'), h('li'))
    )
  );

/** A block on the page, with its address (src/edits.ts). `body`: what it shows. */
export function blockEl(b, body, at) {
  const el = h('div', { class: `dblock k-${b.kind}`, 'data-at': at, 'data-kind': b.kind }, b.title ? h('h3', { class: 'dblock-h' }, b.title) : null, body);
  drawnAs.set(el, JSON.stringify(b));
  return el;
}

/**
 * Draw again only the blocks the agent changed in place, and the titles of their sections. `prefix`: "decision",
 * "dive:<optionId>" or "tab:<id>"; `ids`: what the ids of the sections start with; `make(b, section, block)` draws one. True if any changed.
 */
export function redrawEdited(sections, prefix, ids, make) {
  let changed = false;
  (sections ?? []).forEach((sec, i) => {
    sec.blocks.forEach((b, j) => {
      const old = document.querySelector(`.dblock[data-at="${CSS.escape(`${prefix}/${i}.${j}`)}"]`);
      if (!old || drawnAs.get(old) === JSON.stringify(b)) return;
      // mockups are frames: brought up to date where they are, or every one would load again and lose its place
      if (b.kind === 'preview' && JSON.parse(drawnAs.get(old)).title === b.title && updatePreview(old, b)) {
        drawnAs.set(old, JSON.stringify(b));
        changed = true;
        return;
      }
      const fresh = make(b, i, j);
      if (!fresh) return;
      if (old.classList.contains('wide')) fresh.classList.add('wide');
      old.replaceWith(fresh);
      changed = true;
    });
    const el = document.getElementById(`${ids}${i + 1}`);
    if (!el || el.dataset.title === sec.title) return;
    el.dataset.title = sec.title;
    const h2 = el.querySelector('h2');
    h2.replaceChildren(sec.title, ...[...h2.querySelectorAll('.tag-rev')].flatMap((tag) => [' ', tag]));
    changed = true;
  });
  return changed;
}

const editedBlock = (at) => document.querySelector(`[data-at="${CSS.escape(at ?? '')}"]`);
let editsSeen = null;

/** Show where the changes made since the last snapshot went. */
export function flashEdited({ edits = [] }) {
  const fresh = editsSeen === null ? [] : edits.slice(editsSeen);
  editsSeen = edits.length;
  for (const x of fresh) flash(editedBlock(x.block));
}

/** Scroll to a block and highlight it. False when it isn't on this page. */
export function showBlock(at) {
  const el = editedBlock(at);
  if (!el || el.hidden) return false;
  el.scrollIntoView({ block: 'center' });
  flash(el);
  return true;
}

function flash(el) {
  if (!el) return;
  el.classList.remove('block-edited');
  void el.offsetWidth; // so the highlight plays again
  el.classList.add('block-edited');
}

/** Which block's text box has the focus: ask before a redraw, give the answer to updateItems after it. */
export const focusedForm = () => document.activeElement?.closest?.('.items-form')?.dataset.key ?? null;

/** Apply a snapshot: only the blocks whose items changed are drawn again. */
export function updateItems(data, focused = null) {
  const wasOpen = new Set((snap.blockItems ?? []).filter(isOpen).map((x) => x.requestId));
  snap = data;
  for (const view of views) {
    if (!view.el.isConnected) views.delete(view);
    else draw(view, wasOpen);
  }
  document.body.classList.toggle('item-asked', itemsPending());
  if (focused && !focusedForm()) document.querySelector(`.items-form[data-key="${focused}"] input`)?.focus();
}

function draw(view, wasOpen = new Set()) {
  const { b, data, at } = view;
  const name = (item) => item[LABEL[b.kind]];
  const here = (x) => onThisPage(x) && x.section === at.section && x.block === at.block;
  const asked = (snap.blockItems ?? []).filter(here);
  const removed = (snap.removedItems ?? []).filter(here).map((x) => x.label);

  const all = [...data];
  const fresh = new Set(); // names of what was added here
  const elsewhere = []; // added for other options only
  for (const x of asked.filter((x) => x.items)) {
    const item = x.items[at.tab ?? ''] ?? x.items[''];
    if (!item) {
      if (at.tab && at.tab !== 'today') elsewhere.push(name(Object.values(x.items)[0]));
      continue;
    }
    const known = all.find((y) => same(name(y), name(item)));
    if (!known) all.push(item);
    fresh.add(name(known ?? item));
  }
  const isRemoved = (label) => removed.some((r) => same(r, label));
  const shown = all.filter((x) => !isRemoved(name(x)));
  const gone = all.filter((x) => isRemoved(name(x))).map(name);
  const notHere = elsewhere.filter((label) => !isRemoved(label));
  const pending = asked.filter(isOpen).map((x) => asWaiting(x, b.kind, snap));

  const key = JSON.stringify([shown.map(name), [...fresh], gone, notHere, pending, reasonOf(asked)?.requestId]);
  if (view.drawn === key) return;
  const first = view.drawn === null;
  view.drawn = key;

  const items = {
    isNew: (item) => fresh.has(name(item)),
    remove: (item) => h('button', { type: 'button', class: 'item-x', title: tr('items.remove', { item: name(item) }), 'aria-label': tr('items.remove', { item: name(item) }), 'data-noexport': '', onclick: () => remove(view, name(item)) }, '×'),
    pending: pending.map((p) => ({
      ...p,
      cancel: h('button', { type: 'button', class: 'item-cancel', onclick: () => change(view, { action: 'cancel', requestId: p.id }) }, tr('items.cancel')),
    })),
  };
  const body = shown.length || pending.length ? renderBlock(b, shown, items) : null;
  view.body.replaceChildren(...(body ? [body] : []));

  drawNotes(view, { asked, notHere, gone: gone.map((label) => ({ label })) });
  if (first) drawForm(view);

  // What the developer asked for has just arrived: show where it went.
  const arrived = asked.filter((x) => x.items && wasOpen.has(x.requestId));
  if (arrived.length) {
    const names = arrived.map((x) => name(x.items[at.tab ?? ''] ?? Object.values(x.items)[0]));
    view.says.textContent = tr('items.added', { item: names.join(', ') });
    for (const el of view.body.querySelectorAll('[data-item]')) if (names.includes(el.dataset.item)) el.classList.add('item-arrived');
  }
  void enhanceRefs(view.body);
}

// The agent's last reason for not adding something, until the developer has read it.
function reasonOf(asked) {
  const last = asked.at(-1);
  return last?.reason && !dismissed.has(last.requestId) ? last : null;
}

/** Under a list: why something was not added, what is only for other options, and what was taken off. */
export function drawNotes(view, { asked, notHere = [], gone }) {
  const reason = reasonOf(asked);
  view.reason = reason?.requestId;
  const dismiss = () => {
    dismissed.add(reason.requestId);
    view.redraw();
    view.add?.focus();
  };
  view.changed ??= h('div', { class: 'items-changed' });
  view.changed.replaceChildren(
    ...(reason
      ? [
          h(
            'p',
            { class: 'items-note is-declined', role: 'status' },
            h('span', {}, h('strong', {}, tr('items.declined')), ' ', reason.reason),
            h('button', { type: 'button', class: 'item-x', title: tr('items.dismiss'), 'aria-label': tr('items.dismiss'), onclick: dismiss }, '×')
          ),
        ]
      : []),
    ...notHere.map((label) => h('p', { class: 'items-na' }, tr('items.elsewhere', { item: label }))),
    ...(gone.length
      ? [
          h(
            'p',
            { class: 'items-removed' },
            h('span', {}, tr('items.removed')),
            gone.map((x) => {
              const text = tr('items.restore', { item: x.label });
              return h('button', { type: 'button', class: 'item-back', 'data-label': x.label, 'data-id': x.id, title: text, 'aria-label': text, onclick: () => view.restore(x) }, h('span', {}, x.label), h('span', { 'aria-hidden': 'true' }, '↺'));
            })
          ),
        ]
      : [])
  );
}

// ---------- adding ----------
// `view`: { kind, key, path, addBody(text), restore(item), redraw(), foot }. The comparison (ui/matrix.js) has one too.
// A quiet button at the end of the list; it turns into the text box right there.
function openForm(view) {
  forms.set(view.key, { text: '', error: null, sending: false });
  if (view.reason) dismissed.add(view.reason); // about the last one: read by now
  view.redraw();
  drawForm(view);
  view.input.focus();
}

export function drawForm(view) {
  const { kind, key } = view;
  const form = forms.get(key);
  if (!form) {
    view.add = h('button', { type: 'button', class: 'items-add', onclick: () => openForm(view) }, `+ ${tr(`items.${kind}.add`)}`);
    view.foot.replaceChildren(view.changed, view.add);
    return;
  }
  const error = h('p', { class: 'items-note is-error', role: 'alert', hidden: !form.error }, form.error);
  const send = h('button', { type: 'submit', class: 'btn items-send', disabled: form.sending || !form.text.trim() }, tr('options.add'));
  const fail = (text) => {
    form.error = text;
    error.textContent = text ?? '';
    error.hidden = !text;
  };
  const close = () => {
    forms.delete(key);
    drawForm(view);
    view.add.focus();
  };
  view.input = h('input', {
    type: 'text',
    class: 'option-input',
    maxlength: 120,
    autocomplete: 'off',
    'aria-label': tr(`items.${kind}.add`),
    placeholder: tr(`items.${kind}.placeholder`),
    oninput: (e) => {
      form.text = e.target.value;
      send.disabled = form.sending || !form.text.trim();
      if (form.error) fail(null);
    },
    onkeydown: (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    },
  });
  view.input.value = form.text;
  const submit = async (e) => {
    e.preventDefault();
    const text = form.text.trim();
    if (!text || form.sending) return;
    form.sending = send.disabled = true;
    const problem = await post(view.path, view.addBody(text));
    form.sending = false;
    if (problem) {
      send.disabled = !form.text.trim();
      return fail(tr('options.add.error', { error: problem }));
    }
    // sent: the row that waits for the agent is in the block now. Anything typed meanwhile stays.
    if (form.text.trim() === text) close();
    await refresh();
  };
  view.foot.replaceChildren(
    view.changed,
    h('form', { class: 'items-form', 'data-key': key, onsubmit: submit }, view.input, send, h('button', { type: 'button', class: 'item-cancel', onclick: close }, tr('items.cancel'))),
    error
  );
}

// ---------- removing, and the server ----------
const target = ({ b, at }) => ({ page, section: at.section, block: at.block, kind: b.kind });

async function remove(view, label) {
  if (await change(view, { action: 'remove', target: target(view), label }))
    [...view.foot.querySelectorAll('.item-back')].find((el) => el.dataset.label === label)?.focus(); // where it went: Enter puts it back
}

async function restore(view, label) {
  if (await change(view, { action: 'restore', target: target(view), label })) [...view.body.querySelectorAll('.item-x')].find((el) => el.closest('[data-item]')?.dataset.item === label)?.focus();
}

/** Send a change and draw it; a problem shows in the block. */
export async function change(view, action) {
  const problem = await post(view.path, action);
  view.foot.querySelector('.items-failed')?.remove();
  if (problem) view.foot.append(h('p', { class: 'items-note is-error items-failed', role: 'alert' }, tr('items.failed', { error: problem })));
  await refresh();
  return !problem;
}

/** null when it worked, else what went wrong, in the page's language. */
async function post(path, action) {
  try {
    const r = await api(path, { method: 'POST', body: JSON.stringify(action) });
    return r.ok ? null : serverText((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
  } catch {
    return tr('items.offline'); // the server is gone, or not reachable for a moment
  }
}
