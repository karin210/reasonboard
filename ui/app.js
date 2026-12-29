// reasonBoard decision view.
import { $, h, s, api, pageUrl, focusUrl, decisionId, markdown, LEVEL, badge, fit, prosCons, diagram, showBanner, showConnection, showAway, queuedHint, WAITING_TIP, setWorkspace, enhanceRefs, wireEditorPicker, watchPresence } from './shared.js';
import { tr, serverText } from './i18n.js';
import { previewBlock } from './preview.js';
import { renderMatrix } from './matrix.js';
import { blockEl, drawBlock, flashEdited, focusedForm, itemsPending, redrawEdited, setupItems, updateItems } from './items.js';
import { createPanel } from './panel.js';
import { createDecisionBar } from './decision-bar.js';
import { inOptions, nameAs } from './tab-decision.js';
import { enableExport } from './export.js';
import { zoomable } from './zoom.js';
// SECURITY: every string in the request was written by an LLM that read arbitrary code.
// It is rendered with text nodes / textContent ONLY. Never innerHTML, never style attributes
// (the CSP forbids inline styles; use classes or the CSSOM).

// ---------- state ----------
const POLL_MS = 2000;
const state = {
  // from the server snapshot
  req: null,
  version: -1,
  status: 'pending',
  agentWaiting: false,
  agentSilent: false, // its next call is overdue: its client may be asking for permission
  agentAway: false, // the agent stopped waiting: the developer left the view (it answers in its chat now)
  closedVia: null, // 'view' | 'chat': where the decision was made
  decidedOptionId: null,
  deadline: null,
  threads: [],
  revisions: [],
  dives: [],
  optionRequests: [], // options the developer asked the agent to weigh
  removedOptions: [], // the ones they took off the page, to put back: { id, name }
  newPick: null, // the agent is recommending another one, as they took off the one it had: 'queued' | 'working'
  maxOptions: 6,
  questionsAsked: 0,
  maxQuestions: 12,
  maxTopics: 8,
  // local UI state
  selected: null, // option id
  view: null, // topology tab key
  showDropped: true, // draw connections that exist today but not in the option
  overviewTabs: new Map(), // overview block key -> the tab shown (an option id or "today")
  overviewDraws: [], // per-option overview blocks: { keys, draw(key) }, to follow the selection
  sectionsDrawn: 0, // how many overview sections are on the page
  overviewSeen: null, // the overview section titles shown so far: later ones were added during the discussion
  diagramTitle: null, // the overview section title the agent gave the diagram
  optionSending: false, // an option typed on the page is on its way to the server
  optionError: null, // why the option typed last could not be sent
  optionsAsked: null, // the placeholder cards as drawn: they are redrawn only when they change
  closed: false,
  timers: [],
};
let topoZoom; // the architecture diagram's zoom (ui/zoom.js)
let panel; // the discussion panel (ui/panel.js), shared with the deep-dive pages
let bar; // the decision bar (ui/decision-bar.js), the same on the deep-dive pages

// ---------- boot ----------
boot();

async function boot() {
  window.name = `reasonboard-decision-${decisionId}`; // links from the deep dives ("open it") come back to this tab
  let data;
  try {
    const r = await api();
    if (r.status === 404) return showClosed('expired');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = await r.json();
  } catch (e) {
    return showBanner('err', tr('error.load'), String(e.message ?? e));
  }
  $('show-dropped').addEventListener('change', (e) => {
    state.showDropped = e.target.checked;
    renderTopologyTabs();
  });
  wireOptionForm();
  setupItems({ refresh });
  topoZoom = zoomable($('topo'));
  $('topo-zoom').append(topoZoom.controls);
  bar = createDecisionBar({
    onSelect: select,
    onSent: () => close('decided'),
    onStopped: () => close('stopped'),
    onClosed: showClosed,
  });
  panel = createPanel({ bar: bar.el, refresh, onClosed: showClosed, examples: homeExamples });
  setWorkspace(data.workspace);
  wireEditorPicker($('editor-select'));
  try {
    applySnapshot(data);
  } catch (e) {
    console.error(e);
    return showBanner(
      'err',
      tr('error.display'),
      tr('error.display.detail', { error: e.message ?? e })
    );
  }
  if (state.closed) return;
  state.timers.push(setInterval(renderStatus, 1000));
  startPolling();
  watchPresence(() => refresh().catch(() => {})); // leaving the view frees the agent for the chat
}

