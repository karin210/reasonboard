// One element of a mockup, on its own (ui/preview.js, on the page of one component): the element, and what is really
// behind it. Its neighbours, the text around it, and the lines and ornaments of what it sits in are made invisible
// where they are, so nothing moves: the element keeps its size and its place, at any width.
// Only marks and a stylesheet are added to the mockup's document, so the image of the section (ui/export.js) has them too.

const MARKS = ['data-rb-self', 'data-rb-path', 'data-rb-away', 'data-rb-behind'];
const HALF = 0.5; // how much of the element something has to be under, to count as behind it: a neighbour may touch it
const LINE = 6; // a background that shows less than this around an element only draws the lines between cells
const MOST = 96; // of a shadow: one of 9999px dims the page, it isn't part of the element

const HIDE = '{visibility:hidden!important;transition:none!important}';
const NO_TEXT = '-webkit-text-fill-color:transparent!important;-webkit-text-stroke-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important';
const RULES =
  `[data-rb-away]${HIDE}[data-rb-away] *{visibility:inherit!important;transition:none!important}` +
  '[data-rb-away] :is(clipPath,mask){visibility:visible!important}' + // the element may use them
  `[data-rb-behind]>*${HIDE}[data-rb-behind][data-rb-behind][data-rb-behind]{visibility:visible!important;${NO_TEXT}}` +
  'svg[data-rb-behind] *{visibility:inherit!important}' +
  '[data-rb-path]{border-color:transparent!important;border-image:none!important;box-shadow:none!important;outline:0!important;column-rule-color:transparent!important;transition:none!important}' +
  '[data-rb-path]::marker{color:transparent!important}' +
  `[data-rb-path~=before]::before,[data-rb-path~=after]::after${HIDE}` +
  `[data-rb-path~=text]{${NO_TEXT}}` +
  '[data-rb-path~=lines]{background:none!important}' +
  // cells that share their borders: without the others', each side of this one is its own
  '[data-rb-path~=cells] [data-rb-away]:not(col,colgroup),[data-rb-path~=cells] [data-rb-away] :is(tr,td,th){border-style:none!important}';

/** Show only `el` in its document, and what is behind it (null: all of it). Called again when the width or the theme changes. */
export function isolate(doc, el) {
  const root = doc.getElementById('component');
  const sheet = sheetOf(doc);
  for (const mark of MARKS) for (const n of doc.querySelectorAll(`[${mark}]`)) n.removeAttribute(mark);
  if (!el) return void (sheet.textContent = '');
  // what lets the pointer through is behind or in front of it all the same
  sheet.textContent = '*,*::before,*::after{pointer-events:auto!important}';

  const stacks = pointsIn(el).map(([x, y]) => doc.elementsFromPoint(x, y));
  const own = textStyle(el); // before what it is in loses it
  const path = [];
  for (let a = el.parentElement; a; a = a.parentElement) path.push(a);
  const marks = path.map((a, i) => [
    a,
    [
      ...['before', 'after'].filter((x) => !pseudoBehind(a, x, el, stacks)),
      ...([...a.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim()) ? ['text'] : []),
      ...(onlyLines(a, path[i - 1] ?? el) ? ['lines'] : []),
      ...(a.localName === 'table' && getComputedStyle(a).borderCollapse === 'collapse' ? ['cells'] : []),
    ],
  ]);
  const behind = new Set(stacks.flatMap((stack) => stack.slice(depth(stack, el)).filter((n) => root.contains(n) && !n.contains(el) && !el.contains(n) && under(n.getBoundingClientRect(), el))));

  // a gradient that only shows in the letters: hiding the text doesn't hide it, so it is cut to the element
  const letters = path.find((a) => getComputedStyle(a).webkitBackgroundClip === 'text');
  const cut = letters && `[data-rb-path~=letters]{clip-path:path("${outline(el, letters)}")!important}`;
  if (letters) marks.find(([a]) => a === letters)[1].push('letters');

  el.setAttribute('data-rb-self', '');
  for (const [a, what] of marks) {
    a.setAttribute('data-rb-path', what.join(' '));
    if (root.contains(a)) for (const c of a.children) if (c !== el && !c.contains(el)) c.setAttribute('data-rb-away', '');
  }
  for (const n of behind) (outerSvg(n) ?? n).setAttribute('data-rb-behind', '');
  sheet.textContent = `${RULES}[data-rb-self]{${own}}${cut ?? ''}`;
}

