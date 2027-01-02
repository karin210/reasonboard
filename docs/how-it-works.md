# How it works

## The pieces

reasonBoard is one Node.js process with two faces:

```
┌──────────────── reasonBoard process ─────────────────┐
│                                                │
│  MCP server (stdio)        HTTP server         │
│  talks to the agent        127.0.0.1:<random>  │
│        │                         │             │
│        └──────── store ──────────┘             │
│          decisions, threads, outcomes          │
└────────────────────────────────────────────────┘
        ▲                          ▲
   Claude Code               the browser page
  (JSON-RPC over           (ui/index.html, app.js,
   stdin/stdout)            styles.css)
```

- **MCP server (stdio).** Claude Code starts reasonBoard as a child process and talks JSON-RPC over stdin and
  stdout. This is where the tools `request_decision` and `continue_decision` live.
- **HTTP server.** It's started lazily on the first decision and bound to `127.0.0.1` on a port the OS picks.
  It serves the page and a small JSON API the page uses. When no decision is open it shuts down after a
  grace period, and it starts again on the next decision.
- **Store.** It keeps decisions in memory. Nothing is written to disk, and everything disappears when the
  process ends.
- **The page.** Plain HTML, CSS and JavaScript with no framework and no CDN, so it works offline under a
  strict CSP.

## Lifecycle of a decision

```mermaid
sequenceDiagram
    participant A as Agent
    participant M as reasonBoard (MCP)
    participant B as Browser page
    A->>M: request_decision(options, pros/cons, topology…)
    M->>M: validate, create decision (id + secret token)
    M->>B: open http://127.0.0.1:port/d/<id>?t=<token>
    M-->>A: result: the view's link
    A->>A: writes the link in its chat
    opt the page opened before all of it was ready
        A->>M: continue_decision(nextSections), one by one
        M->>B: each section appears
    end
    A->>M: wait_decision
    Note over A,M: the tool call waits
    B->>M: developer asks a question
    M-->>A: result: status "question"
    A->>A: reads code, researches
    A->>M: continue_decision(answers, optional revisions)
    M->>B: answer appears in the thread
    Note over A,M: waits again, up to 55 min per call
    opt the developer needs longer
        M-->>A: result: status "waiting"
        A->>M: wait_decision
    end
    B->>M: developer clicks an option
    M-->>A: result: status "decided" + the chosen option
```

The agent keeps waiting wherever the developer is. To answer in its chat instead, they press Esc: the wait
stops, the decision stays open, and the agent handles what they write. Their decision is confirmed, then
recorded. Anything else is answered with a last line saying the view is paused, and the agent waits on the
view again only when they say "continue":

```mermaid
sequenceDiagram
    participant D as Developer
    participant A as Agent (its chat)
    participant M as reasonBoard (MCP)
    participant B as Browser page
    A->>D: "I'll wait for your answer in the view. Press Esc to talk to me here."
    A->>M: wait_decision (blocks)
    D->>A: Esc, then "Let's go with jotai."
    Note over M: the wait stops, the decision stays open
    A->>D: "Close the decision view and go with jotai?"
    D->>A: "Yes."
    A->>M: close_decision(optionId, developerWords)
    M->>B: "Decided in the terminal: jotai"
```

`REASONBOARD_AWAY_GRACE_MS` (off by default) can also end the wait once the developer has been out of the view
that long; every page reports whether it has the focus. If the view never gets the developer's focus in its
first 30 seconds (it may not have opened), the wait ends with `away` and the agent passes on the link.

A decision is **open** until it settles exactly once. The first outcome wins, and later clicks get `409`.

| Outcome | Caused by |
|---|---|
| `decided` | The developer confirms an option |
| `cancelled` | The developer tells the agent, in its chat, that they don't choose any option |
| `stopped` | The developer clicks **Stop task** |
| `timeout` | Only if `REASONBOARD_TIMEOUT_MS` is set. By default there is no timeout |

`decided` also says where it came from: a click in the view, or an answer in the chat that the agent
recorded with `close_decision`. `question`, `waiting` and `away` are not outcomes: the decision
stays open. Cancelling the agent's call (Esc) doesn't close it either; the client disconnecting ends the
MCP process, and with it the page.

