// reasonBoard previews: a mockup of a UI component, or of an entire view, per option next to today's. They are compared
// as one: the buttons, the zoom and the scroll position apply to all of them at once. With Sync views off, the zoom and
// the scroll position are each mockup's own. The Component focus page
// (ui/focus.js) draws the same mockups, each cut to that component.
// SECURITY: the agent's HTML never enters this page. Each mockup is a document of its own, served with a policy that runs
// and loads nothing (src/preview.ts), in a sandboxed frame. This page only reads it, sets its theme, marks what doesn't
// show when it is cut to one element (ui/isolate.js) and listens to it.
import { h, pageUrl, withHelp } from './shared.js';
import { hasOwnText, tr } from './i18n.js';
import { isolate, paintedBox } from './isolate.js';
import { refreshControl } from './refresh.js';
import { wheelFactor, zoomButtons, ZOOM_STEP } from './zoom.js';

const DESKTOP = 1440; // the width of the window the mockup believes it is in: its media queries go by it (its height: src/preview.ts)
const PHONE = 375;
const PAD = 48; // the document's own padding, both sides
const MAX_SCALE = 4;
const MAX_CUT_SCALE = 2; // a component on its own is enlarged to fill its place, up to this
const CUT_MARGIN = 24; // what shows around it
const NARROW = 560; // up to this wide, side by side unless the developer says otherwise
const EPS = 1e-3;

const views = new Map(); // address -> the buttons, zoom and heights: kept when the block is drawn again
const live = new WeakMap(); // a block's body -> how to bring it up to date in place
const sectionNames = new WeakMap(); // a mockup's document -> the names of its sections, in order
let barWidth; // of a thin scrollbar

/** Bring the previews in a block up to date without drawing them again. False if they have to be. `cut`: as in previewBlock. */
export const updatePreview = (block, b, cut) => live.get(block.querySelector('.previews'))?.(b, cut) ?? false;

/** What the buttons of a preview are set to, for the agent: what the developer sees when they write (ui/panel.js). */
export function lookOf(at) {
  const view = views.get(at);
  return { ...(view?.several ? { state: view.state } : {}), ...(view?.phone ? { phone: true } : {}), ...(view?.dark ? { dark: true } : {}) };
}