/** The lines of an element, as a path in the box of what it is in. */
function outline(el, a) {
  const from = a.getBoundingClientRect();
  return [...el.getClientRects()].map((r) => `M${r.left - from.left} ${r.top - from.top}h${r.width}v${r.height}h${-r.width}z`).join('');
}

/** The part of its document that an element takes, with `margin` around it: what sticks out of it and its shadow included. */
export function paintedBox(el, margin) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const { clientWidth: width, clientHeight: height } = el.ownerDocument.documentElement;
  const box = { left: r.left - margin, top: r.top - margin, right: r.right + margin, bottom: r.bottom + margin };
  const add = (a, by, clip) => {
    box.left = Math.min(box.left, Math.max(a.left - by.left, clip.left));
    box.top = Math.min(box.top, Math.max(a.top - by.top, clip.top));
    box.right = Math.max(box.right, Math.min(a.right + by.right, clip.right));
    box.bottom = Math.max(box.bottom, Math.min(a.bottom + by.bottom, clip.bottom));
  };
  const around = { left: margin, top: margin, right: margin, bottom: margin };
  const visit = (n, clip) => {
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.opacity === '0') return;
    const a = n.getBoundingClientRect();
    const on = a.width > 1 && a.height > 1 && a.right > 0 && a.bottom > 0 && a.left < width && a.top < height; // not text for screen readers only
    if (on && cs.visibility === 'visible') {
      if (n !== el) add(a, around, clip);
      for (const by of shadows(cs)) add(a, by, clip);
    }
    if (n.localName === 'svg') return; // an icon is one thing
    const [x, y] = [cs.overflowX !== 'visible', cs.overflowY !== 'visible'];
    const inner = !x && !y ? clip : { left: x ? Math.max(clip.left, a.left) : clip.left, right: x ? Math.min(clip.right, a.right) : clip.right, top: y ? Math.max(clip.top, a.top) : clip.top, bottom: y ? Math.min(clip.bottom, a.bottom) : clip.bottom };
    for (const c of n.children) visit(c, inner);
  };
  visit(el, { left: 0, top: 0, right: width, bottom: height });
  const [x, y] = [Math.max(0, box.left), Math.max(0, box.top)];
  return { x, y, w: Math.min(width, box.right) - x, h: Math.min(height, box.bottom) - y };
}

function sheetOf(doc) {
  let sheet = doc.getElementById('rb-isolate');
  if (!sheet) {
    sheet = doc.createElement('style');
    sheet.id = 'rb-isolate';
    doc.head.append(sheet);
  }
  return sheet;
}

/** Its middle, and halfway to each corner; of an inline one, the middle of each line too. */
function pointsIn(el) {
  const r = el.getBoundingClientRect();
  const at = (r, x, y) => [r.left + r.width * x, r.top + r.height * y];
  return [at(r, 0.5, 0.5), at(r, 0.25, 0.25), at(r, 0.75, 0.25), at(r, 0.25, 0.75), at(r, 0.75, 0.75), ...[...el.getClientRects()].slice(0, 8).map((line) => at(line, 0.5, 0.5))];
}

/** Where in what is at a point, from front to back, the element starts. */
const depth = (stack, el) => Math.max(0, stack.findIndex((n) => el.contains(n)));

function under(r, el) {
  const e = el.getBoundingClientRect();
  const [w, h] = [Math.min(r.right, e.right) - Math.max(r.left, e.left), Math.min(r.bottom, e.bottom) - Math.max(r.top, e.top)];
  return w > 0 && h > 0 && w * h >= e.width * e.height * HALF;
}

