// reasonBoard component previews: a mockup of one UI component per option, side by side, with today's.
// SECURITY: the agent's HTML never enters this page. Each mockup is a document of its own, served with a policy that runs
// and loads nothing (src/preview.ts), in a sandboxed frame. This page only reads its height and sets its theme.
import { h, pageUrl } from './shared.js';
import { tr } from './i18n.js';

const DESKTOP = 1440; // the width of the window the mockup believes it is in: its media queries go by it (its height: src/preview.ts)
const PHONE = 375;
const PAD = 48; // the document's own padding, both sides
const MAX_HEIGHT = 1600;

const views = new Map(); // address -> { phone, dark, state }: kept when the block is drawn again

/**
 * @param {object} b - the block: `data`, or `perOption`
 * @param {string} at - its address (src/edits.ts)
 * @param {{ id: string, name: string }[]} options - the decision's, in order
 */
export function previewBlock(b, at, options = []) {
  const tabs = b.perOption ? [{ id: 'today', name: tr('today') }, ...options].filter((x) => b.perOption[x.id]) : [{ id: '', name: null }];
  const all = tabs.map((x) => ({ ...x, data: b.perOption ? b.perOption[x.id] : b.data })).filter((x) => x.data);
  // an option that looks like today is not drawn twice: today's mockup carries its name too
  const shown = all.filter((x) => !x.data.same);
  if (all.length > shown.length) shown[0].name = [shown[0].name, ...all.filter((x) => x.data.same).map((x) => x.name)].join(' · ');
  if (!shown.length) return null;
  const states = [...new Set(shown.flatMap((x) => x.data.states.map((s) => s.name)))];
  const view = views.get(at) ?? { phone: false, dark: false, state: states[0] };
  if (!states.includes(view.state)) view.state = states[0];
  views.set(at, view);
  const hasDark = shown.some((x) => /\.dark\b/.test(x.data.css));
  const width = Math.max(...shown.map((x) => outer(x.data)));

  const mockups = shown.map((x) => mockup(x, at, view));
  const grid = h('div', { class: 'pv-grid' }, mockups.map((m) => m.el));
  const groups = [];
  const group = (label, entries, key) => {
    const buttons = entries.map(([value, text]) =>
      h('button', { type: 'button', class: 'pv-btn', onclick: () => ((view[key] = value), draw()) }, text)
    );
    groups.push(() => buttons.forEach((el, i) => el.setAttribute('aria-pressed', String(view[key] === entries[i][0]))));
    return h('div', { class: 'pv-group', role: 'group', 'aria-label': label }, buttons);
  };
  const tools = h(
    'div',
    { class: 'pv-tools', 'data-noexport': '' },
    states.length > 1 ? group(tr('preview.state'), states.map((s) => [s, s]), 'state') : null,
    group(tr('preview.width'), [[false, tr('preview.desktop')], [true, tr('preview.phone')]], 'phone'),
    hasDark ? group(tr('preview.theme'), [[false, tr('preview.light')], [true, tr('preview.dark')]], 'dark') : null
  );
  function draw() {
    // small components go side by side, wide ones under each other
    const min = Math.min(view.phone ? PHONE : width, 1100);
    grid.style.gridTemplateColumns = `repeat(auto-fit, minmax(min(100%, ${Math.max(260, min)}px), 1fr))`;
    groups.forEach((update) => update());
    mockups.forEach((m) => m.draw());
  }
  draw();
  return h('div', { class: 'previews' }, tools, grid, h('p', { class: 'hint pv-note' }, tr('preview.note')));
}

/** The width a mockup takes, with its padding. A "full" one spans the window and has none. */
const outer = (data) => (data.width === 'full' ? DESKTOP : Math.min(DESKTOP, data.width + PAD));

function mockup({ id, name, data }, at, view) {
  const label = name ? tr('preview.of', { option: name }) : tr('preview.label');
  const frame = h('iframe', { class: 'pv-frame', sandbox: 'allow-same-origin', scrolling: 'no', title: label });
  const stage = h('div', { class: 'pv-stage' }, frame);
  const scaled = h('span', { class: 'pv-scale' });
  const missing = h('p', { class: 'hint pv-missing', hidden: true });
  let src = '';

  function fit() {
    const doc = frame.contentDocument;
    const room = stage.clientWidth;
    if (!room || !doc?.getElementById('component')) return; // not loaded, or not on the page yet
    doc.documentElement.classList.toggle('dark', view.dark);
    const seen = view.phone ? PHONE : DESKTOP;
    const scale = Math.min(1, room / (view.phone ? PHONE : outer(data)));
    Object.assign(frame.style, { width: `${seen}px`, height: '0px', transform: `scale(${scale})`, left: `${(room - seen * scale) / 2}px` });
    const height = Math.min(MAX_HEIGHT, Math.max(40, doc.documentElement.scrollHeight));
    frame.style.height = `${height}px`;
    stage.style.height = `${Math.ceil(height * scale)}px`;
    scaled.textContent = scale < 0.995 ? tr('preview.scaled', { percent: Math.round(scale * 100) }) : '';
  }
  frame.addEventListener('load', fit);
  let last = 0;
  new ResizeObserver(() => {
    if (stage.clientWidth === last) return; // fit() changes the height
    last = stage.clientWidth;
    fit();
  }).observe(stage);

  return {
    el: h('figure', { class: 'pv', 'data-col': id || null }, name || data.note ? h('h4', { class: 'pv-name' }, name ?? '', scaled) : scaled, data.note ? h('figcaption', { class: 'hint' }, data.note) : null, stage, missing),
    draw() {
      const i = data.states.findIndex((s) => s.name === view.state);
      missing.hidden = i >= 0;
      stage.hidden = i < 0;
      if (i < 0) return void (missing.textContent = tr('preview.missing', { state: view.state }));
      const url = `${pageUrl().replace('?', '/preview?')}&at=${encodeURIComponent(at)}&tab=${encodeURIComponent(id)}&state=${i}`;
      stage.classList.toggle('is-phone', view.phone);
      if (url === src) return fit();
      src = url;
      frame.src = url;
    },
  };
}
