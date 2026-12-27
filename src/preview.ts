import * as z from 'zod/v4';

// The `preview` block: a mockup of one UI component as each option would make it, so that a design can be judged
// without touching the project. The only place where markup of the agent's is rendered as HTML, so it never enters the
// page: each mockup is a document of its own (previewDocument), in a sandboxed frame. Its policy lets nothing run and
// nothing load; the checks below only tell the agent early about what would not show.

const NOT_IN_A_MOCKUP = /<\s*\/?\s*(script|iframe|frame|frameset|object|embed|applet|link|meta|base|html|head|body)\b/i;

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
    if (/<[^>]*\s(src|srcset|poster)\s*=\s*(?!["']?data:image\/)/i.test(html)) issue('images are not loaded: draw a box or an inline SVG in their place');
  });

const Css = z
  .string()
  .max(10_000)
  .superRefine((css, ctx) => {
    if (/<\s*[/!]/.test(css)) ctx.addIssue({ code: 'custom', message: 'only CSS, no tags' });
    if (/@import|url\(\s*["']?(?!data:|#)/i.test(css)) ctx.addIssue({ code: 'custom', message: 'nothing is loaded: no @import and no url() to a file; use a font stack with a fallback' });
  });

export const PreviewData = z
  .object({
    width: z.number().int().min(40).max(1200),
    css: Css.default(''),
    states: z
      .array(z.object({ name: z.string().min(1).max(24), html: Html }))
      .min(1)
      .max(4),
    note: z.string().max(140).optional(),
  })
  .superRefine((p, ctx) => {
    if (new Set(p.states.map((s) => s.name)).size !== p.states.length) ctx.addIssue({ code: 'custom', path: ['states'], message: 'each state needs its own name' });
  });
export type PreviewData = z.infer<typeof PreviewData>;

/**
 * No scripts, no network, no forms, and only our own page may frame it. `allow-same-origin` lets that page measure the
 * mockup; without `allow-scripts` it gives the mockup itself nothing.
 */
export const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-same-origin";

/** One state of a mockup, as a document. The page adds the class "dark" to <html> for the dark theme. */
export function previewDocument(p: PreviewData, state: number, language = 'en'): string | undefined {
  const s = p.states[state];
  if (!s) return undefined;
  // links lead nowhere: following one would only empty the frame
  const html = s.html.replace(/(<a\b[^>]*?\s(?:xlink:)?href\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi, '$1"#"');
  return (
    `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>Mockup</title><style>` +
    'html{color-scheme:light;overflow:hidden}html.dark{color-scheme:dark}*,*::before,*::after{box-sizing:border-box}' +
    `body{margin:0;padding:24px;font-family:system-ui,sans-serif}#component{width:${p.width}px;max-width:100%;margin:0 auto}` +
    `</style><style>${p.css}</style></head><body><div id="component">${html}</div></body></html>`
  );
}
