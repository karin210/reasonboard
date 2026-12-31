// reasonBoard discussion panel, shared by the main page and the deep-dive pages.
// The conversation lives on the server (one set of threads per decision), so every page shows the
// same topics and messages. What is local to the browser (panel open, active topic, what you have
// read) is kept per decision in localStorage, so it follows you from page to page and tab to tab; a
// message sent in one tab makes the other tabs refresh at once (BroadcastChannel). What you are
// writing, and the references in it, stay in their tab (sessionStorage, so a reload keeps them).
// SECURITY: every string from the server was written by an LLM or typed by the developer.
// Text nodes only (markdown() builds elements, never HTML).
import { $, h, api, decisionId, markdown, enhanceRefs, focusUrl, pageUrl, queuedHint, helpLink, withHelp } from './shared.js';
import { lookOf } from './preview.js';
import { tr, rich, serverText } from './i18n.js';
import { startPicking, stopPicking, isPicking, locate, highlight, targetOf, unhighlight } from './picker.js';
import { showBlock } from './items.js';

const STORE_KEY = `reasonboard:panel:${decisionId}`;
const DRAFTS_PREFIX = `reasonboard:drafts:${decisionId}:`;
const DRAFTS_KEY = DRAFTS_PREFIX + location.pathname; // per page too: a tab opened from another starts with a copy of its sessionStorage
const WIDTH_KEY = 'reasonboard:panel-width'; // the same for every decision

/**
 * Mount the panel on the page.
 * @param {object} o
 * @param {HTMLElement} o.bar - the page's fixed bottom bar (the floating button sits above it)
 * @param {() => Promise<void>} o.refresh - re-fetch the snapshot now (the page then calls update)
 * @param {(status: string) => void} o.onClosed - the decision closed or expired while sending
 * @param {(req: object) => {topic: string, msg: string}[]} o.examples - example questions for a new topic
 * @param {{ id: string, page: object, seenIn: () => string | null }} [o.focus] - on the Component focus page: which, the
 *   page its block is on, and, if the tab has a decision of its own, the main option it is seen in
 */
