# MCP tools

reasonBoard exposes five tools. `request_decision` opens the view and returns its link at once, for the agent to write
in its chat. `wait_decision` and `continue_decision` **wait** while the developer is in the view, and all three return
the same kinds of result. `close_decision` records an answer
the developer gave in the agent's chat. `get_block_catalog` returns the block formats right away.

A wait lasts [up to 55 minutes](configuration.md#how-long-one-call-waits). Then it ends with "still waiting" and the agent calls
`wait_decision` again. Where the client allows less than 10 minutes, it ends with `away`, and the agent doesn't call again by itself. If a newer call waits on the same decision, it takes over from the
older one. Leaving the view
doesn't end it (unless `REASONBOARD_AWAY_GRACE_MS` is set): to talk to the agent in its chat, the developer presses
Esc, which the agent tells them before it starts waiting. After that it answers in the chat, ending each
reply with a line saying the view is paused, until they say "continue". See
[Answering in the chat](discussion.md#answering-in-the-chat).

Every tool is annotated as non-destructive and closed-world, and all but `close_decision` as read-only, for
clients that decide by that whether to ask first. Many ask anyway: see
[Allow reasonBoard's tools once](configuration.md#allow-reasonboards-tools-once).

## `get_block_catalog`

No input. Returns the formats of every block kind, hints on which blocks suit which kind of decision, and how
to compose the main page's `overview` and the deep dives (about 12,000 characters, some 3,000 tokens). The agent calls it only to send
`overview` in `request_decision` itself: when it [opens the page first](#the-page-in-parts), the result brings the formats. Keeping the formats out of the other tools' schemas keeps them out of the agent's context on every
turn. If the agent fetched the catalog in the last 30 minutes, the first deep-dive request of the decision
points back to it instead of repeating it.

## `request_decision`

Opens a decision in the developer's browser. The agent calls it by itself whenever its answer would compare
two or more engineering paths at more than a few short paragraphs (if it would write a table, or pros and
cons for each option); short, single-path answers stay in the chat. The server's MCP `instructions` say the
same. See [When the agent opens a view by itself](configuration.md#when-the-agent-opens-a-view-by-itself).

### Input

| Field | Required | Limits | Notes |
|---|---|---|---|
| `title` | yes | 1–120 chars | The decision as a **sentence, not a question** (a trailing `?` is rejected), e.g. "Choose the repository layout: monorepo or split" |
| `language` | no | language code, ≤ 35 chars | The language the developer writes in (`es`, `pt-BR`). The agent writes the view in it, and the page's own text follows when there is a catalog for it, else it's in English. Default: English. See [Languages](languages.md) |
| `context` | yes | 1–2000 chars | Markdown: the problem, constraints and facts from the codebase |
| `options` | yes | 2–6 | See below. Include the status quo when it's a real option. Designs of an entire view, or of a section that spans the window: at most 2 that change something, besides `today` in the preview. A preview in this call that breaks this is an error |
| `askedOptions` | no | 1–12 | How many options the developer asked for, only if they said a number. It lifts both limits of `options` |
| `criteria` | no | ≤ 8 asked for, 12 accepted | Decision drivers to score the options against |
| `topologyTitle` | no | ≤ 40 chars | What the diagram shows, e.g. "Service topology", "CI pipeline", "Module dependencies". Default: "Architecture" |
| `currentTopology` | no | | The diagram as it is today |
| `overview` | no | ≤ 6 sections, ≤ 8 blocks | The main page's visual sections, shown below the option cards, composed for this decision: see below |
| `more` | no | ≤ 6 titles, ≤ 40 chars each | The sections that come next: the page opens at once and says they are being prepared. See [The page in parts](#the-page-in-parts) |
| `recommendation` | no | | `{ optionId, rationale (≤ 400) }`: shown, never preselected |
| `projectRoot` | yes | absolute path, ≤ 500 chars | The project the agent researched: its working directory, or the folder the developer named if that's another repo. Deep dives read its file tree and current files, editor links open its files, and `files` paths are relative to it. It must be an existing folder, and not a drive root or the home folder itself. Required, so reasonBoard and the agent always look at the same project |

reasonBoard works for any area of software engineering, not only web apps: the diagram can be services, a CI
pipeline, firmware tasks, a data pipeline… and the [deep dives](#deep-dives) are composed from generic blocks.

**Option**

| Field | Limits | Notes |
|---|---|---|
| `id` | lowercase slug | e.g. `jotai`, `stay-zustand` |
| `name` | 1–60 chars | |
| `summary` | 1–300 chars | What choosing it means in practice |
| `pros`, `cons` | 1–6 each, ≤ 140 chars | |
| `effort`, `risk` | `low` / `medium` / `high` | |
| `reversibility` | `easy` / `moderate` / `hard` | |
| `scores` | one per criterion | `{ criterionId, score 1–5, note? (≤ 100) }` |
| `topology` | optional | How the diagram **changes** with this option (below) |

**Criterion:** `{ id, name (≤ 48), weight 1–5 (default 3), description? (≤ 120) }`

**Today's diagram (`currentTopology`):** `{ nodes (1–30), edges (≤ 60) }`

- Node: `{ id, label (≤ 48), kind }`. `kind` is a short free word shown on the box (`service`, `db`,
  `queue`, `lib`, `job`, `device`…, default `module`). `external` gets rounded corners.
- Edge: `{ from, to, label? (≤ 32) }`

**An option's diagram (`topology`) lists only what changes** compared with today:

| Field | Meaning |
|---|---|
| `nodes` | New nodes, or changed ones (same id as today) |
| `edges` | New connections |
| `removeNodes` | Ids of today's nodes that go away (their connections go with them) |
| `removeEdges` | `{ from, to }` of today's connections that go away |

reasonBoard builds the full graph for the page and marks each node added, modified, removed or unchanged. Without
`currentTopology`, `nodes` and `edges` are the whole graph. Sending changes instead of a full copy of today's
graph per option keeps the payload small: in a real session, the diagrams were 42% of the request.

**Overview:** sections that best compare **these** options, most important first, built from the
[block kinds](#block-kinds) (all but `files`, which is for deep dives).

```json
[
  { "title": "Before you start", "placement": "before", "blocks": [
    { "kind": "text", "data": { "tone": "warning", "markdown": "- Stop hand-editing ..." } } ] },
  { "title": "How the code is organised", "blocks": [
    { "kind": "tree", "perOption": { "today": { "items": [] }, "monorepo": { "items": [] } } } ] },
  { "title": "Repositories and CI", "blocks": [{ "kind": "diagram" }] },
  { "title": "A change to an endpoint", "blocks": [{ "kind": "sequence", "perOption": { "split-codegen": {}, "monorepo": {} } }] },
  { "title": "How they score", "blocks": [{ "kind": "comparison" }] }
]
```

- Each section has 1–3 blocks; 2–3 are shown side by side.
- A block is `{ kind, title?, data }` for **one block for all options** (a cost chart with a series per
  option, a note), or `{ kind, title?, perOption }` for **one per option, shown as tabs**. The keys of
  `perOption` are option ids, plus `"today"` for the current state. The tabs follow the option the
  developer selects.
- Two **built-ins** can be placed, each alone in its section: `{ "kind": "comparison" }` (the criteria
  matrix) and `{ "kind": "diagram" }` (the topology). The section title becomes their heading. A comparison
  that isn't placed comes after the agent's sections. A diagram that isn't placed is shown only when the agent sent
  no section below the cards: it leads with the visual for what you need to understand to choose. How data moves (state, caching,
  events): a graph per option, following the same action. What it's like to write: code per option, never setup code. How much: numbers.
- Sections go **below the option cards**. A section with `"placement": "before"` goes **above** them: it
  is for what applies whatever the developer picks (prerequisites, setup, warnings), so its blocks use
  `data` only (no `perOption`) and it can't hold a built-in. Comparisons always come after the cards. The
  page labels it **Applies to every option** above its title, so the title can say what the section is
  ("Before you start", "Prerequisites") and the text doesn't need to open with "whatever you choose".
- Without `overview`, the page shows the comparison and, if the agent sent one, the diagram.

### The page in parts

The developer sees nothing until the agent calls `request_decision`, so the agent is asked to call it early, with the title, the
context, the options (without scores or diagram) and its recommendation, and to name the sections that will follow in `more`:

```json
{ "title": "Choose the state manager", "context": "…", "options": [], "recommendation": {}, "more": ["How data moves", "Comparison"] }
```

The page opens with the option cards and a placeholder per section. The result gives the agent the block formats and asks for the
sections, which it sends one by one with [`continue_decision`](#continue_decision):

```json
{ "decisionId": "…", "nextSections": { "sections": [
  { "title": "Comparison", "blocks": [{ "kind": "comparison", "data": [
    { "name": "Cost", "weight": 4, "scores": { "jotai": { "score": 4, "note": "…" }, "stay-zustand": { "score": 5 } } } ] }] } ] } }
```

- Each section is added to the page without redrawing the rest. It isn't a revision.
- The comparison and the diagram bring their data here: `data` with the criteria and every option's scores, and `perOption` with today's
  graph and what each option changes in it.
- The developer can ask, choose or stop meanwhile. A question comes back to the agent together with what is left to send.
- Until every section is there, waiting returns a reminder instead. `"more": []` says that nothing else is coming.
- Sending everything in `request_decision`, without `more`, still works.

### Validation

The request is rejected before any browser opens if a cross-reference is broken: duplicate ids, a score that
points to an unknown criterion, an edge to a missing node, removing a node or edge that isn't in today's
diagram, a recommendation for an option that doesn't exist, or an overview block whose data doesn't fit its
kind (the error then includes the expected format). The agent gets an error that names each problem by path, for example
`recommendation.optionId: "redux" is not an option id`, so it can fix the payload and call again.

Full examples: [`examples/zustand-to-jotai.json`](../examples/zustand-to-jotai.json) (frontend state),
[`examples/monorepo-vs-split.json`](../examples/monorepo-vs-split.json) (repositories and CI) and
[`examples/product-card-design.json`](../examples/product-card-design.json) (the design of a UI component, with mockups) and [`examples/landing-view.json`](../examples/landing-view.json) (an entire view).

## `continue_decision`

Answers the developer's questions in an open decision, optionally revises the options, then waits again.
The agent calls it only after a result with status `question`.

| Field | Limits | Notes |
|---|---|---|
| `decisionId` | 16 hex chars | From the question result |
| `answers` | ≤ 12 | `{ threadId, answer (Markdown, ≤ 4000), topic? (≤ 60) }` |
| `revise.updateOptions` | ≤ 6 | **Patches** for existing options: `{ id, …only the fields that change }` |
| `revise.addOptions` | ≤ 4 | **New** options (at most 6 on the page, or `askedOptions` if it's more; the ones the developer removed don't count). Their tabs in the blocks that have one per option go in `editBlocks`, in the same call |
| `revise.recommendation` | | Only if the recommendation changed, or when the result asks for another because the developer removed that option |
| `revise.overview` | | Replaces the main page's overview |
| `revise.addOverview` | | Sections added at the end of the overview; what's there stays. For new UI asked for on the main page |
| `deepDives` | ≤ 6 | One page per requested option: see [Deep dives](#deep-dives) |
| `weighedOptions` | ≤ 6 | `{ requestId, optionId }` for an option the developer asked to weigh, added in the same call with `revise.addOptions`; or `{ requestId, reason (≤ 200) }` if it can't be an option, shown to the developer |
| `blockItems` | ≤ 20 | One entry the developer asked to add to a `metrics` or `risks` block: `{ requestId, item }`; `{ requestId, perOption }` if the block has tabs (a metric needs every option, a risk only those that carry it); or `{ requestId, reason (≤ 200) }` if it can't be added. The page adds it to the block, so the block isn't sent again. A criterion for the comparison (`requestId` starting with `c`) goes in `item`: `{ name, description?, weight, scores: { "<optionId>": { score, note? } } }`, with every option scored |
| `editBlocks` | ≤ 8 | A block to change in place, because a question asked for it: `{ threadId, block, kind, data }`, sent with the answer to that `threadId`. Without `threadId`, only to give an option added in this same call its tab (or, in the blocks of a Component focus page, any option that has none): `{ block, kind, perOption: { "<new optionId>": … } }`. `block` is the address from the question result (`decision/1.0`, `dive:<optionId>/0.1`, `tab:f1.1/0.0`, `comparison` or `diagram`); `kind` can't change. `data` is the whole block as it should be; with tabs, `perOption` has only the tabs that change. Optional: `title`, `sectionTitle` |
| `editElements` | ≤ 12 | One element of a mockup that the developer pointed at, changed alone: `{ threadId, ref, css?, html? }`; or the component of the tab they asked on, in one or more options: `{ threadId, focusId, perOption: { "<optionId>": { css?, html? } } }`. Sent with the answer to that `threadId`. Asked for on a Component focus page, it's a draft there until the developer saves it. `ref` is the number of the reference; `css` (≤ 4,000) is what goes inside its rule, with `&` for the element itself; `html` (≤ 12,000) is the whole element as it should be (`""` takes it out). Not in `today` |
| `nextSections` | ≤ 6 sections | The sections named in `more`: `{ sections?, more? }`. `more` is only needed if what is left isn't what the agent said. See [The page in parts](#the-page-in-parts) |
| `viewSections` | ≤ 4 | Sections of an entire view, the next ones or a new version of one: `{ block, perOption \| data, more?, leftOut?, threadId? }`. `more` names the sections still to come after these; `leftOut`, the ones that can't even be simulated |
| `focusViews` | ≤ 4 | The Component focus page of one component: `{ focusId \| threadId + ref, title?, perOption: { <tab>: { find? \| missing?, note? (≤ 160) } } }`. `find` is its opening tag in that option, when the server couldn't match it |
| `tabDecisions` | ≤ 4 | What a Component focus page is about, when it is [no longer the main decision](decision-view.md#a-decision-of-its-own): `{ focusId, threadId?, … }` with **one** of these. `ask` (≤ 80): what they seem to be focusing on now, to ask them (needs `threadId`). `title`, `options` (2–6: `{ id, name, summary, pros?, cons?, css?, html?, perOption? }`), `criteria?`, `recommendation?`, `styles?`: the options, after a yes; to change some later, only `options` with their `id` and what changes. `sections` (≤ 6, ≤ 8 blocks): the blocks that assess them, as in `overview`, with the tab's own option ids in `perOption` and without `preview`, `files`, `comparison` or `diagram`; best in the call after the options, whose `more` has the titles to come (`[]`: none). One with the title of another replaces it. `applied: { files, note? }`: their choice is done in the project. `blocked`: what the project is missing for it, which a main option brings, with `least?`: what adding only what it needs would be. The page then asks for one or the other |
| `partialDecisions` | ≤ 4 | One part of an option built before the decision, a [partial decision](decision-view.md#partial-decisions), sent with the answer to its `threadId`. A new one: `{ threadId, part (≤ 100), optionId?, applied? }`; without `applied: { files, note? (≤ 300) }`, the page asks the developer whether they want it in the project. One that is there: `{ threadId, id, … }` with **one** of `applied`, `blocked` (≤ 300, why it could not be done) or `undone: true` |
| `updatedMockups` | | `{ requestId, note? (≤ 300) }`: the mockups are [up to date with the code](#mockups-that-follow-the-code). Sent with the `editBlocks` that draw them again, or alone if nothing was different |
| `suggestedQuestions` | ≤ 4 | `{ requestId, questions (1–2, ≤ 160 chars each) }`: questions the developer might ask about what they pointed at with the context picker. Sent first, without research |

`topic` renames a topic marked *auto-named*. Topics the developer named themselves are never renamed.

The rules (all-or-nothing, answer every open question, only the developer removes options) are in [Discussion](discussion.md).

## `wait_decision`

Keeps waiting on an open decision. Input: `{ decisionId }`. The agent calls it after a `waiting` result, and
when the developer says "continue" (or asks to go back to the view) after Esc, a message in its chat or an
`away` result. Anything else they write is answered without waiting, ending with a line saying the view is
paused; their decision: it asks and calls `close_decision` instead. A choice made in
the view meanwhile, and questions asked there, come back at once. If a question it already received is still unanswered, it gets a reminder instead of a wait.

## `close_decision`

Records a decision the developer made in the agent's chat instead of the view, and closes the view. The
agent asks first ("Close the decision view and go with *X*?") and calls it only after the developer says yes.

| Field | Limits | Notes |
|---|---|---|
| `decisionId` | 16 hex chars | |
| `optionId` | an option id | The developer's choice. Exactly one of `optionId` and `declined` |
| `declined` | `true` | The developer declined to choose any option |
| `developerWords` | 1–500 chars | Their chat messages that made the choice and confirmed it, quoted. Kept with the outcome |
| `rationale` | ≤ 2000 chars | Their reasons, in their own words, if they gave any |

The first outcome wins: if the developer already clicked in the view, the result says so and nothing
changes. The view then shows **Decided in the terminal: *X***.

## Deep dives

When the developer clicks **Dive into**, the agent receives a deep-dive request. A deep-dive page is
**composed by the agent for that option**: a question about adopting a library and one about a monorepo get
different pages, and so can two options of the same decision. Each `deepDives` entry is the page:

```json
{ "optionId": "monorepo",
  "benefits": ["One PR per feature"],
  "sections": [
    { "title": "Repository layout", "blocks": [{ "kind": "tree", "data": { "items": [{ "path": "apps/web", "change": "added" }] } }] },
    { "title": "Pipeline", "blocks": [
      { "kind": "graph", "title": "CI and deploys", "data": { "nodes": [], "edges": [] } },
      { "kind": "metrics", "data": [{ "label": "CI time", "unit": "min", "today": 11, "after": 7, "better": "lower" }] }
    ] }
  ] }
```

- `benefits`: 1–6 chips, ≤ 60 chars. Required in the first part (see below).
- `sections`: 1–8, most important first. The first section leads the page.
- 1–3 blocks per section; 2–3 are shown side by side. At most 12 blocks in total, and one `files` block.
  The option's pros, cons and scores, which the page shows by itself, don't count.
- `add`: `true` adds these sections at the end of a deep dive already shown, instead of replacing it
  (benefits optional): for new UI the developer asks for on that deep dive. The limits count the whole page.
- `more`: `true` when more sections follow. The agent is asked to send **one short section with a
  single block** right away, from what it already knows (`"more": true`), then to read the code and send the rest in
  one more call without `more`. Each part adds its sections
  after the earlier ones, and the limits above count the whole page. A call with a part returns at once
  with a reminder of what's still to send (`sectionsSent`), so the agent carries on; the page shows the
  part right away (dive status `partial`).
- Each block is `{ kind, title?, data }`, and `data` is validated against its kind. Errors name the section,
  the block, its kind and the path, for example
  `deepDives[0].sections[1].blocks[0] (graph).data.edges.0.to: "zzz" is not a node id`, followed by the
  format of that kind, so the agent can fix it without looking anything up.

### Block kinds

Blocks are named after the **shape** of their data, not a topic, so they cover any area.

| Kind | Shows | Typical uses |
|---|---|---|
| `impact` | Diverging bars −2..+2 per dimension, one line each | Trade-offs. Rates the **project** after adopting the option, not a library it pulls in |
| `metrics` | Numbers today vs with this option, with the change | Latency, cost, build time, bundle/binary size, memory |
| `chart` | Grouped bars, 1–3 series | Cost at scale, throughput by load |
| `graph` | Boxes and arrows with changes marked | Data flow, dependencies, pipelines, deployment, state machines |
| `tree` | A hierarchy from slash paths | Repo layout, module tree, resources, config |
| `sequence` | Participants and messages over time | Request paths, auth, protocols, hand-offs |
| `entities` | Entity cards with fields, and relations | DB schemas, events, payloads, API resources |
| `table` | A table | Endpoints, compatibility, ownership, config |
| `timeline` | Phases in order, no durations | Order of the work |
| `risks` | Likelihood × impact matrix and mitigations | Risks, including the health of anything pulled in |
| `files` | Today's files from disk next to the agent's changes | The main files that change (≤ 4) |
| `code` | An illustrative snippet, optionally before/after | API usage, config, queries |
| `preview` | One UI component, or an entire view, as it is and as each option leaves it, in `perOption`. `today`: `{ width (40–1200, or "full" if it spans the window), css (≤ 400,000), states: [{ name, html (≤ 60,000), simulated? }] (1–4), leftOut?, note? }`, with the component's real markup and styles, [copied from its files](#code-copied-from-the-project). Each option: only what it changes, `{ change?: css, states?, note? }` (`{}` looks like today), or a whole mockup. Images and fonts by their path in the project (`public/hero.jpg`; also `/hero.jpg`, as the site serves it), up to 6 MB each and 40 per mockup; nothing from the web. `simulated: [{ name (≤ 40), why (≤ 120), warning? (≤ 400) }]` (≤ 8) lists what the agent recreated because the real one can't run or load here, and the page warns about it (`warning` is that warning in the language of the view, required when the page has [no text in it](languages.md)); `leftOut` names what couldn't even be simulated. An entire view goes in `sections: [{ name, html, css?, simulated? }]` (1–14) instead of `states`, with `more` (names of the ones to come, sent with `viewSections`) and `leftOut`; an option sends the sections it changes and, to drop, add or move some, `order`. States aren't screen sizes: the page has a switch. No scripts, event handlers or `className`; the dark theme goes under `.dark` | Only when the choice is how a component or a view looks |
| `wireframes` | 1–3 example screens, before/after | Only when users would see something different |
| `steps` | Ordered flows, one tab each | User journeys, runbooks, release procedures |
| `areas` | Which parts of the codebase change, and how much | Code impact |
| `text` | A short note | Anything that fits no other block |

The data format of each kind is in [`src/blocks.ts`](../src/blocks.ts). The agent gets it in the question
result, not in the tool schema (see [Token budget](#token-budget)).

**`files` in detail:** `[{ path, status, from?, hunks?, content?, note? }]`, at most 4. `status` is `new`,
`edited`, `moved`, `moved-edited` or `removed`. Paths are relative to the decision's project root (`projectRoot`) with forward slashes,
and `..` is rejected. `from` is required for moved files. **Edited and moved-edited** files take `hunks`:
`{ startLine, endLine, label?, content }`, 1–3 per file, where lines `startLine..endLine` (1-based, inclusive)
of the **current** file become `content` (≤ 60 lines; `""` deletes them). `endLine = startLine − 1` inserts
without replacing. Hunks must be in file order and must not overlap. **New** files take `content`: only the
main part, ≤ 80 lines. **Never send the current version:** reasonBoard reads it from disk.

### Mockups that follow the code

The server remembers a fingerprint of each file that a `preview` copies from. A mockup written out by hand can name its files too: `"sources": ["src/theme.ts"]` next to its `css`. Only the names and the fingerprints are kept, not the files.

- **After something is applied** (`tabDecisions` or `partialDecisions` with `applied`), or when the developer presses **Update mockups** and a file is different, the result has **MOCKUPS TO BRING UP TO DATE** with a `requestId`, the files that changed, and the current markup of the options that hold their own copy of a part.
- The agent reads those files and sends `today` again with `editBlocks` (no `threadId` needed), plus any option that no longer fits, and `updatedMockups` with that `requestId`. The options that only hold a `change` follow on their own.
- If the code changes again meanwhile, that request goes on under a new `requestId`.
- Comparing happens only when the developer presses the button. It reads those files once, and nothing is watched.

### Code copied from the project

In a `preview`, `html`, `css` and `change` can be text or a **piece**: which file and lines to copy. reasonBoard reads them, so the agent
doesn't write out code that already exists, and the mockup is exact. A list of pieces and text works too.

```json
{ "width": 320,
  "css": [{ "file": "src/styles/tokens.css" }, { "file": "src/Card.module.css" }],
  "states": [{ "name": "Default", "html": { "file": "src/Card.tsx", "lines": [12, 40],
    "put": { "{product.name}": "Trail runner 2", "{tags.map(": "<li>New</li>", "<Button": "<button class=\"btn\">Add</button>" } } }] }
```

- **Nothing of the project runs.** The markup of JSX, Svelte, Vue, Astro and HTML files is adapted to plain HTML: `className`, CSS modules, `style={{…}}`,
  imported images and links are translated; handlers, scripts and comments are dropped.
- **`put`** says what the rest is in the page: expressions, loops and components. A key can be just the start of one, and stands for all of it.
  `""` leaves it out, and `true` keeps only what is inside (a condition that holds, a wrapper). If any is missing, the error lists them all.
- **`lines`** are whole elements, first and last included. Without them, the whole file is used: a stylesheet, or the `<style>` of a component file.
- **Stylesheets** bring the ones they import. What comes from the web is left out. Tailwind and Sass aren't CSS until they are built: the error names
  the built stylesheets it finds.
- Files are read like those of a [deep dive](#deep-dives): only inside the project, and never those that hold secrets.

## Token budget

Every token in the tool schemas is in the agent's context on every turn while reasonBoard is connected, so:

- **Schema descriptions are one line.** Detailed guidance travels in the `question` results, only when it's
  needed.
- **The block catalog is a separate tool,** `get_block_catalog`. If it wasn't called recently, the catalog comes with the first
  request for the rest of the page, or for a deep dive.
  Later requests point back to it, reminders repeat none of it, and a validation error carries the format
  of the kind that failed.
- **Formats are told once:** `continue_decision` points to the option and section formats in `request_decision` instead of repeating them. What the agent
  sends is still checked in full.
- **A mockup's code is copied by reasonBoard,** [from the project's files](#code-copied-from-the-project).
- **Option diagrams are changes** to today's, and **revisions are patches**, so the agent writes less.
- **The tool descriptions ask for narrow research**: grep and read only the code the decision touches.

## No time estimates

The agent is told, in the tool descriptions, the catalog and every question and deep-dive request, never
to estimate how long the work takes: no hours, days, weeks, sprints or dates, in answers or on the pages.
`effort` is a relative size (low / medium / high), and the `timeline` block is an order of phases with no
durations. Measured durations, like build time or latency in `metrics`, are fine.

The tools' schemas and descriptions together are about 22,000 characters, some 5,500 tokens. The server instructions add about
1,700 characters, some 400 tokens.

## Results

`request_decision`, `continue_decision`, `wait_decision` and `close_decision` return text for the agent.
Structured output is planned.

| Status | What the agent is told |
|---|---|
| `question` | The questions (each with its `threadId` and topic, inside `<developer-question>` tags, followed by what its `Reference: #N` lines point at, in `<pointed ref="#N">` tags), the options to weigh (each with its `requestId`, inside `<developer-option>` tags), the metrics and risks to add (each with its `requestId`, its block, and the text inside `<developer-item>` tags), the criteria to add (inside `<developer-criterion>` tags), what the developer removed (options included) and the weights they changed since the last time, another recommendation if they removed the recommended option, the requested deep dives and/or the picks to suggest questions for (each with its `requestId`, inside `<pointed>` tags), plus instructions for answering with `continue_decision` |
| `waiting` | From `request_decision`, always first unless something already happened: the view is open; write its link in the chat, then call `wait_decision`. After that: the developer is still in the view: call `wait_decision`, unless they wrote in chat meanwhile and the agent hasn't answered yet (then the view is paused: see `away`) |
| `away` | The developer never looked at the view (the result then carries the link), left it with `REASONBOARD_AWAY_GRACE_MS` set, or the client doesn't let a call wait 10 minutes and the time it allows is over. End the turn with the paused line; when they write: "continue" → `wait_decision`; their decision → ask before `close_decision`; anything else → answer it, end with the paused line, don't wait. An older call also gets it when a newer one takes over: there is nothing to do then, the newer one brings the answer |
| `decided` | The chosen option, the developer's reason if they gave one (in the bar or in chat, inside `<developer-reason>` tags), how many discussion topics were held, and how to [record the decision](decision-view.md#decision-record) in the project, with the chosen option's pros, cons and main criteria as the view last showed them (`src/record.ts`). Last, to [ask before building](decision-view.md#before-building) if the choice changes the project. A choice made in the view: start the reply with one line saying it got it and the view is closed. A choice made in chat says so |
| `cancelled` | The developer declined in chat (`close_decision` with `declined`). No decision was made: ask them how to proceed, do not assume an option |
| `stopped` | Stop working on the task, do not make the changes, do not retry; say in one line that it stopped and the view is closed, then end the turn |
| `timeout` | Only with `REASONBOARD_TIMEOUT_MS`: no decision was made |

Cancelling the agent's call (Esc) no longer ends the decision: the view stays open, and a click there is
picked up by the next `wait_decision`.

Errors come back with `isError: true` and a message the agent can act on, for example an unknown
`decisionId`, an invalid revision, or "answer the open questions first".

## Progress notifications

If the client sends a `progressToken`, reasonBoard sends `notifications/progress`: one, with the decision URL, as a fallback if the browser didn't open. In OpenCode and Claude Code, which end a call after 60 seconds and 30 minutes of silence, others follow while the agent waits, [every 45 seconds and every 22.5 minutes](configuration.md#how-long-one-call-waits).
