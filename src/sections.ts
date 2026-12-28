import { BUILTIN_KINDS } from './blocks.js';
import { COMPARISON_DATA, EditedCriteria, freeId } from './edits.js';
import { formatIssues } from './common.js';
import { sameText } from './items.js';
import { StoredRequest, type ContinueDecision, type DecisionRequest } from './schema.js';

// The decision page in parts: it opens with the options and the recommendation, `more` names the sections to come, and
// the agent sends them with nextSections. The comparison and the diagram, which are otherwise part of the request, can
// come this way too, with their data in the block.

const isBuiltin = (kind: string) => (BUILTIN_KINDS as readonly string[]).includes(kind);

/** The request with the sections that arrived, checked whole. Titles in `more` are the ones still to come. `off`: options taken off the page. */
export function addPageSections(request: DecisionRequest, entry: NonNullable<ContinueDecision['nextSections']>, off: string[] = []): { request: DecisionRequest } | { error: string } {
  const before = request.overview?.length ?? 0;
  const sent = entry.sections ?? [];
  let next = request;
  const sections = [];
  for (const [i, sec] of sent.entries()) {
    const blocks = [];
    for (const { data, perOption, ...b } of sec.blocks) {
      if (!isBuiltin(b.kind)) {
        blocks.push({ ...b, ...(data === undefined ? {} : { data }), ...(perOption ? { perOption } : {}) });
        continue;
      }
      blocks.push(b);
      if (data === undefined && !perOption) continue;
      const r = b.kind === 'comparison' ? withComparison(next, data, off) : withDiagram(next, perOption);
      if ('error' in r) return { error: `nextSections.sections.${i} (${b.kind}): ${r.error}` };
      next = r.request;
    }
    sections.push({ ...sec, blocks });
  }
  const more = entry.more ?? (request.more ?? []).filter((title) => !sent.some((s) => sameText(s.title, title)));
  const overview = [...(next.overview ?? []), ...sections];
  const parsed = StoredRequest.safeParse({ ...next, ...(overview.length ? { overview } : {}), more: more.length ? more : undefined });
  if (parsed.success) return { request: parsed.data };
  // named as the agent sent them
  const issues = parsed.error.issues.map((x) => (x.path[0] === 'overview' && typeof x.path[1] === 'number' && x.path[1] >= before ? { ...x, path: ['nextSections', 'sections', x.path[1] - before, ...x.path.slice(2)] } : x));
  return { error: formatIssues(issues).slice(0, 12).join('; ') };
}

/** Criteria with the scores of every option on the page. */
function withComparison(request: DecisionRequest, data: unknown, off: string[]): { request: DecisionRequest } | { error: string } {
  const r = EditedCriteria.safeParse(data);
  if (!r.success) return { error: `${formatIssues(r.error.issues, 'data').slice(0, 8).join('; ')}\nFormat: ${COMPARISON_DATA}` };
  const criteria = [...request.criteria];
  let { options } = request;
  for (const { id, scores, ...x } of r.data) {
    const stray = Object.keys(scores).find((o) => !options.some((y) => y.id === o));
    if (stray) return { error: `"${stray}" is not an option id (${options.map((o) => o.id).join(', ')})` };
    const i = criteria.findIndex((c) => (id && c.id === id) || sameText(c.name, x.name));
    const missing = i < 0 ? options.filter((o) => !scores[o.id] && !off.includes(o.id)).map((o) => o.id) : [];
    if (missing.length) return { error: `"${x.name}": score every option, missing ${missing.join(', ')}` };
    // the weight of one that is already there may be the developer's
    const c = { ...(criteria[i] ?? { id: id ?? freeId('c1', criteria), weight: 3 }), ...Object.fromEntries(Object.entries(x).filter(([k, v]) => v !== undefined && !(k === 'weight' && i >= 0))) } as (typeof criteria)[number];
    if (i < 0) criteria.push(c);
    else criteria[i] = c;
    options = options.map((o) => (scores[o.id] ? { ...o, scores: [...o.scores.filter((s) => s.criterionId !== c.id), { criterionId: c.id, ...scores[o.id]! }] } : o));
  }
  return { request: { ...request, criteria, options } };
}

/** Today's graph and what each option changes in it. The whole request is checked after it. */
function withDiagram(request: DecisionRequest, perOption: Record<string, unknown> | undefined): { request: DecisionRequest } | { error: string } {
  if (!perOption) return { error: 'send perOption: {"today":{"nodes","edges"},"<optionId>":{what changes}}' };
  const { today, ...views } = perOption;
  const stray = Object.keys(views).find((id) => !request.options.some((o) => o.id === id));
  if (stray) return { error: `"${stray}" is not an option id (or "today")` };
  return {
    request: {
      ...request,
      ...(today === undefined ? {} : { currentTopology: today }),
      options: request.options.map((o) => (views[o.id] === undefined ? o : { ...o, topology: views[o.id] })),
    } as DecisionRequest,
  };
}