export function createPanel({ bar, refresh, onClosed, examples, focus = null }) {
  const data = { threads: [], revisions: [], edits: [], focuses: [], partials: [], removedOptions: [], req: null, questionsAsked: 0, maxQuestions: 12, maxTopics: 8, agentAway: false, agentSilent: false, agentWaiting: false, questionSuggestions: [] };
  const ui = { open: false, active: null, sending: false, closed: false, seen: {}, drafts: loadDrafts(), suggest: null, ...load() };
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel(`reasonboard-${decisionId}`) : null;
  // The context picker's references in the message being written (see "references" below). Declared
  // before mount(), which loads the draft.
  let refs = {}; // key -> { context: the picked line, target: the block or card it is in }, for the message being written
  const REF_LINE = /^Reference: #(\d{1,6})\s*$/gm;
  const SEQ_KEY = `reasonboard:refseq:${decisionId}`;
  const LOC_KEY = `reasonboard:reflocs:${decisionId}`; // key -> where the picked element is (picker.js `locate`)
  // The page this panel is on, sent with each message: new UI the developer asks for goes on that page.
  const here = (() => {
    if (focus) return focus.page;
    const [, , , place, optionId] = location.pathname.split('/');
    return place === 'options' ? { kind: 'dive', optionId: decodeURIComponent(optionId) } : { kind: 'decision' };
  })();
  // What is on screen when they write, so that "this" or "make it bigger" means something to the agent: the blocks between
  // the top bar and the decision bar, the tab each one shows, and how the mockups are being looked at.
  function onScreen() {
    const [top, bottom] = [document.querySelector('.topbar')?.offsetHeight ?? 0, innerHeight - (bar.hidden ? 0 : bar.offsetHeight)];
    const seen = (el) => {
      const r = el.getBoundingClientRect();
      const shown = Math.min(r.bottom, bottom) - Math.max(r.top, top);
      return r.height > 0 && shown >= Math.min(60, r.height); // more than an edge of it
    };
    const parts = [['recommendation', $('rec')], ['options', $('options')]].filter(([, el]) => el && seen(el)).map(([at]) => ({ at }));
    const blocks = [...document.querySelectorAll('[data-at]')].filter(seen).map((el) => {
      const { at } = el.dataset;
      const tab = (!at.startsWith('tab:') && focus?.seenIn()) || el.querySelector('[role="tab"][data-key][aria-selected="true"]')?.dataset.key;
      return { at, ...(tab ? { tab } : {}), ...lookOf(at) };
    });
    return [...parts, ...blocks].slice(0, 8);
  }
  mount();

  // ---------- local state: shared by the decision's tabs, except the drafts ----------
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
      return { open: !!s.open, active: s.active ?? null, seen: s.seen ?? {} };
    } catch {
      return {};
    }
  }
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ open: ui.open, active: ui.active, seen: ui.seen }));
    } catch {
      /* storage full or disabled: the panel still works in this tab */
    }
  }
  function loadDrafts() {
    try {
      // just opened from another page of the decision: drop the copy of what was being written there
      if (history.length === 1) for (const k of Object.keys(sessionStorage)) if (k.startsWith(DRAFTS_PREFIX) && k !== DRAFTS_KEY) sessionStorage.removeItem(k);
      return JSON.parse(sessionStorage.getItem(DRAFTS_KEY) ?? '{}');
    } catch {
      return {};
    }
  }
  function saveDrafts() {
    try {
      sessionStorage.setItem(DRAFTS_KEY, JSON.stringify(ui.closed ? {} : ui.drafts));
    } catch {
      /* storage full or disabled: the drafts last until the page is reloaded */
    }
  }
  function saveDraft() {
    if (!ui.active) return;
    const d = { topic: $('topic').value, msg: $('msg').value, refs: Object.fromEntries(usedRefs($('msg').value).map(({ key, ...r }) => [key, r])) };
    if (d.topic || d.msg) ui.drafts[ui.active] = d;
    else delete ui.drafts[ui.active];
    saveDrafts();
  }
  function loadDraft() {
    const d = ui.drafts[ui.active] ?? { topic: '', msg: '' };
    $('topic').value = d.topic;
    $('msg').value = d.msg;
    refs = Object.fromEntries(Object.entries(d.refs ?? {}));
  }

  // ---------- references: what the context picker pointed at ----------
  // The message holds only a short key ("Reference: #3", at the top); what it points at (the picker's
  // line: where on the page, then what it says) is kept here and sent with the message, so the
  // agent can relate the question to the element. Keys count up per decision, across tabs.
  function usedRefs(text) {
    const keys = new Set([...text.matchAll(REF_LINE)].map((m) => m[1]));
    return Object.entries(refs)
      .filter(([key]) => keys.has(key))
      .map(([key, r]) => ({ key, ...r }));
  }
  function nextRefKey() {
    let n = 0;
    try {
      n = Number(localStorage.getItem(SEQ_KEY)) || 0;
    } catch {
      /* no storage: count from the keys in this message */
    }
    n = Math.max(n, ...Object.keys(refs).map(Number), 0) + 1;
    try {
      localStorage.setItem(SEQ_KEY, String(n));
    } catch {
      /* the key is still unique within this message */
    }
    return String(n);
  }

  // Hovering a reference highlights what it points at, if it is on this page and unchanged. Where
  // each key points is kept in this browser only, so other tabs and later visits find it too.
  function saveLocation(key, el) {
    try {
      const all = JSON.parse(localStorage.getItem(LOC_KEY) ?? '{}');
      all[key] = locate(el);
      localStorage.setItem(LOC_KEY, JSON.stringify(all));
    } catch {
      /* no storage: hovering just shows nothing */
    }
  }
  /** Highlight what reference `key` points at; returns false when it isn't on this page (any more). */
  function showReference(key) {
    let loc = null;
    try {
      loc = JSON.parse(localStorage.getItem(LOC_KEY) ?? '{}')[key];
    } catch {
      /* no storage */
    }
    return highlight(loc);
  }
  // A reference in a sent message: hover or focus it to see what it points at.
  function refHover(key) {
    const on = (e) => {
      e.currentTarget.title = showReference(key) ? '' : tr('ref.gone');
    };
    return { tabindex: '0', onmouseenter: on, onfocus: on, onmouseleave: unhighlight, onblur: unhighlight };
  }

  // The message box is a textarea, so its lines can't be elements: the "Reference: #N" line under the
  // pointer is worked out from the line height. They are the first lines and short, so none wraps.
  // Its underline is an element of its own (#ref-line), placed over the text.
  let measure = null;
  function refUnderPointer(e) {
    const msg = $('msg');
    const cs = getComputedStyle(msg);
    const px = (p) => parseFloat(cs.getPropertyValue(p)) || 0;
    const lh = parseFloat(cs.lineHeight) || px('font-size') * 1.2;
    const r = msg.getBoundingClientRect();
    const y = e.clientY - r.top - px('border-top-width') - px('padding-top') + msg.scrollTop;
    const x = e.clientX - r.left - px('border-left-width') - px('padding-left') + msg.scrollLeft;
    const line = Math.floor(y / lh);
    const lines = msg.value.split('\n');
    if (y < 0 || x < 0 || line >= lines.length) return null;
    for (let i = 0; i <= line; i++) if (!/^Reference: #\d{1,6}\s*$/.test(lines[i])) return null;
    measure ??= document.createElement('canvas').getContext('2d');
    measure.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const width = measure.measureText(lines[line].trimEnd()).width;
    if (x > width) return null;
    const left = msg.offsetLeft + px('border-left-width') + px('padding-left') - msg.scrollLeft;
    const top = msg.offsetTop + px('border-top-width') + px('padding-top') - msg.scrollTop + line * lh;
    // where the letters end, not the line's box: half the spare line height is below them
    return { key: lines[line].match(/#(\d+)/)[1], left, width, bottom: top + lh - (lh - px('font-size')) / 2 };
  }
  let hoveredRef = null;
  function onMsgHover(e) {
    const hit = e.type === 'mousemove' && !isPicking() ? refUnderPointer(e) : null;
    const key = hit?.key ?? null;
    if (key === hoveredRef) return;
    hoveredRef = key;
    const msg = $('msg');
    msg.classList.toggle('on-ref', !!key);
    const line = $('ref-line');
    line.hidden = !hit || hit.bottom > msg.offsetTop + msg.clientHeight; // scrolled half out of the box
    if (hit) Object.assign(line.style, { left: `${hit.left}px`, top: `${hit.bottom}px`, width: `${hit.width}px` });
    msg.title = key && !showReference(key) ? tr('ref.gone') : '';
    if (!key) unhighlight();
  }

  // ---------- markup ----------
  function mount() {
    const icon = (d, extra = {}) =>
      h('span', { class: 'icon', 'aria-hidden': 'true' }, svg(d, extra));
    document.body.append(
      // the button and its help link, side by side in one pill (a link can't go inside a button)
      h(
        'div',
        { id: 'disc-dock', class: 'disc-dock' },
        h(
          'button',
          { id: 'disc-btn', class: 'disc-btn', type: 'button', 'aria-controls': 'panel', 'aria-expanded': 'false', onclick: () => openPanel(true) },
          icon('M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z'),
          h('span', {}, tr('panel.title')),
          h('span', { id: 'disc-badge', class: 'disc-badge', hidden: true })
        ),
        helpLink('discussion')
      ),
      h(
        'aside',
        { id: 'panel', class: 'panel', 'aria-labelledby': 'panel-h', hidden: true },
        h(
          'header',
          { class: 'panel-head' },
          h('div', {}, h('h2', { id: 'panel-h' }, tr('panel.title')), h('p', { class: 'panel-sub' }, tr('panel.sub'))),
          h(
            'button',
            { id: 'panel-close', class: 'icon-btn', type: 'button', 'aria-label': tr('panel.close'), onclick: () => (openPanel(false), $('disc-btn').focus()) },
            icon('M6 6l12 12M18 6 6 18')
          )
        ),
        // its left edge: drag (or arrow keys) to resize, double-click to reset
        h('div', {
          id: 'panel-resize',
          class: 'panel-resize',
          role: 'separator',
          tabindex: '0',
          'aria-orientation': 'vertical',
          'aria-label': tr('panel.resize'),
          title: tr('panel.resize.tip'),
        }),
        h('div', { class: 'panel-tabs-row' }, h('nav', { id: 'panel-tabs', class: 'panel-tabs', role: 'tablist', 'aria-label': tr('panel.topics') }), helpLink('topics')),
        h('section', { id: 'panel-body', class: 'panel-body', role: 'tabpanel', 'aria-live': 'polite' }),
        // after a pick with the context picker: the agent's suggested questions about it, right above the form
        h('section', { id: 'suggestions', class: 'suggestions', 'aria-label': tr('suggest.label'), 'aria-live': 'polite', hidden: true }),
        h(
          'form',
          { id: 'composer', class: 'composer', 'aria-label': tr('composer.label'), onsubmit: (e) => (e.preventDefault(), sendMessage()) },
          h('label', { class: 'visually-hidden', for: 'topic' }, tr('composer.topic')),
          h('input', { id: 'topic', class: 'topic-input', maxlength: '80', autocomplete: 'off', placeholder: tr('composer.topic.hint'), oninput: saveDraft }),
          h('label', { class: 'visually-hidden', for: 'msg' }, tr('composer.message')),
          h('textarea', {
            id: 'msg',
            rows: '3',
            maxlength: '2000',
            placeholder: tr('composer.question.hint'),
            oninput: () => (saveDraft(), onMsgHover({ type: 'input' })), // the lines moved: hover again to see one
            onmousemove: onMsgHover,
            onmouseleave: onMsgHover,
            onscroll: onMsgHover,
            onkeydown: (e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                sendMessage();
              }
            },
          }),
          h('div', { id: 'ref-line', class: 'ref-line', 'aria-hidden': 'true', hidden: true }),
          h(
            'footer',
            { class: 'composer-foot' },
            h('p', { id: 'quota', class: 'hint', 'aria-live': 'polite' }),
            h(
              'div',
              { class: 'composer-actions' },
              withHelp(h(
                'button',
                {
                  id: 'pick-btn',
                  class: 'icon-btn pick-btn',
                  type: 'button',
                  'data-pick-toggle': '',
                  'aria-pressed': 'false',
                  title: tr('composer.pick'),
                  'aria-label': tr('composer.pick'),
                  onclick: togglePicker,
                },
                // the inspector's "select an element" icon: a dashed frame and an arrow
                h('span', { class: 'icon', 'aria-hidden': 'true' }, svg('M9 3H5a2 2 0 0 0-2 2v4M3 15v4a2 2 0 0 0 2 2h4M15 3h4a2 2 0 0 1 2 2v4M13 13l3 8 1.5-3.5L21 16z'))
              ), 'picker', 'pick-dock'),
              withHelp(h('button', { id: 'send', type: 'submit' }, tr('composer.send')), 'start', 'btn btn-primary')
            )
          ),
          h('p', { id: 'composer-error', class: 'bar-error', role: 'alert', hidden: true })
        )
      )
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && ui.open) {
        openPanel(false);
        $('disc-btn').focus();
      }
    });
    // Keep the floating button just above the page's bottom bar, whatever its height.
    const syncBarHeight = () => document.documentElement.style.setProperty('--bar-h', `${bar.hidden ? 0 : bar.offsetHeight}px`);
    new ResizeObserver(syncBarHeight).observe(bar);
    syncBarHeight();
    wireResize();

    // Another tab read an answer: follow it. What is being written here stays as it is.
    window.addEventListener('storage', (e) => {
      if (e.key !== STORE_KEY) return;
      ui.seen = { ...ui.seen, ...load().seen };
      render();
    });
    // Another tab sent or cancelled a message: refresh now instead of at the next poll.
    channel?.addEventListener('message', (e) => {
      if (e.data?.type === 'discussion') refresh().catch(() => {});
    });
  }

  // ---------- width: the panel's left edge is a handle ----------
  // It sets --panel-w, which the page's padding and the decision bar follow too (styles.css). The
  // width is the same for every decision, kept in this browser; double-click goes back to the default.
  function wireResize() {
    const handle = $('panel-resize');
    const root = document.documentElement;
    const DEFAULT_W = 440;
    const MIN_W = 340;
    const maxW = () => Math.max(MIN_W, Math.min(1000, innerWidth - 360)); // some page stays in view
    const clamp = (w) => Math.round(Math.min(maxW(), Math.max(MIN_W, w)));
    let width = DEFAULT_W;
    const apply = (w, keep = false) => {
      width = clamp(w);
      root.style.setProperty('--panel-w', `${width}px`);
      handle.setAttribute('aria-valuenow', String(width));
      handle.setAttribute('aria-valuemin', String(MIN_W));
      handle.setAttribute('aria-valuemax', String(maxW()));
      if (!keep) return;
      try {
        if (width === DEFAULT_W) localStorage.removeItem(WIDTH_KEY);
        else localStorage.setItem(WIDTH_KEY, String(width));
      } catch {
        /* no storage: the width lasts until the page is reloaded */
      }
    };
    let saved = NaN;
    try {
      saved = Number(localStorage.getItem(WIDTH_KEY));
    } catch {
      /* no storage */
    }
    apply(saved || DEFAULT_W);
    // A smaller window: keep the panel within it (the saved width comes back when there is room).
    window.addEventListener('resize', () => apply(saved || width));

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      root.classList.add('resizing-panel');
    });
    handle.addEventListener('pointermove', (e) => {
      if (handle.hasPointerCapture(e.pointerId)) apply(innerWidth - e.clientX);
    });
    const end = (e) => {
      if (!handle.hasPointerCapture(e.pointerId)) return;
      handle.releasePointerCapture(e.pointerId);
      root.classList.remove('resizing-panel');
      apply(width, true);
      saved = width;
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('dblclick', () => (apply(DEFAULT_W, true), (saved = width)));
    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 80 : 20;
      const to = { ArrowLeft: width + step, ArrowRight: width - step, Home: maxW(), End: MIN_W }[e.key];
      if (to == null) return;
      e.preventDefault();
      apply(to, true);
      saved = width;
    });
  }

  function svg(d) {
    const NS = 'http://www.w3.org/2000/svg';
    const el = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '18', height: '18', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))
      el.setAttribute(k, v);
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    el.append(p);
    return el;
  }

  // ---------- the context picker: point at something on the page, it lands in the message ----------
  // Not over the panel or the decision bar: nothing there to ask about, and they keep working as usual
  // (this button turns the picker off again).
  function togglePicker() {
    if (isPicking()) return stopPicking();
    $('pick-btn').setAttribute('aria-pressed', 'true');
    startPicking({
      exclude: [$('panel'), $('disc-dock'), bar].filter(Boolean),
      onDone: (text, el) => {
        $('pick-btn').setAttribute('aria-pressed', 'false');
        if (!text) return void $('pick-btn').focus();
        // what a Component focus page shows of its own is in no block of the page: the words say what it is
        const target = focus?.seenIn() == null ? targetOf(el) : null;
        const key = addReference(text, target);
        if (!key) return;
        saveLocation(key, el);
        askForSuggestions(text, key, target);
      },
    });
  }

  // ---------- suggested questions: the agent writes two questions about what was picked ----------
  // Its key is already at the top of the message ("Reference: #3"). Above the form, a note says the
  // agent is writing questions about it; its answer arrives with a snapshot, as chips under a heading.
  // A chip adds its question to the message; nothing is sent until Send. The chips stay, so another can
  // be added: − folds them under their heading. They go when the message is sent.
  async function askForSuggestions(context, key, target) {
    ui.suggest = { context, key, target, requestId: null, error: null, collapsed: false };
    renderSuggest();
    try {
      const r = await api('/question-suggestions', { method: 'POST', body: JSON.stringify({ context }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 409) return onClosed(j.status);
      if (r.status === 404) return onClosed('expired');
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      if (ui.suggest?.context !== context) return; // picked something else meanwhile
      ui.suggest.requestId = j.requestId;
      await refresh();
    } catch (e) {
      if (ui.suggest?.context === context) ui.suggest.error = tr('suggest.error', { error: serverText(e.message ?? e) });
    }
    renderSuggest();
  }

  // An element of a mockup can be compared on its own, in a tab that opens at once (ui/focus.js).
  // Its button goes once clicked, and comes back if the tab couldn't be opened.
  async function openFocus(sg) {
    const tab = window.open('', '_blank'); // now: after the answer, the browser would block it
    sg.focusOpened = true;
    renderSuggest();
    try {
      const r = await api('/focus', { method: 'POST', body: JSON.stringify({ target: sg.target }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      if (tab) tab.location.replace(focusUrl(j.focusId));
      else location.assign(focusUrl(j.focusId));
    } catch (e) {
      tab?.close();
      sg.focusOpened = false;
      renderSuggest();
      showComposerError(tr('focus.error', { error: serverText(e.message ?? e) }));
    }
  }

  function useSuggestion(text) {
    const msg = $('msg');
    const at = msg.value.indexOf(text);
    if (at < 0) return addToMessage(text);
    msg.focus(); // already in the message: show it there instead of adding it twice
    msg.setSelectionRange(at, at + text.length);
  }
  function dismissSuggestions() {
    ui.suggest = null;
    renderSuggest();
    $('msg').focus();
  }
  function toggleSuggestions() {
    ui.suggest.collapsed = !ui.suggest.collapsed;
    renderSuggest();
    $('suggestions').querySelector('.suggest-toggle').focus(); // drawn again: keep the keyboard on it
  }

  let suggestShown = null; // what is drawn: the same again keeps the focus, and isn't read out twice
  function renderSuggest() {
    const box = $('suggestions');
    const sg = ui.closed ? null : ui.suggest;
    const req = sg && data.questionSuggestions.find((x) => x.requestId === sg.requestId);
    const now = JSON.stringify([sg, req, data.agentAway, data.agentSilent, data.agentWaiting]);
    if (now === suggestShown) return;
    suggestShown = now;
    box.hidden = !sg;
    if (!sg) return void box.replaceChildren();
    const ready = req?.status === 'ready' ? req.questions : null;
    const dots = () => h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
    const status = sg.error
      ? h('p', { class: 'suggest-note is-error' }, sg.error)
      : ready
        ? null
        : req?.status === 'superseded'
          ? h('p', { class: 'suggest-note' }, tr('suggest.replaced'))
          : data.agentAway
            ? h('p', { class: 'suggest-note' }, queuedHint(data.agentSilent))
            : req?.status === 'queued' && !data.agentWaiting
              ? h('p', { class: 'suggest-note' }, dots(), tr('suggest.busy'))
              : h('p', { class: 'suggest-note' }, dots(), tr('suggest.asking'));
    // Questions fold away; a note (still asking, or an error) has nothing to fold: it is dismissed.
    const label = tr(sg.collapsed ? 'suggest.show' : 'suggest.hide');
    const button = ready?.length
      ? h('button', { type: 'button', class: 'icon-btn suggest-btn suggest-toggle', title: label, 'aria-label': label, 'aria-expanded': String(!sg.collapsed), onclick: toggleSuggestions }, svg(sg.collapsed ? 'M5 12h14M12 5v14' : 'M5 12h14'))
      : h('button', { type: 'button', class: 'icon-btn suggest-btn', 'aria-label': tr('suggest.dismiss'), onclick: dismissSuggestions }, svg('M6 6l12 12M18 6 6 18'));
    const title = ready?.length ? h('h3', { class: 'suggest-title', title: sg.context }, tr('suggest.about', { key: sg.key })) : null;
    const chips = ready?.length && !sg.collapsed
      ? h('div', { class: 'suggest-chips' }, ...ready.map((q) => h('button', { type: 'button', class: 'suggest-chip', onclick: () => useSuggestion(q) }, q)))
      : null;
    const alone = sg.target?.element && !sg.focusOpened ? withHelp(h('button', { type: 'button', title: tr('focus.open.tip'), onclick: () => openFocus(sg) }, tr('focus.open')), 'focus', 'suggest-focus') : null;
    box.replaceChildren(h('div', { class: 'suggest-body' }, title, status, chips, alone), button);
  }

  // The picked element's key goes at the top of the message, as "Reference: #3", after any references
  // already there; what the developer typed stays below it, and the caret stays in their text.
  // Returns the key (none if the message is full).
  function addReference(line, target) {
    const msg = $('msg');
    const lines = msg.value.split('\n');
    let n = 0;
    while (n < lines.length && /^Reference: #\d/.test(lines[n])) n++;
    const head = lines.slice(0, n).map((l) => `${l}\n`).join('');
    const rest = lines.slice(n).join('\n');
    if (msg.maxLength - msg.value.length < 20) return void showComposerError(tr('composer.full'));
    const key = nextRefKey();
    refs[key] = { context: line, ...(target && { target }) };
    const add = `Reference: #${key}\n`;
    const caret = msg.selectionEnd ?? msg.value.length; // a textarea keeps its caret while it is not focused
    msg.value = head + add + rest;
    msg.focus();
    const at = caret >= head.length ? caret + add.length : head.length + add.length;
    msg.selectionStart = msg.selectionEnd = Math.min(at, msg.value.length);
    saveDraft();
    return key;
  }

  // On its own line, where the caret is (or at the end), within the message's length limit.
  function addToMessage(text) {
    const msg = $('msg');
    const at = msg.selectionEnd ?? msg.value.length; // a textarea keeps its caret while it is not focused
    const before = msg.value.slice(0, at);
    const after = msg.value.slice(at);
    const lead = before && !before.endsWith('\n') ? '\n' : '';
    const room = msg.maxLength - msg.value.length - lead.length - 1;
    if (room < 12) return showComposerError(tr('composer.full'));
    const add = `${lead}${text.length > room ? `${text.slice(0, room - 1)}…` : text}\n`;
    msg.value = before + add + after;
    msg.focus();
    msg.selectionStart = msg.selectionEnd = before.length + add.length;
    saveDraft();
  }

  function showComposerError(text) {
    const err = $('composer-error');
    err.textContent = text;
    err.hidden = false;
  }

  // ---------- open, close, switch ----------
  let moving;
  function openPanel(open, { animate = true } = {}) {
    if (!open) stopPicking();
    if (animate && open !== ui.open) {
      // the transition is on only while it moves (styles.css)
      document.documentElement.classList.add('panel-moving');
      clearTimeout(moving);
      moving = setTimeout(() => document.documentElement.classList.remove('panel-moving'), 300);
    }
    ui.open = open;
    $('panel').hidden = !open;
    $('disc-dock').hidden = open;
    $('disc-btn').setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('panel-open', open);
    save();
    if (!open || !data.req) return;
    if (!ui.active || (ui.active !== 'new' && !threadById(ui.active))) ui.active = data.threads.at(-1)?.id ?? 'new';
    loadDraft();
    render({ scrollToEnd: true });
    focusComposer();
  }

  // The typed text stays in its topic; the attached references come along, as the suggestions about them
  // do: they are for the next message, wherever it is sent.
  function switchTopic(key) {
    if (key === ui.active) return;
    const msg = $('msg');
    const carried = usedRefs(msg.value);
    const head = carried.map((r) => `Reference: #${r.key}\n`).join('');
    const fits = head.length + (ui.drafts[key]?.msg.length ?? 0) <= msg.maxLength;
    if (head && fits) msg.value = msg.value.replace(/^Reference: #(\d{1,6})[^\S\n]*(?:\n|$)/gm, (line, k) => (refs[k] ? '' : line));
    saveDraft();
    ui.active = key;
    loadDraft();
    if (head && fits) {
      msg.value = head + msg.value;
      for (const { key: k, ...r } of carried) refs[k] = r;
      saveDraft();
    }
    $('composer-error').hidden = true;
    save();
    render({ scrollToEnd: true });
    focusComposer();
  }

  function focusComposer() {
    if (ui.closed) return;
    (ui.active === 'new' && !$('topic').value ? $('topic') : $('msg')).focus({ preventScroll: true }); // it may still be sliding in
  }

  const agentCount = (t) => t.messages.filter((m) => m.from === 'agent').length;
  const unread = (t) => agentCount(t) - (ui.seen[t.id] ?? 0);
  const threadById = (id) => data.threads.find((t) => t.id === id);
  const optionName = (id) => [...(data.req?.options ?? []), ...data.removedOptions].find((o) => o.id === id)?.name ?? id;

  // ---------- rendering ----------
  function render({ scrollToEnd = false } = {}) {
    if (!data.req) return;
    // the active topic may have disappeared (its only message was cancelled before delivery)
    if (ui.active && ui.active !== 'new' && !threadById(ui.active)) ui.active = 'new';
    const active = threadById(ui.active);
    if (ui.open && active && ui.seen[active.id] !== agentCount(active)) {
      ui.seen[active.id] = agentCount(active);
      save();
    }

    const total = data.threads.reduce((n, t) => n + Math.max(0, unread(t)), 0);
    $('disc-badge').textContent = String(total);
    $('disc-badge').hidden = total === 0;
    $('disc-dock').classList.toggle('has-unread', total > 0);
    if (!ui.open) return;

    $('panel-tabs').replaceChildren(
      ...data.threads.map((t) =>
        h(
          'button',
          { type: 'button', class: 'ptab', role: 'tab', 'aria-selected': String(t.id === ui.active), title: t.topic, onclick: () => switchTopic(t.id) },
          t.state !== 'answered'
            ? h('span', { class: 'pdot busy', 'aria-label': tr('panel.topic.waiting') })
            : unread(t) > 0
              ? h('span', { class: 'pdot unread', 'aria-label': tr('panel.topic.unread') })
              : null,
          h('span', { class: 'ptab-label' }, t.topic)
        )
      ),
      h('button', { type: 'button', class: 'ptab ptab-new', role: 'tab', 'aria-selected': String(ui.active === 'new'), onclick: () => switchTopic('new') }, tr('panel.topic.new'))
    );

    const body = $('panel-body');
    const nearEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
    const prevTop = body.scrollTop;
    body.replaceChildren(active ? threadView(active) : newTopicView());
    body.scrollTop = scrollToEnd || nearEnd ? body.scrollHeight : prevTop;
    renderComposer();
    renderSuggest();
    enhanceRefs(body);
  }

  function threadView(t) {
    // Developer messages after the agent's last answer (and not cancelled) can still be cancelled.
    const lastAgent = t.messages.map((m) => m.from).lastIndexOf('agent');
    const cancellable = (m, i) => !ui.closed && m.from === 'developer' && !m.withdrawn && i > lastAgent;
    const items = t.messages.map((m, i) => ({ at: m.at, ord: i, el: messageEl(m, cancellable(m, i) ? t : null) }));
    data.revisions.forEach((r, j) => {
      if (r.threadIds.includes(t.id)) items.push({ at: r.at, ord: 1e6 + j, el: revisionNote(r) });
    });
    data.edits.forEach((x, j) => {
      if (x.threadId === t.id) items.push({ at: x.at, ord: 2e6 + j, el: editNote(x) });
    });
    data.focuses.forEach((x, j) => {
      if (x.threadId === t.id) items.push({ at: x.at, ord: 3e6 + j, el: h('li', { class: 'sysnote' }, tr('focus.note', { name: x.title }), ' ', x.id === focus?.id ? null : h('a', { href: focusUrl(x.id), target: `reasonboard-focus-${decisionId}-${x.id}` }, tr('rev.block.show'))) });
    });
    data.focuses.forEach((x) =>
      x.asks.forEach((ask, j) => {
        if (ask.threadId === t.id) items.push({ at: ask.at, ord: 4e6 + j, el: switchNote(x, ask) });
      })
    );
    data.partials.forEach((x, j) => {
      const el = x.threadId === t.id && partialNote(x);
      if (el) items.push({ at: x.doneAt ?? x.at, ord: 5e6 + j, el });
    });
    items.sort((a, b) => a.at - b.at || a.ord - b.ord);

    let status = null;
    if (t.state === 'answering')
      status = h('p', { class: 'typing', role: 'status' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), tr('panel.answering'));
    else if (t.state === 'queued')
      status = h(
        'p',
        { class: 'queued', role: 'status' },
        data.agentAway
          ? queuedHint(data.agentSilent)
          : tr('panel.queued')
      );

    return h(
      'article',
      { class: 'thread', 'aria-labelledby': 'thread-title' },
      h(
        'header',
        {},
        h('h3', { class: 'thread-title', id: 'thread-title' }, t.topic, t.topicAuto ? h('span', { class: 'auto-topic', title: tr('panel.topic.auto.tip') }, tr('panel.topic.auto')) : null)
      ),
      h('ol', { class: 'thread-items', 'aria-label': tr('panel.messages') }, items.map((x) => x.el)),
      status
    );
  }

  // A sent message's text, its "Reference: #N" lines as spans that highlight what they point at.
  function withRefs(m) {
    const keys = new Set((m.references ?? []).map((r) => r.key));
    if (!keys.size) return m.text;
    return m.text.split('\n').flatMap((line, i) => {
      const key = line.match(/^Reference: #(\d{1,6})\s*$/)?.[1];
      return [i ? '\n' : '', key && keys.has(key) ? h('span', { class: 'ref-hover', ...refHover(key) }, line) : line];
    });
  }

  // The page a message was written on, when it is not the main page.
  const whereFrom = (m) => {
    const own = m.focus && data.focuses.find((x) => x.id === m.focus);
    if (own) return ` · ${tr('msg.on.focus', { name: own.title })}`;
    return m.page?.kind === 'dive' ? ` · ${tr('msg.on.dive', { option: optionName(m.page.optionId) })}` : null;
  };

  // `cancelIn`: the thread, when this message can still be cancelled.
  function messageEl(m, cancelIn = null) {
    const time = h('time', { datetime: new Date(m.at).toISOString() }, new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    if (m.from === 'developer')
      return h(
        'li',
        { class: `msg dev${m.withdrawn ? ' withdrawn' : ''}` },
        h('header', { class: 'msg-meta' }, `${tr('msg.you')} · `, time, whereFrom(m), m.withdrawn ? ` · ${tr('msg.cancelled')}` : null),
        h(m.withdrawn ? 'del' : 'p', { class: 'msg-body plain' }, withRefs(m)),
        // what its "Reference: #N" lines pointed at; hovering one (or its line above) highlights it
        m.references?.length
          ? h('ul', { class: 'msg-refs' }, ...m.references.map((r) => h('li', { class: 'ref-hover', ...refHover(r.key) }, h('span', { class: 'msg-ref-key' }, `#${r.key}`), ' ', r.context)))
          : null,
        cancelIn
          ? h(
              'div',
              { class: 'msg-actions' },
              h(
                'button',
                {
                  type: 'button',
                  class: 'linkbtn',
                  title: tr(m.delivered ? 'msg.cancel.delivered' : 'msg.cancel.queued'),
                  onclick: (e) => withdraw(cancelIn, m, e.currentTarget),
                },
                tr('msg.cancel')
              )
            )
          : null
      );
    return h('li', { class: 'msg agent' }, h('header', { class: 'msg-meta' }, `${tr('msg.agent')} · `, time), h('div', { class: 'msg-body prose' }, markdown(m.text)));
  }

  function revisionNote(r) {
    const parts = [
      ...r.added.map((id) => tr('rev.added', { option: optionName(id) })),
      ...r.updated.map((id) => tr('rev.updated', { option: optionName(id) })),
      r.recommendationChanged ? tr('rev.recommendation') : null,
    ].filter(Boolean);
    // On a deep dive, a new option lands on the main page: say so, with the way there.
    const there = (focus || here.kind === 'dive') && r.added.length ? [' ', ...rich('rev.there', { link: h('a', { href: pageUrl(), target: `reasonboard-decision-${decisionId}` }, tr('rev.there.link')) })] : [];
    return h('li', { class: 'sysnote' }, parts.length ? tr('rev.did', { changes: parts.join(', ') }) : tr('rev.page'), ...there);
  }

  // The agent thinks that the developer moved on to something else on a Component focus page: should the page follow?
  function switchNote({ id }, { subject, answer }) {
    if (answer) return h('li', { class: 'sysnote' }, tr(answer === 'yes' ? 'tab.ask.yes.done' : 'tab.ask.no.done', { subject }));
    const reply = (value, text, cls) =>
      h('button', { type: 'button', class: `btn ${cls}`, disabled: ui.closed, onclick: (e) => answerSwitch(id, value, e.currentTarget.parentElement) }, text);
    return h(
      'li',
      { class: 'msg agent switch-ask' },
      h('p', {}, tr('tab.ask', { subject })),
      h('div', { class: 'switch-ways' }, reply('yes', tr('tab.ask.yes'), 'btn-primary'), reply('no', tr('tab.ask.no'), 'btn-plain'))
    );
  }
  async function answerSwitch(focusId, answer, buttons) {
    for (const b of buttons.children) b.disabled = true;
    try {
      const r = await api('/tab', { method: 'POST', body: JSON.stringify({ focusId, do: { action: 'answer', answer } }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 404 || (r.status === 409 && j.status)) return onClosed(j.status ?? 'expired');
      if (!r.ok && r.status !== 409) throw new Error(j.error ?? `HTTP ${r.status}`); // 409: answered in another tab
      announce();
      await refresh();
    } catch (e) {
      showComposerError(tr('tab.error', { error: serverText(e.message ?? e) }));
      for (const b of buttons.children) b.disabled = false;
    }
  }

  // One part of an option, to build before the decision: the agent asks where they want it, or says how it went.
  function partialNote({ id, threadId, part, status, reason }) {
    if (status === 'applied') return h('li', { class: 'sysnote' }, tr('partial.applied', { part }));
    if (status === 'undone') return h('li', { class: 'sysnote' }, tr('partial.undone', { part }));
    if (status === 'blocked') return h('li', { class: 'sysnote' }, tr('partial.blocked', { part }), ' ', reason);
    if (status !== 'asked') return null; // their answer is a message of its own
    const reply = (answer, text, said, cls) =>
      h('button', { type: 'button', class: `btn ${cls}`, disabled: ui.closed, onclick: (e) => answerPartial({ id, threadId, answer, text: said }, e.currentTarget.parentElement) }, text);
    return h(
      'li',
      { class: 'msg agent switch-ask' },
      h('p', {}, tr('partial.ask', { part })),
      h('div', { class: 'switch-ways' }, reply('apply', tr('partial.apply'), tr('partial.apply.said', { part }), 'btn-primary'), reply('show', tr('partial.show'), tr('partial.show.said', { part }), 'btn-plain'))
    );
  }
  async function answerPartial({ id, threadId, answer, text }, buttons) {
    for (const b of buttons.children) b.disabled = true;
    try {
      const r = await api('/messages', { method: 'POST', body: JSON.stringify({ threadId, text, partial: { id, answer }, page: here, ...(focus ? { focus: focus.id } : {}), screen: onScreen() }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 404 || (r.status === 409 && j.status)) return onClosed(j.status ?? 'expired');
      if (!r.ok && r.status !== 409) throw new Error(j.error ?? `HTTP ${r.status}`); // 409: answered in another tab
      announce();
      await refresh();
      render({ scrollToEnd: true });
    } catch (e) {
      showComposerError(tr('composer.error.send', { error: serverText(e.message ?? e) }));
      for (const b of buttons.children) b.disabled = false;
    }
  }

  // A block changed in place, with the way to it.
  function editNote({ block, label }) {
    // the comparison and the diagram go by the title they have on the page (a deep dive doesn't show them)
    const [id, generic] = block === 'diagram' ? ['topo-h', 'diagram.title'] : ['matrix-h', 'matrix.title'];
    const name = label ?? (document.getElementById(id)?.textContent || tr(generic));
    const dive = block?.match(/^dive:(.+)\//)?.[1];
    const own = block?.match(/^tab:(f\d+)\./)?.[1]; // on a Component focus page
    const isHere = focus || own ? !!block && !!document.querySelector(`[data-at="${CSS.escape(block)}"]`) : here.kind === 'dive' ? here.optionId === dive : !dive;
    const show = !block
      ? null
      : isHere
        ? h('button', { type: 'button', class: 'linkbtn', onclick: () => showBlock(block) }, tr('rev.block.show'))
        : own
          ? own === focus?.id // about something else there now
            ? null
            : h('a', { href: focusUrl(own), target: `reasonboard-focus-${decisionId}-${own}` }, tr('rev.block.show'))
          : h('a', { href: pageUrl(dive), target: dive ? `reasonboard-dive-${decisionId}-${dive}` : `reasonboard-decision-${decisionId}` }, tr('rev.there.link'));
    return h('li', { class: 'sysnote' }, tr('rev.block', { block: name }), show && ' ', show);
  }

  function newTopicView() {
    return h(
      'section',
      { class: 'new-topic', 'aria-labelledby': 'new-topic-h' },
      h('h3', { id: 'new-topic-h' }, tr('panel.start')),
      h('p', {}, tr('panel.start.detail')),
      ui.closed
        ? null
        : h(
            'ul',
            { class: 'examples', 'aria-label': tr('panel.examples') },
            examples(data.req).map((ex) =>
              h(
                'li',
                {},
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'example',
                    onclick: () => {
                      $('topic').value = ex.topic;
                      $('msg').value = ex.msg;
                      saveDraft();
                      $('msg').focus();
                    },
                  },
                  ex.msg
                )
              )
            )
          )
    );
  }

  function renderComposer() {
    const isNew = ui.active === 'new';
    const left = data.maxQuestions - data.questionsAsked;
    const topicsFull = isNew && data.threads.length >= data.maxTopics;
    const blocked = ui.closed || left <= 0 || topicsFull;
    $('topic').hidden = !isNew;
    $('msg').placeholder = tr(isNew ? 'composer.question.hint' : 'composer.reply.hint');
    $('send').nextElementSibling.hidden = !isNew; // the same button sends a reply in a topic
    $('send').textContent = tr(ui.sending ? 'bar.sending' : isNew ? 'composer.start' : 'composer.send');
    for (const el of [$('topic'), $('msg'), $('send'), $('pick-btn')]) el.disabled = blocked || ui.sending;
    if (blocked) stopPicking();
    $('quota').textContent = ui.closed
      ? tr('composer.closed')
      : left <= 0
        ? tr('composer.limit')
        : topicsFull
          ? tr('composer.topics.limit', { max: data.maxTopics })
          : tr('composer.left', { n: left, max: data.maxQuestions });
  }

  // ---------- actions ----------
  const announce = () => channel?.postMessage({ type: 'discussion' });

  async function sendMessage() {
    if (ui.closed || ui.sending) return;
    const isNew = ui.active === 'new';
    const topic = $('topic').value.trim();
    const text = $('msg').value.trim();
    const err = $('composer-error');
    if (!text) {
      err.textContent = tr(isNew ? 'composer.empty.new' : 'composer.empty');
      err.hidden = false;
      return;
    }
    err.hidden = true;
    ui.sending = true;
    renderComposer();
    try {
      const references = usedRefs(text);
      const payload = isNew ? (topic ? { topic, text } : { text }) : { threadId: ui.active, text };
      if (references.length) payload.references = references;
      payload.page = here;
      if (focus) payload.focus = focus.id;
      payload.screen = onScreen();
      const r = await api('/messages', { method: 'POST', body: JSON.stringify(payload) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 409) return onClosed(j.status);
      if (r.status === 404) return onClosed('expired');
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      delete ui.drafts[ui.active];
      $('topic').value = '';
      $('msg').value = '';
      refs = {};
      ui.suggest = null; // sent: the suggestions were about this message
      ui.active = j.threadId;
      save();
      saveDrafts();
      announce();
      await refresh();
      render({ scrollToEnd: true });
    } catch (e) {
      err.textContent = tr('composer.error.send', { error: serverText(e.message ?? e) });
      err.hidden = false;
    } finally {
      ui.sending = false;
      renderComposer();
      if (!ui.closed) $('msg').focus();
    }
  }

  async function withdraw(t, m, btn) {
    if (ui.closed) return;
    btn.disabled = true;
    btn.textContent = tr('msg.cancelling');
    const err = $('composer-error');
    err.hidden = true;
    try {
      const r = await api('/withdraw', { method: 'POST', body: JSON.stringify({ threadId: t.id, messageId: m.id }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 404) return onClosed('expired');
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      // Not delivered yet: it is gone, so give the text back for editing (unless the user is typing).
      if (j.removed) {
        const target = j.threadRemoved ? 'new' : t.id;
        if (ui.active !== target) switchTopic(target);
        if (!$('msg').value.trim()) {
          $('msg').value = j.text;
          refs = Object.fromEntries((j.references ?? []).map(({ key, ...r }) => [key, r]));
          if (j.threadRemoved && !t.topicAuto) $('topic').value = t.topic;
          saveDraft();
        }
      }
      announce();
      await refresh();
      render();
      focusComposer();
    } catch (e) {
      err.textContent = tr('composer.error.cancel', { error: serverText(e.message ?? e) });
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = tr('msg.cancel');
    }
  }

  // ---------- what the page calls ----------
  return {
    /** Every snapshot: the shared conversation and the limits. */
    update(snap) {
      const first = !data.req;
      Object.assign(data, {
        threads: snap.threads ?? [],
        revisions: snap.revisions ?? [],
        edits: snap.edits ?? [],
        focuses: snap.focuses ?? [],
        partials: snap.partialDecisions ?? [],
        removedOptions: snap.removedOptions ?? [],
        req: snap.request,
        questionsAsked: snap.questionsAsked ?? 0,
        maxQuestions: snap.maxQuestions ?? 12,
        maxTopics: snap.maxTopics ?? 8,
        agentAway: !!snap.agentAway,
        agentSilent: !!snap.agentSilent,
        agentWaiting: !!snap.agentWaiting,
        questionSuggestions: snap.questionSuggestions ?? [],
      });
      if (first && ui.open) openPanel(true, { animate: false }); // it was open on another page of this decision
      else render();
    },
    /** The decision closed: the discussion stays readable, but read-only. */
    close() {
      ui.closed = true;
      saveDrafts(); // drops them
      render();
      renderComposer();
    },
    get open() {
      return ui.open;
    },
  };
}