/** The section of a view that an element of a mockup is in. */
export function sectionOf(el) {
  const names = sectionNames.get(el.ownerDocument);
  if (!names) return null;
  const i = marks(el.ownerDocument).findLastIndex((c) => c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  return names[i] ?? null;
}

// Where each section starts: a comment that the server puts there (src/markup.ts viewHtml).
function marks(doc) {
  const out = [];
  const walk = doc.createTreeWalker(doc.getElementById('component'), NodeFilter.SHOW_COMMENT);
  while (walk.nextNode()) if (walk.currentNode.data === `rb:${out.length}`) out.push(walk.currentNode);
  return out;
}

/**
 * @param {object} b - the block: `data`, or `perOption`
 * @param {string} at - its address (src/edits.ts)
 * @param {{ id: string, name: string }[]} options - the decision's, in order
 * @param {object} [cut] - tab -> { status, state, n, note }: show only that element of each mockup (src/focus.ts)
 */
export function previewBlock(b, at, options = [], cut = null) {
  const view = views.get(at) ?? { phone: false, dark: false, state: null, layout: null, sync: true, zoom: 1, zooms: {}, active: null, heights: {} };
  views.set(at, view);
  const root = h('div', { class: 'previews' });
  const tools = h('div', { class: 'pv-tools', 'data-noexport': '', 'data-pick-through': '' });
  const news = h('p', { class: 'pv-news', role: 'status', hidden: true });
  const fakes = h('div', { class: 'callout tone-warning pv-simulated', role: 'status', dir: 'auto', hidden: true });
  const grid = h('div', { class: 'pv-grid' });
  const refresh = refreshControl({ button: !cut });
  root.append(tools, refresh.line, refresh.warning, news, fakes, grid, h('p', { class: 'hint pv-note' }, tr('preview.note')));

  let mockups = [];
  let width = 0;
  let groups = [];

  // ---------- the buttons ----------
  const group = (label, entries, key, now = () => view[key]) => {
    const buttons = entries.map(([value, text]) => h('button', { type: 'button', class: 'pv-btn', onclick: () => ((view[key] = value), draw()) }, text));
    groups.push(() => buttons.forEach((el, i) => el.setAttribute('aria-pressed', String(now() === entries[i][0]))));
    return h('div', { class: 'pv-group', role: 'group', 'aria-label': label }, buttons);
  };
  const zoom = zoomButtons(tr('preview.zoom'), tr('preview.zoom.hint'), { by: (f) => zoomBy(f), reset: () => zoomTo(1) });
  const syncButton = h('button', { type: 'button', class: 'pv-btn', title: tr('preview.sync.tip'), onclick: () => setSync(!view.sync) }, tr('preview.sync'));
  const syncDock = withHelp(syncButton, 'sync', 'pv-group pv-sync');
  // wide ones that are many are too small side by side to tell a font: the options of a component's own decision
  const manyWide = () => !!cut?.now && !view.phone && width > NARROW && mockups.length > 3;
  const layoutNow = () => view.layout ?? (manyWide() ? 'stack' : cut || view.phone || width <= NARROW ? 'row' : 'stack');

  function drawTools(shown) {
    const states = [...new Set(shown.flatMap((x) => x.data.states.map((s) => s.name)))];
    if (!states.includes(view.state)) view.state = states[0];
    view.several = states.length > 1 && !cut;
    groups = [];
    tools.replaceChildren(
      ...[
        states.length > 1 && !cut ? group(tr('preview.state'), states.map((s) => [s, s]), 'state') : null,
        group(tr('preview.width'), [[false, tr('preview.desktop')], [true, tr('preview.phone')]], 'phone'),
        shown.some((x) => x.data.dark) ? group(tr('preview.theme'), [[false, tr('preview.light')], [true, tr('preview.dark')]], 'dark') : null,
        shown.length > 1 ? group(tr('preview.layout'), [['row', tr('preview.row')], ['stack', tr('preview.stack')]], 'layout', layoutNow) : null,
        zoom.el,
        shown.length > 1 ? syncDock : null,
        refresh.button,
      ].filter(Boolean)
    );
  }

  // The sections of an entire view that are on their way, and the ones that will not come.
  function drawNews(shown) {
    const of = (key) => [...new Set(shown.flatMap((x) => (x.data.view ?? x.data)[key] ?? []))].join(', ');
    const [more, leftOut] = [of('more'), of('leftOut')];
    news.hidden = !more && !leftOut;
    const key = `${more}|${leftOut}`;
    if (news.dataset.key === key) return; // a screen reader reads it out each time it changes
    news.dataset.key = key;
    news.replaceChildren(
      ...(more ? [h('span', { class: 'pv-more' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), tr('preview.more', { sections: more }))] : []),
      ...(leftOut ? [h('span', {}, tr('preview.leftout', { sections: leftOut }))] : [])
    );
  }

  // What the agent recreated because the real one can't be drawn, and why. Of a component on its own, what is in its part.
  function drawSimulated(shown) {
    const all = shown.flatMap((x) => (x.data.simulated ?? []).filter((s) => !x.cut || s.in === x.cut.part));
    const list = [...new Map(all.map((s) => [s.name, s])).values()];
    fakes.hidden = !list.length;
    // in a language the page has no text for, the agent wrote the warning
    const warning = (!hasOwnText && all.find((s) => s.warning)?.warning) || tr('preview.simulated');
    const key = JSON.stringify([warning, list.map((s) => [s.name, s.why])]);
    if (fakes.dataset.key === key) return;
    fakes.dataset.key = key;
    fakes.replaceChildren(
      h('p', {}, warning),
      h('ul', {}, list.map((s) => h('li', {}, h('strong', {}, s.name), `: ${s.why}`)))
    );
  }

  // ---------- drawing ----------
  function tabsOf(block) {
    const tabs = block.perOption ? [{ id: 'today', name: tr('today') }, ...options].filter((x) => block.perOption[x.id]) : [{ id: '', name: null }];
    const all = tabs.map((x) => ({ id: x.id, name: x.name, data: block.perOption ? block.perOption[x.id] : block.data, cut: cut?.[x.id] })).filter((x) => x.data);
    // an option that looks like today is not drawn twice: today's mockup carries its name too
    const shown = all.filter((x) => !x.data.same);
    if (shown.length && all.length > shown.length) shown[0].name = [shown[0].name, ...all.filter((x) => x.data.same).map((x) => x.name)].join(' · ');
    return shown;
  }

  function fill(block) {
    const shown = tabsOf(block);
    if (!shown.length) return false;
    width = Math.max(...shown.map((x) => outer(x.data)));
    const same = mockups.length === shown.length && mockups.every((m, i) => m.id === shown[i].id);
    if (mockups.length && !same) return false;
    if (same) mockups.forEach((m, i) => m.update(shown[i]));
    else {
      mockups = shown.map((x) => mockup(x, at, view, link));
      grid.append(...mockups.map((m) => m.el));
    }
    drawTools(shown);
    drawNews(shown);
    drawSimulated(shown);
    draw();
    return true;
  }

  function draw() {
    const row = layoutNow() === 'row';
    root.classList.toggle('is-row', row);
    // side by side: one row whatever their number, which scrolls when they would get too narrow
    grid.style.setProperty('--pv-min', `${Math.min(view.phone || cut ? 260 : 340, width)}px`);
    groups.forEach((update) => update());
    mockups.forEach((m) => m.draw());
    drawZoom();
  }

  // ---------- zoom and scroll: one for all the mockups, or each its own ----------
  const ready = () => mockups.filter((m) => m.scale);
  const synced = () => view.sync || mockups.length < 2;
  /** The one the zoom buttons follow: the last one used, or the first. */
  const active = () => ready().find((m) => m.id === view.active) ?? ready()[0];
  const zoomOf = (id) => (synced() ? view.zoom : (view.zooms[id] ?? view.zoom));
  function drawZoom() {
    const m = active();
    const now = m ? zoomOf(m.id) : 1;
    const { min, max } = limits(m);
    zoom.show(m ? m.scale : 1, { isDefault: Math.abs(now - 1) < EPS, canOut: now > min + EPS, canIn: now < max - EPS });
    zoom.el.title = synced() || !m ? tr('preview.zoom.hint') : tr('preview.zoom.hint.one', { option: m.el.querySelector('.pv-name').textContent });
    syncButton.setAttribute('aria-pressed', String(view.sync));
    mockups.forEach((x) => x.el.classList.toggle('is-active', !synced() && x === m));
  }
  function setSync(on) {
    const m = active();
    if (on && m) view.zoom = zoomOf(m.id);
    view.zooms = {}; // from here on, each starts at the zoom they shared
    view.sync = on;
    if (on) zoomTo(view.zoom, m); // the others come to where this one is
    drawZoom();
  }
  function limits(m) {
    const list = synced() ? ready() : m ? [m] : [];
    if (!list.length) return { min: 1, max: 1 };
    return { min: Math.min(1, ...list.map((m) => m.wholeHeight())), max: Math.max(1, MAX_SCALE / Math.max(...list.map((m) => m.fitScale))) };
  }
  function zoomTo(next, m = active(), point = m?.middle()) {
    if (!m) return;
    const { min, max } = limits(m);
    const hold = m.hold(point);
    const value = Math.min(max, Math.max(min, next));
    if (synced()) view.zoom = value;
    else view.zooms[m.id] = value;
    (synced() ? ready() : [m]).forEach((x) => x.fit());
    hold();
    link.moved(m);
    drawZoom();
  }
  const zoomBy = (factor, m = active(), point = m?.middle()) => m && zoomTo(zoomOf(m.id) * factor, m, point);

  const link = {
    zoomBy,
    zoomTo,
    zoomOf,
    manyWide,
    changed: drawZoom,
    /** One is being used. */
    use(m) {
      if (view.active === m.id) return;
      view.active = m.id;
      drawZoom();
    },
    /** One was scrolled: the others show the same place of theirs. */
    moved(m) {
      link.use(m);
      if (!synced()) return;
      const place = m.place();
      for (const x of ready()) if (x !== m) x.goTo(place);
    },
  };

  const page = new AbortController();
  const gone = () => !root.isConnected && page.abort();
  window.addEventListener('resize', () => gone() || (ready().forEach((m) => m.fit()), drawZoom()), { signal: page.signal });

  if (!fill(b)) return null;
  live.set(root, (block, next) => {
    if (next) cut = next;
    return fill(block);
  });
  return root;
}

/** The width a mockup takes, with its padding. A "full" one spans the window and has none. */
const outer = (data) => (data.width === 'full' ? DESKTOP : Math.min(DESKTOP, data.width + PAD));

function mockup(x, at, view, link) {
  let { id, name, data, cut } = x;
  const title = h('h4', { class: 'pv-name' });
  const note = h('figcaption', { class: 'hint' });
  const canvas = h('div', { class: 'pv-canvas' });
  const stage = h('div', { class: 'pv-stage', tabindex: '0', role: 'group' }, canvas);
  const missing = h('p', { class: 'hint pv-missing', hidden: true });
  const noFont = h('p', { class: 'hint pv-font', hidden: true });
  const el = h('figure', { class: 'pv', 'data-col': id || null, 'data-tab': id }, title, note, stage, missing, noFont);
  let frame = null; // the one on the page
  let coming = null; // the one that takes its place once it has loaded
  let area = null; // the part of the document to show, in its own pixels
  let sections = [];
  let place = { x: 0, y: 0 }; // what is at the top of the stage, in the middle
  let last = [0, 0]; // the scroll position this module set: a scroll event with another one is the developer's

  const m = { id, el, scale: 0, fitScale: 1, update, draw, fit, middle, hold, place: () => placeOf(), goTo, wholeHeight };
  if (view.heights[id]) stage.style.height = `${view.heights[id]}px`; // drawn again: the page does not jump

  function update(next) {
    ({ name, data, cut } = next);
  }

  function draw() {
    const label = name ? tr('preview.of', { option: name }) : tr('preview.label');
    title.textContent = name ?? '';
    title.hidden = !name;
    const says = cut?.note ?? (cut ? null : data.note);
    note.textContent = says ?? '';
    note.hidden = !says;
    stage.setAttribute('aria-label', label);
    stage.classList.toggle('is-phone', view.phone);
    const i = cut ? (cut.state ?? -1) : data.states.findIndex((s) => s.name === view.state);
    missing.hidden = i >= 0;
    stage.hidden = i < 0;
    if (i < 0) {
      m.scale = 0;
      const finding = cut?.status === 'finding';
      return void missing.replaceChildren(
        ...(finding ? [h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))] : []),
        cut ? tr(finding ? 'focus.finding' : 'focus.missing') : tr('preview.missing', { state: view.state })
      );
    }
    const url = `${pageUrl().replace('?', '/preview?')}&at=${encodeURIComponent(data.src?.at ?? at)}&tab=${encodeURIComponent(data.src?.tab ?? id)}&state=${i}&rev=${data.rev}`;
    if ((coming ?? frame)?.dataset.url !== url) load(url, label, i);
    else if (!coming) measure();
  }

  // A new version loads behind the one that is there, so nothing blinks and the scroll position stays.
  function load(url, label, state) {
    coming?.remove();
    const next = h('iframe', { class: 'pv-frame is-loading', sandbox: 'allow-same-origin', scrolling: 'no', title: label, 'data-url': url, 'data-state': state, 'data-state-name': data.states.length > 1 ? data.states[state].name : null });
    coming = next;
    next.addEventListener('load', () => {
      if (coming !== next || !next.contentDocument?.getElementById('component')) return;
      frame?.remove();
      frame = next;
      coming = null;
      frame.classList.remove('is-loading');
      if (data.view) sectionNames.set(frame.contentDocument, data.view.sections);
      listen(frame.contentDocument);
      measure();
      frame.contentDocument.fonts?.ready.then(() => frame === next && measure());
    });
    next.src = url;
    canvas.append(next);
  }

  // ---------- size ----------
  function measure() {
    const doc = frame?.contentDocument;
    if (!doc?.getElementById('component') || !stage.clientWidth) return; // not loaded, or not on the page yet
    doc.documentElement.classList.toggle('dark', view.dark);
    const seen = view.phone ? PHONE : DESKTOP;
    Object.assign(frame.style, { width: `${seen}px`, height: '0px' });
    const height = Math.max(40, doc.documentElement.scrollHeight);
    frame.style.height = `${height}px`;
    const w = view.phone ? PHONE : outer(data);
    area = { x: (seen - w) / 2, y: 0, w, h: height };
    const el = cut && doc.querySelector(`[data-rb-n="${cut.n}"]`);
    if (cut) {
      isolate(doc, el?.getClientRects().length ? el : null);
      area = (el && paintedBox(el, CUT_MARGIN)) ?? area;
    }
    sections = data.view ? sectionsIn(doc, height, data.view.sections) : [];
    const font = cut?.checkFont ? missingFont(el) : null;
    noFont.textContent = font ? tr('tab.font', { font }) : '';
    noFont.hidden = !font;
    fit();
    link.changed();
  }

  function fit() {
    if (!area || !frame) return;
    const [border, bar] = [2, scrollbar()];
    const box = stage.offsetWidth - border;
    if (box <= 0) return;
    const zoom = link.zoomOf(id);
    const cap = tallest();
    const most = cut && !link.manyWide() ? MAX_CUT_SCALE : 1; // many, one under another: at their own size, to see more at once
    const wide = Math.min(most, box / area.w);
    // a view only a little too tall shows whole: a scrollbar for a few pixels is worse
    const scrolls = area.h * wide > cap * 1.15;
    m.fitScale = scrolls ? Math.min(most, (box - bar) / area.w) : wide;
    const scale = (m.scale = m.fitScale * zoom);
    const [w, ht] = [area.w * scale, area.h * scale];
    Object.assign(canvas.style, { width: `${w}px`, height: `${ht}px` });
    Object.assign(frame.style, { transform: `scale(${scale})`, left: `${-area.x * scale}px`, top: `${-area.y * scale}px` });
    const across = w > box - (ht > cap ? bar : 0) + 1 ? bar : 0;
    const stageHeight = Math.ceil(Math.min(ht, !scrolls && zoom <= 1 ? ht : cap)) + across + border;
    stage.style.height = `${stageHeight}px`;
    view.heights[id] = stageHeight;
    mark('can-pan', w > box + 1 || ht > stage.clientHeight + 1);
    // for the image of the section (ui/export.js): all of it, at its default size
    const f = m.fitScale;
    stage.dataset.whole = JSON.stringify({ scale: f, left: -area.x * f, top: -area.y * f, width: area.w * f, height: area.h * f });
    goTo(place, true);
  }

  const tallest = () => Math.max(420, innerHeight * 0.85);
  /** The zoom at which all of it shows. */
  function wholeHeight() {
    return Math.min(1, (tallest() - 2) / area.h / m.fitScale);
  }

  // ---------- the place that shows ----------
  // In a view, a place is a section and how far into it: the same section is at another height in each option.
  function placeOf() {
    const s = [...sections].reverse().find((s) => s.top <= place.y + 1);
    return s ? { x: place.x, y: place.y, all: area.h, section: s.name, into: (place.y - s.top) / Math.max(1, s.bottom - s.top) } : { ...place };
  }
  function goTo(p, own = false) {
    let y = p.y;
    if (!own && p.section !== undefined) {
      const s = sections.find((s) => s.name === p.section);
      y = s ? s.top + p.into * (s.bottom - s.top) : (p.y / p.all) * area.h;
    }
    place = { x: p.x, y };
    stage.scrollLeft = (area.w / 2 + p.x) * m.scale - stage.clientWidth / 2;
    stage.scrollTop = y * m.scale;
    last = [stage.scrollLeft, stage.scrollTop];
  }
  function read() {
    last = [stage.scrollLeft, stage.scrollTop];
    const wide = area.w * m.scale > stage.clientWidth;
    place = { x: wide ? (last[0] + stage.clientWidth / 2) / m.scale - area.w / 2 : 0, y: last[1] / m.scale };
  }
  stage.addEventListener(
    'scroll',
    () => {
      if (!m.scale || (Math.abs(stage.scrollLeft - last[0]) < 1 && Math.abs(stage.scrollTop - last[1]) < 1)) return;
      read();
      link.moved(m);
    },
    { passive: true }
  );

  /** Keeps what is under `point` where it is while the zoom changes: call the result after it. */
  function hold(point) {
    const before = canvas.getBoundingClientRect();
    const [px, py] = [(point.x - before.left) / m.scale, (point.y - before.top) / m.scale];
    return () => {
      const after = canvas.getBoundingClientRect();
      stage.scrollLeft += after.left + px * m.scale - point.x;
      stage.scrollTop += after.top + py * m.scale - point.y;
      read();
    };
  }
  function middle() {
    const r = stage.getBoundingClientRect();
    return { x: (r.left + r.right) / 2, y: (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2 };
  }

  // ---------- wheel, drag and keys ----------
  // The mockup's document gets the mouse, not this page: the listeners go in both, and `point` puts them in the same place.
  const point = (e) => {
    if (e.view === window) return { x: e.clientX, y: e.clientY };
    const r = frame.getBoundingClientRect();
    return { x: r.left + e.clientX * m.scale, y: r.top + e.clientY * m.scale };
  };
  function onWheel(e) {
    if (!(e.ctrlKey || e.metaKey) || !m.scale) return;
    e.preventDefault();
    link.zoomBy(wheelFactor(e), m, point(e));
  }
  let drag = null;
  // The pointer's shape over a mockup comes from the mockup's own document (src/preview.ts), so it is told too.
  function mark(name, on) {
    stage.classList.toggle(name, on);
    frame?.contentDocument?.documentElement.classList.toggle(`rb-${name}`, on);
  }
  function onDown(e) {
    link.use(m);
    if (e.button !== 0 || e.pointerType === 'touch' || !stage.classList.contains('can-pan') || e.target.closest?.('input, textarea, select')) return;
    if (e.target === stage) return; // its scrollbars
    drag = { id: e.pointerId, from: point(e), left: stage.scrollLeft, top: stage.scrollTop, target: e.target, on: false };
  }
  function onMove(e) {
    if (drag?.id !== e.pointerId) return;
    if (!(e.buttons & 1)) return onUp(e);
    const p = point(e);
    const [dx, dy] = [p.x - drag.from.x, p.y - drag.from.y];
    if (!drag.on) {
      if (Math.hypot(dx, dy) < 4) return; // still a click
      drag.on = true;
      drag.target.setPointerCapture?.(e.pointerId);
      mark('is-panning', true);
    }
    stage.scrollLeft = drag.left - dx;
    stage.scrollTop = drag.top - dy;
  }
  function onUp(e) {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    mark('is-panning', false);
  }
  // no text selection or image dragging where a drag pans
  const onMouseDown = (e) => stage.classList.contains('can-pan') && e.button === 0 && e.target !== stage && !e.target.closest?.('input, textarea, select, button, a') && e.preventDefault();
  function listen(target) {
    target.addEventListener('wheel', onWheel, { passive: false });
    target.addEventListener('pointerdown', onDown);
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
    target.addEventListener('mousedown', onMouseDown);
    target.addEventListener('dragstart', (e) => e.preventDefault());
  }
  listen(stage);
  stage.addEventListener('focus', () => link.use(m));
  stage.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') link.zoomBy(ZOOM_STEP, m);
    else if (e.key === '-' || e.key === '_') link.zoomBy(1 / ZOOM_STEP, m);
    else if (e.key === '0') link.zoomTo(1, m);
    else return;
    e.preventDefault();
  });

  let room = 0;
  new ResizeObserver(() => {
    if (stage.offsetWidth === room) return; // fit() changes the height
    room = stage.offsetWidth;
    if (area) fit();
    else measure();
    link.changed();
  }).observe(stage);
  return m;
}

