// reasonBoard context picker: the discussion panel's "point at something" button. It works like the
// browser inspector's element picker: hover highlights the element under the pointer (margin,
// border, padding and content boxes) and the keys walk the tree as in the Elements panel (← parent,
// → first child, ↑ ↓ previous / next node). A click or Enter adds it; dragging over text adds the
// selected text instead; Esc cancels. The excluded parts (the discussion panel, the decision bar)
// are left alone: no highlight there, and they work as usual. What is added is a line the
// agent can place: where on the page (section, block, tab, table row and column, diagram node) and
// what it says.
// A mockup is a document of its own in a frame (ui/preview.js). The picker looks into it, so every element of a
// component or a view can be picked too: what is under the pointer there, measured in this page's pixels.
// SECURITY: the page text is LLM-written: it is only read (textContent) and shown with text nodes.
import { h, SVG_NS } from './shared.js';
import { tr } from './i18n.js';
import { sectionOf } from './preview.js';

const MAX_QUOTE = 300;
let active = null; // the running picker, if any

// ---------- into the mockups ----------
// Their elements belong to another document: `instanceof` doesn't work on them, and their sizes are the mockup's own.
const isElement = (n) => n?.nodeType === Node.ELEMENT_NODE;
const frameOf = (n) => (n.ownerDocument === document ? null : n.ownerDocument?.defaultView?.frameElement ?? null);
const stageOf = (n) => frameOf(n)?.closest('.pv-stage') ?? null;
const mockupOf = (stage) => stage.querySelector('.pv-frame:not(.is-loading)')?.contentDocument?.getElementById('component') ?? null;
const zoomOf = (frame) => frame.getBoundingClientRect().width / frame.offsetWidth || 1;

/** Where an element is on this page, wherever it lives. `k`: how much its own pixels are scaled. */
function rectOf(el) {
  const r = el.getBoundingClientRect();
  const frame = frameOf(el);
  if (!frame) return { left: r.left, top: r.top, width: r.width, height: r.height, k: 1 };
  const f = frame.getBoundingClientRect();
  const k = zoomOf(frame);
  return { left: f.left + r.left * k, top: f.top + r.top * k, width: r.width * k, height: r.height * k, k };
}

/** The element at a point of the page: over a mockup, the one in it. */
function elementAt(x, y) {
  const el = document.elementFromPoint(x, y);
  const stage = el?.closest('.pv-stage');
  const frame = stage?.querySelector('.pv-frame:not(.is-loading)');
  if (!frame) return el;
  const root = mockupOf(stage);
  const r = frame.getBoundingClientRect();
  const k = zoomOf(frame);
  const inner = el === stage ? null : frame.contentDocument?.elementFromPoint((x - r.left) / k, (y - r.top) / k);
  if (!inner || inner === root || !root?.contains(inner)) return stage; // between its elements: the mockup
  return inner.closest('svg') ?? inner; // an icon is one thing
}

export const isPicking = () => !!active;
export const stopPicking = () => active?.stop(null);

/**
 * Start picking. `onDone(text, el)` gets the context line and the element, or null when cancelled.
 * @param {{ exclude: Element[], onDone: (text: string | null) => void }} o - `exclude`: parts of the
 *   page that are not picked from; styles.css keeps their usual cursors
 */
