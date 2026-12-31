import * as z from 'zod/v4';

// The markup of a mockup, piece by piece: which element the developer pointed at, and changing only that one. No HTML
// parser: a scan of the tags is enough for the agent's own markup, and what is found is always a range of its source.

export interface Tag {
  n: number; // the element's place among all of them, in source order
  name: string;
  open: string; // its opening tag, as written
  start: number;
  end: number; // after its closing tag
}

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;
const VOID = /^(area|br|col|embed|hr|img|input|source|track|wbr)$/;
const RAW = /^(style|textarea|title)$/; // what is inside is text

/** Every element of `html`, with its range. One that is never closed ends where its parent does. */
export function tagsOf(html: string): Tag[] {
  const out: Tag[] = [];
  const stack: Tag[] = [];
  const token = new RegExp(TOKEN);
  for (let m = token.exec(html); m; m = token.exec(html)) {
    if (m[2] === undefined) continue; // a comment
    const name = m[2].toLowerCase();
    if (m[1]) {
      const i = stack.map((t) => t.name).lastIndexOf(name);
      if (i < 0) continue;
      for (const t of stack.splice(i + 1)) t.end = m.index;
      stack.pop()!.end = token.lastIndex;
      continue;
    }
    const tag: Tag = { n: out.length, name, open: m[0], start: m.index, end: token.lastIndex };
    out.push(tag);
    if (VOID.test(name) || m[3]!.endsWith('/')) continue;
    if (RAW.test(name)) {
      const close = html.toLowerCase().indexOf(`</${name}`, token.lastIndex);
      if (close >= 0) token.lastIndex = close;
    }
    stack.push(tag);
  }
  for (const t of stack) t.end = html.length;
  return out;
}

const insert = (open: string, attribute: string) => open.replace(/^<[^\s/>]+/, (name) => `${name} ${attribute}`);

/** Every element numbered in `data-rb-n`: the page reads there which one is under the pointer. */
export function annotate(html: string): string {
  let out = '';
  let at = 0;
  for (const t of tagsOf(html)) {
    out += html.slice(at, t.start) + insert(t.open, `data-rb-n="${t.n}"`);
    at = t.start + t.open.length;
  }
  return out + html.slice(at);
}

// ---------- one element ----------

/** One element of a mockup: in which tab and piece of markup (a state or a section), and which one it is there. */
export interface Locator {
  tab: string;
  part: string;
  n: number;
  open: string; // its opening tag, without our own mark: what it is recognised by when elements before it come or go
}

const MARK = /\sdata-rb="([^"]*)"/;
export const unmarked = (open: string) => open.replace(MARK, '');

/** The element in its piece of markup as it is now: the same place, or else the only one with the same tag. */
export function findTag(html: string, loc: Pick<Locator, 'n' | 'open'>): Tag | undefined {
  const same = tagsOf(html).filter((t) => unmarked(t.open) === loc.open);
  return same.find((t) => t.n === loc.n) ?? (same.length === 1 ? same[0] : undefined);
}