While a decision is open, the agent is in one of three states:

- **Waiting:** inside a tool call, while you are in the view. A question you ask is delivered immediately.
- **Working:** the tool returned a question and the agent is researching. New questions are **queued** and
  delivered on its next `continue_decision` call.
- **Away:** you pressed Esc (or the agent's client [doesn't let it wait longer](configuration.md#how-long-one-call-waits), the view never opened, or you were out of it for `REASONBOARD_AWAY_GRACE_MS`, if
  set), so the wait ended and the agent's chat is free. Questions and clicks in the view wait for its next
  `wait_decision`, which it calls when you say "continue". Until then each of its replies ends with a line
  saying the view is paused. Your decision in the chat: it asks before closing the view. The page shows
  the agent as not responding when a wait returned "still waiting" and it didn't call again within 15 seconds:
  its client may be asking for permission (`expectCall`, `src/store.ts`).

## Source map

| File | Responsibility |
|---|---|
| `src/index.ts` | MCP server: registers the five tools, formats the results for the agent |
| `src/schema.ts` | zod schemas: the decision request, submissions, developer messages, `continue_decision` input |
| `src/blocks.ts` | The block catalog, for the overview and the deep dives: each kind's schema and the spec the agent is sent, the page structure, validation |
| `src/common.ts` | Shared schema pieces: ids, change marks, graph checks, project paths |
| `src/allow.ts` | The coding agents reasonBoard can set up: how reasonBoard is registered in each, and the "don't ask for reasonBoard's tools" rule. `reasonboard allow` adds the rule. Also how to raise the time limit of its calls, and how to take it all out. Only runs from the command line |
| `src/choose.ts` | The list to pick the agents from: checkboxes, or numbers where the terminal can't show them |
| `src/setup.ts` | `reasonboard setup`: registers reasonBoard in the agents you pick, raises the time limit of its calls where there is one and, if you accept a second question, adds the rule. An installed copy is registered as `npx -y reasonboard`, one run from source by its path |
| `src/uninstall.ts` | `reasonboard uninstall`: removes the registration and the rules from every agent, after asking. It leaves the npm package, and says so if it's in your project |
| `src/store.ts` | In-memory decisions, threads, outcomes, limits, waiting logic, revisions |
| `src/items.ts` | Metrics, risks and criteria the developer adds or removes: finding their block again when a page is resent, and checking the agent's entries |
| `src/options.ts` | Options the developer removes: the page without them and everything about them, kept so they can be put back |
| `src/edits.ts` | Blocks changed in place from the discussion: a block's address, what it shows now, and checking the agent's edit |
| `src/sections.ts` | The main page in parts: adding the sections that arrive after it opens, with the comparison's and the diagram's data |
| `src/source.ts` | A mockup's code copied from the project's files, and turned into plain HTML and CSS |
| `src/preview.ts` | Component and view previews: what a mockup may contain, a view's sections in parts, an option's change on top of today's, the project's images in it, its document and its security policy |
| `src/markup.ts` | Reads a mockup's HTML: finding the element the developer points at, changing it alone, and finding its counterpart in another option |
| `src/draft.ts` | What is changed on a Component focus page and not saved yet |
| `src/refresh.ts` | Bringing the mockups up to date with the code: which files they come from, what changed in them, and what the agent is asked to draw again |
| `src/focus.ts` | Component focus, one component of the mockups on its own: where it is in each option |
| `src/tab-decision.ts` | What that page is about when it is no longer the main decision: its options, and applying or saving one |
| `src/partial.ts` | Partial decisions: one part of an option built before the main choice, with the developer's yes when it isn't clear |
| `src/saved.ts` | What was saved there as part of the main options, drawn over their mockups |
| `src/record.ts` | What the agent is told after a decision: how to record it in the project, what the view showed, and to ask before building |
| `src/handoff.ts` | Checks the request, opens the decision, opens the browser, how long one call waits in each client, `continueDecision` rules |
| `src/http.ts` | The local HTTP server: routes, security checks, serving the page |
| `src/open.ts` | Opens the default browser without a shell, on Windows, macOS, Linux and WSL; finds the session variables a client left out |
| `src/editor.ts` | Which editor project references open (picker, `REASONBOARD_EDITOR`, detection), and which ones are installed |
| `src/files.ts` | Read-only project access: the file tree, the current content of files a deep dive lists, symbol definitions for editor links, and the images and fonts of component previews, with the safety checks |
| `ui/index.html` | Main page skeleton |
| `ui/dive.html` | Deep-dive page skeleton |
| `ui/focus.html`, `ui/focus.js` | The Component focus page: the same mockups, each cut to it |
| `ui/shared.js` | Shared by every page: DOM helpers, API client, Markdown, the graph renderer and layout |
| `ui/i18n.js`, `ui/locales/*.json` | The page's own text, one catalog per language; `en.json` is the source, with notes for translators. See [Languages](languages.md) |
| `ui/app.js` | The main page: cards, overview, matrix, diagram |
| `ui/decision-bar.js` | The decision bar, the same on every page: optional reason, choice, **Submit decision** and **Stop task**; the choice and the reason follow you between tabs |
| `ui/panel.js` | The discussion panel, the same on every page; keeps your place across pages and tabs |
| `ui/picker.js` | The panel's context picker: point at the page like the browser inspector, and a line saying where and what lands in the message. It goes inside the mockups too |
| `ui/items.js` | Metrics and risks: what the developer adds and removes, put together with the agent's data |
| `ui/refresh.js` | **Update mockups**, and the line that says how it is going |
| `ui/preview.js` | Component and view previews: each mockup in a sandboxed frame, with the buttons, zoom and scroll they share |
| `ui/isolate.js` | One element of a mockup on its own: hides what is around it, keeps what is behind it, and measures all it draws |
| `ui/matrix.js` | The comparison: the table, the weights and the totals |
| `ui/export.js` | Copy or download any section (or block) as a PNG image |
| `ui/zoom.js` | The size of every diagram: a minimum text size, zoom and pan. Its zoom buttons are the mockups' too |
| `ui/blocks.js` | One renderer per block kind, shared by the main page's overview and the deep dives |
| `ui/dive.js` | The deep-dive page: draws the sections the agent built for the option |
| `ui/styles.css` | Styles, light and dark. The colours, corners and fonts are the website's |
| `ui/logo.svg`, `ui/fonts/` | The logo, and the website's fonts (Inter and JetBrains Mono, under the SIL Open Font License in the same folder), served from here so the page works offline |
| `examples/*.json` | Example decision payloads |
| `scripts/` | Preview mode, test suites, a manual tool caller |

