import * as z from 'zod/v4';
import { readProjectMedia } from './files.js';

// The `preview` block: a mockup of one UI component as each option would make it, so that a design can be judged
// without touching the project. The only place where markup of the agent's is rendered as HTML, so it never enters the
// page: each mockup is a document of its own (previewDocument), in a sandboxed frame. Its policy lets nothing run and
// nothing load; the checks below only tell the agent early about what would not show.
//
// A mockup is the project's own component, not a drawing of it: its images and fonts are read from the project and put
// into the document (withMedia), and an option sends only what it changes in today's (PreviewChange).

const NOT_IN_A_MOCKUP = /<\s*\/?\s*(script|iframe|frame|frameset|object|embed|applet|link|meta|base|html|head|body)\b/i;

const FROM_PROJECT = "come from the project's files, by their path in it (public/hero.jpg): nothing is loaded from the web or from outside the project";
const FROM_THE_WEB = /url\(\s*["']?\s*(?:(?!data:)[a-z][a-z0-9+.-]*:|\/\/)/i;

const Html = z
  .string()
  .min(1)
  .max(8000)
  .superRefine((html, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    const tag = NOT_IN_A_MOCKUP.exec(html)?.[1];
    if (tag) issue(`no <${tag.toLowerCase()}>: only the markup of the component; nothing runs or loads in a mockup`);
    if (/<[^>]*\sclassName\s*=/.test(html)) issue('HTML, not JSX: class, not className');
    else if (/<[^>]*\son[a-z]+\s*=/i.test(html)) issue('no event handlers: nothing runs in a mockup; show another state in "states"');
    if (/<[^>]*\ssrcset\s*=/i.test(html)) issue('no srcset: give the <img> one src');
    if (/<[^>]*\s(src|poster)\s*=\s*["']?\s*(?:(?!data:image\/)[a-z][a-z0-9+.-]*:|\/\/)/i.test(html)) issue(`images ${FROM_PROJECT}`);
    if (FROM_THE_WEB.test(html)) issue(`url() ${FROM_PROJECT}`);
  });

const Css = z
  .string()
  .max(16_000)
  .superRefine((css, ctx) => {
    if (/<\s*[/!]/.test(css)) ctx.addIssue({ code: 'custom', message: 'only CSS, no tags' });
    if (/@import/i.test(css)) ctx.addIssue({ code: 'custom', message: "no @import, nothing is loaded: put the CSS here; for a web font, a font stack with a fallback (or @font-face with a font file of the project)" });
    if (FROM_THE_WEB.test(css)) ctx.addIssue({ code: 'custom', message: `url() ${FROM_PROJECT}` });
  });

// The page has its own Desktop / Phone switch, and the CSS answers to it.
const A_SCREEN = /^(desktop|mobile|phone|tablet|escritorio|m[oó]vil|tel[eé]fono|celular|tableta)(\s*(view|width|\(.*\)|\d.*))?$/i;
const States = z
  .array(
    z.object({
      name: z
        .string()
        .min(1)
        .max(24)
        .refine((name) => !A_SCREEN.test(name.trim()), 'a state is not a screen size: the page has a Desktop / Phone switch, and the @media rules in css follow it. Send the component once'),
      html: Html,
    })
  )
  .min(1)
  .max(4);
const ownNames = (p: { states?: { name: string }[] }, ctx: z.RefinementCtx) => {
  if (p.states && new Set(p.states.map((s) => s.name)).size !== p.states.length) ctx.addIssue({ code: 'custom', path: ['states'], message: 'each state needs its own name' });
};
const Width = z.union([z.number().int().min(40).max(1200), z.literal('full')], { error: 'the px the component takes (40-1200), or "full" if it spans the window' });

export const PreviewData = z
  .object({
    width: Width,
    css: Css.default(''),
    states: States,
    note: z.string().max(140).optional(),
    change: z.undefined({ error: 'change goes without width and css: they come from "today"' }).optional(),
  })
  .superRefine(ownNames);
export type PreviewData = z.infer<typeof PreviewData>;

/** An option's mockup as the difference from today's: CSS that comes after it, and the states whose markup changes. */
const PreviewChange = z.strictObject({ change: Css.optional(), states: States.optional(), note: z.string().max(140).optional() }).superRefine(ownNames);
type PreviewChange = z.infer<typeof PreviewChange>;

const isChange = (x: unknown): x is PreviewChange => !!x && typeof x === 'object' && !('width' in x) && !('css' in x);
/** The shape a tab of a preview block takes: an option may send only what it changes. */
export const previewTabSchema = (tab: string, data: unknown) => (tab && tab !== 'today' && isChange(data) ? PreviewChange : PreviewData);

/** What the tabs of a block must hold together: a change needs a "today" to change. */
export function previewTabsIssue(tabs: Record<string, unknown>): { tab: string; message: string } | undefined {
  const today = tabs.today as PreviewData | undefined;
  for (const [tab, x] of Object.entries(tabs)) {
    if (tab === 'today' || !isChange(x)) continue;
    if (!today?.states) return { tab, message: 'this only says what changes in "today", and the block has no "today": send the component as it is now there' };
    const unknown = x.states?.find((s) => !today.states.some((t) => t.name === s.name));
    if (unknown) return { tab, message: `"${unknown.name}" is not a state of "today" (${today.states.map((s) => s.name).join(', ')}): every option shows the same states` };
  }
  return undefined;
}

export type Mockup = PreviewData & { same?: boolean }; // same: nothing differs from today's

/** Every tab as a whole mockup. The tabs were validated already. */
export function wholePreviews(tabs: Record<string, unknown>): Record<string, Mockup> {
  const today = tabs.today as PreviewData | undefined;
  const look = (p: PreviewData) => JSON.stringify([p.width, (p.css ?? '').trim(), p.states.map((s) => [s.name, s.html])]);
  return Object.fromEntries(
    Object.entries(tabs).flatMap(([tab, x]): [string, Mockup][] => {
      if (!isChange(x)) return [[tab, tab !== 'today' && today && look(x as PreviewData) === look(today) ? { ...(x as PreviewData), same: true } : (x as PreviewData)]];
      if (!today) return [];
      const whole: PreviewData = {
        width: today.width,
        css: x.change ? `${today.css ?? ''}\n${x.change}` : (today.css ?? ''),
        states: today.states.map((s) => x.states?.find((c) => c.name === s.name) ?? s),
        ...(x.note ? { note: x.note } : {}),
      };
      return [[tab, look(whole) === look(today) ? { ...whole, same: true } : whole]];
    })
  );
}

// ---------- the project's images and fonts ----------

const CSS_URL = /url\(\s*("[^"]*"|'[^']*'|[^)\s]*)\s*\)/gi;
const IMAGE_TAG = /<(?:img|image|input|source|video)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
const IMAGE_REF = /(\s(?:src|poster|href|xlink:href)\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi;
const bare = (s: string) => s.replace(/^(["'])(.*)\1$/s, '$2').trim();
const isFile = (ref: string) => ref !== '' && !/^(data:|#)/i.test(ref);

/** Swap every reference to a file. Base64 has no quotes, spaces or parentheses, so what goes in cannot end a string. */
const swapCss = (css: string, to: (ref: string) => string) => css.replace(CSS_URL, (all, ref: string) => (isFile(bare(ref)) ? `url(${to(bare(ref))})` : all));
const swapHtml = (html: string, to: (ref: string) => string) =>
  swapCss(html, to).replace(IMAGE_TAG, (tag) => tag.replace(IMAGE_REF, (all, attr: string, ref: string) => (isFile(bare(ref)) ? `${attr}"${to(bare(ref))}"` : all)));

const MAX_MEDIA = 12; // different files in one mockup
const MAX_MEDIA_CHARS = 24_000_000; // what they add to its document, each as often as it is used

type Parts = { css?: unknown; change?: unknown; states?: unknown };
async function readMedia(root: string, p: Parts): Promise<{ to: (ref: string) => string; errors: string[] }> {
  const used: string[] = [];
  const note = (ref: string) => (used.push(ref), '');
  for (const css of [p.css, p.change]) if (typeof css === 'string') swapCss(css, note);
  for (const s of Array.isArray(p.states) ? p.states : []) if (typeof s?.html === 'string') swapHtml(s.html, note);
  const refs = [...new Set(used)];
  if (refs.length > MAX_MEDIA) return { to: () => 'data:,', errors: [`${refs.length} files in one mockup: at most ${MAX_MEDIA}`] };
  const found = new Map(await Promise.all(refs.map(async (ref) => [ref, await readProjectMedia(root, ref)] as const)));
  const errors = [...found].flatMap(([ref, r]) => (r.ok ? [] : [`${ref}: ${r.error}`]));
  const size = used.reduce((n, ref) => n + (found.get(ref)?.uri?.length ?? 0), 0);
  if (size > MAX_MEDIA_CHARS) errors.push('the images are too heavy together: use fewer, or smaller ones of the project');
  return { to: (ref) => (size > MAX_MEDIA_CHARS ? undefined : found.get(ref)?.uri) ?? 'data:,', errors };
}

/** One state of a mockup with its files put in. What is not there any more is left out. */
export async function withMedia(p: PreviewData, state: number, root: string): Promise<PreviewData | undefined> {
  const s = p.states[state];
  if (!s) return undefined;
  const css = p.css ?? ''; // direct callers may leave it out
  const { to } = await readMedia(root, { css, states: [s] });
  return { ...p, css: swapCss(css, to), states: [{ name: s.name, html: swapHtml(s.html, to) }] };
}

/** The files that the previews somewhere in `input` (what the agent sent) name and the project does not have. */
export async function mediaErrors(input: unknown, root: string): Promise<string[]> {
  const parts: Parts[] = [];
  const visit = (x: unknown): void => {
    if (!x || typeof x !== 'object') return;
    const b = x as { kind?: unknown; data?: unknown; perOption?: unknown };
    if (b.kind === 'preview') parts.push(...[b.data, ...(b.perOption && typeof b.perOption === 'object' ? Object.values(b.perOption) : [])].filter((p): p is Parts => !!p && typeof p === 'object'));
    else Object.values(x).forEach(visit);
  };
  visit(input);
  const errors = await Promise.all(parts.map(async (p) => (await readMedia(root, p)).errors));
  return [...new Set(errors.flat())];
}

/**
 * No scripts, no network, no forms, and only our own page may frame it. `allow-same-origin` lets that page measure the
 * mockup; without `allow-scripts` it gives the mockup itself nothing.
 */
export const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-same-origin";

export const mediaProblem = (errors: string[]) =>
  `Files used in a preview: ${errors.slice(0, 6).join('; ')}${errors.length > 6 ? '…' : ''}. Only images and fonts of the project can be shown. If one lives elsewhere (a CMS, a CDN), use the closest one of the project, or a plain box if there is none, and say so in the preview's note.`;

// The frame is as high as the mockup, so vh cannot go by it: it goes by the window the reader would have (ui/preview.js).
const VH = /(?<![\w.#[-])(-?(?:\d+\.\d+|\.\d+|\d+))[sld]?vh\b/gi;
const windowHeights = (css: string) =>
  css
    .split(/(url\([^)]*\))/i)
    .map((part, i) => (i % 2 ? part : part.replace(VH, 'calc($1 * var(--rb-vh))')))
    .join('');

/** One state of a mockup, as a document. The page adds the class "dark" to <html> for the dark theme. */
export function previewDocument(p: PreviewData, state: number, language = 'en'): string | undefined {
  const s = p.states[state];
  if (!s) return undefined;
  // links lead nowhere: following one would only empty the frame
  const html = s.html
    .replace(/(<a\b[^>]*?\s(?:xlink:)?href\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi, '$1"#"')
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/gi, windowHeights);
  const full = p.width === 'full';
  return (
    `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>Mockup</title><style>` +
    'html{color-scheme:light;overflow:hidden}html.dark{color-scheme:dark}*,*::before,*::after{box-sizing:border-box}' +
    'html{--rb-vh:9px}@media(max-width:600px){html{--rb-vh:8.12px}}' +
    // an entrance animation has ended already: the mockup shows the component at rest, also when it is saved as an image
    '*,*::before,*::after{animation-delay:-60s!important}' +
    `body{margin:0;padding:${full ? 0 : 24}px;font-family:system-ui,sans-serif}#component{width:${full ? '100%' : `${p.width}px`};max-width:100%;margin:0 auto}` +
    `</style><style>${windowHeights(p.css)}</style></head><body><div id="component">${html}</div></body></html>`
  );
}
