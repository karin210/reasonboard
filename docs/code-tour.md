# Code tour: reasonBoard, following the developer's journey

A reading roadmap for the whole codebase, in the order things happen to a developer: install and connect
the server, the agent calls it, the page opens, the first question, answers, deep dives, the choice, and
the clean-up. Each stop lists **what to read** (file and line), **what happens**, and a **check** you can
run to see it for yourself.

Line numbers match the code as of this tour's last update; they drift as the code changes, so search for the function name if
a line doesn't match. For the big picture first, read [How it works](how-it-works.md).

## The map

```
Agent (Claude Code, OpenCode)                 Browser tabs
   │ JSON-RPC over stdin/stdout                  │ HTTP on 127.0.0.1:<random port>
   ▼                                             ▼
src/index.ts  ── tools ──►  src/handoff.ts ──► src/http.ts ──► ui/index.html + ui/app.js   (main page)
                                 │                 │           ui/dive.html  + ui/dive.js  (deep dives)
                                 ▼                 ▼           ui/panel.js  (discussion, every page)
                            src/store.ts ◄─────────┘           ui/blocks.js (block renderers)
                     (decisions, threads, dives)               ui/shared.js (DOM, API, diagrams, links)
                                                               ui/export.js (sections as images)
                                                               ui/zoom.js   (diagram size and zoom)
                                                               ui/picker.js (point at the page, quote it)
                                                               ui/decision-bar.js (choose and confirm, every page)
                                                               ui/items.js  (metrics and risks the developer adds)
                                                               ui/matrix.js (the comparison, weights and totals)
                                                               ui/preview.js (mockups of a component or a view)
                                                               ui/refresh.js (Update mockups, and how it is going)
                                                               ui/isolate.js (hides what isn't the element shown on its own)
                                                               ui/focus.js  (Component focus: one component on its own)
   command line: src/setup.ts, src/choose.ts, src/allow.ts (register reasonBoard in the coding agents)
   validation: src/schema.ts, src/blocks.ts, src/common.ts, src/preview.ts, src/markup.ts
   the developer's changes: src/options.ts (options removed) · src/items.ts (added metrics, risks, criteria) · src/edits.ts (blocks edited in place)
   after the decision: src/record.ts
   project access: src/files.ts · editor choice: src/editor.ts · browser: src/open.ts
```

| Folder | Role |
|---|---|
| `src/` | The MCP server, TypeScript, compiled to `dist/` by `npm run build` |
| `ui/` | The pages: plain HTML, CSS and JavaScript modules, no build step, no framework |
| `scripts/` | Tests, the preview mode and a manual tool caller |
| `examples/` | Three complete `request_decision` payloads |

---

## Stage 1: installing and connecting

**The developer** runs `npx reasonboard setup` (or, from source, `npm install && npm run build`, then `node dist/index.js setup`) and starts a session in their agent.