## Design choices worth knowing

- **The tool call waits while the developer reads.** The agent gets the answer as the
  tool result, so it can keep going in the same turn with no second message. One call lasts
  [up to 55 minutes](configuration.md#how-long-one-call-waits), if the client allows it; under 10, the agent waits once and pauses. Every new call makes the model read the conversation again. Esc frees its chat at
  once; leaving the view doesn't, unless `REASONBOARD_AWAY_GRACE_MS` is set. Only plain tool calls are used: no background tasks or
  subagents, which not every client has.
- **The page polls every 2 seconds** instead of using WebSockets. It sends the version it already has
  (`?v=`), so an unchanged decision costs a tiny `{ unchanged: true }` answer.
- **Deep dives are separate routes**, one browser tab per option, so options can be compared side by side.
  The decision can be sent from any of them: the decision bar is the same on every page, and the choice
  follows you between tabs through `localStorage`.
- **The UI is loaded once, at startup.** A running server always serves the page that matches its own code.
  After a rebuild, reconnect the MCP server (`/mcp` in Claude Code) to get the new page.
- **Option diagrams are changes, not copies.** The agent lists what an option adds, changes and removes;
  the server builds each option's full graph and marks its nodes. The page compares edges with
  `currentTopology` to find new and dropped connections. That's less to write and more reliable than asking
  the agent to repeat today's graph and label every edge.
- **Deep dives are composed, not fixed.** For each option the agent builds the page from a catalog of blocks
  named after data shapes (graph, tree, sequence, entities, metrics…), so any engineering area fits. The catalog travels in the
  tool result, only when needed, to keep the always-loaded schemas small.
- **The layout engine is written in-house.** It's a small layered layout (break cycles, rank by longest path,
  reduce crossings with virtual nodes for long edges). It's enough for 30 nodes and avoids a dependency.
