import path from 'node:path';
import * as z from 'zod/v4';
import { formatIssues, RelPath } from './common.js';
import { cssNear, fingerprints, listProjectFiles, mediaPath, readProjectFile } from './files.js';

// The code of a mockup, copied from the project instead of written out by the agent: faster, and exact. Wherever a
// `preview` takes html or css, it also takes a piece {"file","lines","put"}, or a list of pieces and text. They are
// replaced by plain HTML and CSS before anything else looks at them, so the rest of reasonBoard only knows text.
//
// It is a copy, not a build: nothing of the project runs. What only its framework could work out (an expression, a
// component, a loop) is left to the agent, in `put`; if some of it is missing, the error names all of it at once.
//
// The files that were read are remembered with a fingerprint (`files`), and so are the ones the agent names in `sources`,
// for what it wrote out itself: with them the page can tell later whether the code of a mockup changed (src/refresh.ts).

const Piece = z.strictObject({
  file: RelPath,
  lines: z.tuple([z.number().int().min(1), z.number().int().min(1)]).optional(),
  put: z.record(z.string().min(1), z.union([z.string().max(12_000), z.literal(true)])).optional(),
});
type Piece = z.infer<typeof Piece>;
const MAX_PIECES = 40;
const MAX_NAMED = 20; // files in `sources`

interface Reader {
  root: string;
  file: (rel: string) => ReturnType<typeof readProjectFile>;
  errors: string[];
  notes: Set<string>;
}

/** `input` (anything the agent sent that may hold previews) with every piece replaced by its text. `files`: the ones it came from, with their fingerprints. */
export async function withSources<T>(input: T, root: string): Promise<{ value: T; errors: string[]; notes: string[]; files: Record<string, string> }> {
  const files = new Map<string, ReturnType<typeof readProjectFile>>();
  const r: Reader = {
    root,
    errors: [],
    notes: new Set(),
    file(path_) {
      const rel = path.posix.normalize(path_);
      return files.get(rel) ?? files.set(rel, readProjectFile(root, rel)).get(rel)!;
    },
  };
  const value = (await visit(input, r)) as T;
  const read = Object.entries(await fingerprints(files)).filter(([, print]) => print);
  return { value, errors: [...new Set(r.errors)], notes: [...r.notes], files: Object.fromEntries(read) };
}

export const sourceProblem = (errors: string[]) => `Code copied into a preview: ${errors.slice(0, 8).join('\n')}${errors.length > 8 ? '\n…' : ''}\n`;

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isPieces = (x: unknown): x is object => !!x && typeof x === 'object';

async function visit(x: unknown, r: Reader): Promise<unknown> {
  if (Array.isArray(x)) return Promise.all(x.map((y) => visit(y, r)));
  if (!isObject(x)) return x;
  if (x.kind !== 'preview' && !(x.kind === undefined && 'block' in x)) return Object.fromEntries(await Promise.all(Object.entries(x).map(async ([k, v]) => [k, await visit(v, r)])));
  const out = { ...x };
  if (isObject(x.data)) out.data = await part(x.data, '', r);
  if (isObject(x.perOption)) out.perOption = Object.fromEntries(await Promise.all(Object.entries(x.perOption).map(async ([tab, p]) => [tab, isObject(p) ? await part(p, `${tab} `, r) : p])));
  return out;
}

/** One tab of a preview: its CSS, and the markup and CSS of each state or section. */
async function part(p: Record<string, unknown>, tab: string, r: Reader): Promise<Record<string, unknown>> {
  const { sources, ...out } = p;
  if (sources !== undefined) await named(sources, tab, r);
  for (const key of ['css', 'change']) if (isPieces(p[key])) out[key] = await join(p[key], `${tab}${key}`, r, copyCss);
  for (const key of ['states', 'sections'])
    if (Array.isArray(p[key]))
      out[key] = await Promise.all(
        (p[key] as unknown[]).map(async (x) => {
          if (!isObject(x)) return x;
          const where = `${tab}"${String(x.name)}"`;
          const own = { ...x };
          if (isPieces(x.css)) own.css = await join(x.css, `${where} css`, r, copyCss);
          if (isPieces(x.html)) {
            const failed = r.errors.length;
            own.html = await join(x.html, `${where} html`, r, copyHtml);
            const open = r.errors.length === failed && unbalanced(own.html as string);
            if (open) r.errors.push(`${where} html: ${open}: check "lines"`);
          }
          return own;
        })
      );
  return out;
}