const plain = (text: string) => text.replace(/&(lt|gt|quot|#39|amp);/g, (_, k: string) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[k]!); // as the page reads it
const classOf = (open: string) => plain(/\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(open)?.slice(1).find((x) => x !== undefined)?.trim() ?? '');

type Piece = { name: string; html: string };

// A view is drawn as its sections one after another, each after a comment that tells the page where it starts.
const sectionMark = (i: number) => `<!--rb:${i}-->`;
export const viewHtml = (parts: Piece[]) => parts.map((p, i) => sectionMark(i) + p.html).join('\n');
const starts = (parts: Piece[]) => {
  let at = 0;
  return parts.map((p, i) => {
    const start = at + sectionMark(i).length;
    at = start + p.html.length + 1;
    return start;
  });
};

type Drawn = { states: Piece[]; parts: Piece[]; view?: unknown };

/** The element number `n` of a drawn state, as the page counts them, if it is still the one the developer saw there. */
export function locatorAt(m: Drawn, tab: string, e: { state: number; n: number; tag: string; cls: string }): Locator | undefined {
  const drawn = m.states[e.state];
  if (!drawn) return undefined;
  const is = (t: Tag) => t.name === e.tag && classOf(t.open) === e.cls.trim();
  const all = tagsOf(drawn.html);
  const same = all.filter(is);
  const hit = all[e.n] && is(all[e.n]!) ? all[e.n] : same.length === 1 ? same[0] : undefined;
  if (!hit) return undefined;
  if (!m.view) return { tab, part: drawn.name, n: hit.n, open: unmarked(hit.open) };
  const from = starts(m.parts);
  const i = from.filter((at) => at <= hit.start).length - 1;
  const own = tagsOf(m.parts[i]?.html ?? '').find((t) => t.start === hit.start - from[i]!);
  return own && { tab, part: m.parts[i]!.name, n: own.n, open: unmarked(own.open) };
}

/** The other way round: where the page finds it. */
export function drawnAt(m: Drawn, loc: Locator): { state: number; n: number } | undefined {
  const i = m.parts.findIndex((p) => p.name === loc.part);
  const own = i < 0 ? undefined : findTag(m.parts[i]!.html, loc);
  if (!own) return undefined;
  if (!m.view) return { state: i, n: own.n };
  const at = starts(m.parts)[i]! + own.start;
  const hit = tagsOf(m.states[0]!.html).find((t) => t.start === at);
  return hit && { state: 0, n: hit.n };
}

export const sourceOf = (m: Drawn, loc: Locator): string | undefined => {
  const html = m.parts.find((p) => p.name === loc.part)?.html;
  const t = html === undefined ? undefined : findTag(html, loc);
  return t && html!.slice(t.start, t.end);
};

/** The same element in another tab: the same place if its markup is the same, else the only one that looks like it. */
export function counterpart(from: Drawn, loc: Locator, to: Drawn, tab: string): Locator | undefined {
  const [was, now] = [from, to].map((m) => m.parts.find((p) => p.name === loc.part)?.html);
  if (was === undefined || now === undefined) return undefined;
  const as = (t?: Tag) => t && { tab, part: loc.part, n: t.n, open: unmarked(t.open) };
  const hit = findTag(now, loc);
  if (hit) return as(hit);
  const alike = tagsOf(now).filter(looksLike(loc.open));
  return alike.length === 1 ? as(alike[0]) : undefined;
}

/** The same tag, with the same id or the same first class. */
function looksLike(open: string): (t: Tag) => boolean {
  const name = /^<([^\s/>]+)/.exec(open)![1]!.toLowerCase();
  const cls = classOf(open).split(/\s+/)[0];
  const id = /\sid\s*=\s*["']?([^"'\s>]+)/i.exec(open)?.[1];
  const sameId = id && new RegExp(`\\sid\\s*=\\s*["']?${id.replace(/[^\w-]/g, '\\$&')}["'\\s>]`, 'i');
  return (t) => t.name === name && ((!!sameId && sameId.test(t.open)) || (!!cls && classOf(t.open).split(/\s+/)[0] === cls));
}

/**
 * The same element after its piece of markup was written again. Where the same ones are there, it is the one in the same
 * place among them; else the only one like it. `names`: opening tags it may have now, if it was changed on purpose.
 */
export function findAgain(was: string, now: string, loc: Locator, names: string[] = []): Locator | undefined {
  if (was === now) return loc;
  const old = findTag(was, loc);
  if (!old) return undefined;
  const sameOne = (is: (t: Tag) => boolean) => {
    const [before, after] = [was, now].map((html) => tagsOf(html).filter(is));
    return before!.length === after!.length ? after![before!.findIndex((t) => t.n === old.n)] : after!.length === 1 ? after![0] : undefined;
  };
  const renamed = tagsOf(now).filter((t) => names.includes(unmarked(t.open)));
  const hit = sameOne((t) => unmarked(t.open) === loc.open) ?? (renamed.length === 1 ? renamed[0] : undefined) ?? sameOne(looksLike(loc.open));
  return hit && { ...loc, n: hit.n, open: unmarked(hit.open) };
}

/** A short name for an element: what it says, else its class or its tag. */
export function nameOf(source: string): string {
  const text = source.replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  if (text && text.length <= 40) return text;
  // the heading it has: the one of the highest level, if there is only one
  const heads = [...source.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
  const top = heads.filter((h) => h[1] === heads.map((x) => x[1]!).sort()[0]);
  if (top.length === 1 && nameOf(top[0]![2]!) !== 'component') return nameOf(top[0]![2]!);
  const own = classOf(tagsOf(source)[0]?.open ?? '').split(/\s+/)[0];
  return (own || (text ? `${text.slice(0, 36).trim()}…` : tagsOf(source)[0]?.name) || 'component').slice(0, 40);
}

/** CSS for one element: the inside of its rule. Its braces must close, or it would reach other elements. */
export const ElementCss = z
  .string()
  .min(1)
  .max(4000)
  .superRefine((css, ctx) => {
    let depth = 0;
    for (const [c] of css.replace(/\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ').matchAll(/[{}]/g)) if ((depth += c === '{' ? 1 : -1) < 0) break;
    if (depth) ctx.addIssue({ code: 'custom', message: 'the braces do not match: send only what goes inside the rule of the element, e.g. "background:#0a7;&:hover{background:#085}"' });
    if (/\/\*(?![\s\S]*\*\/)/.test(css)) ctx.addIssue({ code: 'custom', message: 'a comment that is not closed' });
  });

/** How the elements of a piece of markup were renumbered by a change: from `n` on, by `shift`. */
export interface Renumbered {
  tab: string;
  part: string;
  n: number;
  inside: number; // elements it had inside
  shift: number;
  open?: string; // its opening tag now
}

/**
 * One element changed, and nothing else: its markup replaced (`html`, "" takes it out), or its own CSS added. The CSS
 * goes by a mark on the element, with an id in front so that it wins over the classes it has.
 */
export function editElement(html: string, loc: Locator, change: { html?: string; css?: string }, newMark: string): { html: string; css: string; renumbered: Renumbered } | undefined {
  const t = findTag(html, loc);
  if (!t) return undefined;
  const old = MARK.exec(t.open)?.[1];
  let own = change.html ?? html.slice(t.start, t.end);
  const first = tagsOf(own)[0];
  const id = old ?? (change.css ? newMark : undefined);
  if (first && id && !MARK.test(first.open)) own = own.slice(0, first.start) + insert(first.open, `data-rb="${id}"`) + own.slice(first.start + first.open.length);
  const all = tagsOf(html);
  const inside = all.filter((x) => x.start > t.start && x.start < t.end).length;
  return {
    html: html.slice(0, t.start) + own + html.slice(t.end),
    css: change.css && id ? `#component [data-rb="${id}"]{${change.css}}` : '',
    renumbered: { tab: loc.tab, part: loc.part, n: t.n, inside, shift: tagsOf(own).length - inside - 1, ...(first ? { open: unmarked(first.open) } : {}) },
  };
}

/** Where an element that was located before a change is after it (undefined: it was taken out). */
export function renumber(loc: Locator, r: Renumbered): Locator | undefined {
  if (loc.tab !== r.tab || loc.part !== r.part || loc.n < r.n) return loc;
  if (loc.n === r.n) return r.open ? { ...loc, open: r.open } : undefined;
  return loc.n > r.n + r.inside ? { ...loc, n: loc.n + r.shift } : loc;
}