const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|math|emoji|-apple-system|BlinkMacSystemFont|(system|ui)-.*)$/i;
/** The font an element asks for, if this computer does not have it: another one shows in its place. */
function missingFont(el) {
  const doc = el?.ownerDocument;
  const first = doc?.defaultView.getComputedStyle(el).fontFamily.match(/^\s*("[^"]*"|'[^']*'|[^,]+)/)?.[1].trim();
  if (!first || GENERIC.test(first)) return null;
  const ctx = doc.createElement('canvas').getContext('2d'); // of the mockup's document: it knows the fonts it brings
  const width = (font) => ((ctx.font = `72px ${font}`), ctx.measureText('mmmmmmwwwiiill@&0123').width);
  // with a font that is there, what comes after it makes no difference
  return ['monospace', 'serif', 'sans-serif'].every((x) => width(`${first}, ${x}`) === width(x)) ? first.replace(/^["']|["']$/g, '') : null;
}

function sectionsIn(doc, height, names) {
  const tops = marks(doc).map((c, i, all) => {
    const range = doc.createRange();
    range.setStartAfter(c);
    if (all[i + 1]) range.setEndBefore(all[i + 1]);
    else range.setEndAfter(doc.getElementById('component').lastChild);
    return range.getBoundingClientRect();
  });
  return tops.flatMap((r, i) => (r.height && names[i] ? [{ name: names[i], top: Math.max(0, r.top), bottom: Math.min(height, r.bottom) }] : []));
}

function scrollbar() {
  if (barWidth !== undefined) return barWidth;
  const probe = h('div', { class: 'pv-probe' });
  document.body.append(probe);
  barWidth = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return barWidth;
}