/** Apply a server snapshot; only the parts that changed are re-rendered. */
function applySnapshot(data) {
  const first = state.req === null;
  setWorkspace(data.workspace);
  const revisions = data.revisions ?? [];
  const ids = (list) => list.map((o) => o.id).join();
  const requestChanged = first || revisions.length !== state.revisions.length || ids(data.request.options) !== ids(state.req.options);
  const pickChanged = (data.newPick ?? null) !== state.newPick;
  const wasAsked = new Set(openOptionRequests().map((x) => x.requestId));
  Object.assign(state, {
    version: data.version ?? 0,
    status: data.status ?? 'pending',
    agentWaiting: data.agentWaiting ?? true,
    agentAway: !!data.agentAway,
    agentSilent: !!data.agentSilent,
    closedVia: data.closedVia ?? null,
    decidedOptionId: data.decidedOptionId ?? null,
    deadline: data.deadline ?? null,
    threads: data.threads ?? [],
    revisions,
    dives: data.dives ?? [],
    optionRequests: data.optionRequests ?? [],
    removedOptions: data.removedOptions ?? [],
    newPick: data.newPick ?? null,
    maxOptions: data.maxOptions ?? 6,
    questionsAsked: data.questionsAsked ?? 0,
    maxQuestions: data.maxQuestions ?? 12,
    maxTopics: data.maxTopics ?? 8,
    req: data.request,
  });
  if (first) renderIntro();
  const typing = focusedForm();
  if (requestChanged) renderDecision();
  else {
    if (pickChanged) renderRecommendation();
    // blocks the agent changed because the developer asked: only those
    if (redrawEdited(state.req.overview, 'decision', 'ov', overviewBlock)) {
      state.overviewSeen = new Set((state.req.overview ?? []).map((sec) => sec.title));
      enableExport($('main'));
    }
    addSections();
    if (diagramKey() !== state.diagramDrawn) renderTopologyTabs();
  }
  if (renderMatrix(data)) {
    renderFits(); // the same number on the cards: it must not say something else there
    applySelection();
    enableExport($('main'));
  }
  updateItems(data, typing);
  renderTabChoices(data.tabChoices ?? []);
  flashEdited(data);
  const answered = state.optionRequests.filter((x) => (x.optionId || x.reason) && wasAsked.has(x.requestId));
  if (answered.length) state.optionError = null; // it may have been about one of these ("already being weighed")
  renderOptionRequests();
  for (const x of answered) if (x.optionId) flashCard(x.optionId); // its card took the placeholder's place
  panel.update(data);
  // project references -> editor links (only real files / defined symbols are linked)
  for (const id of ['context', 'rec', 'preface', 'options', 'overview']) enhanceRefs($(id));
  renderDiveStatus();
  renderStatus();
  if (data.status !== 'pending' && !state.closed) showClosed(data.status);
}

/** Takes a saved change out of the main options. */
async function dropSaved(button, { focusId, id, optionId }) {
  button.disabled = true;
  try {
    const r = await api('/tab', { method: 'POST', body: JSON.stringify({ focusId, do: { action: 'drop', id, optionId } }) });
    if (!r.ok && r.status !== 409) throw new Error(`HTTP ${r.status}`); // 409: it is gone already
    await refresh();
  } catch {
    button.disabled = false;
  }
}

// What the developer chose for one component, on a tab of its own, while this decision is open.
function renderTabChoices(list) {
  const key = JSON.stringify(list);
  if (key === state.tabChoices) return;
  state.tabChoices = key;
  $('tab-choices').hidden = !list.length;
  $('tab-choices-list').replaceChildren(
    ...list.map((x) =>
      h(
        'li',
        {},
        h('a', { href: focusUrl(x.focusId), target: `reasonboard-focus-${decisionId}-${x.focusId}` }, x.component),
        ` · ${x.title}: `,
        h('strong', {}, nameAs(x.name, x.baseName)),
        ' ',
        inOptions(x.in),
        h('span', { class: `tab-state is-${x.status}` }, tr(`tab.state.${x.status}`)),
        x.status === 'saved' && !state.closed ? h('button', { type: 'button', class: 'linkbtn tab-drop', 'aria-label': tr('tab.drop.name', { choice: x.name }), onclick: (e) => dropSaved(e.currentTarget, x) }, tr('tab.drop')) : null
      )
    )
  );
}

function renderIntro() {
  const req = state.req;
  document.title = `${req.title} · reasonBoard`;
  $('title').textContent = req.title;
  $('context').replaceChildren(...markdown(req.context));
  collapseContext();
}

