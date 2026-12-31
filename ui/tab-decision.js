// reasonBoard: what a Component focus page is about, when it is no longer the main decision (src/tab-decision.ts).
// Its options drawn on that component, as one of the main options has it; their pros and cons; the blocks that the agent
// chose to assess them; the comparison; and, in the bar, what to do with one: apply it in the project now, or save it as part of the main options. The main decision stays
// open, on its own page.
// While it is about the main options, the bar is for what was changed in them here: save it in one of them or in all, or discard it.
// SECURITY: all of it was written by an LLM: text nodes only, never HTML.
import { h, api, pageUrl, decisionId, prosCons, scoreChip, queuedHint, enhanceRefs, helpLink, withHelp } from './shared.js';
import { tr, serverText } from './i18n.js';
import { blockEl, comingSections, drawBlock, redrawEdited, setBlocksPage, tabbedBlock } from './items.js';
import { previewBlock, updatePreview } from './preview.js';

const dots = () => h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
/** "Fraunces, as in Editorial" */
export const nameAs = (name, base) => (base ? tr('tab.as', { name, option: base }) : name);
/** Which main options have it: "in all main options". `names`: "all", or a list of them. */
export const inOptions = (names) => (names === 'all' ? tr('tab.in.all') : names.length ? tr('tab.in.some', { options: names.join(', ') }) : tr('tab.in.none'));

/** The list of main options to save something in, and its button beside it, each with its help link. */
const scopeSelect = (onPick) => h('select', { class: 'scope-select', 'aria-label': tr('tab.scope'), onchange: (e) => onPick(e.target.value) });
const scopeGroup = (select, button, { list, act, look }) => h('div', { class: 'bar-group' }, h('span', { class: 'bar-label', 'aria-hidden': 'true' }, tr('tab.scope')), h('div', { class: 'bar-pair' }, withHelp(select, list, 'scope-dock'), withHelp(button, act, `btn ${look} tab-save`)));

/**
 * @param {object} o
 * @param {string} o.focusId
 * @param {() => Promise<void>} o.refresh - fetch the snapshot again
 * @param {(status: string) => void} o.onClosed
 * @param {(optionId: string, tab: { focusId: string, id: string }) => Promise<string | null>} o.decide - make the main
 *   decision from here; resolves to what went wrong
 */