function outerSvg(n) {
  let svg = n.closest('svg');
  while (svg?.parentElement?.closest('svg')) svg = svg.parentElement.closest('svg');
  return svg;
}

/** Whether the ::before or ::after of what the element is in is a layer behind it (the tint of a photo), not an ornament. */
function pseudoBehind(a, which, el, stacks) {
  const cs = getComputedStyle(a, `::${which}`);
  if (cs.content === 'none' || cs.content === 'normal' || !/absolute|fixed/.test(cs.position)) return false;
  if (stacks.some((stack) => stack.includes(a) && stack.indexOf(a) < depth(stack, el))) return false; // in front
  let from = a; // what its place is measured from
  while (from.parentElement && getComputedStyle(from).position === 'static' && getComputedStyle(from).transform === 'none') from = from.parentElement;
  const r = from.getBoundingClientRect();
  const [left, top] = [r.left + from.clientLeft + (parseFloat(cs.left) || 0), r.top + from.clientTop + (parseFloat(cs.top) || 0)];
  return under({ left, top, right: left + (parseFloat(cs.width) || 0), bottom: top + (parseFloat(cs.height) || 0) }, el);
}

const opaque = (n) => !/^transparent$|[,/] 0(\.\d+)?\)$/.test(getComputedStyle(n).backgroundColor);

/** A grid whose background shows only as the lines between its cells: with the other cells gone it would be a slab. */
function onlyLines(a, cell) {
  if (!opaque(a) || !opaque(cell)) return false;
  const [r, all] = [cell.getBoundingClientRect(), a.getBoundingClientRect()];
  const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
  const near = [[r.left - LINE, y], [r.right + LINE, y], [x, r.top - LINE], [x, r.bottom + LINE]].filter(([x, y]) => x > all.left && x < all.right && y > all.top && y < all.bottom);
  const covered = ([x, y]) => [...a.children].some((c) => {
    const b = c.getBoundingClientRect();
    return c !== cell && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom && opaque(c);
  });
  return near.length > 0 && near.every(covered);
}

/** What the element takes from the text it is in, which is about to lose it. */
function textStyle(el) {
  const cs = getComputedStyle(el);
  const keep = (name) => {
    const value = cs.getPropertyValue(name);
    return `${name}:${value === cs.color ? 'currentcolor' : value}!important`;
  };
  const out = ['-webkit-text-fill-color', '-webkit-text-stroke-color', 'text-shadow'].map(keep);
  // the underline of a link shows on a word in it without being the word's
  if (cs.display === 'inline' && cs.textDecorationLine === 'none')
    for (let a = el.parentElement; a; a = a.parentElement) {
      const of = getComputedStyle(a);
      if (of.textDecorationLine !== 'none') {
        out.push(`text-decoration:${of.textDecorationLine} ${of.textDecorationStyle} ${of.textDecorationColor} ${of.textDecorationThickness}!important`, `text-underline-offset:${of.textUnderlineOffset}!important`);
        break;
      }
      if (of.display !== 'inline') break;
    }
  return out.join(';');
}

/** How far each shadow of an element reaches on each side. */
function shadows(cs) {
  const lists = [cs.boxShadow.split(/,(?![^(]*\))/).filter((s) => !s.includes('inset')), [...cs.filter.matchAll(/drop-shadow\(((?:[^()]|\([^()]*\))*)\)/g)].map((m) => m[1])];
  return lists.flat().flatMap((s) => {
    const [x, y, blur, spread = 0] = [...s.replace(/[a-z-]+\([^)]*\)/g, '').matchAll(/(-?[\d.]+)px/g)].map((m) => Number(m[1]));
    if (blur === undefined || /rgba\(.*, 0\)/.test(s)) return [];
    const reach = (by) => Math.min(MOST, Math.max(0, blur + spread + by));
    return [{ left: reach(-x), right: reach(x), top: reach(-y), bottom: reach(y) }];
  });
}