// Everything the agent can revise during the discussion.
function renderDecision() {
  renderRecommendation();
  renderOptions();
  renderOverview();
  renderTopologyTabs();
  bar.setOptions(state.req.options); // the first time, it brings back a choice made earlier (or in another tab)
  if (bar.selected !== state.selected) select(bar.selected);
  applySelection();
  enableExport($('main'));
}

// Long context would push the options below the fold: collapse it behind a toggle.
function collapseContext() {
  const ctx = $('context');
  const btn = $('ctx-toggle');
  if (ctx.scrollHeight <= 320) return;
  ctx.classList.add('collapsed');
  btn.hidden = false;
  btn.textContent = tr('intro.expand');
  btn.setAttribute('aria-expanded', 'false');
  btn.addEventListener('click', () => {
    const collapsed = ctx.classList.toggle('collapsed');
    btn.textContent = tr(collapsed ? 'intro.expand' : 'intro.collapse');
    btn.setAttribute('aria-expanded', String(!collapsed));
  });
}

// ---------- recommendation ----------
function renderRecommendation() {
  const rec = state.req.recommendation;
  const box = $('rec');
  box.hidden = !rec && !state.newPick;
  if (box.hidden) return;
  if (!rec) {
    const dots = h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
    const text = state.newPick === 'working' ? tr('rec.again') : state.agentAway ? queuedHint(state.agentSilent) : tr('rec.again.queued');
    return void box.replaceChildren(h('header', { class: 'rec-head' }, h('h2', { id: 'rec-h', class: 'rec-label' }, tr('rec.label'))), h('p', { class: 'rec-body rec-again', role: 'status' }, dots, h('span', {}, text)));
  }
  const opt = optionById(rec.optionId);
  box.replaceChildren(
    h(
      'header',
      { class: 'rec-head' },
      s('svg', { viewBox: '0 0 24 24', width: '20', height: '20', 'aria-hidden': 'true', class: 'rec-icon' }, s('path', { d: 'M12 2.5l2.6 6.1 6.6.6-5 4.4 1.5 6.5L12 16.7l-5.7 3.4 1.5-6.5-5-4.4 6.6-.6z' })),
      h('div', {}, h('h2', { id: 'rec-h', class: 'rec-label' }, tr('rec.label')), h('p', { class: 'rec-choice' }, opt?.name ?? rec.optionId))
    ),
    h('p', { class: 'rec-body' }, rec.rationale)
  );
}

// ---------- option cards ----------
// For reading and comparing only: the choice is made in the decision bar, and the cards show which it is.

function renderOptions() {
  const { options, recommendation } = state.req;
  for (const el of document.querySelectorAll('.card')) el.remove();
  $('options').prepend(
    ...options.map((o) => {
      const cardId = `opt-${o.id}`;
      return h(
        'article',
        {
          class: 'card',
          'data-id': o.id,
          'aria-labelledby': `${cardId}-name`,
        },
        h(
          'header',
          { class: 'card-top' },
          h('h3', { id: `${cardId}-name` }, o.name),
          h('span', { class: 'tag-choice', hidden: true }, tr('card.choice')),
          revisionTag(o),
          recommendation?.optionId === o.id ? h('span', { class: 'tag-rec' }, tr('card.recommended')) : null,
          options.length > 1 ? removeButton(o) : null // one has to stay
        ),
        h('p', { class: 'summary' }, o.summary),
        h(
          'dl',
          { class: 'badges' },
          badge(tr('badge.effort'), o.effort, LEVEL.effort),
          badge(tr('badge.risk'), o.risk, LEVEL.risk),
          badge(tr('badge.reversibility'), o.reversibility, LEVEL.reversibility)
        ),
        h(
          'p',
          { class: 'fit', title: tr('card.fit.tip'), 'data-fit': o.id },
          h('label', { for: `${cardId}-fit` }, tr('card.fit')),
          h('meter', { id: `${cardId}-fit`, class: 'fit-meter', min: '0', max: '100' }),
          h('span', { class: 'fit-val', 'aria-hidden': 'true' })
        ),
        h('div', { class: 'pc' }, prosCons(o)),
        h(
          'footer',
          { class: 'card-foot' },
          h('span', { class: 'dive-status', 'data-dive-status': o.id }),
          h(
            'a',
            {
              class: 'btn-dive',
              href: pageUrl(o.id),
              // one named tab per option: clicking again brings that tab back instead of opening a duplicate
              target: `reasonboard-dive-${decisionId}-${o.id}`,
              title: tr('card.dive.tip'),
            },
            tr('card.dive'),
            h('span', { 'aria-hidden': 'true' }, ' →')
          )
        )
      );
    })
  );
  renderRemoved();
  renderDiveStatus();
  renderFits();
}