export function startPicking({ exclude, onDone }) {
  if (active) active.stop(null);
  const ui = buildUi();
  const outside = (n) => n instanceof Node && exclude.some((x) => x.contains(n));
  const tools = (n) => n instanceof Element && !!n.closest('[data-pick-through]'); // zoom in, then pick: its buttons work meanwhile
  const own = (n) => n instanceof Node && (ui.root.contains(n) || outside(n) || tools(n));
  let cur = null;
  let trail = null; // the deepest element of the current path: → walks back down it after ←
  let pointer = null; // last pointer position, to re-pick under it after a scroll
  let dragging = false;

  const pickable = (n) =>
    isElement(n) && n !== document.documentElement && n.isConnected && !own(n) && !n.classList.contains('pv-canvas') && !/^(script|style|title|defs|desc)$/i.test(n.localName) && n.getClientRects().length > 0 && !n.closest('[data-rb-away]');

  function set(el) {
    if (el === cur) return void draw();
    cur = el;
    if (el && (!trail || !holds(el, trail))) trail = el;
    draw();
  }

  function draw() {
    ui.box.hidden = !cur || dragging;
    if (!cur || dragging) return;
    boxes(cur, ui);
  }

  // ---------- keys: the Elements panel's tree navigation ----------
  // → goes back down the path you came up first, as the Elements panel re-expands it.
  // The children of a mockup's place on the page are the mockup's own elements.
  const holds = (n, x) => n.contains(x) || (!!stageOf(x) && n.contains(stageOf(x)));
  const childrenOf = (n) => (n.matches('.pv-stage') ? [...(mockupOf(n)?.children ?? [])] : frameOf(n) && n.localName === 'svg' ? [] : [...n.children]);
  const firstChild = (n) => childrenOf(n).find((c) => pickable(c) && holds(c, trail)) ?? childrenOf(n).find(pickable);
  const prevNode = (n) => {
    for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (pickable(s)) return s;
    return parentOf(n);
  };
  const nextNode = (n) => {
    for (let a = n; a && a !== document.body; a = parentOf(a))
      for (let s = a.nextElementSibling; s; s = s.nextElementSibling) if (pickable(s)) return s;
    return null;
  };
  const parentOf = (n) => (frameOf(n) && n.parentElement === mockupOf(stageOf(n)) ? stageOf(n) : n.parentElement && n.parentElement !== document.documentElement ? n.parentElement : null);

  function onKey(e) {
    const go = { ArrowLeft: parentOf, ArrowRight: firstChild, ArrowUp: prevNode, ArrowDown: nextNode }[e.key];
    if (!go && e.key !== 'Enter' && e.key !== 'Escape') return;
    if (e.key !== 'Escape' && e.target instanceof Element && (e.target.matches('input, textarea, select') || tools(e.target))) return;
    e.preventDefault();
    e.stopPropagation(); // Esc must not close the panel, arrows must not move the page or the panel
    if (e.key === 'Escape') return stop(null);
    if (e.key === 'Enter') return cur && finish(cur);
    if (!cur) return set(document.querySelector('main') ?? document.body);
    const next = go(cur);
    if (next) {
      set(next);
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  // ---------- pointer: hover picks, click adds; the page's own handlers never see these ----------
  // Over an excluded part, nothing is highlighted: it looks and works as usual.
  const under = (x, y) => {
    const el = elementAt(x, y);
    return el && !own(el) ? el : null;
  };
  function onMove(e) {
    pointer = { x: e.clientX, y: e.clientY };
    if (outside(e.target) || tools(e.target)) return set(null);
    dragging = (e.buttons & 1) === 1;
    set(under(e.clientX, e.clientY) ?? cur);
  }
  function onDown(e) {
    // A click in the panel or the bar (to type, to decide): picking ends and the click goes on as usual.
    // The picker's own button toggles it itself.
    if (outside(e.target)) return void (e.target.closest?.('[data-pick-toggle]') || stop(null));
    if (own(e.target)) return;
    e.stopPropagation(); // no option selection, diagram panning... but text can still be selected
  }
  function onClick(e) {
    if (own(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    const sel = getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString() : '';
    if (text.trim()) {
      const anchor = sel.getRangeAt(0).commonAncestorContainer;
      sel.removeAllRanges();
      return finish(anchor instanceof Element ? anchor : anchor.parentElement, text);
    }
    finish(under(e.clientX, e.clientY) ?? cur);
  }
  const block = (e) => !own(e.target) && (e.preventDefault(), e.stopPropagation());
  const redraw = () => draw();
  // The page moved under a still pointer: what is under it now, as the inspector does.
  const onScroll = () => {
    if (!pointer || dragging) return draw();
    const at = document.elementFromPoint(pointer.x, pointer.y);
    set(outside(at) || tools(at) ? null : under(pointer.x, pointer.y) ?? cur);
  };

  const listeners = [
    ['keydown', onKey],
    ['pointermove', onMove],
    ['pointerdown', onDown],
    ['mousedown', onDown],
    ['click', onClick],
    ['auxclick', block],
    ['dblclick', block],
    ['contextmenu', block],
    ['submit', block],
    ['scroll', onScroll],
    ['resize', redraw],
  ];
  for (const [t, f] of listeners) window.addEventListener(t, f, { capture: true });
  document.documentElement.classList.add('picking');

  function finish(el, selected) {
    if (!el) return;
    stop(context(el, selected), el);
  }

  function stop(result, el = null) {
    if (active !== api) return;
    active = null;
    for (const [t, f] of listeners) window.removeEventListener(t, f, { capture: true });
    document.documentElement.classList.remove('picking');
    ui.root.remove();
    onDone(result, el);
  }

  const api = { stop };
  active = api;
  document.body.append(ui.root);
  draw();
  return api;
}

// ---------- the overlay ----------
function buildUi() {
  const layer = (cls) => h('div', { class: `pick-${cls}` });
  const margin = layer('margin');
  const border = layer('border');
  const padding = layer('padding');
  const content = layer('content');
  const box = h('div', { class: 'pick-box', 'aria-hidden': 'true', hidden: true }, margin, border, padding, content);
  return { root: h('div', { class: 'picker' }, box), box, margin, border, padding, content };
}

// The four boxes of the inspector's highlight. Sizes go through the CSSOM (the CSP).
function boxes(el, ui) {
  const r = rectOf(el);
  const cs = getComputedStyle(el);
  const px = (p) => (parseFloat(cs.getPropertyValue(p)) || 0) * r.k;
  // of a mockup, only what shows of it
  const view = stageOf(el)?.getBoundingClientRect();
  ui.box.style.clipPath = view ? `inset(${Math.max(0, view.top)}px ${Math.max(0, innerWidth - view.right)}px ${Math.max(0, innerHeight - view.bottom)}px ${Math.max(0, view.left)}px)` : '';
  const side = (p) => ({ t: px(`${p}-top${p === 'border' ? '-width' : ''}`), r: px(`${p}-right${p === 'border' ? '-width' : ''}`), b: px(`${p}-bottom${p === 'border' ? '-width' : ''}`), l: px(`${p}-left${p === 'border' ? '-width' : ''}`) });
  const isSvg = el.namespaceURI === SVG_NS && el.localName !== 'svg';
  const m = isSvg ? { t: 0, r: 0, b: 0, l: 0 } : side('margin');
  const bd = isSvg ? { t: 0, r: 0, b: 0, l: 0 } : side('border');
  const pd = isSvg ? { t: 0, r: 0, b: 0, l: 0 } : side('padding');
  const place = (n, x, y, w, ht) => {
    n.style.left = `${x}px`;
    n.style.top = `${y}px`;
    n.style.width = `${Math.max(0, w)}px`;
    n.style.height = `${Math.max(0, ht)}px`;
  };
  place(ui.margin, r.left - m.l, r.top - m.t, r.width + m.l + m.r, r.height + m.t + m.b);
  place(ui.border, r.left, r.top, r.width, r.height);
  place(ui.padding, r.left + bd.l, r.top + bd.t, r.width - bd.l - bd.r, r.height - bd.t - bd.b);
  place(ui.content, r.left + bd.l + pd.l, r.top + bd.t + pd.t, r.width - bd.l - bd.r - pd.l - pd.r, r.height - bd.t - bd.b - pd.t - pd.b);
}

// ---------- finding a picked element again: hovering its reference highlights it ----------
// The page is rebuilt from each snapshot, so the element itself doesn't last: a path does. Child
// positions from the closest ancestor with an id, plus the start of its text to check it is still the
// same thing there. Kept in the browser only; never sent.

/** @returns {{ page: string, root: string, path: number[], text: string }} */
export function locate(el) {
  const frame = frameOf(el);
  if (frame) {
    const { at } = frame.closest('[data-at]').dataset;
    return { mockup: { at, tab: frame.closest('.pv').dataset.tab, state: frame.dataset.state, n: el.dataset.rbN }, text: clip(textOf(el), 80) };
  }
  const path = [];
  let n = el;
  for (; n && n !== document.body && !n.id; n = n.parentElement) path.unshift([...n.parentElement.children].indexOf(n));
  return { page: location.pathname, root: n && n !== document.body ? n.id : '', path, text: clip(textOf(el), 80) };
}

/** The element a `locate()` result points at, if it is on this page and still shows the same text. */
export function relocate(loc) {
  if (loc?.mockup) {
    const { at, tab, state, n } = loc.mockup; // the tab of one component shows the same mockups as the page it is from
    const stage = document.querySelector(`[data-at="${CSS.escape(at)}"] .pv[data-tab="${CSS.escape(tab)}"] .pv-stage`);
    const frame = stage?.querySelector(`.pv-frame:not(.is-loading)[data-state="${CSS.escape(state)}"]`);
    const el = frame?.contentDocument?.querySelector(`[data-rb-n="${CSS.escape(n)}"]`);
    return el && el.getClientRects().length > 0 && clip(textOf(el), 80) === loc.text ? el : null;
  }
  if (!loc || loc.page !== location.pathname) return null;
  let n = loc.root ? document.getElementById(loc.root) : document.body;
  for (const i of loc.path ?? []) n = n?.children[i];
  return n && n.getClientRects().length > 0 && clip(textOf(n), 80) === loc.text ? n : null;
}

let lit = null; // { loc, ui, timer } while a reference is hovered
// Found again at each draw: a snapshot may rebuild the page, a deep dive's parts move it as they arrive.
function redrawLit() {
  const el = lit && relocate(lit.loc);
  if (!lit) return;
  lit.ui.box.hidden = !el;
  if (el) boxes(el, lit.ui);
}

/**
 * Highlight what a `locate()` result points at, as the picker did, scrolling it into view if it is
 * off screen. Returns false when it isn't on this page (any more).
 */
export function highlight(loc) {
  unhighlight();
  const el = relocate(loc);
  if (!el || active) return !!el;
  const ui = buildUi();
  document.body.append(ui.root);
  lit = { loc, ui, timer: setInterval(redrawLit, 500) };
  const r = rectOf(el);
  const view = stageOf(el)?.getBoundingClientRect() ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const [top, bottom] = [Math.max(0, view.top), Math.min(innerHeight, view.bottom)];
  if (r.top + r.height < top || r.top > bottom || r.left + r.width < view.left || r.left > view.right) el.scrollIntoView({ block: 'center', inline: 'nearest' }); // not under the sticky top bar
  redrawLit();
  window.addEventListener('scroll', redrawLit, { capture: true, passive: true });
  window.addEventListener('resize', redrawLit);
  return true;
}

export function unhighlight() {
  if (!lit) return;
  clearInterval(lit.timer);
  lit.ui.root.remove();
  lit = null;
  window.removeEventListener('scroll', redrawLit, { capture: true });
  window.removeEventListener('resize', redrawLit);
}

// ---------- what gets added to the message ----------
const squash = (t) => (t ?? '').replace(/\s+/g, ' ').trim();
const clip = (t, n = MAX_QUOTE) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
// SVG text without the <title> tooltips (a diagram node's title is in `describe` already).
const textOf = (el) =>
  squash(el && 'innerText' in el ? el.innerText : el?.localName === 'text' ? el.textContent : [...(el?.querySelectorAll('text') ?? [])].map((t) => t.textContent).join(' '));
const q = (t) => `“${clip(t, 80)}”`;

/** Where on the page an element is, in the words of the page: section › block › tab › row... */
export function describe(el) {
  const parts = [];
  const add = (p) => p && !parts.includes(p) && parts.push(p);
  const frame = frameOf(el);
  if (frame) {
    // an element of a mockup: where the mockup is, which one it is, and the element as its code names it
    add(describe(frame.closest('.pv')).where);
    if (frame.dataset.stateName) add(frame.dataset.stateName);
    if (frame.closest('.is-phone')) add(tr('preview.phone'));
    add(sectionOf(el));
    const cls = [...el.classList].filter((c) => /^[\w-]+$/.test(c)).slice(0, 2);
    add(`<${[el.localName, ...cls].join('.')}>`);
    return { where: parts.join(' › ') };
  }
  if (document.body.classList.contains('focus-page')) add(tr('pick.focus', { quote: q(textOf(document.getElementById('title'))) }));
  if (document.body.classList.contains('dive-page')) add(tr('pick.dive', { quote: q(textOf(document.getElementById('title'))) }));

  const card = el.closest('.card');
  const section = el.closest('section.block, .benefits-block');
  if (card) add(tr('pick.option', { quote: q(textOf(card.querySelector('.card-top h3'))) }));
  else if (el.closest('#rec')) add(tr('rec.label'));
  else if (el.closest('.intro')) add(el.closest('#context, #context-h, #ctx-toggle') ? tr('intro.context') : tr('pick.intro'));
  else if (el.closest('.topbar')) add(tr('pick.topbar'));
  else if (el.closest('.toc')) add(tr('pick.toc'));
  if (section && !card) add(textOf(section.querySelector('h2')));

  const blk = el.closest('.dblock');
  if (blk) add(textOf(blk.querySelector(':scope > .dblock-h')));
  // Headings inside it (a card's "Pros", a deep-dive block's own titles), outermost first.
  const top = card ?? blk ?? section;
  if (top) {
    const heads = [];
    for (let n = el; n && n !== top; n = n.parentElement) {
      const hd = n.querySelector?.(':scope > h3, :scope > h4, :scope > header > h3, :scope > header > h4');
      if (hd && hd !== el) heads.unshift(squash(hd.textContent)); // as written, not as styled (uppercase)
    }
    heads.forEach(add);
  }
  const tabbed = el.closest('.tabbed');
  const tab = tabbed?.querySelector('[role="tab"][aria-selected="true"]');
  if (tab && !el.closest('[role="tablist"]')) add(tr('pick.tab', { quote: q(textOf(tab)) }));

  // A table: the row and the column, as their headers name them.
  const cell = el.closest('td, th');
  const row = el.closest('tr');
  if (row) {
    const label = row.querySelector('th[scope="row"]') ?? row.cells[0];
    if (label && label !== cell) add(tr('pick.row', { quote: q(textOf(label)) }));
    if (cell) {
      const head = cell.closest('table')?.tHead?.rows;
      const col = head?.[head.length - 1]?.cells[cell.cellIndex];
      if (col && col !== cell && !cell.closest('thead') && textOf(col)) add(tr('pick.column', { quote: q(textOf(col)) }));
    }
  }

  // A diagram: the node (its tooltip names it fully), else the diagram itself.
  const titled = el.closest('svg') ? [...ancestors(el)].find((a) => a.querySelector(':scope > title')) : null;
  if (titled && titled.localName !== 'svg') add(tr('pick.node', { quote: q(squash(titled.querySelector(':scope > title').textContent)) }));
  else if (el.closest('svg.diagram')) add(el.closest('svg.diagram').getAttribute('aria-label') || tr('diagram.generic'));

  return { where: parts.join(' › ') };
}

function* ancestors(el) {
  for (let n = el; n && n.localName !== 'svg'; n = n.parentElement) yield n;
  if (el.closest('svg')) yield el.closest('svg');
}

/** The part of the view an element belongs to, so that a change asked for in the message lands there (null: none). */
export function targetOf(el) {
  const frame = frameOf(el);
  if (frame) {
    const block = targetOf(frame);
    if (block?.type !== 'block') return block;
    const element = { tab: frame.closest('.pv').dataset.tab, state: Number(frame.dataset.state), n: Number(el.dataset.rbN), tag: el.localName, cls: (el.getAttribute('class') ?? '').slice(0, 2000) };
    return { ...block, element };
  }
  const inSection = el.closest('section.block')?.querySelectorAll('.dblock[data-at]') ?? [];
  const block = el.closest('[data-at]') ?? (inSection.length === 1 ? inSection[0] : null); // a section's title stands for its only block
  if (block) {
    const { at, kind } = block.dataset;
    const m = /^(?:decision|dive:(.+)|tab:(.+))\/(\d+)\.(\d+)$/.exec(at);
    if (!m) return { type: at }; // "comparison" or "diagram"
    return { type: 'block', page: m[1] ? { kind: 'dive', optionId: m[1] } : m[2] ? { kind: 'tab', id: m[2] } : { kind: 'decision' }, section: Number(m[3]), block: Number(m[4]), kind };
  }
  if (el.closest('#rec')) return { type: 'recommendation' };
  const option = el.closest('.card[data-id]')?.dataset.id ?? (el.closest('.dive-intro, #prior') && decodeURIComponent(location.pathname.split('/')[4] ?? ''));
  return option ? { type: 'option', optionId: option } : null;
}

/** The line added to the message: where it is, then what it says. */
function context(el, selected) {
  const { where } = describe(el);
  const inNode = !!el.closest('svg') && [...ancestors(el)].some((a) => a.localName !== 'svg' && a.querySelector(':scope > title'));
  const text = clip(squash(selected ?? (inNode ? '' : textOf(el))));
  const label = where || tr('pick.page');
  return text ? `[${label}] “${text}”` : `[${label}]`;
}
