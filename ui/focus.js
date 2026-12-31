// reasonBoard Component focus page: /d/<decisionId>/focus/<focusId>
// An element the developer picked inside a mockup, compared on its own across the options. It draws the same mockups as
// the page it came from, each cut to that element (ui/preview.js), and a change asked for here is a draft that only this page shows, until it is saved from the bar (src/draft.ts). The
// server finds the element in the options that share its markup; the agent finds it in the rest (src/focus.ts).
// SECURITY: all data was written by an LLM: text nodes only, never HTML, never style attributes.
import { $, h, api, backLink, showBanner, showConnection, showAway, WAITING_TIP, setWorkspace, enhanceRefs, watchPresence } from './shared.js';
import { tr } from './i18n.js';
import { enableExport } from './export.js';
import { blockEl, flashEdited, focusedForm, setupItems, updateItems } from './items.js';
import { previewBlock, updatePreview } from './preview.js';
import { updateRefresh } from './refresh.js';
import { createPanel } from './panel.js';
import { createDecisionBar } from './decision-bar.js';
import { createTabDecision } from './tab-decision.js';

const focusId = location.pathname.split('/')[4];
const POLL_MS = 2000;
const state = { snap: null, version: -1, closed: false, timers: [] };
let panel;
let bar;
let own; // the decision of this tab, when it is no longer about the main one

boot();

async function boot() {
  let data;
  try {
    const r = await api();
    if (r.status === 404) return closed('expired');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = await r.json();
  } catch (e) {
    return showBanner('err', tr('focus.load.error'), String(e.message ?? e));
  }
  setWorkspace(data.workspace);
  bar = createDecisionBar({ onSent: () => stop('decided'), onStopped: () => stop('stopped'), onClosed: closed });
  setupItems({ refresh: poll });
  own = createTabDecision({ focusId, refresh: poll, onClosed: closed, decide: (optionId, tab) => bar.decide(optionId, tab) });
  $('content').before(own.tabs, own.news);
  panel = createPanel({ bar: bar.el, refresh: poll, onClosed: closed, examples, focus: { id: focusId, page: pageOf(focusIn(data)), seenIn: () => own.base } });
  apply(data);
  if (state.closed) return;
  state.timers.push(setInterval(poll, POLL_MS));
  watchPresence(poll); // this page counts as "in the view" too
}

let failures = 0;
async function poll() {
  if (state.closed) return;
  try {
    const r = await api(`?v=${state.version}`);
    if (r.status === 404) return closed('expired');
    const data = await r.json();
    failures = 0;
    if (!data.unchanged) apply(data);
  } catch {
    if (++failures >= 3) closed('gone'); // one failure can be transient
  }
}

const focusIn = (data) => data.focuses?.find((x) => x.id === focusId);
const address = (at) => /^(?:decision|dive:(.+))\/(\d+)\.(\d+)$/.exec(at ?? '');
const pageOf = (focus) => {
  const dive = address(focus?.block)?.[1];
  return dive ? { kind: 'dive', optionId: dive } : { kind: 'decision' };
};
function blockIn(data, at) {
  const [, dive, i, j] = address(at) ?? [];
  const sections = dive ? data.dives?.find((x) => x.optionId === dive)?.data?.sections : data.request.overview;
  const block = at ? sections?.[i]?.blocks[j] : null;
  return block?.hidden ? null : block; // only about an option that was taken off
}

function apply(data) {
  state.snap = data;
  state.version = data.version;
  setWorkspace(data.workspace);
  const req = data.request;
  const focus = focusIn(data);
  const title = focus?.about?.title ?? focus?.title;
  document.title = tr('page.focus.tab', { name: title ?? '' });
  $('title').textContent = title ?? tr('page.focus.unavailable');
  $('decision-title').textContent = focus?.about ? tr('tab.part', { name: focus.title, title: req.title }) : req.title;
  bar.setOptions(req.options);
  panel.update(data);

  const typing = focusedForm(); // adding to a block of the tab's own decision
  const block = focus && blockIn(data, focus.block);
  if (block?.kind === 'preview') draw(block, focus, req.options);
  else if (!$('content').firstChild) showBanner('warn', tr('focus.gone'), tr('focus.gone.detail'));
  updateItems(data, typing);
  updateRefresh(data);
  flashEdited(data);
  renderStatus(focus, data);
  if (data.status !== 'pending') closed(data.status);
}

/** The mockups with what was changed here and not saved. */
const withDrafts = (block, { drafts }) => (block.perOption ? { ...block, perOption: { ...block.perOption, ...drafts } } : { ...block, data: drafts[''] ?? block.data });

function draw(saved, focus, options) {
  const block = withDrafts(saved, focus);
  $('back').replaceChildren(backLink(pageOf(focus).optionId));
  $('back').hidden = false;
  if (focus.about) {
    if ($('content').firstChild !== own.body) $('content').replaceChildren(own.body); // before it is drawn: the mockups measure their place
    bar.replace(own.bar);
    own.update(state.snap, focus);
    enableExport(own.body);
    return void enhanceRefs($('main'));
  }
  own.update(state.snap, focus);
  bar.replace(Object.keys(focus.drafts).length ? own.draftBar : null);
  const old = $('content').firstChild;
  if (old !== own.body && old?.dataset.at === focus.block && updatePreview(old, block, focus.tabs)) return;
  const body = previewBlock(block, focus.block, options, focus.tabs);
  if (body) $('content').replaceChildren(blockEl({ ...block, title: null }, body, focus.block));
  enhanceRefs($('main'));
}

function renderStatus(focus, data) {
  if (data.status !== 'pending') return; // closed() shows the final state
  const slow = data.agentSilent ? 'slow' : null;
  if (data.agentAway) showAway(data.agentSilent);
  else if (focus && !focus.ready) showConnection('busy', tr('conn.preparing'), '', slow);
  else if (data.agentWaiting) showConnection('waiting', tr('conn.waiting'), WAITING_TIP);
  else showConnection('busy', tr('conn.working'), '', slow);
}

const examples = () => {
  const focus = focusIn(state.snap);
  return focus ? [{ topic: focus.title.slice(0, 80), msg: tr('focus.example', { name: focus.title }) }] : [];
};

// ---------- end states ----------
const CLOSED = ['decided', 'cancelled', 'stopped', 'timeout', 'expired', 'gone']; // closed.* in ui/locales
function stop(how = 'closed') {
  state.closed = true;
  document.body.classList.add('closed');
  state.timers.forEach(clearInterval);
  panel?.close();
  own?.close();
  showConnection('done', tr('conn.closed', { state: tr(`ended.${how}`) }));
}

function closed(status) {
  if (state.closed) return;
  stop(status === 'decided' ? 'decided' : 'closed');
  bar?.close();
  const why = CLOSED.includes(status) ? status : 'expired';
  const name = status === 'decided' && state.snap?.request.options.find((o) => o.id === state.snap.decidedOptionId)?.name;
  showBanner(status === 'decided' ? 'ok' : 'warn', name ? tr('closed.decided.option', { option: name }) : tr(`closed.${why}.title`), status === 'decided' ? '' : tr(`closed.${why}`));
  if (!state.snap) $('title').textContent = tr('page.focus.unavailable');
}
