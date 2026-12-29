// reasonBoard comparison: criteria × options, with the weighted fit. The developer adjusts it: the importance dots set a
// criterion's weight, and Recalculate works the totals out with the new ones (plain arithmetic: the agent isn't asked).
// They can also take criteria off, and add their own for the agent to score. Like ui/items.js, whose form it shares.
// SECURITY: text nodes only, as everywhere.
import { $, h, s, fit, scoreChip, enhanceRefs } from './shared.js';
import { tr } from './i18n.js';
import { asWaiting, change, drawForm, drawNotes, isOpen } from './items.js';
import { newTag, waiting } from './blocks.js';

const MAX = 5; // a weight goes from 1 to 5
const draft = new Map(); // criterion id -> the weight picked, until Recalculate
let req = null;
let meta = { agentWeights: {}, removed: [], requests: [] };
let drawn = null;
let busy = false;

const view = {
  kind: 'criteria',
  key: 'matrix',
  path: '/criteria',
  addBody: (text) => ({ action: 'add', text }),
  restore: ({ id }) => put(id, 'restore'),
  redraw: () => renderNotes(),
};

const weightOf = (c) => draft.get(c.id) ?? c.weight;

/** Draw the comparison if it changed. True when it did: the caller marks the chosen option's column again. */
export function renderMatrix(data) {
  req = data.request;
  const wasOpen = new Set(meta.requests.filter(isOpen).map((x) => x.requestId));
  meta = data.comparison ?? { agentWeights: {}, removed: [], requests: [] };
  const { criteria, options } = req;
  const pending = meta.requests.filter(isOpen).map((x) => asWaiting(x, 'criteria', data));
  const block = $('matrix-block');
  if ((!criteria.length && !meta.removed.length) || !options.some((o) => o.scores.length)) {
    block.hidden = true;
    return false;
  }
  block.hidden = false;
  // a draft that another tab applied, or for a criterion that is gone, is no draft any more
  for (const [id, w] of draft) if (!criteria.some((c) => c.id === id && c.weight !== w)) draft.delete(id);

  const key = JSON.stringify([criteria, options.map((o) => [o.id, o.name, o.scores]), meta, pending]);
  if (key === drawn) return false;
  const first = drawn === null;
  drawn = key;
  const focused = document.activeElement?.closest?.('.weight-pick') ? document.activeElement : null;
  draw(pending);
  renderNotes();
  if (first) wireFoot();
  renderWeights();
  if (focused) document.querySelector(`.weight-pick input[name="${CSS.escape(focused.name)}"]:checked`)?.focus();

  const arrived = meta.requests.filter((x) => x.criterionId && wasOpen.has(x.requestId)).flatMap((x) => criteria.find((c) => c.id === x.criterionId) ?? []);
  if (arrived.length) {
    $('matrix-says').textContent = tr('items.added', { item: arrived.map((c) => c.name).join(', ') });
    for (const c of arrived) row(c.id)?.classList.add('item-arrived');
  }
  void enhanceRefs($('matrix'));
  return true;
}

const row = (id) => $('matrix').querySelector(`tr[data-criterion="${CSS.escape(id)}"]`);

function draw(pending) {
  const { criteria, options } = req;
  const added = new Set(meta.requests.map((x) => x.criterionId).filter(Boolean));
  const tag = { isNew: (c) => added.has(c.id) };
  const cell = (...kids) => h('td', { class: 'item-cell', 'data-noexport': '' }, kids);
  const head = h(
    'thead',
    {},
    h('tr', {}, h('th', { scope: 'col' }, tr('matrix.criterion')), h('th', { scope: 'col' }, tr('matrix.weight'), ' ', editableTag()), options.map((o) => h('th', { scope: 'col', 'data-col': o.id }, o.name)), cell())
  );
  const body = h(
    'tbody',
    {},
    criteria.map((c) => {
      const scores = options.map((o) => o.scores.find((x) => x.criterionId === c.id));
      const best = Math.max(...scores.map((x) => x?.score ?? 0));
      const remove = tr('items.remove', { item: c.name });
      return h(
        'tr',
        { 'data-criterion': c.id, 'data-item': c.name },
        h('th', { scope: 'row' }, c.name, newTag(tag, c), c.description ? h('span', { class: 'crit-desc' }, c.description) : null),
        h('td', {}, weightPicker(c)),
        options.map((o, i) => {
          const sc = scores[i];
          if (!sc) return h('td', { 'data-col': o.id }, h('span', { class: 'na' }, '–'));
          return h('td', { 'data-col': o.id, class: sc.score === best && best > 0 ? 'best' : null }, scoreChip(sc.score), sc.note ? h('span', { class: 'note' }, sc.note) : null);
        }),
        cell(h('button', { type: 'button', class: 'item-x', title: remove, 'aria-label': remove, onclick: () => put(c.id, 'remove') }, '×'))
      );
    }),
    pending.map((p) => h('tr', { class: 'asked', 'data-noexport': '' }, h('th', { scope: 'row' }, p.text), h('td', { colspan: String(options.length + 2) }, waiting({ ...p, cancel: cancelButton(p.id) }))))
  );
  const fits = options.map((o) => fit(o, criteria));
  const bestFit = Math.max(...fits.map((f) => f ?? -1));
  const foot = h(
    'tfoot',
    {},
    h(
      'tr',
      {},
      h('th', { scope: 'row' }, tr('card.fit')),
      h('td', {}),
      options.map((o, i) => h('td', { 'data-col': o.id, class: fits[i] != null && fits[i] === bestFit ? 'best' : null }, fits[i] == null ? '–' : `${fits[i]}%`)),
      cell()
    )
  );
  $('matrix').replaceChildren(h('caption', { class: 'visually-hidden' }, tr('matrix.caption')), head, body, foot);
}