// Taking an option off the page takes everything about it along: the server sends the page without it (src/options.ts),
// and it can be put back as it was.
function removeButton(o) {
  const text = tr('items.remove', { item: o.name });
  return h('button', { type: 'button', class: 'item-x card-x', title: text, 'aria-label': text, 'data-noexport': '', onclick: () => changeOption('remove', o) }, '×');
}

function renderRemoved() {
  const el = $('options-removed');
  el.hidden = !state.removedOptions.length;
  el.replaceChildren(
    h('span', {}, tr('options.removed')),
    ...state.removedOptions.map((o) => {
      const text = tr('items.restore', { item: o.name });
      return h('button', { type: 'button', class: 'item-back', 'data-id': o.id, title: text, 'aria-label': text, onclick: () => changeOption('restore', o) }, h('span', {}, o.name), h('span', { 'aria-hidden': 'true' }, '↺'));
    })
  );
}

async function changeOption(action, { id, name }) {
  if (state.closed || state.optionChanging) return;
  state.optionChanging = true;
  state.optionError = null;
  try {
    const r = await api('/options', { method: 'POST', body: JSON.stringify({ action, id }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
    await refresh();
    $('options-says').textContent = tr(action === 'remove' ? 'options.removed.said' : 'items.added', { item: name });
    // the button that was pressed is gone: on to the one that undoes it
    if (action === 'remove') $('options-removed').querySelector(`[data-id="${CSS.escape(id)}"]`)?.focus();
    else {
      flashCard(id);
      document.querySelector(`.card[data-id="${CSS.escape(id)}"] .card-x`)?.focus();
    }
  } catch (err) {
    state.optionError = tr('items.failed', { error: serverText(err.message ?? err) });
    renderOptionForm();
  } finally {
    state.optionChanging = false;
  }
}

function renderFits() {
  for (const el of document.querySelectorAll('[data-fit]')) {
    const pct = fit(optionById(el.dataset.fit), state.req.criteria);
    el.hidden = pct == null;
    if (pct == null) continue;
    el.querySelector('meter').value = pct;
    for (const x of el.querySelectorAll('meter, .fit-val')) x.textContent = `${pct}%`;
  }
}

// ---------- another option ----------
// The developer types an option in the last card and the agent weighs it like the others. Until its card
// comes, a placeholder with what they typed stands before it.
const openOptionRequests = () => state.optionRequests.filter((x) => x.status === 'queued' || x.status === 'weighing');

function wireOptionForm() {
  const input = $('option-input');
  input.addEventListener('input', () => {
    state.optionError = null;
    renderOptionForm();
  });
  $('option-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name || state.optionSending || state.closed) return;
    state.optionSending = true;
    state.optionError = null;
    renderOptionForm();
    try {
      const r = await api('/options', { method: 'POST', body: JSON.stringify({ name }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
      if (input.value.trim() === name) input.value = '';
    } catch (err) {
      state.optionError = tr('options.add.error', { error: serverText(err.message ?? err) });
    }
    await refresh().catch(() => {}); // the poll tries again
    state.optionSending = false;
    renderOptionForm();
  });
}

function renderOptionForm() {
  const open = openOptionRequests().length;
  const full = state.req.options.length + open >= state.maxOptions;
  const typed = !!$('option-input').value.trim();
  $('option-input').disabled = full;
  $('option-add').disabled = full || state.optionSending || !typed;
  // "Loading..." until the agent answers; typing another option brings "Add" back, to ask for it meanwhile
  $('option-add').textContent = tr(state.optionSending || (open && !typed) ? 'options.add.loading' : 'options.add');
  // a class on the body: showConnection sets the pill's own classes anew every second
  document.body.classList.toggle('option-asked', state.optionSending || open > 0);
  const last = state.optionRequests.at(-1);
  const declined = !state.optionError && last?.status === 'declined';
  const parts = state.optionError
    ? [state.optionError]
    : declined
      ? [h('strong', {}, tr('options.add.declined')), ' ', last.reason]
      : full
        ? [tr('options.add.full', { n: state.maxOptions })]
        : [];
  const el = $('option-note');
  const text = parts.map((x) => x.textContent ?? x).join('');
  if (el.textContent !== text) el.replaceChildren(...parts); // only when it changes: a screen reader reads it out each time
  el.classList.toggle('is-error', !!state.optionError);
  el.classList.toggle('is-declined', declined);
}

function renderOptionRequests() {
  renderOptionForm();
  const cards = openOptionRequests().map((x) => ({
    name: x.name,
    text: x.status === 'weighing' ? tr('options.add.weighing') : state.agentAway ? queuedHint(state.agentSilent) : tr('options.add.queued'),
  }));
  const key = JSON.stringify(cards);
  if (state.optionsAsked === key) return;
  state.optionsAsked = key;
  for (const el of document.querySelectorAll('.card-asked')) el.remove();
  $('option-adder').before(
    ...cards.map((c) =>
      h(
        'article',
        { class: 'card-asked', 'aria-label': c.name },
        h('h3', {}, c.name),
        h('p', { class: 'card-asked-status', role: 'status' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', {}, c.text)),
        h('ul', { class: 'skeleton', 'aria-hidden': 'true' }, h('li'), h('li'))
      )
    )
  );
}

// "Preparing…" / "Ready" next to each card's Dive into link.
function renderDiveStatus() {
  for (const el of document.querySelectorAll('[data-dive-status]')) {
    const dive = state.dives.find((x) => x.optionId === el.dataset.diveStatus);
    el.textContent = dive ? tr(`dives.${dive.status}`) : '';
    el.className = `dive-status${dive ? ` is-${dive.status}` : ''}`;
  }
}


// The page follows the decision bar's choice (made here, or in another tab: `remote`).
function select(id, { remote = false } = {}) {
  if (state.closed || (id && !optionById(id))) return;
  state.selected = id ?? null;
  applySelection();
  if (!id) return renderTopologyTabs();
  if (optionById(id).topology) showView(id);
  else renderTopologyTabs(); // refresh the "selected" dot on tabs
  for (const x of state.overviewDraws) if (x.keys.includes(id)) x.draw(id); // per-option blocks follow the choice
  if (remote) flashCard(id); // chosen on another page: show where it is here
}

function flashCard(id) {
  const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
  card?.classList.add('flash');
  setTimeout(() => card?.classList.remove('flash'), 1600);
}

// Re-apply the selection to freshly rendered cards/matrix (after a revision, too).
function applySelection() {
  const id = state.selected && optionById(state.selected) ? state.selected : null;
  state.selected = id;
  for (const card of document.querySelectorAll('.card')) {
    const on = card.dataset.id === id;
    card.classList.toggle('is-selected', on);
    card.querySelector('.tag-choice').hidden = !on;
  }
  for (const cell of document.querySelectorAll('[data-col]')) cell.classList.toggle('col-sel', cell.dataset.col === id);
}

// "New" / "Updated" when the agent changed an option during the discussion.
function revisionTag(o) {
  for (let i = state.revisions.length - 1; i >= 0; i--) {
    const r = state.revisions[i];
    const kind = r.added.includes(o.id) ? 'new' : r.updated.includes(o.id) ? 'updated' : null;
    if (!kind) continue;
    const topics = r.threadIds.map((id) => state.threads.find((t) => t.id === id)?.topic).filter(Boolean);
    return h(
      'span',
      { class: `tag-rev tag-${kind}`, title: topics.length ? tr('card.changed.topics', { topics: topics.join(', ') }) : tr('card.changed') },
      tr(`card.${kind}`)
    );
  }
  return null;
}

// ---------- overview ----------
// Below the option cards, the agent composes sections that compare THESE options, from the same
// blocks as the deep dives. A block shows one thing for all options, or one per option as tabs.
// The criteria matrix and the diagram are built-ins it can place. An unplaced matrix comes last; an unplaced
// diagram stays hidden, unless the agent sent no other section below the cards (src/store.ts showsDiagram).
// Sections with placement "before" (what applies whatever is chosen) go above the cards, in #preface.
function renderOverview() {
  const builtin = { comparison: $('matrix-block'), diagram: $('topo-block') };
  const placed = [];
  const before = [];
  state.overviewDraws = [];
  state.diagramTitle = null;
  state.sectionsDrawn = state.req.overview?.length ?? 0;
  $('matrix-h').textContent = tr('matrix.title');
  const nodes = (state.req.overview ?? []).map((sec, i) => {
    const node = overviewSection(sec, i, builtin, placed);
    if (node && sec.placement === 'before') return void before.push(node);
    return node;
  });
  state.showDiagram = placed.includes('diagram') || state.req.showDiagram;
  const rest = Object.keys(builtin).filter((k) => !placed.includes(k)).map((k) => builtin[k]);
  $('preface').replaceChildren(...before);
  $('overview').replaceChildren(...nodes.filter(Boolean), ...comingSections(), ...rest);
  // Sections the agent added during the discussion (asked for on this page): marked New, and they fade in.
  const titles = (state.req.overview ?? []).map((sec) => sec.title);
  if (state.overviewSeen) {
    let step = 0;
    for (const el of [...before, ...nodes].filter((n) => n?.dataset?.title && !state.overviewSeen.has(n.dataset.title))) {
      markNew(el);
      el.classList.add('appear');
      el.style.setProperty('--i', String(step++));
      el.addEventListener('animationend', () => el.classList.remove('appear'), { once: true });
    }
  }
  // one that was on its way is not new, nor one that left with an option and is back with it
  state.overviewSeen = new Set([...(state.overviewSeen ?? []), ...titles, ...(state.req.more ?? [])]);
}

// The page opens before the agent has written all of it: these are the sections it said would follow.
function comingSections() {
  const titles = state.req.more ?? [];
  state.comingDrawn = JSON.stringify(titles);
  return titles.map((title, i) =>
    h(
      'section',
      { class: 'section-coming', 'data-noexport': '' },
      h('h2', {}, title),
      i ? null : h('p', { class: 'card-asked-status', role: 'status' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', {}, tr('overview.coming'))),
      i ? null : h('ul', { class: 'skeleton', 'aria-hidden': 'true' }, h('li'), h('li'))
    )
  );
}

// Sections that arrived since the page was drawn: only they are added, so what the developer is reading stays as it is.
function addSections() {
  const all = state.req.overview ?? [];
  const from = state.sectionsDrawn;
  if (all.length <= from && JSON.stringify(state.req.more ?? []) === state.comingDrawn) return;
  state.sectionsDrawn = all.length;
  const builtin = { comparison: $('matrix-block'), diagram: $('topo-block') };
  const placed = [];
  const fresh = all.slice(from).flatMap((sec, k) => {
    const node = overviewSection(sec, from + k, builtin, placed);
    if (node && sec.placement === 'before') $('preface').append(node);
    return node ? [{ sec, node }] : [];
  });
  const old = [...document.querySelectorAll('.section-coming')];
  const below = fresh.filter((x) => x.sec.placement !== 'before').map((x) => x.node);
  const next = [...below, ...comingSections()];
  // where the placeholders were; without any, after the sections and before a comparison that has no place of its own
  if (old.length) old[0].before(...next);
  else {
    const last = [...$('overview').children].filter((n) => !next.includes(n) && n.classList.contains('dsec')).at(-1);
    if (last) last.after(...next);
    else $('overview').prepend(...next);
  }
  for (const el of old) el.remove();
  state.showDiagram = placed.includes('diagram') || state.req.showDiagram || state.showDiagram;
  if (placed.includes('diagram') || !state.req.more?.length) renderTopologyTabs();
  fresh.forEach(({ sec, node }, i) => {
    state.overviewSeen.add(sec.title);
    node.classList.add('appear');
    node.style.setProperty('--i', String(i));
    node.addEventListener('animationend', () => node.classList.remove('appear'), { once: true });
  });
  applySelection();
  enableExport($('main'));
}

// A "New" tag next to a section's title: the agent added it during the discussion.
function markNew(section) {
  const h2 = section.querySelector(':scope > .block-head h2');
  if (h2 && !h2.querySelector('.tag-new')) h2.append(' ', h('span', { class: 'tag-rev tag-new', title: tr('card.added') }, tr('card.new')));
}

// One overview section: a built-in moved into place (it is alone in its section), or the agent's blocks.
function overviewSection(sec, i, builtin, placed) {
  const only = sec.blocks.length === 1 ? sec.blocks[0] : null;
  if (only && builtin[only.kind]) {
    placed.push(only.kind);
    if (only.kind === 'comparison') $('matrix-h').textContent = sec.title;
    else state.diagramTitle = sec.title;
    return builtin[only.kind];
  }
  const items = sec.blocks.map((b, j) => overviewBlock(b, i, j)).filter(Boolean);
  if (!items.length) return null;
  const id = `ov${i + 1}`;
  return h(
    'section',
    { class: 'block dsec', id, 'aria-labelledby': `${id}-h`, 'data-title': sec.title },
    // above the cards: said by the page, so the agent's title can say what it is ("Before you start")
    sec.placement === 'before' ? h('p', { class: 'eyebrow' }, tr('overview.before')) : null,
    h('header', { class: 'block-head' }, h('h2', { id: `${id}-h` }, sec.title)),
    h('div', { class: `dgrid n${items.length}` }, items)
  );
}

function overviewBlock(b, i, j) {
  if (b.hidden) return null; // only about an option that was taken off
  const body = b.kind === 'preview' ? previewBlock(b, `decision/${i}.${j}`, state.req.options) : b.perOption ? perOptionBlock(b, i, j) : drawBlock(b, b.data, { section: i, block: j });
  return body && blockEl(b, body, `decision/${i}.${j}`);
}

// One block per option (and maybe "today"), as tabs. Follows the selected option.
function perOptionBlock(b, section, block) {
  const key = `${section}.${block}`;
  const names = new Map(state.req.options.map((o) => [o.id, o.name]));
  const keys = ['today', ...state.req.options.map((o) => o.id)].filter((k) => b.perOption[k] !== undefined);
  if (!keys.length) return null;
  const wrap = h('div', { class: 'tabbed' });
  const draw = (sel) => {
    state.overviewTabs.set(key, sel);
    const tabs = h(
      'nav',
      { class: 'tabs', role: 'tablist', 'aria-label': b.title ?? tr('overview.tabs') },
      keys.map((k) =>
        h(
          'button',
          { type: 'button', class: 'tab', role: 'tab', 'data-key': k, 'aria-selected': String(k === sel), title: k === 'today' ? tr('today') : names.get(k), onclick: () => draw(k) },
          k === state.selected ? h('span', { class: 'tab-sel', 'aria-label': tr('tab.choice') }) : null,
          k === 'today' ? tr('today') : names.get(k)
        )
      )
    );
    wrap.replaceChildren(tabs, h('div', { class: 'tab-body', role: 'tabpanel' }, drawBlock(b, b.perOption[sel], { section, block, tab: sel })));
  };
  const remembered = state.overviewTabs.get(key);
  draw(keys.includes(remembered) ? remembered : keys.includes(state.selected) ? state.selected : keys.find((k) => k !== 'today') ?? keys[0]);
  state.overviewDraws = [...state.overviewDraws.filter((x) => x.key !== key), { key, keys, draw }];
  return wrap;
}

// ---------- topology ----------
function topologyViews() {
  const req = state.req;
  const views = [];
  if (req.currentTopology) views.push({ key: '__today', label: tr('today'), topo: req.currentTopology, isToday: true });
  for (const o of req.options) if (o.topology) views.push({ key: o.id, label: o.name, topo: o.topology });
  return views;
}

const diagramKey = () => JSON.stringify(topologyViews().map((v) => [v.key, v.topo]));

function renderTopologyTabs() {
  state.diagramDrawn = diagramKey();
  const views = topologyViews();
  const block = $('topo-block');
  $('topo-h').textContent = state.req.topologyTitle || state.diagramTitle || tr('diagram.title');
  if (!views.length || !state.showDiagram) return void (block.hidden = true); // the agent chose other visuals
  if (!state.view || !views.some((v) => v.key === state.view)) {
    state.view = (views.find((v) => !v.isToday) ?? views[0]).key;
  }
  $('topo-tabs').replaceChildren(
    ...views.map((v) =>
      h(
        'button',
        {
          type: 'button',
          class: 'tab',
          role: 'tab',
          'data-key': v.isToday ? 'today' : v.key,
          'aria-selected': String(v.key === state.view),
          title: v.label,
          'aria-controls': 'topo',
          onclick: () => showView(v.key),
        },
        v.key === state.selected ? h('span', { class: 'tab-sel', 'aria-label': tr('tab.choice') }) : null,
        v.label
      )
    )
  );
  const view = views.find((v) => v.key === state.view);
  const base = view.isToday ? null : state.req.currentTopology ?? null;
  const { svg, diff } = diagram(view.topo, base, !!view.isToday, view.label, { showDropped: state.showDropped });
  const fig = $('topo');
  const redraw = fig.querySelector('svg.diagram');
  const { scrollLeft, scrollTop } = fig;
  fig.replaceChildren(h('figcaption', { class: 'topo-diff' }, view.isToday ? tr('diagram.today') : `${view.label}, ${diff}`), svg);
  block.hidden = false;
  topoZoom.apply();
  if (redraw) Object.assign(fig, { scrollLeft, scrollTop }); // re-renders (polls, selection) keep the zoomed-in spot
}

function showView(key) {
  state.view = key;
  renderTopologyTabs();
}

// ---------- status pill & polling ----------
function renderStatus() {
  if (state.closed) return; // close() shows the final state
  const researching = !state.agentWaiting && (state.threads.some((t) => t.state !== 'answered') || state.dives.some((x) => x.status !== 'ready') || openOptionRequests().length > 0 || !!state.newPick || itemsPending());
  const slow = state.agentSilent ? 'slow' : null;
  // the page (src/sections.ts) or an entire view (src/preview.ts) comes in parts
  const drawing = !state.agentWaiting && (state.req.more?.length > 0 || (state.req.overview ?? []).some((sec) => sec.blocks.some((b) => Object.values(b.perOption ?? { one: b.data }).some((x) => x?.view?.more.length))));
  if (state.agentAway) showAway(state.agentSilent);
  else if (drawing) showConnection('busy', tr('conn.writing'), '', slow);
  else if (researching) showConnection('busy', tr('conn.answering'), '', slow);
  else if (state.agentWaiting && state.deadline) {
    const left = state.deadline - Date.now();
    const m = Math.max(0, Math.floor(left / 60000));
    const sec = Math.max(0, Math.floor((left % 60000) / 1000));
    showConnection(left < 60000 ? 'warn' : 'waiting', tr('conn.waiting.left', { time: `${m}:${String(sec).padStart(2, '0')}` }), WAITING_TIP);
  } else if (state.agentWaiting) showConnection('waiting', tr('conn.waiting'), WAITING_TIP);
  else showConnection('busy', tr('conn.working'), '', slow);
}

async function refresh() {
  const r = await api(`?v=${state.version}`);
  if (r.status === 404) return showClosed('expired');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.json();
  if (!data.unchanged && data.version !== state.version) applySnapshot(data);
}

function startPolling() {
  let failures = 0;
  state.timers.push(
    setInterval(async () => {
      if (state.closed) return;
      try {
        await refresh();
        failures = 0;
      } catch {
        if (++failures >= 3) showClosed('gone'); // the MCP process (and its server) is gone
      }
    }, POLL_MS)
  );
}

// ---------- discussion panel ----------
// The panel itself is ui/panel.js. On the decision page, example questions are about the options.
function homeExamples(req) {
  const opts = req.options;
  return [
    opts[1] && { topic: tr('example.impact.topic', { option: opts[1].name }), msg: tr('example.impact', { option: opts[1].name }) },
    opts[0] && { topic: tr('example.risks.topic', { option: opts[0].name }), msg: tr('example.risks', { option: opts[0].name }) },
    { topic: tr('example.alternatives.topic'), msg: tr('example.alternatives') },
  ].filter(Boolean);
}

// ---------- end states ----------
// `how`: 'decided' | 'stopped' | 'closed', what the label above the title says now ("Decision needed" while open).
function close(how = 'closed') {
  state.closed = true;
  document.body.classList.add('closed');
  state.timers.forEach(clearInterval);
  showConnection('done', tr('conn.closed', { state: tr(`ended.${how}`) }));
  document.querySelector('.eyebrow').textContent = tr(`ended.${how}`);
  panel?.close(); // the discussion stays readable, but read-only
}

const CLOSED = ['decided', 'cancelled', 'stopped', 'timeout', 'expired', 'gone']; // closed.* in ui/locales
function showClosed(status) {
  close(status === 'decided' ? 'decided' : 'closed');
  bar?.close();
  window.scrollTo({ top: 0, behavior: 'smooth' }); // the banner is at the top
  const why = CLOSED.includes(status) ? status : 'expired';
  let [title, detail] = [tr(`closed.${why}.title`), tr(`closed.${why}`)];
  if (status === 'decided' && state.decidedOptionId) {
    const opt = optionById(state.decidedOptionId);
    state.selected = opt ? opt.id : null;
    applySelection(); // show which option it was
    const name = opt?.name ?? state.decidedOptionId;
    if (state.closedVia === 'chat') [title, detail] = [tr('closed.decided.chat.title', { option: name }), tr('closed.decided.chat')];
    else [title, detail] = [tr('closed.decided.option', { option: name }), tr('closed.decided.elsewhere')];
  }
  showBanner(status === 'decided' ? 'ok' : 'warn', title, detail);
  if (!state.req) $('title').textContent = tr('page.unavailable');
}


function optionById(id) {
  return state.req?.options.find((o) => o.id === id);
}