| Read | What happens |
|---|---|
| [`package.json`](../package.json) | Three dependencies only: the MCP server SDK, zod, and `jsonc-parser` (edits settings files without losing their comments). `build` runs `tsc`; `bin` points at `dist/index.js` |
| [`tsconfig.json`](../tsconfig.json) | Compiles `src/` to `dist/` as ES modules |
| [`src/index.ts:976`](../src/index.ts#L976) | The same file is the command line: `setup`, `allow` and `uninstall` run and exit; with no argument, it's the server |
| [`src/setup.ts:112`](../src/setup.ts#L112) | `setupCommand`: shows the plan (`planSetup`, L38), asks where to register ([`src/choose.ts:24`](../src/choose.ts#L24)) and, separately, to allow the tools, then `setup` (L65) does what was accepted. `launchCommand` (L10) picks how agents start reasonBoard: this copy's path when it runs from source, or `npx` when it was installed |
| [`src/allow.ts:285`](../src/allow.ts#L285) | `AGENTS`: for each of the eight agents, how to find it, register reasonBoard in it, write the rule, raise the time limit of its calls (`longerWait`), and take it all out. `allow` (L467) applies the rule |
| [`src/uninstall.ts:84`](../src/uninstall.ts#L84) | `uninstallCommand`: the reverse of `setup`. `planUninstall` (L25) looks for what is there, installed agent or not. `projectWithPackage` (L138) finds the project that still has the npm package, to say so at the end |
| [Configuration](configuration.md) | The same by hand, e.g. `claude mcp add … npx -y reasonboard` |
| [`src/index.ts:986`](../src/index.ts#L986) | `serveStdio(createServer)`: the agent starts reasonBoard as a child process and talks JSON-RPC over stdin/stdout |
| [`src/index.ts:24`](../src/index.ts#L24) | Why there's never a `console.log`: stdout **is** the protocol. Logs go to stderr |
| [`src/index.ts:72`](../src/index.ts#L72) | `INSTRUCTIONS`: when the agent opens a view by itself, sent as the MCP server instructions; the start of `request_decision`'s description repeats it for clients that only show tools |
| [`src/index.ts:94`](../src/index.ts#L94) | `createServer()` registers the five tools: `get_block_catalog` (L97), `request_decision` (L112), `continue_decision` (L160), `wait_decision` (L177), `close_decision` (L196) |
| [`src/schema.ts:212`](../src/schema.ts#L212), [`src/schema.ts:446`](../src/schema.ts#L446) | The zod schemas passed as `inputSchema`. The SDK turns them into the JSON Schema the agent sees in `tools/list`, so their `.describe()` texts are instructions the agent reads on every turn |

**Things to notice**
- reasonBoard never allows itself: only `setup` and `allow`, typed by the developer, touch an agent's settings.
- Nothing listens on the network yet. The HTTP server starts only with the first decision (stage 3).
- The tool descriptions are written to be short: see [Token budget](tools.md#token-budget).

**Check:** `node scripts/call.mjs --list` starts the server, does the MCP handshake and prints the five
tools with their schemas ([`scripts/call.mjs`](../scripts/call.mjs)).

---

## Stage 2: the agent decides to ask

**The developer** asks the agent something like "should we use jotai here?". The agent researches the
code and decides to hand the decision over.

| Read | What happens |
|---|---|
| [`src/index.ts:113`](../src/index.ts#L113) | The `request_decision` description: when to use it, research narrowly, diagrams as changes, no time estimates |
| [`src/index.ts:98`](../src/index.ts#L98) | `get_block_catalog`: the agent calls it first when it wants to compose the page. It records the time (`catalogFetchedAt`, L57) |
| [`src/blocks.ts:500`](../src/blocks.ts#L500) | `fullCatalogText()`: what the catalog returns, the overview rules, the deep-dive format, hints and every block format |
| [`src/blocks.ts:87`](../src/blocks.ts#L87) | `BLOCKS`: the 17 block kinds. Each has a zod `schema` (to validate) and a `spec` (what the agent is told) |
| [`src/blocks.ts:475`](../src/blocks.ts#L475) | `ARCHETYPES`: which blocks suit which kind of decision |
| [`src/blocks.ts:308`](../src/blocks.ts#L308) | `NO_TIME_ESTIMATES`: the rule repeated wherever the agent writes content |

**Check:** `echo {} > empty.json && node scripts/call.mjs empty.json get_block_catalog` prints the catalog.

---

## Stage 3: `request_decision` arrives and the page opens

**The agent** sends options, pros/cons, scores, a diagram and maybe an overview. **The developer** sees a
browser tab open.

### 3a. Validation, before anything opens

| Read | What happens |
|---|---|
| [`src/schema.ts:63`](../src/schema.ts#L63) | `OptionFields`: an option. `topology` is a **change** to today's diagram (`TopologyChange`, L36) |
| [`src/schema.ts:212`](../src/schema.ts#L212) | `DecisionRequest` and its `superRefine`: unique ids, scores pointing at real criteria, the recommendation pointing at a real option |
| [`src/schema.ts:95`](../src/schema.ts#L95) | `checkTopologies`: every option's changes must make sense against `currentTopology` |
| [`src/blocks.ts:411`](../src/blocks.ts#L411) | `checkOverview`: overview blocks, per-option keys, the built-ins, and each block's data against its kind (errors carry the expected format) |
| [`src/common.ts`](../src/common.ts) | Shared pieces: `Id`, `Change`, `checkGraph`, `RelPath`, `formatIssues` |

If anything is wrong the SDK returns the zod issues to the agent and **nothing opens**.

### 3b. Registering the decision and opening the browser

| Read | What happens |
|---|---|
| [`src/index.ts:141`](../src/index.ts#L141) | The handler. Marks the catalog as already sent if it was fetched in the last 30 minutes (`onReady`) |
| [`src/index.ts:37`](../src/index.ts#L37) | `waitOptions`: the abort signal (Esc in the agent), MCP progress notifications, how long this client lets a call wait (`waitSliceMs`), whether the agent calls again after that or pauses (`waitsAgain`), and how often to send a progress message so that it doesn't end the call (`signalMs`) |
| [`src/handoff.ts:143`](../src/handoff.ts#L143) | `prepareRequest`: finds the project, copies the code the mockups name, and makes every check. If anything fails, nothing opens |
| [`src/handoff.ts:166`](../src/handoff.ts#L166) | `runDecision`: create the decision, build the URL, open the browser, report the URL, wait. From the tool it doesn't wait (`sliceMs: 0`): it returns the link for the agent to write in its chat (`linkGiven`), and `wait_decision` does the waiting |
| [`src/store.ts:253`](../src/store.ts#L253) | `createPending`: a random 16-hex id (the URL) and a 192-bit token (the secret). Kept in memory only (`pending`, L248) |
| [`src/http.ts:68`](../src/http.ts#L68), [`:50`](../src/http.ts#L50), [`:82`](../src/http.ts#L82) | `getOrigin` → `ensureServer` → `start`: the HTTP server starts lazily on `127.0.0.1`, port 0 (the OS picks one), `unref()` so it never keeps the process alive |
| [`src/open.ts:24`](../src/open.ts#L24) | `tryOpenBrowser`: no shell, best effort. That's why the URL is also sent as a progress message. `openCommands` (L11) picks the command for each OS, and `sessionEnv` (L73) finds the display on Linux when the client left it out |

### 3c. The agent waits

| Read | What happens |
|---|---|
| [`src/handoff.ts:121`](../src/handoff.ts#L121) | `waitForDeveloper`: waits, for as long as one call may last. The slice and grace periods are at the top of the file, and how long one call lasts in each client is `waitSliceMs` (L71) |
| [`src/store.ts:904`](../src/store.ts#L904) | `waitForNext`: returns queued questions right away, otherwise stores a `waiter` callback and returns a Promise. **The agent's tool call is that Promise.** A check every 250 ms ends it after the slice, with `waiting`, or with `away` if the client doesn't allow 10 minutes (`waitsAgain`, `src/handoff.ts`). It's `away` too if the view never got the developer's focus (or they left it, with `REASONBOARD_AWAY_GRACE_MS` set; off by default). Abort (Esc) → `away`, the decision stays open |
| [`src/store.ts:871`](../src/store.ts#L871), [`:887`](../src/store.ts#L887) | `expectCall` and `agentCalled`: if the agent's next call is late, its client may be asking for permission, so the page says to check the terminal |
| [`src/store.ts:336`](../src/store.ts#L336), [`:346`](../src/store.ts#L346) | `reportPresence` and `isPresent`: each page reports whether it has the focus; the developer is in the view while one focused page keeps reporting |
| [`src/store.ts:45`](../src/store.ts#L45), [`:53`](../src/store.ts#L53), [`:120`](../src/store.ts#L120) | What can end the wait: an `Outcome` (decided, cancelled, stopped, timeout), a `QuestionResult`, or `waiting` / `away` (with why: left, not-opened, detached, limit: the client allows no longer call, or replaced: a newer call took over, `endWait`) |
| [`src/index.ts:813`](../src/index.ts#L813) | `inChat`: what the agent is told after `away`, ending its turn and asking before `close_decision` |

**Check:** `npm run preview` does this without an agent ([`scripts/preview.mjs`](../scripts/preview.mjs)):
same `runDecision`, then a simulated agent.

---

## Stage 4: the developer reads the main page

| Read | What happens |
|---|---|
| [`src/http.ts:165`](../src/http.ts#L165) | `handle`: the Host check (anti DNS-rebinding, L151), then routing |
| [`src/http.ts:181`](../src/http.ts#L181) | `/d/<id>?t=<token>`: the page, only with the right token, with a strict CSP (L156) |
| [`src/http.ts:116`](../src/http.ts#L116) | UI files are read **once** at startup (so the page always matches the server's code), and only by exact name (`ASSETS`, L118) |
| [`src/http.ts:158`](../src/http.ts#L158) → [`ui/i18n.js`](../ui/i18n.js) | `pageHtml` writes the decision's language into `<html>`; the page loads that catalog (`ui/locales/`) before anything draws, and `tr()` gives every text |
| [`ui/index.html`](../ui/index.html) | The page skeleton: intro with the recommendation beside it, `#preface` (overview sections with placement "before"), the options, `#overview` (with the matrix and the diagram). The decision bar is added by `ui/decision-bar.js` |
| [`ui/shared.js:35`](../ui/shared.js#L35) | `api()`: every request carries the token in the `x-reasonboard-token` header |
| [`ui/app.js:62`](../ui/app.js#L62) | `boot`: fetch the snapshot, mount the panel, render, start polling |
| [`src/http.ts:241`](../src/http.ts#L241) → [`src/store.ts:1577`](../src/store.ts#L1577) | `GET /api/decisions/<id>` returns `snapshot()`. `?v=` returns `{ unchanged: true }` when nothing changed |
| [`src/store.ts:1646`](../src/store.ts#L1646) → [`src/schema.ts:616`](../src/schema.ts#L616) | `pageRequest` expands each option's diagram changes into a full graph (`expandTopology`) and applies block defaults |
| [`ui/app.js:107`](../ui/app.js#L107) | `applySnapshot`: re-renders only what changed |
| [`ui/app.js:237`](../ui/app.js#L237) | `renderDecision`: recommendation (L265), cards (L290), overview (L547), matrix (drawn by [`ui/matrix.js`](../ui/matrix.js)), diagram tabs (L682) |
| [`ui/app.js:547`](../ui/app.js#L547), [`:656`](../ui/app.js#L656) | The composed overview: the agent's sections, per-option tabs, and the matrix and diagram moved into place |
| [`ui/blocks.js:11`](../ui/blocks.js#L11), [`:35`](../ui/blocks.js#L35) | `RENDER` and `renderBlock`: one renderer per block kind, shared with the deep dives |
| [`ui/shared.js:271`](../ui/shared.js#L271), [`:401`](../ui/shared.js#L401) | `diagram` and `layout`: the in-house layered graph layout and the edge diff against today |
| [`ui/zoom.js:60`](../ui/zoom.js#L60) | `zoomable`: every diagram's minimum text size and zoom (buttons, Ctrl+wheel, drag to pan) |
| [`ui/export.js:15`](../ui/export.js#L15) | `enableExport`: Copy as image / Download PNG on every section; `layout` (L152) measures a clone off screen, `render` (L98) draws it from an SVG `<foreignObject>` onto a canvas |
| [`ui/app.js:754`](../ui/app.js#L754) | `startPolling`: every 2 s. Three failures in a row = the server is gone ("reasonBoard has stopped") |

### Links that open the developer's editor

| Read | What happens |
|---|---|
| [`ui/shared.js:671`](../ui/shared.js#L671) | `enhanceRefs`: turns real file paths and defined symbols into editor links. Only **real** ones: checked against the file list |
| [`src/http.ts:250`](../src/http.ts#L250) → [`src/files.ts:65`](../src/files.ts#L65) | `/tree`: the project's file names (skips `node_modules`, `.git`…) |
| [`src/http.ts:300`](../src/http.ts#L300) → [`src/files.ts:158`](../src/files.ts#L158) | `/resolve`: where a symbol is **defined**, across languages |
| [`src/editor.ts:32`](../src/editor.ts#L32) | Which editor: the picker, then `REASONBOARD_EDITOR`, then detection (L133), then VS Code. `findEditors` (L125) looks for the ones installed, on each new decision, and on WSL for the project's path on Windows |
| [`ui/shared.js:733`](../ui/shared.js#L733) | The "Linked editor" picker: the editors found, shown only while the page has a link to open |

**Things to notice**
- Every string on the page was written by an LLM that read arbitrary code. Rendering uses text nodes only
  (`h()` in [`ui/shared.js:12`](../ui/shared.js#L12)), never `innerHTML`; see [Security](security.md).

---

## Stage 5: the first question

**The developer** opens **Discussion**, types a question and sends it.

| Read | What happens |
|---|---|
| [`ui/panel.js:30`](../ui/panel.js#L30) | `createPanel`: the same panel on every page. It builds its own markup (`mount`, L207) |
| [`ui/panel.js:405`](../ui/panel.js#L405), [`:428`](../ui/panel.js#L428) | `togglePicker` → `addReference` (L523) and `askForSuggestions`: the button next to **Send** points at the page; a short key goes to the top of the message (`Reference: #3`) while the picked line is kept beside it (`refs`, sent with the message: `usedRefs`, L115), and the pick goes to the agent (`POST /question-suggestions`), whose two questions show as chips under a heading right above the form (`renderSuggest`, L485) and go into the message (`addToMessage`, L544) |
| [`src/store.ts:542`](../src/store.ts#L542) | `addSuggestionRequest`: only the latest pick matters (an older unanswered one is superseded), delivered to the waiting agent like a question. The result asks for the suggestions first, without research ([`src/index.ts:682`](../src/index.ts#L682)); they come back as `suggestedQuestions` in `continue_decision` |
| [`ui/picker.js:59`](../ui/picker.js#L59) | `startPicking`: the inspector's element picker. Capture-phase listeners keep clicks from the page, except over the panel and the decision bar (`exclude`); the keys walk the tree (`onKey`, L103); the four highlight boxes (`boxes`, L209) |
| [`ui/picker.js:314`](../ui/picker.js#L314), [`:405`](../ui/picker.js#L405) | `describe` → `context`: where it is in the page's own words (section, block, tab, row and column, node), then its text |
| [`ui/panel.js:911`](../ui/panel.js#L911) | `sendMessage`: `POST /messages` with `{ text, topic? }` or `{ threadId, text }`, plus `references` for the `Reference: #N` lines still in the text |
| [`src/http.ts:281`](../src/http.ts#L281) | `handleAction`: Origin check (L279), JSON only, size limit, then the action. `messages` is at L318 |
| [`src/store.ts:392`](../src/store.ts#L392) | `addDeveloperMessage`: limits (12 questions, 8 topics), a new thread `t1` with an auto-named topic (`autoTopic`, L383) |
| [`src/store.ts:772`](../src/store.ts#L772) | `deliverQueued`: marks the message delivered and builds the `QuestionResult`. Since the agent is waiting, its `waiter` is called right away |
| [`src/handoff.ts:121`](../src/handoff.ts#L121) | `waitForDeveloper` returns: the agent's blocked tool call **finishes** |
| [`src/index.ts:218`](../src/index.ts#L218) | `result` → `describe` (L915) → `describeQuestion` (L634): the text the agent reads. The question is wrapped in `<developer-question>` tags so it can't pose as instructions |
| [`src/index.ts:734`](../src/index.ts#L734) | References: a question with `Reference: #N` lines gets one sentence saying what they are, and a `<pointed ref="#N">` line per reference after it (the picker's line, sent with the message) |

**On the page:** the thread shows *Agent is looking into it…*. The state comes from `threadState`
([`src/store.ts:372`](../src/store.ts#L372)): `queued` → `answering` → `answered`.

**Check:** in `npm run preview`, ask a question and watch the terminal print it, then the simulated answer
arrive about 2.5 s later.

---

## Stage 6: the agent answers (and maybe revises)

| Read | What happens |
|---|---|
| [`src/index.ts:161`](../src/index.ts#L161) | The `continue_decision` handler |
| [`src/schema.ts:446`](../src/schema.ts#L446) | `ContinueDecision`: `answers`, `revise` (patches, new options, recommendation, overview), `deepDives` |
| [`src/handoff.ts:215`](../src/handoff.ts#L215) | `continueDecision`: apply, then either remind (something still open) or wait again |
| [`src/store.ts:983`](../src/store.ts#L983) | `applyAgentReply`: **all or nothing**. Answers to cancelled questions are dropped; option patches are merged and the whole request is re-validated; deep dives are validated block by block. A deep-dive part (`more: true`) is appended to the page already started, with the limits counted for the whole page |
| [`ui/app.js:526`](../ui/app.js#L526), [`ui/panel.js:764`](../ui/panel.js#L764) | The page marks *New* / *Updated* options and shows a note in the thread |

**The loop:** the agent keeps going in the same turn, so it calls `continue_decision` and waits again
until the next question, a deep-dive request or the choice, calling `wait_decision` after each "still
waiting". See [Discussion](discussion.md).

### Adding and removing options, from the page

| Read | What happens |
|---|---|
| `wireOptionForm`, `renderOptionRequests` ([`ui/app.js`](../ui/app.js)) | The box next to the **Options** title: `POST /options`, then a placeholder card until the agent's arrives |
| `addOptionRequest` ([`src/store.ts`](../src/store.ts)) | Limits and duplicates; it reaches the agent like a question (`deliverQueued`) |
| `describeNewOptions` ([`src/index.ts`](../src/index.ts)) | What a complete option needs in this decision. The answer is `revise.addOptions` plus `weighedOptions`, which links the option to the request or says why there is none |
| `removeOption`, `restoreOption` ([`src/store.ts`](../src/store.ts)) | **×** on a card and **Removed**. Only `removedOptions` changes: the option stays in the request, so putting it back is exact |
| `visibleRequest`, `visibleSections` ([`src/options.ts`](../src/options.ts)) | The page without the options removed: tabs, chart series, table columns. A block left empty is sent as hidden, so the others keep their address |
| `needsPick` ([`src/options.ts`](../src/options.ts)) | The recommended option was removed: the agent is called for another recommendation |

### Metrics and risks, from their block

| Read | What happens |
|---|---|
| `drawBlock`, `updateItems` ([`ui/items.js`](../ui/items.js)) | Puts the agent's data together with what the developer added and removed, and redraws only the blocks that changed. Everything goes through `POST /block-items` |
| `changeBlockItems` ([`src/store.ts`](../src/store.ts)) | add, cancel, remove, restore. The changes are kept beside the agent's data, never in it |
| `follow`, `parseItems` ([`src/items.ts`](../src/items.ts)) | Finds the block again when its page is sent anew, and checks the entry the agent sent (`blockItems`) |
| `describeNewItems` ([`src/index.ts`](../src/index.ts)) | Asks for that one entry, with the format of its kind |

### The comparison

| Read | What happens |
|---|---|
| `renderMatrix`, `applyWeights` ([`ui/matrix.js`](../ui/matrix.js)) | The dots pick weights as a draft; **Recalculate** sends them (`POST /criteria`) and the totals follow (`fit`, [`ui/shared.js`](../ui/shared.js)) |
| `changeCriteria`, `activeCriteria` ([`src/store.ts`](../src/store.ts)) | Weights, criteria taken off, and requests for new ones. Every page gets the developer's version |
| `parseCriterion` ([`src/items.ts`](../src/items.ts)) | A new criterion must score every option |

### Changing a block from the discussion

| Read | What happens |
|---|---|
| `targetOf` ([`ui/picker.js`](../ui/picker.js)) | The block, card or built-in an element belongs to, sent with the reference |
| `prepareEdit` ([`src/edits.ts`](../src/edits.ts)) | Checks the agent's edit (`editBlocks`) against the block it changes; nothing changes until all of the reply is valid |
| `redrawEdited` ([`ui/items.js`](../ui/items.js)) | Draws only the blocks that changed |

### Component and view previews

| Read | What happens |
|---|---|
| `PreviewData`, `previewDocument`, `PREVIEW_CSP` ([`src/preview.ts`](../src/preview.ts)) | What a mockup may contain, the document it becomes, and the policy that lets nothing run or load in it |
| `wholePreviews` ([`src/preview.ts`](../src/preview.ts)) | An option sends only its `change`: this puts it on top of today's |
| `withMedia`, `mediaErrors` ([`src/preview.ts`](../src/preview.ts)), `readProjectMedia` ([`src/files.ts`](../src/files.ts)) | The project's images and fonts go into the document as `data:`; one that isn't there is told to the agent before anything opens |
| `PREVIEW_ROUTE` ([`src/http.ts`](../src/http.ts)), `blockContent` ([`src/edits.ts`](../src/edits.ts)) | `GET /d/<id>/preview?t=…&at=<block>&tab=<option>&state=<n>`: one state of one mockup, read from the block the agent sent |
| `previewBlock` ([`ui/preview.js`](../ui/preview.js)) | A sandboxed frame per option, all following the same buttons, zoom and scroll position (`link`; with **Sync views** off, each has its own zoom and position). A new version loads behind the one on the page (`load`), so sections join a view without a blink |
| `withSources`, `toHtml` ([`src/source.ts`](../src/source.ts)) | Code the agent named by file and lines: read from the project, and turned into plain HTML and CSS before anything else sees it. `mediaPath` finds the images it names, and `cssNear` suggests the built stylesheet when the one named is Tailwind or Sass ([`src/files.ts`](../src/files.ts)) |
| `sectionsOwed`, `addSections` ([`src/preview.ts`](../src/preview.ts)), `pendingViews` ([`src/store.ts`](../src/store.ts)) | An entire view in parts: what the agent said would follow, adding it, and reminding it of the rest before it waits |
| `elementAt`, `targetOf` ([`ui/picker.js`](../ui/picker.js)), `locatorAt` ([`src/markup.ts`](../src/markup.ts)) | From the pointer to an element inside a frame, and from there to its place in the markup the agent sent |
| `changeElement` ([`src/preview.ts`](../src/preview.ts)), `editElement` ([`src/markup.ts`](../src/markup.ts)) | One element changed alone: a mark on it in that option's own copy, and CSS that only that mark gets |
| `createFocus`, `completeFocus` ([`src/focus.ts`](../src/focus.ts)), [`ui/focus.js`](../ui/focus.js) | Component focus: the component is found in each option by the server or by the agent, and the same mockups cut to it |
| `componentNow`, `componentAt` ([`src/focus.ts`](../src/focus.ts)), `describeAskedOnFocus` ([`src/index.ts`](../src/index.ts)) | A question asked on that tab: the agent gets the component's markup in every option, and can change it in several with one `editElements` entry |
| `changeDraft`, `asDrafted` ([`src/draft.ts`](../src/draft.ts)), `saveDraft` ([`src/store.ts`](../src/store.ts)) | That change is a draft: only that page draws it (`f1@draft`). Saving it writes it into the main option they pick, or all, as an edit of the agent's mockup |
| `prepareTab`, `changeTab`, `tabView` ([`src/tab-decision.ts`](../src/tab-decision.ts)), [`ui/tab-decision.js`](../ui/tab-decision.js) | The decision of a Component focus page: what the agent sends, what the developer does, and what the page gets. Its mockups are the main option's with that component changed (`tabMockup`, at `f1.1@<main option>`) |
| `addBlocks`, `pendingTabBlocks` ([`src/tab-decision.ts`](../src/tab-decision.ts)), `describeTabBlocks` ([`src/index.ts`](../src/index.ts)) | The blocks that assess that decision: checked with its own options, asked for after them, and a page of blocks like the others (`tab:f1.1/0.0`, `BlockPage`) |
| `drawn`, `fromPage`, `changedLater` ([`src/saved.ts`](../src/saved.ts)) | What was saved from a tab as part of the main options: drawn over the agent's mockup each time, never written into it. `fromPage` finds the agent's element under one that the page points at, and a later change by the agent goes on top |
| `askRefresh`, `endRefresh`, `refreshView` ([`src/refresh.ts`](../src/refresh.ts)), `updateMockups` ([`src/store.ts`](../src/store.ts)), `describeRefreshes` ([`src/index.ts`](../src/index.ts)), [`ui/refresh.js`](../ui/refresh.js) | The mockups follow the code: after something is applied, or from the **Update mockups** button. `fingerprints` ([`src/files.ts`](../src/files.ts)) says which files changed, `findFocusesAgain` ([`src/focus.ts`](../src/focus.ts)) finds the focused component in the new mockups, and `markSame` ([`src/preview.ts`](../src/preview.ts)) joins the ones that look alike |
| `describeSwitches`, `describeChoices`, `describeTabChoices` ([`src/index.ts`](../src/index.ts)) | A yes to the question, a choice to carry out while the main decision stays open, and which of them are part of the option chosen in the end |
| `preparePartial`, `partialStatus` ([`src/partial.ts`](../src/partial.ts)), `PARTIAL_DECISIONS`, `describePartials` ([`src/index.ts`](../src/index.ts)), `partialNote` ([`ui/panel.js`](../ui/panel.js)) | Partial decisions: one part of an option in the project while the decision stays open. What the agent sends, when a yes is needed, what it is told now and at the end, and the question with two buttons |
| `mockupImages` ([`ui/export.js`](../ui/export.js)) | A frame can't be drawn inside an image, so each mockup is drawn first, on its own |

**Check:** `npm run preview -- examples/product-card-design.json`, and `examples/landing-view.json` for an entire view in parts.

**The main page itself comes in parts too:** `addPageSections` ([`src/sections.ts`](../src/sections.ts)) adds the sections that arrive after it opens, `pendingSections` ([`src/store.ts`](../src/store.ts)) are the ones still to come, and
`addSections` in [`ui/app.js`](../ui/app.js) puts them where their placeholders were. **Check:** `npm run preview -- examples/monorepo-vs-split.json --parts`.

### Queueing and cancelling

| Read | What happens |
|---|---|
| [`src/store.ts:772`](../src/store.ts#L772) | A question sent while the agent is busy stays undelivered (*Queued*) and is returned by the next `waitForNext` |
| [`src/store.ts:828`](../src/store.ts#L828) | `unansweredQuestions`: what triggers the reminder in `continueDecision` |
| [`ui/panel.js:958`](../ui/panel.js#L958) → [`src/store.ts:493`](../src/store.ts#L493) | Cancel: not delivered yet → removed (and the text given back); delivered → marked withdrawn, the answer dropped |

---

## Stage 7: a deep dive

**The developer** clicks **Dive into** on an option. A new tab opens.

| Read | What happens |
|---|---|
| [`ui/app.js:290`](../ui/app.js#L290), [`:486`](../ui/app.js#L486) | The card's link (one named tab per option) and its status (*Preparing…*, *Ready*) |
| [`src/http.ts:195`](../src/http.ts#L195) | `/d/<id>/options/<optionId>` serves [`ui/dive.html`](../ui/dive.html) |
| [`ui/dive.js:26`](../ui/dive.js#L26), [`:50`](../ui/dive.js#L50) | `boot` → `requestDive`: `POST /dives` (idempotent) |
| [`src/http.ts:326`](../src/http.ts#L326) → [`src/store.ts:528`](../src/store.ts#L528) | `addDiveRequest`: reaches the agent like a question (`deliverQueued`) |
| [`src/index.ts:634`](../src/index.ts#L634) | `describeQuestion`: the first request of a decision carries the catalog (unless fetched recently); later ones point back to it |
| [`src/index.ts:228`](../src/index.ts#L228), [`:727`](../src/index.ts#L727) | UI on demand: each question says the page it was asked on (`askedOn`, from the message's `page`, which the panel sends: [`ui/panel.js:929`](../ui/panel.js#L929)), and WHERE NEW UI GOES tells the agent: a block asked for on a deep dive is added there (`deepDives[].add`), on the main page to the overview (`revise.addOverview`), and a new option always on the main page. What's added is tagged New ([`ui/app.js:623`](../ui/app.js#L623), and in `renderDive`) |
| [`src/blocks.ts:322`](../src/blocks.ts#L322), [`:356`](../src/blocks.ts#L356) | `DeepDiveInput` (the page the agent built for **this** option) and `validateDive` (errors name the section, block, kind and repeat its format) |
| [`ui/dive.js:75`](../ui/dive.js#L75), [`:227`](../ui/dive.js#L227) | `apply` → `renderPrior` (L168): the option's pros, cons and scores from the decision, there before the agent answers and outside its block limit (`DIVE_SHOWS` in `src/blocks.ts` tells it not to repeat them) → `renderDive`: sections in the agent's order, the first one leading. A deep dive comes in parts: a later part only adds the sections after those shown, and what's new fades in (`appear`, L275) |

### The files block: real code from disk

| Read | What happens |
|---|---|
| [`ui/blocks.js:146`](../ui/blocks.js#L146) | `filesBlock`: today's tree vs the tree with this option |
| [`src/http.ts:255`](../src/http.ts#L255) → [`src/store.ts:1679`](../src/store.ts#L1679) | `/file`: only files a ready deep dive lists (`diveFilePaths`) |
| [`src/files.ts:24`](../src/files.ts#L24) | `resolveProjectRoot`: each decision's project, the folder the agent researched (`projectRoot`, required); an absolute, existing folder, never a drive root or the home folder. A deep dive that changes files the folder lacks gets a warning back (`missingFromProject`, [`src/handoff.ts:180`](../src/handoff.ts#L180)) |
| [`src/files.ts:191`](../src/files.ts#L191) | `readProjectFile`: inside the decision's project root (realpath), no secrets, no binaries, size limit |
| [`ui/blocks.js:392`](../ui/blocks.js#L392) | `applyHunks`: the agent's changed line ranges spliced into today's file, so unchanged lines are real |

### Choosing from a deep dive

| Read | What happens |
|---|---|
| [`ui/decision-bar.js:83`](../ui/decision-bar.js#L83) | The choice lives in `localStorage`, per decision: the `storage` event makes the other tabs follow (the main page marks the card and flashes it) |

---

## Stage 8: one conversation on every page

| Read | What happens |
|---|---|
| [`ui/panel.js:66`](../ui/panel.js#L66)–[`:104`](../ui/panel.js#L104) | Open state, active topic and read answers, per decision in `localStorage`; drafts (with their references), per tab in `sessionStorage` |
| [`ui/panel.js:316`](../ui/panel.js#L316) (`mount`) | The `storage` event keeps tabs in step; `BroadcastChannel` makes them refresh when a message is sent |
| [`ui/app.js:771`](../ui/app.js#L771), [`ui/dive.js:296`](../ui/dive.js#L296) | Each page's example questions |

---

## Stage 9: the decision

**The developer** picks an option from the decision bar's list, on any page, optionally writes why, and clicks **Submit decision**.

| Read | What happens |
|---|---|
| [`ui/app.js:496`](../ui/app.js#L496), [`:514`](../ui/app.js#L514) | `select` and `applySelection`: card, matrix column, diagram and overview tabs follow the choice made in the decision bar |
| [`ui/decision-bar.js:26`](../ui/decision-bar.js#L26) | `createDecisionBar`: the same bar on every page (optional reason, choice list, **Stop task**, **Submit decision**), so the decision can be sent from a deep dive too |
| [`ui/decision-bar.js:132`](../ui/decision-bar.js#L132) | `send`; on success `finish` (L189) and `receipt` (L198) turn the bar into the answer |
| [`src/http.ts:411`](../src/http.ts#L411) | Validates the option id, then settles |
| [`src/store.ts:352`](../src/store.ts#L352) | `settle`: **the first outcome wins**; calls the agent's `waiter` |
| [`src/index.ts:915`](../src/index.ts#L915) | `describe`: *The developer chose …*, their reason, how to record the decision in the project, and to ask before building ([`src/record.ts`](../src/record.ts)). Other outcomes tell the agent to ask how to go on (cancelled) or to stop (stopped) |

**Other endings**

| Ending | Read |
|---|---|
| **Stop task** (two clicks) | [`ui/decision-bar.js:149`](../ui/decision-bar.js#L149) → [`src/http.ts:312`](../src/http.ts#L312) |
| The developer leaves the view | [`ui/shared.js:49`](../ui/shared.js#L49) `watchPresence` → [`src/http.ts:237`](../src/http.ts#L237) → `waitForNext` → `away`; the agent ends its turn |
| An answer in the chat | [`src/handoff.ts:327`](../src/handoff.ts#L327) `closeDecision` → [`src/store.ts:958`](../src/store.ts#L958) `closeFromChat` → `decided`/`cancelled` with `via: 'chat'` |
| Esc in the agent | the abort signal in [`src/store.ts:926`](../src/store.ts#L926) → `away`; the decision stays open for the next `wait_decision` ([`src/handoff.ts:312`](../src/handoff.ts#L312)) |
| `REASONBOARD_TIMEOUT_MS` | `d.deadline`, checked in `waitForNext` → `timeout` |

---

## Stage 10: clean-up

| Read | What happens |
|---|---|
| [`ui/app.js:782`](../ui/app.js#L782), [`:792`](../ui/app.js#L792) | The page closes: discussion read-only. After the developer's own click, the bar shows the answer (`receipt` in [`ui/decision-bar.js:198`](../ui/decision-bar.js#L198)); other endings show a banner (`showClosed`), including "Decided" when another page of the decision sent it, and "reasonBoard has stopped" |
| [`src/store.ts:33`](../src/store.ts#L33) | A settled decision stays 10 minutes so open tabs can show the end state, or 2 hours if the agent wasn't listening (`settle`); an untouched open one is dropped after 2 hours |
| [`src/store.ts:1693`](../src/store.ts#L1693) | `sweep`: expiry checked lazily on access, no timers keeping the process alive |
| [`src/http.ts:57`](../src/http.ts#L57) | `maybeIdleShutdown`: the HTTP server stops 30 s after the last open decision settles |

---

## Cross-cutting topics

| Topic | Where |
|---|---|
| Security model | [Security](security.md); [`src/http.ts:39`](../src/http.ts#L39) (the summary comment), the token check in [`src/store.ts:302`](../src/store.ts#L302), text-only rendering in every `ui/` file |
| Token budget | [MCP tools: Token budget](tools.md#token-budget); short schema descriptions, guidance in results |
| Block catalog | [`src/blocks.ts`](../src/blocks.ts) (formats) and [`ui/blocks.js`](../ui/blocks.js) (drawing): adding a kind means a schema + spec there and a renderer here |

## Learning by running

| Command | Use it to |
|---|---|
| `npm test` | Read the tests as executable documentation: [`smoke-http`](../scripts/smoke-http.mjs) (security and serving), [`smoke-handoff`](../scripts/smoke-handoff.mjs) (stage 3 and 9), [`smoke-threads`](../scripts/smoke-threads.mjs) (stages 5–8) |
| `npm run preview` | Walk the whole journey without an agent; `ui/` changes show on reload |
| `node scripts/call.mjs <payload.json> [tool]` | Call one tool over real MCP, like an agent would |

## Suggested reading order

- [ ] Stage 1: `package.json`, `src/index.ts` (top to `createServer`)
- [ ] Stage 2: `src/blocks.ts` (`BLOCKS`, `fullCatalogText`)
- [ ] Stage 3: `src/schema.ts`, `src/handoff.ts`, `src/store.ts` (`createPending`, `waitForNext`), `src/http.ts` (`start`)
- [ ] Stage 4: `src/http.ts` (`handle`), `ui/app.js` (`boot` to `renderDecision`), `ui/shared.js` (`h`, `api`, `diagram`)
- [ ] Stages 5–6: `ui/panel.js`, `src/store.ts` (`addDeveloperMessage`, `deliverQueued`, `applyAgentReply`), `src/index.ts` (`describeQuestion`)
- [ ] Stage 7: `ui/dive.js`, `ui/blocks.js`, `src/files.ts`
- [ ] Stages 8–10: `ui/panel.js` (local state), `src/store.ts` (`settle`, `sweep`), `src/http.ts` (`maybeIdleShutdown`)
- [ ] Then read `scripts/smoke-threads.mjs` top to bottom: it replays the whole journey