/** The files behind what the agent wrote out itself. They draw nothing, so one that can't be read is no error. */
async function named(sources: unknown, tab: string, r: Reader): Promise<void> {
  const list = (Array.isArray(sources) ? sources : [sources]).slice(0, MAX_NAMED).map((x) => RelPath.safeParse(x).data);
  const lost = await Promise.all(list.map(async (rel) => (rel && (await r.file(rel)).ok ? undefined : (rel ?? 'one that is not a path in the project'))));
  if (lost.some(Boolean)) r.notes.add(`${tab}sources: ${lost.filter(Boolean).join(', ')} can't be read, so the page won't notice when it changes`);
}

async function join(x: object, where: string, r: Reader, copy: (p: Piece, where: string, r: Reader) => Promise<string>): Promise<string> {
  const list: unknown[] = Array.isArray(x) ? x : [x];
  if (list.length > MAX_PIECES) r.errors.push(`${where}: at most ${MAX_PIECES} pieces`);
  const texts = await Promise.all(
    list.slice(0, MAX_PIECES).map(async (one) => {
      if (typeof one === 'string') return one;
      const p = Piece.safeParse(one);
      if (p.success) return copy(p.data, where, r);
      r.errors.push(`${where}: ${formatIssues(p.error.issues).join('; ')}. A piece is text, or {"file":"src/Card.tsx","lines":[12,40],"put":{"{title}":"Hello"}}`);
      return '';
    })
  );
  return texts.join('\n');
}

const at = (p: Piece) => `${p.file}${p.lines ? `:${p.lines.join('-')}` : ''}`;

/** The lines of a file that a piece asks for. */
async function read(p: Piece, r: Reader): Promise<{ text: string; all: string } | undefined> {
  const f = await r.file(p.file);
  if (!f.ok) {
    const name = path.posix.basename(p.file);
    const near = f.status === 404 ? (await listProjectFiles(r.root)).files.filter((x) => path.posix.basename(x) === name).slice(0, 3) : [];
    r.errors.push(`${p.file}: ${f.error}${near.length ? `; there is ${near.join(', ')}` : ''}`);
    return undefined;
  }
  const all = f.content.replace(/\r\n/g, '\n');
  if (!p.lines) return { text: all, all };
  const lines = all.split('\n');
  const [from, to] = p.lines;
  if (from > to || to > lines.length) {
    r.errors.push(`${at(p)}: the file has ${lines.length} lines, and the first one goes first`);
    return undefined;
  }
  return { text: lines.slice(from - 1, to).join('\n'), all };
}

// ---------- CSS ----------