export function createTabDecision({ focusId, refresh, onClosed, decide }) {
  let focus = null;
  let data = null;
  let about = null;
  let base = null; // the main option it is seen in; kept while it can be
  let aboutId = null;
  const picked = {}; // decision of the tab -> the option chosen in the bar
  const scopes = {}; // decision of the tab -> the main option to save it in, or 'all'
  let busy = false;
  let closed = false;
  const blockTabs = new Map(); // block -> the tab it shows
  let follows = []; // blocks with a tab per option: { at, keys, draw }, to follow the choice in the bar
  let blocksOf = null; // the decision whose blocks are on the page, and what each section had: { id, names, shape }
  let drawn = {}; // what each part shows: the same again is not drawn again

  // ---------- on the page ----------
  const tabButtons = h('div', { class: 'pv-group', role: 'group', 'aria-label': tr('tab.switch') });
  const tabs = h('div', { class: 'tab-about', hidden: true }, tabButtons, helpLink('switch'));
  const news = h('div', { class: 'tab-news', role: 'status', hidden: true });
  const bases = h('div', { class: 'tab-bases' });
  const mockups = h('div');
  const cards = h('div', { class: 'options tab-options' });
  const blocks = h('div', { class: 'tab-blocks', hidden: true });
  const table = h('section', { class: 'block', hidden: true });
  setBlocksPage({ kind: 'tab', id: null }); // none yet
  const body = h('div', { class: 'tab-decision' }, bases, mockups, cards, blocks, table);
  const error = h('p', { class: 'bar-error', role: 'alert', hidden: true });

  // ---------- in the bar ----------
  const choice = h('select', { id: 'tab-choice', class: 'choice-select', onchange: () => pick(choice.value || null) });
  const scope = scopeSelect((to) => {
    scopes[about.id] = to;
    drawBar();
  });
  const save = h('button', { type: 'button', onclick: () => act({ action: 'save', id: about.id, optionId: picked[about.id], in: saveIn() }) });
  const submit = h('button', { type: 'button', class: 'btn btn-primary tab-submit', onclick: () => act({ action: 'choose', id: about.id, optionId: picked[about.id], in: savedNow(picked[about.id])?.in ?? 'all', base }) });
  const help = h('span');
  const needs = h('div', { class: 'tab-needs', role: 'alert', hidden: true }); // what they chose needs a main option: right above the button they pressed
  const state = h('div', { class: 'tab-state-bar', role: 'status', hidden: true }); // being applied, applied, saved
  const read = {}; // decision of the tab -> what it had applied and saved when that message was closed
  const controls = h(
    'div',
    { class: 'bar-inner tab-bar' },
    h('p', { class: 'bar-help' }, h('strong', { class: 'bar-help-step' }, tr('tab.bar.step')), ' ', help),
    // each button beside the list it goes by
    h('div', { class: 'bar-groups' }, h('div', { class: 'bar-group bar-choice' }, h('label', { class: 'bar-label', for: 'tab-choice' }, tr('tab.bar.choice')), h('div', { class: 'bar-pair' }, h('div', { class: 'choice-dock' }, choice), submit)), scopeGroup(scope, save, { list: 'scope', act: 'save', look: 'btn-plain' })),
    error
  );
  const bar = h('div', { class: 'tab-dock' }, needs, state, controls);

  // ---------- what was changed here in the main options ----------
  let draftTo = 'all'; // the main option it is saved in, or all that changed
  const draftScope = scopeSelect((to) => (draftTo = to));
  const draftHelp = h('span');
  const draftError = h('p', { class: 'bar-error', role: 'alert', hidden: true });
  const discard = h('button', { type: 'button', class: 'btn btn-plain draft-discard', onclick: () => act({ action: 'discard-draft' }) }, tr('draft.discard'));
  const keep = h('button', { type: 'button', onclick: () => act({ action: 'save-draft', in: draftTo === 'all' ? 'all' : [draftTo] }) }, tr('tab.save'));
  const draftBar = h(
    'div',
    { class: 'tab-dock' },
    h('div', { class: 'bar-inner tab-bar' }, h('p', { class: 'bar-help' }, h('strong', { class: 'bar-help-step' }, tr('tab.bar.step')), ' ', draftHelp), h('div', { class: 'bar-groups draft-groups' }, scopeGroup(draftScope, keep, { list: 'draft', act: 'draft', look: 'btn-primary' }), discard), draftError)
  );
  function drawDraft() {
    const ids = Object.keys(focus.drafts);
    if (!ids.includes(draftTo)) draftTo = 'all'; // also once it is saved: the next change starts again
    if (!ids.length) return;
    draftHelp.textContent = tr(ids.length > 1 ? 'draft.help' : 'draft.help.one');
    discard.disabled = keep.disabled = busy || closed;
    drawScope('draft', draftScope, ids, draftTo, busy || closed);
  }

  const optionName = (id) => data.request.options.find((o) => o.id === id)?.name ?? null;
  const baseName = (id) => (id === 'today' ? tr('today') : optionName(id));
  const status = () => about.choice?.status;
  const isWorking = () => status() === 'working';

  /** Something the developer does here: the agent hears of it if it has something to do. */
  async function act(body) {
    if (busy || closed) return;
    const wrong = body.action.endsWith('-draft') ? draftError : error;
    busy = true;
    wrong.hidden = true;
    drawBar();
    try {
      const r = await api('/tab', { method: 'POST', body: JSON.stringify({ focusId, do: body }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 404 || (r.status === 409 && j.status)) return onClosed(j.status ?? 'expired');
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      await refresh();
    } catch (e) {
      wrong.textContent = tr('tab.error', { error: serverText(e.message ?? e) });
      wrong.hidden = false;
      if (!about && wrong === error) showNews(h('p', { class: 'bar-error' }, error.textContent), 'error');
    } finally {
      busy = false;
      drawBar();
    }
  }
  /** Take all of the main option that the choice needs: that is the main decision, and the page closes. */
  async function applyWhole(main) {
    if (busy || closed) return;
    busy = true;
    error.hidden = true;
    drawBar();
    const wrong = await decide(main.id, { focusId, id: about.id });
    busy = false;
    if (closed) return;
    error.textContent = wrong ?? '';
    error.hidden = !wrong;
    drawBar();
  }
  /** Where it goes: the main option in the list as well as the ones that have it already, or all of them. */
  function saveIn() {
    const to = scopes[about.id];
    const now = savedNow(picked[about.id])?.in;
    return to === 'all' ? to : [...new Set([...(Array.isArray(now) ? now : []), to])];
  }
  const savedNow = (optionId) => about.saved.find((s) => s.optionId === optionId);
  function pick(optionId) {
    picked[about.id] = optionId;
    scopes[about.id] = placeOf(savedNow(optionId)?.in);
    for (const x of follows) if (x.keys.includes(optionId)) x.draw(optionId);
    drawBar();
  }
  /** What the list shows for where something is saved. */
  const placeOf = (saved) => (Array.isArray(saved) ? (saved.at(-1) ?? 'all') : 'all');

  function redraw(part, key, draw) {
    const now = JSON.stringify(key);
    if (drawn[part] === now) return;
    drawn[part] = now;
    draw();
  }

  /** The main options, or one of the decisions of this tab. */
  function drawTabs() {
    redraw('tabs', [focus.decisions, about?.id, closed], () => {
      tabs.hidden = !focus.decisions.length;
      const button = (id, text) =>
        h('button', { type: 'button', class: 'pv-btn', disabled: closed, 'aria-pressed': String((about?.id ?? null) === id), onclick: () => act({ action: 'show', id }) }, text);
      tabButtons.replaceChildren(button(null, tr('tab.main')), ...focus.decisions.map((x) => button(x.id, x.title)));
    });
  }

  function showNews(content, key, kind = '') {
    redraw('news', [key, kind], () => {
      news.hidden = !content;
      news.className = `tab-news ${kind}`;
      news.replaceChildren(...[content].flat().filter(Boolean));
    });
  }
  /** Right above the bar, by the buttons it is about. */
  function showState(content, key, kind = '') {
    redraw('state', [key, kind], () => {
      state.hidden = !content;
      state.className = `tab-state-bar ${kind}`;
      state.replaceChildren(...(content ? [h('div', { class: 'tab-state-inner' }, content)] : []));
      if (content) void enhanceRefs(state); // its files, as links to the editor
    });
  }
  /** What is part of the main options from here, with a way to take it out. What is applied is in the code: that changes by asking the agent. */
  const savedLines = () =>
    about.saved.map((s) =>
      h(
        'p',
        { class: 'tab-saved' },
        h('span', {}, h('strong', {}, tr('tab.part.saved', { choice: s.name })), ' ', about.scope.length ? inOptions(s.in === 'all' ? s.in : s.in.map(optionName).filter(Boolean)) : ''),
        s.changed ? h('span', { class: 'hint' }, tr('tab.saved.changed')) : null,
        h('button', { type: 'button', class: 'linkbtn tab-drop', 'aria-label': tr('tab.drop.name', { choice: s.name }), onclick: () => act({ action: 'drop', id: about.id, optionId: s.optionId }) }, tr('tab.drop'))
      )
    );
  /** The options of another decision are on their way. */
  function drawNews() {
    if (closed || !focus.preparing) return showNews(null, null);
    const away = data.agentAway ? queuedHint(data.agentSilent) : null;
    showNews(h('p', {}, dots(), away ?? tr('tab.preparing', { subject: focus.preparing })), [focus.preparing, away]);
  }
  /**
   * How the choice is going, and what is saved. Once done, OK closes it (the bar is always there, and this takes room from
   * the mockups) until something else is applied or saved. What is saved can also be taken out on the main page.
   */
  function drawState(asking) {
    if (closed || asking) return showState(null, null); // asked about in the same place
    const c = about.choice;
    const going = c?.status === 'queued' || c?.status === 'working';
    const applied = c?.status === 'applied' ? c : null;
    const done = JSON.stringify([applied, about.saved]);
    if (read[about.id] !== done) delete read[about.id]; // said again, also if it goes back to how it was
    const isRead = about.id in read;
    const saved = isRead ? [] : savedLines();
    if (!going && (isRead || (!applied && !saved.length))) return showState(null, null);
    const away = data.agentAway ? queuedHint(data.agentSilent) : null;
    const what = c && nameAs(c.name, c.base === 'today' ? null : c.baseName);
    const says = [];
    if (going) says.push(h('p', {}, dots(), (c.status === 'queued' && away) || tr(c.status === 'queued' ? 'tab.queued' : 'tab.working', { choice: what })));
    if (applied && !isRead) {
      says.push(h('p', {}, h('strong', {}, `✓ ${tr('tab.applied', { choice: what })}`)));
      if (c.files.length) says.push(h('p', { class: 'tab-files' }, tr('tab.files'), ' ', ...c.files.flatMap((f, i) => [i ? ', ' : '', h('code', {}, f)])));
      if (c.note) says.push(h('p', {}, c.note));
      if (c.changed) says.push(h('p', { class: 'tab-changed' }, tr('tab.changed')));
    }
    says.push(...saved);
    const some = saved.length && !about.saved.some((s) => s.in === 'all'); // what is applied is in every option
    if (!going || saved.length) says.push(h('p', { class: 'hint' }, tr('tab.open'), ...(some ? [' ', tr('tab.wins')] : [])));
    const ok = () => {
      read[about.id] = done;
      drawBar();
      choice.focus(); // the button is gone
    };
    showState(
      [h('div', { class: 'tab-state-text' }, says), going ? null : h('button', { type: 'button', class: 'btn btn-plain tab-ok', onclick: ok }, tr('tab.ok'))],
      [about.id, c, isRead, away, about.saved, data.request.options.map((o) => o.name)],
      going ? '' : 'ok'
    );
  }

  /** The choice in the bar can't be applied alone: only what it needs of the main option, or all of it. */
  function drawNeeds() {
    const c = about.choice;
    const shown = !closed && c?.status === 'blocked' && !c.changed && picked[about.id] === c.optionId && base === c.base;
    redraw('needs', [shown && [about.id, c], busy], () => {
      needs.hidden = !shown;
      if (!shown) return void needs.replaceChildren();
      const { main, least } = c;
      const way = (button, ...says) => h('div', { class: 'tab-way' }, button, h('p', {}, ...says));
      const kind = (first) => `btn ${first ? 'btn-primary' : 'btn-plain'}`;
      needs.replaceChildren(
        h(
          'div',
          { class: 'tab-needs-inner' },
          h('p', {}, h('strong', {}, main ? tr('tab.needs', { choice: c.name, option: main.name }) : tr('tab.blocked', { choice: c.name })), ' ', c.reason),
          h(
            'div',
            { class: 'tab-needs-ways' },
            least ? way(h('button', { type: 'button', class: `${kind(true)} tab-least`, disabled: busy, onclick: () => act({ action: 'least', id: about.id }) }, tr('tab.least')), least, ' ', tr('tab.open')) : null,
            main
              ? way(h('button', { type: 'button', class: `${kind(!least)} tab-whole`, disabled: busy, onclick: () => applyWhole(main) }, tr('tab.whole', { option: main.name })), least ? '' : `${tr('tab.least.none')} `, tr('tab.whole.what', { choice: c.name }))
              : way(h('a', { class: kind(!least), href: pageUrl(), target: `reasonboard-decision-${decisionId}` }, tr('tab.blocked.main')))
          ),
          h('p', { class: 'hint' }, tr('tab.blocked.other'))
        )
      );
    });
    return shown;
  }

  /** Which main option the component is seen as in: the change is carried out as it is there. */
  function drawBases() {
    const ids = Object.keys(about.bases);
    redraw('bases', [ids, base, data.request.options.map((o) => o.name)], () => {
      bases.hidden = ids.length < 2;
      bases.replaceChildren(
        h('span', { class: 'bar-label' }, tr('tab.bases')),
        h('div', { class: 'pv-group', role: 'group', 'aria-label': tr('tab.bases') }, ids.map((id) => h('button', { type: 'button', class: 'pv-btn', 'aria-pressed': String(id === base), onclick: () => ((base = id), draw()) }, baseName(id)))),
        helpLink('base')
      );
    });
  }

  function drawMockups() {
    const { revs, state, n, rev, ...look } = about.bases[base];
    const one = (src, r) => ({ ...look, note: undefined, rev: r, src });
    const list = [{ id: 'now', name: tr('tab.now') }, ...about.options];
    const block = {
      kind: 'preview',
      perOption: { now: one({ at: `${about.id}@${base}`, tab: 'now' }, rev), ...Object.fromEntries(about.options.map((o) => [o.id, one({ at: `${about.id}@${base}`, tab: o.id }, revs[o.id])])) },
    };
    const cut = Object.fromEntries(list.map(({ id, font }) => [id, { status: 'there', state, n, checkFont: !!font }]));
    const names = JSON.stringify([about.id, list.map((x) => [x.id, x.name])]);
    const old = mockups.firstChild;
    if (old && drawn.names === names && updatePreview(old, block, cut)) return;
    drawn.names = names;
    const el = previewBlock(block, focus.block, list, cut);
    mockups.replaceChildren(...(el ? [blockEl({ ...block, title: null }, el, focus.block)] : []));
  }

  function drawCards() {
    const chosen = picked[about.id] ?? null;
    redraw('cards', [about.options, about.recommendation, chosen], () => {
      const rec = about.recommendation;
      cards.replaceChildren(
        ...about.options.map((o) =>
          h(
            'article',
            { class: `card${o.id === chosen ? ' is-selected' : ''}`, 'data-id': o.id },
            h('header', { class: 'card-top' }, h('h3', {}, o.name), rec?.optionId === o.id ? h('span', { class: 'tag-rec' }, tr('card.recommended')) : null),
            h('p', { class: 'summary' }, o.summary),
            rec?.optionId === o.id ? h('p', { class: 'tab-why' }, rec.rationale) : null,
            o.pros.length || o.cons.length ? h('div', { class: 'pc' }, prosCons(o)) : null
          )
        )
      );
    });
  }

  // ---------- the blocks that assess these options ----------
  function drawTabBlock(b, section, block) {
    const at = `tab:${about.id}/${section}.${block}`;
    if (!b.perOption) return blockEl(b, drawBlock(b, b.data, { section, block }), at);
    const tabs = tabbedBlock(b, { section, block }, {
      names: new Map(about.options.map((o) => [o.id, o.name])),
      today: tr('tab.now'),
      first: blockTabs.get(at),
      chosen: () => picked[about.id] ?? null,
      onTab: (tab) => blockTabs.set(at, tab),
    });
    follows = [...follows.filter((x) => x.at !== at), { at, keys: tabs.keys, draw: tabs.draw }];
    return blockEl(b, tabs.el, at);
  }
  function blockSection(sec, i) {
    const id = `tb${i + 1}`;
    const items = sec.blocks.map((b, j) => drawTabBlock(b, i, j));
    return h(
      'section',
      { class: 'block dsec', id, 'aria-labelledby': `${id}-h`, 'data-title': sec.title },
      h('header', { class: 'block-head' }, h('h2', { id: `${id}-h` }, sec.title)),
      h('div', { class: `dgrid n${items.length}` }, items)
    );
  }
  /** They come after the options, and more of them when the developer asks: what they are reading stays as it is. */
  function drawBlocks() {
    const { id, sections, coming } = about;
    const shape = sections.map((s) => s.blocks.map((b) => `${b.kind}${b.perOption ? '+' : ''}`).join());
    const names = about.options.map((o) => o.name).join('\n'); // what their tabs say
    const same = blocksOf?.id === id && blocksOf.names === names && blocksOf.shape.every((x, i) => x === shape[i]);
    const from = same ? blocksOf.shape.length : 0;
    if (!same) {
      setBlocksPage({ kind: 'tab', id });
      follows = [];
      blocks.replaceChildren();
    } else redrawEdited(sections, `tab:${id}`, 'tb', drawTabBlock);
    for (const el of blocks.querySelectorAll('.section-coming')) el.remove();
    const fresh = sections.slice(from).map((sec, i) => blockSection(sec, from + i));
    blocks.append(...fresh, ...comingSections(coming.map((title) => title || tr('tab.blocks')), tr('tab.blocks.coming')));
    if (same)
      fresh.forEach((el, i) => {
        el.classList.add('appear');
        el.style.setProperty('--i', String(i));
        el.addEventListener('animationend', () => el.classList.remove('appear'), { once: true });
      });
    blocksOf = { id, names, shape };
    blocks.hidden = !blocks.firstChild;
  }

  function drawTable() {
    redraw('table', [about.criteria, about.options.map((o) => o.name)], () => {
      const { criteria, options } = about;
      table.hidden = !criteria.length;
      const best = (c) => Math.max(0, ...Object.values(c.scores).map((x) => x.score));
      table.replaceChildren(
        h('header', { class: 'block-head' }, h('h2', {}, tr('matrix.title')), h('p', { class: 'hint' }, tr('tab.scores'))),
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'matrix' },
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, tr('matrix.criterion')), options.map((o) => h('th', { scope: 'col' }, o.name)))),
            h(
              'tbody',
              {},
              criteria.map((c) =>
                h(
                  'tr',
                  {},
                  h('th', { scope: 'row' }, c.name),
                  options.map(({ id }) => {
                    const s = c.scores[id];
                    return s ? h('td', { class: s.score === best(c) ? 'best' : null }, scoreChip(s.score), s.note ? h('span', { class: 'note' }, s.note) : null) : h('td', {}, h('span', { class: 'na' }, '–'));
                  })
                )
              )
            )
          )
        )
      );
    });
  }

  /** The main options to choose from, and all of them. With only one there is nothing to choose. */
  function drawScope(part, select, ids, now, off) {
    redraw(part, ids.map(optionName), () => select.replaceChildren(h('option', { value: 'all' }, tr('tab.scope.all')), ...ids.map((id) => h('option', { value: id }, optionName(id)))));
    select.value = now;
    select.disabled = off;
    select.closest('.bar-group').classList.toggle('is-alone', ids.length < 2);
  }

  function drawBar() {
    if (!about) return drawDraft();
    redraw('choices', [about.id, about.options.map((o) => o.name)], () =>
      choice.replaceChildren(h('option', { value: '' }, tr('bar.select')), ...about.options.map((o, i) => h('option', { value: o.id }, `${i + 1}. ${o.name}`)))
    );
    const id = about.options.some((o) => o.id === picked[about.id]) ? picked[about.id] : null;
    choice.value = id ?? '';
    const name = about.options.find((o) => o.id === id)?.name;
    const done = id && about.choice?.optionId === id && about.choice.base === base && !about.choice.changed && ['applied', 'queued', 'blocked'].includes(status());
    const now = id && savedNow(id);
    const isSaved = !!now && !now.changed && (scopes[about.id] === 'all' ? now.in === 'all' : now.in !== 'all' && now.in.includes(scopes[about.id]));
    const as = name && nameAs(name, base === 'today' ? null : baseName(base));
    const asked = drawNeeds();
    drawState(asked);
    const inProject = !!id && about.inProject === id; // every option has it already: there is nowhere to save it
    const says = [];
    if (!name) says.push(tr('tab.bar.help'));
    else if (inProject && done) says.push(tr('tab.bar.done', { choice: name }));
    else {
      if (!asked) says.push(h('strong', {}, tr('tab.submit')), ' ', tr('tab.bar.apply', { choice: as }), ' ');
      if (!inProject) says.push(h('strong', {}, tr('tab.save')), ' ', tr(about.scope.length > 1 ? 'tab.bar.save' : 'tab.bar.save.one'));
    }
    help.replaceChildren(...says);
    submit.textContent = isWorking() ? tr('tab.submit.working') : tr('tab.submit');
    save.textContent = isSaved ? tr('tab.save.done') : tr('tab.save');
    const off = busy || closed || isWorking();
    choice.disabled = off;
    submit.disabled = off || !id || !!done;
    save.disabled = off || !id || isSaved;
    drawScope('scope', scope, about.scope, scopes[about.id], off);
    save.closest('.bar-group').hidden = inProject;
    drawCards();
  }

  function draw() {
    drawTabs();
    drawNews();
    if (!about) return drawDraft();
    drawBases();
    drawMockups();
    redraw('blocks', [about.id, about.sections, about.coming, about.options.map((o) => o.name)], drawBlocks);
    drawTable();
    drawBar();
  }

  return {
    tabs,
    news,
    body,
    bar,
    draftBar,
    act,
    /** The main option it is seen in, for the agent: what "this" is when they write. */
    get base() {
      return about ? base : null;
    },
    update(snap, f) {
      data = snap;
      focus = f;
      about = f.about;
      if (about) {
        if (aboutId !== about.id) base = about.choice?.base ?? about.base;
        if (!about.bases[base]) base = about.base;
        if (!(about.id in picked)) picked[about.id] = about.choice?.optionId ?? about.saved.at(-1)?.optionId ?? null;
        scopes[about.id] ??= placeOf(savedNow(picked[about.id])?.in);
        if (!about.scope.includes(scopes[about.id])) scopes[about.id] = 'all'; // that option was removed
      }
      aboutId = about?.id ?? null;
      if (!about) {
        // off the page: drawn from the start when they come back
        blocksOf = null;
        delete drawn.blocks;
      }
      draw();
    },
    close() {
      closed = true;
      if (focus) draw();
    },
  };
}