const cancelButton = (requestId) => h('button', { type: 'button', class: 'item-cancel', onclick: () => change(view, { action: 'cancel', requestId }) }, tr('items.cancel'));

// ---------- weights ----------
// The dots that show the importance also set it. They are radio buttons, so the arrow keys work too.
function weightPicker(c) {
  return h(
    'span',
    { class: 'weight-pick', role: 'radiogroup', 'aria-label': tr('matrix.weight.of', { item: c.name }), 'data-weight': c.id },
    Array.from({ length: MAX }, (_, i) => {
      const text = tr('matrix.importance', { weight: i + 1 });
      return h('input', {
        type: 'radio',
        name: `w-${c.id}`,
        value: i + 1,
        title: text,
        'aria-label': text,
        onchange: () => {
          if (i + 1 === c.weight) draft.delete(c.id);
          else draft.set(c.id, i + 1);
          renderWeights();
        },
      });
    })
  );
}

/** Next to the column's name: a pencil and a word, so the dots don't pass for a read-only rating. */
const editableTag = () =>
  h(
    'span',
    { class: 'editable-tag', 'data-noexport': '' },
    s('svg', { viewBox: '0 0 24 24', width: 12, height: 12, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, s('path', { d: 'M4 20l1-4L16 5l3 3L8 19z' })),
    tr('matrix.weight.editable')
  );

/** The dots, the buttons and the note, from the weights picked so far. The totals wait for Recalculate. */
function renderWeights() {
  for (const c of req.criteria) {
    const box = $('matrix').querySelector(`[data-weight="${CSS.escape(c.id)}"]`);
    const w = weightOf(c);
    box.classList.toggle('is-draft', draft.has(c.id));
    for (const input of box.children) {
      input.checked = Number(input.value) === w;
      input.classList.toggle('on', Number(input.value) <= w);
    }
  }
  const pending = draft.size > 0;
  $('matrix').classList.toggle('is-stale', pending);
  view.recalc.disabled = !pending || busy;
  view.reset.hidden = !req.criteria.some((c) => weightOf(c) !== meta.agentWeights[c.id]);
  view.reset.disabled = busy;
  const text = req.criteria.length ? tr(pending ? 'matrix.weights.changed' : 'matrix.weights.hint') : '';
  if (view.hint.textContent !== text) view.hint.textContent = text; // only when it changes: a screen reader reads it out
}

async function applyWeights(weights) {
  if (busy) return;
  busy = true;
  renderWeights();
  const ok = await change(view, { action: 'weights', weights });
  busy = false;
  if (ok) {
    draft.clear();
    const totals = $('matrix').tFoot.rows[0];
    totals.classList.remove('item-arrived');
    void totals.offsetWidth; // so the highlight plays again
    totals.classList.add('item-arrived');
    $('matrix-says').textContent = tr('matrix.recalculated', { totals: req.options.map((o) => `${o.name} ${fit(o, req.criteria) ?? 0}%`).join(', ') });
  }
  renderWeights();
}

// ---------- under the table ----------
function wireFoot() {
  view.hint = h('p', { class: 'hint', role: 'status' });
  view.recalc = h('button', { type: 'button', class: 'btn btn-primary recalc', onclick: () => applyWeights(Object.fromEntries(draft)) }, tr('matrix.recalculate'));
  view.reset = h('button', { type: 'button', class: 'item-cancel', onclick: () => applyWeights(Object.fromEntries(req.criteria.map((c) => [c.id, meta.agentWeights[c.id] ?? c.weight]))) }, tr('matrix.weights.reset'));
  view.foot = h('div', { class: 'items-foot' });
  $('matrix-foot').replaceChildren(h('div', { class: 'recalc-row' }, view.hint, view.reset, view.recalc), view.foot);
  drawForm(view);
}

function renderNotes() {
  drawNotes(view, { asked: meta.requests, gone: meta.removed.map((c) => ({ id: c.id, label: c.name })) });
}

async function put(id, action) {
  if (!(await change(view, { action, id }))) return;
  if (action === 'remove') [...view.foot.querySelectorAll('.item-back')].find((el) => el.dataset.id === id)?.focus();
  else row(id)?.querySelector('.item-x')?.focus();
}