const extOf = (file: string) => path.posix.extname(file).slice(1).toLowerCase();
const NOT_CSS_YET = /^(scss|sass|less|styl)$/;
const SCRIPTS = /^([mc]?[jt]sx?)$/;
const BUILT_ONLY = /@(tailwind|apply|theme|utility|custom-variant|plugin|config|source)\b/;
const IMPORT = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s"');]+))\s*\)?\s*([^;]*);/g;
const URL = /url\(\s*("[^"]*"|'[^']*'|[^)\s]*)\s*\)/gi;
const MAX_DEPTH = 5;

async function copyCss(p: Piece, _where: string, r: Reader): Promise<string> {
  const f = await read(p, r);
  if (!f) return '';
  const ext = extOf(p.file);
  if (SCRIPTS.test(ext)) return fail(r, `${p.file}: it has no stylesheet; if its styles are written in the code, write them as CSS`);
  if (ext === 'css' || ext === 'pcss' || p.lines) return cssText(f.text, p.file, r, 0, new Set([p.file]));
  if (NOT_CSS_YET.test(ext)) return fail(r, await unbuilt(p.file, `${ext} is not CSS until it is built`, r));
  // a component file, or a page: what its <style> tags hold
  const styles = [...f.text.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi)];
  if (!styles.length) return fail(r, `${p.file}: it has no <style>`);
  const lang = styles.map((s) => /\blang\s*=\s*["']?(\w+)/.exec(s[1]!)?.[1]).find((l) => l && !/^(post)?css$/.test(l));
  if (lang) return fail(r, await unbuilt(p.file, `its <style> is ${lang}, which is not CSS until it is built`, r));
  return cssText(styles.map((s) => s[2]).join('\n'), p.file, r, 0, new Set([p.file]));
}

const fail = (r: Reader, error: string) => (r.errors.push(error), '');
async function unbuilt(file: string, why: string, r: Reader): Promise<string> {
  const built = await cssNear(r.root);
  return `${file}: ${why}. Use the built stylesheet${built.length ? ` (${built.join(', ')}, if it is up to date)` : ', if the project has one'}, or write the CSS it amounts to`;
}

async function cssText(raw: string, file: string, r: Reader, depth: number, seen: Set<string>): Promise<string> {
  const text = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--|-->/g, '');
  const directive = BUILT_ONLY.exec(text)?.[0] ?? (/@import\s+["']tailwindcss/.test(text) ? '@import "tailwindcss"' : undefined);
  if (directive) return fail(r, await unbuilt(file, `${directive} is not CSS until it is built`, r));
  const dir = path.posix.dirname(file);
  const imported = await replaceAsync(text, IMPORT, async (m) => {
    const ref = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (/^([a-z]+:)?\/\//i.test(ref)) return note(r, `${file} imports ${ref.slice(0, 80)}: nothing is loaded from the web, so a similar font takes its place`);
    for (const rel of [path.posix.join(dir, ref), path.posix.join('node_modules', ref)]) {
      if (depth >= MAX_DEPTH || seen.has(rel)) return '';
      const f = rel.startsWith('..') ? undefined : await r.file(rel);
      if (!f?.ok) continue;
      seen.add(rel);
      const inner = NOT_CSS_YET.test(extOf(rel)) ? fail(r, await unbuilt(rel, 'it is not CSS until it is built', r)) : await cssText(f.content.replace(/\r\n/g, '\n'), rel, r, depth + 1, seen);
      const how = m[4]!.trim();
      const layer = /^layer(?:\(([^)]*)\))?$/.exec(how);
      return layer ? `@layer ${layer[1] ?? ''}{${inner}}` : how ? `@media ${how}{${inner}}` : inner;
    }
    return note(r, `${file} imports ${ref}, which is not in the project: left out`);
  });
  const urls = await replaceAsync(imported, URL, async (m) => {
    const ref = m[1]!.replace(/^(["'])(.*)\1$/s, '$2').trim();
    if (!ref || ref.startsWith('#')) return m[0];
    // an <svg> written out in a data: address: its tags must not look like tags of the page
    if (/^data:/i.test(ref)) return /[<>]/.test(ref) ? `url("${ref.replace(/</g, '%3C').replace(/>/g, '%3E').replace(/"/g, "'")}")` : m[0];
    if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ref)) return 'url(data:,)';
    // a whole stylesheet names files that this mockup may not use: one that is not there is no error
    const found = (await mediaPath(r.root, path.posix.join(dir, ref))) ?? (await mediaPath(r.root, ref));
    return found ? `url("${found}")` : 'url(data:,)';
  });
  return urls.replace(/::?(?:global|v-deep|deep|slotted)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g, '$1');
}

const note = (r: Reader, text: string) => (r.notes.add(text), '');

async function replaceAsync(text: string, re: RegExp, to: (m: RegExpMatchArray) => Promise<string>): Promise<string> {
  const all = [...text.matchAll(re)];
  const by = await Promise.all(all.map(to));
  let out = '';
  let from = 0;
  all.forEach((m, i) => {
    out += text.slice(from, m.index) + by[i];
    from = m.index! + m[0].length;
  });
  return out + text.slice(from);
}

// ---------- markup ----------

type Flavor = 'jsx' | 'svelte' | 'vue' | 'astro' | 'html';
const flavorOf = (file: string): Flavor => {
  const ext = extOf(file);
  return SCRIPTS.test(ext) || ext === 'mdx' ? 'jsx' : ext === 'svelte' || ext === 'vue' || ext === 'astro' ? ext : 'html';
};

async function copyHtml(p: Piece, _where: string, r: Reader): Promise<string> {
  const f = await read(p, r);
  if (!f) return '';
  if (NOT_CSS_YET.test(extOf(p.file)) || extOf(p.file) === 'css') return fail(r, `${p.file}: a stylesheet goes in css, not in html`);
  const flavor = flavorOf(p.file);
  let text = f.text;
  if (!p.lines) {
    if (flavor === 'jsx') return fail(r, `${p.file}: say which lines hold the markup, "lines":[from,to]`);
    if (flavor === 'vue') text = /<template\b[^>]*>([\s\S]*)<\/template\s*>/i.exec(text)?.[1] ?? text;
    if (flavor === 'astro') text = text.replace(/^\s*---\n[\s\S]*?\n---\s*?\n/, '');
    if (flavor === 'html') text = /<body\b[^>]*>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(text)?.[1] ?? text;
  } else if (flavor === 'jsx') {
    // `return (` before the markup, and what closes it after
    text = text.replace(/^[^<{]*?(?:\breturn\b|=>)\s*\(?\s*(?=<)/, '').replace(/>\s*\)?\s*;?\s*\}?\s*;?\s*$/, '>');
  }
  const { html, left, unknown } = toHtml(text, flavor, p.put ?? {}, imagesOf(f.all, p.file), path.posix.dirname(p.file));
  if (unknown.length) r.errors.push(`${at(p)}: "put" names what is not there: ${unknown.map(clip).join(' ; ')}`);
  if (left.length)
    r.errors.push(`${at(p)}: say in "put" what these are in the page, as HTML ("" leaves it out, true keeps only what is inside; a key may be just the start, and stands for all of the expression, block or element): ${left.slice(0, 12).map(clip).join(' ; ')}${left.length > 12 ? ' ; …' : ''}`);
  return html;
}

const clip = (s: string) => {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > 60 ? `${line.slice(0, 57)}…` : line;
};

/** Images the file imports: name -> its path in the project. */
function imagesOf(code: string, file: string): Map<string, string> {
  const dir = path.posix.dirname(file);
  return new Map(
    [...code.matchAll(/\bimport\s+(\w+)\s+from\s+["']([^"']+\.(?:png|jpe?g|gif|webp|avif|svg|ico))(?:\?[^"']*)?["']/gi)].map((m) => [m[1]!, fromFile(m[2]!, dir)])
  );
}
const fromFile = (ref: string, dir: string) => (/^\.\.?\//.test(ref) ? path.posix.join(dir, ref) : ref.replace(/^\$lib\//, 'src/lib/'));

/** Where the braces that open at `i` close (after them). */
function braceEnd(text: string, i: number): number {
  for (const strings of [true, false]) {
    let depth = 0;
    for (let j = i; j < text.length; j++) {
      const c = text[j]!;
      if (strings && (c === '"' || c === "'" || c === '`')) {
        // a template may hold ${...} with strings of its own: skipping to the next one is right for all but the oddest
        const close = text.slice(j + 1).search(new RegExp(`(?<!\\\\)${c}`));
        if (close < 0) break; // an apostrophe in some text: count the braces alone
        j += close + 1;
      } else if (c === '{') depth++;
      else if (c === '}' && !--depth) return j + 1;
    }
  }
  return text.length;
}

/** Where the tag that opens at `i` ends (after ">"): quotes and braces may hold another ">". */
function tagEnd(text: string, i: number, braces: boolean): number {
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j]!;
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, j + 1);
      if (close < 0) return text.length;
      j = close;
    } else if (braces && c === '{') j = braceEnd(text, j) - 1;
    else if (c === '>') return j + 1;
  }
  return text.length;
}

/** Where the element that opens at `i` ends. */
function elementEnd(text: string, i: number, braces: boolean): number {
  const name = /^<([\w.:-]+)/.exec(text.slice(i, i + 80))![1]!;
  const tag = new RegExp(`<(/?)${name.replace(/\./g, '\\.')}(?![\\w.:-])`, 'g');
  tag.lastIndex = i;
  let depth = 0;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    const end = tagEnd(text, m.index, braces);
    tag.lastIndex = end;
    if (m[1]) depth--;
    else if (text[end - 2] !== '/') depth++;
    if (depth <= 0) return end;
  }
  return tagEnd(text, i, braces);
}

/** Where the Svelte block that opens at `i` ends ({#each ...} to {/each}), and what it holds before any {:else}. */
function blockSpan(text: string, i: number): { end: number; from: number; to: number } {
  const from = braceEnd(text, i);
  let depth = 0;
  let to: number | undefined;
  for (let j = i; j < text.length; j++) {
    if (text[j] !== '{') continue;
    const end = braceEnd(text, j);
    if (text[j + 1] === '#') depth++;
    else if (text[j + 1] === ':' && depth === 1) to ??= j;
    else if (text[j + 1] === '/' && !--depth) return { end, from, to: to ?? j };
    j = end - 1;
  }
  return { end: text.length, from, to: to ?? text.length };
}

const VOID = /^(area|br|col|embed|hr|img|input|source|track|wbr)$/;
const LINK = /^(Link|NavLink|RouterLink|NuxtLink|NextLink|router-link|nuxt-link)$/;
const IMAGE = /^(Image|NuxtImg|NextImage|nuxt-img)$/;
const NOTHING = /^(Fragment|React\.Fragment|template|svelte:fragment)$/; // only what is inside is drawn
const UNITLESS = /^(opacity|z-index|font-weight|line-height|flex(-grow|-shrink)?|order|zoom|scale|aspect-ratio)$/;
// SVG attributes that JSX writes in camelCase
const KEBAB = /^(stroke|fill|clip|stop|font|text|dominant|alignment|color|flood|lighting|marker|paint|shape|vector|letter|word)[A-Z]/;
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const PUT = /\uE000(\d+)\uE001/g;

interface Page {
  flavor: Flavor;
  values: string[]; // what `put` gives, by number
  images: Map<string, string>;
  dir: string;
  left: Set<string>; // what only the agent can tell
}

/** Markup of a framework as plain HTML. `left`: what it could not work out. `unknown`: keys of `put` that are not in it. */
export function toHtml(source: string, flavor: Flavor, put: Record<string, string | true> = {}, images = new Map<string, string>(), dir = '.'): { html: string; left: string[]; unknown: string[] } {
  const braces = flavor === 'jsx' || flavor === 'svelte' || flavor === 'astro';
  let text = source.replace(/[\uE000\uE001]/g, '');
  const values: string[] = [];
  const unknown: string[] = [];
  const flexible = (s: string) => s.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  // `true` first: other keys may be about what it leaves in
  for (const [key, value] of Object.entries(put).sort(([, a], [, b]) => Number(b === true) - Number(a === true))) {
    const k = key.trim();
    const forms = /^[{<]/.test(k) ? [flexible(k)] : [...(braces ? [`\\{\\s*${flexible(k)}\\s*\\}`] : []), `\\{\\{\\s*${flexible(k)}\\s*\\}\\}`, flexible(k)];
    const form = forms.find((f) => new RegExp(f).test(text));
    if (!form || !k) {
      if (!k || !forms.some((f) => new RegExp(f).test(source))) unknown.push(key); // else it was inside another one
      continue;
    }
    const sign = value === true ? '' : `\uE000${values.push(value) - 1}\uE001`;
    const re = new RegExp(form, 'g');
    let out = '';
    let from = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      let end = m.index + m[0].length;
      let inner = '';
      // the start of an expression or a component stands for all of it
      if (m[0].startsWith('{#') && flavor === 'svelte') {
        const block = blockSpan(text, m.index);
        end = Math.max(end, block.end);
        inner = text.slice(block.from, block.to);
      } else if (m[0].startsWith('{')) {
        end = Math.max(end, braceEnd(text, m.index));
        inner = /<[\s\S]*>/.exec(text.slice(m.index, end))?.[0] ?? ''; // {open && (<p>...</p>)}
      } else if (/^<[A-Za-z]/.test(m[0])) {
        const open = tagEnd(text, m.index, braces);
        end = Math.max(end, elementEnd(text, m.index, braces));
        inner = text.slice(open, Math.max(open, text.lastIndexOf('</', end)));
      }
      out += text.slice(from, m.index) + (value === true ? inner : sign);
      from = re.lastIndex = end;
    }
    text = out + text.slice(from);
  }

  const page: Page = { flavor, values, images, dir, left: new Set() };
  let html = '';
  let words = '';
  const flush = () => {
    // a line break between elements draws nothing in JSX or Vue, and a space in HTML
    if (flavor === 'jsx') words = words.replace(/^\s*\n\s*|\s*\n\s*$/g, '').replace(/\s*\n\s*/g, ' ');
    else if (flavor === 'vue' && !words.trim() && words.includes('\n')) words = '';
    html += words;
    words = '';
  };
  for (let i = 0; i < text.length; ) {
    const rest = (n: number) => text.slice(i, i + n);
    if (rest(4) === '<!--') {
      const end = text.indexOf('-->', i);
      i = end < 0 ? text.length : end + 3;
    } else if (/^<\/?>/.test(rest(3))) {
      flush();
      i += rest(2) === '<>' ? 2 : 3;
    } else if (/^<\/?[A-Za-z]/.test(rest(3))) {
      flush();
      const end = tagEnd(text, i, braces);
      const raw = text.slice(i, end);
      const name = /^<\/?([\w.:-]+)/.exec(raw)![1]!;
      if (/^(script|style|svelte:head)$/i.test(name) && !raw.startsWith('</')) {
        i = raw.endsWith('/>') ? end : elementEnd(text, i, false);
        continue;
      }
      html += tag(raw, name, page);
      i = end;
    } else if (/^<[%?]/.test(rest(2))) {
      const end = text.indexOf(`${text[i + 1]}>`, i);
      page.left.add(text.slice(i, end < 0 ? i + 60 : end + 2));
      i = end < 0 ? text.length : end + 2;
    } else if (/^\{[{%]/.test(rest(2)) && !(flavor === 'jsx' || flavor === 'svelte')) {
      const end = text.indexOf(text[i + 1] === '%' ? '%}' : '}}', i);
      page.left.add(text.slice(i, end < 0 ? i + 60 : end + 2));
      i = end < 0 ? text.length : end + 2;
    } else if (flavor === 'svelte' && /^\{(#(each|await|snippet)|@const|const|@debug|[#/]key)\b/.test(rest(12))) {
      // a loop is asked for whole; a snippet, a constant and {#key} draw nothing themselves
      const each = /^\{#(each|await)/.test(rest(8));
      if (each) page.left.add(text.slice(i, braceEnd(text, i)));
      i = each || rest(9) === '{#snippet' ? blockSpan(text, i).end : braceEnd(text, i);
    } else if (braces && text[i] === '{') {
      const end = braceEnd(text, i);
      const own = literal(text.slice(i + 1, end - 1));
      if (own === undefined) page.left.add(text.slice(i, end));
      flush();
      html += own === undefined ? '' : own.replace(/</g, '&lt;');
      i = end;
    } else words += text[i++];
  }
  flush();
  return { html: html.replace(PUT, (_, n: string) => values[Number(n)]!).trim(), left: [...page.left], unknown };
}

/** The text an expression stands for, if it can be told without running it: a string, a number, a comment. */
function literal(code: string): string | undefined {
  const e = code.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!e || /^(null|undefined|false|true)$/.test(e)) return '';
  if (/^-?\d+(\.\d+)?$/.test(e)) return e;
  const m = /^(?:"([^"\\]*)"|'([^'\\]*)'|`([^`\\$]*)`)$/.exec(e);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

/** The classes in an expression: strings, and names of a CSS module (styles.card). */
function classes(code: string): string | undefined {
  const member = /^\w+(?:\.([\w-]+)|\[\s*["']([\w-]+)["']\s*\])$/;
  const one = (e: string) => literal(e) ?? (member.exec(e.trim())?.slice(1).find(Boolean) || undefined);
  const e = code.trim();
  if (one(e) !== undefined) return one(e);
  const parts = /^`[^`]*`$/.test(e) ? e.slice(1, -1).split(/\$\{([^{}]*)\}/).map((x, i) => (i % 2 ? one(x) : x)) : /^(?:clsx|cn|cx|classNames|classnames|twMerge)\(([^()]*)\)$/.exec(e)?.[1]!.split(',').filter((x) => x.trim()).map((x) => ` ${one(x) ?? '\0'} `);
  return parts?.every((x) => x !== undefined && !x.includes('\0')) ? parts.join('').replace(/\s+/g, ' ').trim() : undefined;
}

/** style={{ color: 'red', marginTop: 8 }} */
function inlineStyle(code: string): string | undefined {
  const body = /^\{([\s\S]*)\}$/.exec(code.trim())?.[1];
  if (body === undefined) return undefined;
  const pair = /\s*["']?([\w-]+)["']?\s*:\s*(?:"([^"]*)"|'([^']*)'|(-?[\d.]+))\s*(?:,|$)/y;
  const out: string[] = [];
  while (body.slice(pair.lastIndex).trim()) {
    const m = pair.exec(body);
    if (!m) return undefined;
    const name = m[1]!.startsWith('--') ? m[1]! : kebab(m[1]!);
    out.push(`${name}:${m[2] ?? m[3] ?? (m[4] === '0' || UNITLESS.test(name) || name.startsWith('--') ? m[4] : `${m[4]}px`)}`);
  }
  return out.join(';');
}

/** One tag as HTML: its framework's own attributes adapted, or left out if they draw nothing. */
function tag(raw: string, name: string, page: Page): string {
  const { flavor } = page;
  const link = flavor !== 'html' && LINK.test(name);
  const own = link ? 'a' : flavor !== 'html' && IMAGE.test(name) ? 'img' : name;
  if (flavor !== 'html' && NOTHING.test(own)) return '';
  const component = flavor !== 'html' && (/^[A-Z]|\./.test(own) || own === 'slot' || own.includes(':') || (flavor === 'vue' && own.includes('-')));
  if (raw.startsWith('</')) return component || VOID.test(own) ? '' : `</${own}>`;
  if (/^svelte:(window|body|document|options)$/.test(name)) return ''; // they listen, and draw nothing
  if (component) {
    page.left.add(raw.length > 60 ? `<${name} …` : raw);
    return '';
  }
  const attributes = readAttributes(raw.slice(name.length + 1).replace(/\/?>$/, ''), flavor).flatMap((a) => attribute(a, page, link) ?? []);
  const open = `<${[own, ...attributes].join(' ')}>`;
  return raw.endsWith('/>') && !VOID.test(own) ? `${open}</${own}>` : open;
}

type Attribute = { name: string; value?: string; code?: string; source: string }; // `code`: what the braces hold
function readAttributes(text: string, flavor: Flavor): Attribute[] {
  const out: Attribute[] = [];
  for (let i = 0; i < text.length; ) {
    if (/\s/.test(text[i]!)) {
      i++;
      continue;
    }
    const from = i;
    if (text[i] === '{' && flavor !== 'html') {
      i = braceEnd(text, i);
      out.push({ name: '', code: text.slice(from + 1, i - 1), source: text.slice(from, i) });
      continue;
    }
    while (i < text.length && !/[\s=]/.test(text[i]!)) i++;
    if (i === from) i++; // a stray "="
    const name = text.slice(from, i);
    const eq = /^\s*=\s*/.exec(text.slice(i))?.[0];
    if (!eq) {
      out.push({ name, source: name });
      continue;
    }
    i += eq.length;
    const start = i;
    const c = text[i];
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, i + 1);
      i = close < 0 ? text.length : close + 1;
      out.push({ name, value: text.slice(start + 1, close < 0 ? i : i - 1), source: text.slice(from, i) });
    } else if (c === '{' && flavor !== 'html') {
      i = braceEnd(text, i);
      out.push({ name, code: text.slice(start + 1, i - 1), source: text.slice(from, i) });
    } else {
      while (i < text.length && !/\s/.test(text[i]!)) i++;
      out.push({ name, value: text.slice(start, i), source: text.slice(from, i) });
    }
  }
  return out;
}

/** One attribute as HTML; nothing if it draws nothing. */
function attribute(a: Attribute, page: Page, link: boolean): string | undefined {
  const { flavor, values, images, left, dir } = page;
  const filled = (s: string) => s.replace(PUT, (_, n: string) => values[Number(n)]!.replace(/^\s*(["'])([\s\S]*)\1\s*$/, '$2'));
  if (/^\uE000\d+\uE001$/.test(a.name) && a.value === undefined) return a.name; // `put` gives the whole attribute
  if (!a.name) {
    if (!/^\s*\.\.\./.test(a.code!)) left.add(a.source); // {disabled}: what the rest of the props holds is not known, nor asked
    return undefined;
  }
  let { name } = a;
  if (/^on[A-Z:]/.test(name) || /^on[a-z]+$/.test(name) || /^srcset$/i.test(name) || name === 'sizes') return undefined;
  if (flavor !== 'html' && /^(key|ref)$|^(is|client|bind|use|transition|in|out|animate|class|style|let):/.test(name) && name !== 'class:list') return undefined;
  if (flavor === 'vue') {
    if (/^(@|#|v-on:|v-(if|show|for|model|slot|once|memo|cloak|bind$))|^:key$/.test(name)) return undefined;
    if (/^v-else/.test(name)) return void left.add(`${name} (leave out the lines of the branch that does not show)`);
    if (/^(:|v-)/.test(name)) {
      const image = images.get(a.value?.trim() ?? '');
      if (/:src$/.test(name) && image) return `src="${image}"`;
      return void left.add(a.source);
    }
  }
  if (flavor === 'jsx' || flavor === 'astro') {
    if (name === 'className') name = 'class';
    else if (name === 'htmlFor') name = 'for';
    else if (name === 'xlinkHref') name = 'xlink:href';
    else if (KEBAB.test(name)) name = kebab(name);
  }
  if (link && name === 'to') name = 'href';
  let value = a.value;
  if (a.code !== undefined) {
    const code = a.code.trim();
    if (/^(false|null|undefined)$/.test(code)) return undefined;
    if (code === 'true') return name;
    value = name === 'class' ? classes(code) : name === 'style' ? (inlineStyle(code) ?? literal(code)) : (literal(code) ?? (name === 'src' || name === 'poster' ? images.get(code.replace(/\.src$/, '')) : undefined));
    if (value === undefined) return void left.add(a.source);
  } else if (value !== undefined && (flavor === 'svelte' || flavor === 'html') && value.includes('{')) {
    // class="btn {active ? 'is-active' : ''}", or a template's {{ url }}
    for (let i = value.indexOf('{'); i >= 0; i = value.indexOf('{', i + 1)) {
      if (flavor === 'html' && !/^\{[{%]/.test(value.slice(i))) continue;
      const end = braceEnd(value, i);
      left.add(value.slice(i, end));
      i = end - 1;
    }
  }
  if (value === undefined) return name;
  const text = filled(value);
  if (!text && value) return undefined; // `put` says "": without it
  const ref = name === 'src' || name === 'poster' ? fromFile(text, dir) : text;
  return `${name}="${ref.replace(/"/g, '&quot;')}"`;
}

const OPTIONAL_END = /^(li|p|td|th|tr|tbody|thead|tfoot|option|dt|dd)$/;
/** What a piece cut at the wrong line leaves open, or closes without opening. */
function unbalanced(html: string): string | undefined {
  const open: string[] = [];
  for (const [, close, tagName, self] of html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][^\s/>]*)(?:"[^"]*"|'[^']*'|[^"'>])*?(\/?)>/gi)) {
    if (!tagName) continue;
    const name = tagName.toLowerCase();
    if (VOID.test(name) || self) continue;
    if (!close) {
      open.push(name);
      continue;
    }
    const i = open.lastIndexOf(name);
    if (i < 0) return `</${name}> closes nothing`;
    const lost = open.splice(i).slice(1).find((x) => !OPTIONAL_END.test(x));
    if (lost) return `<${lost}> is not closed`;
  }
  const lost = open.find((x) => !OPTIONAL_END.test(x));
  return lost && `<${lost}> is not closed`;
}
