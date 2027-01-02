# Development

## Scripts

| Command | What it does |
|---|---|
| `npm run build` | Compile `src/` to `dist/` |
| `npm run dev` | Compile on every change (`tsc --watch`) |
| `npm run preview -- [payload.json] [--no-open] [--layout=a\|b] [--lang=es]` | Open the decision view without an agent (see below) |
| `npm test` | Run the nine smoke suites |
| `npm run test:package` | Check that the package doesn't depend on itself, pack it, install it in an empty folder, and run `setup`, `uninstall` and the server from there (needs the network). Run it before publishing: `npm publish` only builds |
| `node dist/index.js setup --dry-run` | Show what `reasonboard setup` would change on this machine, without changing it |
| `node scripts/call.mjs <payload.json> [tool]` | Start the server, call one tool, print the result |
| `node scripts/call.mjs --list` | Print the tools and their generated JSON Schemas |

**Don't run `npm i reasonboard` in this repo.** npm allows it, and the package would then depend on a published copy of itself, which every
user would download too. `test:package` fails if that happens: undo it with `npm uninstall reasonboard`. To try the published package, install
it in an empty folder somewhere else. To run your own code, see [Run it from source](configuration.md#run-it-from-source).

## Preview mode

```bash
npm run preview -- examples/zustand-to-jotai.json
npm run preview -- examples/monorepo-vs-split.json
npm run preview -- examples/product-card-design.json
npm run preview -- examples/landing-view.json
```

The monorepo example also has a composed `overview`, so its main page shows the agent's own sections
(per-option tabs, the diagram and the comparison placed among them). The zustand example shows the default, and the product card
shows [component previews](decision-view.md#component-previews), on the main page and at the top of each deep dive.
The landing example is an entire view, which arrives section by section. Point at an element inside a mockup and ask to "change it to teal", or to "focus on it".
On the tab that opens, ask it to "suggest other texts", or "how would it look bigger?": every option changes. "Why is it so big?" only gets an answer. The terminal shows what each message says was on screen.
Ask there "what fonts could work here?" and answer **Yes** (or write "compare fonts"): the tab gets [its own decision](decision-view.md#a-decision-of-its-own), and the blocks that compare the fonts a few seconds later. Ask there for "a chart" to add one. **Apply now** only pretends to change the project; *Courier New* shows one that can't be done on its own. **Save change** shows it in the main options you check.

Add `--parts` to open the page first, with the options and the recommendation, and get its sections one by one, as a real agent sends them.

This opens the decision view for a payload, with a **simulated agent**:

- Questions get a canned answer after about 2.5 seconds.
- Auto-named topics get renamed.
- An option typed next to the **Options** title is added with made-up data, a tab in each block that has one per option, and a mockup. With the word "none" in it, it's turned down.
- Remove the recommended option and the simulated agent recommends the first one left.
- A metric or a risk added under its block gets made-up data. With "none" in it, it's turned down; a risk with "only" in it goes to the first option alone.
- Pointing at a block and asking to "change" or "add" something changes that block; with "impossible" in it, the answer says it can't.
- A criterion added under the comparison gets made-up scores, or is turned down with "none" in it.
- Asking about an "alternative" adds an option, so you can see revisions.
- "Meanwhile, move…" is answered as a [partial decision](decision-view.md#partial-decisions) already applied; "Move…" alone makes the page ask first. Nothing in your project changes.
- Asking for a "graph", "chart", "diagram" or "table" adds a section on the page you asked from (a deep dive
  that's already shown, else the main page overview), so you can see [UI on demand](discussion.md#asking-for-new-ui).
- Deep dives arrive in parts (the first section, then the rest), as a real agent sends them.
- **Dive into** gets a complete, made-up deep dive. Options alternate between two page layouts, `a` and `b`,
  which between them use every block kind, so you can see that options get different pages. Force one for
  every option with `--layout=a` or `--layout=b`. In layout `a`, the first option leaves the wireframes out,
  as an option with no visible change would.
- With `REASONBOARD_AWAY_GRACE_MS=3000 npm run preview`, leaving the page (another app, another tab) for 3 seconds
  makes the agent stop waiting, as a real one would with that setting. The terminal then plays its chat: type `continue`, `pick <optionId>` (answering in the chat, which closes the view
  with **Decided in the terminal**) or `decline`.
- `--lang=es` shows the view in Spanish, as if the agent wrote in it: the default example and the simulated answers are
  translated with `scripts/preview.es.json`. Another payload stays as it is, and another language only changes the
  page's own text.
- When you click, the outcome is printed in the terminal, and the preview stays up a few seconds so the
  page can show it.

In preview mode the `ui/` files are re-read on every request, so you can **edit the UI and just reload the
page**. Changes to `src/` need `npm run build` and a restart of the preview.

## Tests

`npm test` runs nine suites against the built code. Build first. On every push to `main` or `dev`, and on pull requests, GitHub Actions
runs them and `test:package` on Ubuntu, macOS and Windows with Node 20 and 22, and on Alpine, Debian and Fedora
(`.github/workflows/test.yml`).

| Suite | Covers |
|---|---|
| `scripts/smoke-http.mjs` | Tokens, Host check, CSP, assets, path traversal, expiry, no HTML assignment in the page code, and component previews: their policy, unsafe markup rejected, images only from the project, and options as changes of today's |
| `scripts/smoke-i18n.mjs` | Every text the UI asks for is in `en.json` and the other way round, each translation has the same keys and placeholders, the English in the HTML matches, and a decision's language reaches the page |
| `scripts/smoke-setup.mjs` | `reasonboard setup`, `reasonboard allow` and `reasonboard uninstall` on a throwaway home folder: picking the agents (checkboxes and numbers), each agent's registration, rule and time limit, added and removed, the limit that 1.0.0 wrote raised, existing settings and comments kept, broken files left alone. Also what is registered from source, from npx and from an installed copy, and when `uninstall` says the package is still in the project |
| `scripts/smoke-open.mjs` | Which command opens the browser on each OS, run for real against stand-ins on macOS and Linux; the display and editor found when the client passes few variables; the editors found on each OS, and with the real WSL if this Windows computer has one; the home folder check |
| `scripts/smoke-handoff.mjs` | Choose, stop, timeout, a cancelled call leaving the view open, the progress message, CSRF checks, first-outcome-wins, how long a call waits in each client and how it is recognised, how often it gets a progress message, "still waiting" or a pause after the wait, a choice made during a pause, a newer call taking over, presence (leaving the view, never looking at it), `close_decision` |
| `scripts/smoke-threads.mjs` | The discussion: queueing, reminders, partial decisions, revisions and their guardrails, limits, auto-named topics, cancelling messages, stop, deep dives (per-option pages, every block kind, files, sent in parts), the main page overview, patches, option diagrams built from changes, suggested questions, references, options the developer asks to weigh, metrics, risks and criteria they add and remove, weights, blocks changed in place from the discussion, and UI on demand (the page a question was asked on, additions to a deep dive or the overview) |
| `scripts/smoke-options.mjs` | How many options there may be, removing one with everything about it, putting it back exactly, what the agent hears and is still asked for, and giving a new option its tabs and mockup |
| `scripts/smoke-parts.mjs` | The main page in parts, mockups copied from the project's files (JSX, Svelte, Vue, HTML and CSS), and the size of the tools |
| `scripts/smoke-views.mjs` | Entire views in parts and the reminders of what is left, one element of a mockup changed alone, the Component focus page, its own decision from the question to the change (applied, or saved in the main options), and what the agent reads about them |

They play both sides: the developer with raw HTTP requests, like the page, and the agent through the same
functions the MCP tools use.

## Adding a coding agent to `setup`

Each agent is one entry in `AGENTS` (`src/allow.ts`):

| Field | What it says |
|---|---|
| `installed` | Whether the agent is on this machine: its command (`onPath`) or its settings folder |
| `registered` | Whether reasonBoard is already one of its servers |
| `register` | How to add it. `addServer` covers JSON settings; use the agent's own command if it rewrites its file while running, as Claude Code does |
| `file`, `edit` | Where the "allow reasonBoard's tools" rule goes, and the file's new text. Return the same text when the rule is there, or `{ manual }` when the developer has to do it |
| `longerWait` | Only if it ends a call before an hour and lets a server have a limit of its own: its registration with that limit at an hour, and `REASONBOARD_WAIT_SLICE_MS` at `3300000` next to it. Return the same text if the developer set either, unless it's what `setup` wrote before |

Then find out how long it lets a silent tool call last, and add it in `src/handoff.ts` by the name it gives itself in MCP's `clientInfo`. Measure it with a tool that is
slow on purpose: what the documentation says may be old.

- `waitSliceMs`: how long one call waits. 55 minutes (`LONG_WAIT_MS`) if the limit allows it; if not, some time under it. Without an entry, 45 seconds.
- `signalMs`: only if a progress message starts the limit again. How often to send one: three quarters of the limit, which leaves room for a busy computer.
- `waitsAgain`: nothing to add. After a wait of 10 minutes or more the agent calls again by itself; after a shorter one it pauses, until the developer says "continue".

Use the formats in the agent's own documentation, and allow only reasonBoard: never turn on a global auto-approve.
Then add a case to `scripts/smoke-setup.mjs`, and the agent to the lists in
[Configuration](configuration.md#set-up-your-agents). The tests never touch your own settings; when trying
`setup` by hand, use `--dry-run`.

## Talking to the server by hand

A stdio MCP server reads one JSON-RPC message per line. Start `node dist/index.js` and paste, in order:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"manual","version":"0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
```

For a graphical client, use the MCP Inspector: `npx @modelcontextprotocol/inspector node dist/index.js`.

## Rules for working on the code

- **Never write to stdout** in the server (`console.log`). Stdout carries the MCP protocol, and a stray line
  breaks the connection. Use `console.error`.
- **Never render agent text as HTML** in the page. Use the `h()` helper and text nodes. The mockups of `preview` blocks are the one exception,
  in documents of their own (`src/preview.ts`). There are no
  `style` attributes either, because the CSP blocks them: use classes, or `element.style` from JavaScript.
- **No text in the code**: what the page says goes in `ui/locales/`, in every language. See
  [Text in the code](languages.md#text-in-the-code).
- **After changing `src/`**, rebuild, and reconnect the MCP server in Claude Code.
- **A new file in `ui/`** is only served once it is listed in `ASSETS` in `src/http.ts` (exact names, no path handling;
  the catalogs in `ui/locales/` are listed by themselves). Add it to the asset list in `scripts/smoke-http.mjs` too, so the
  no-HTML-assignment check covers it. A running preview has to be restarted to serve it.

## Logs

Everything reasonBoard writes to stderr (decisions opened, outcomes, HTTP errors) ends up in Claude Code's MCP logs.
On Windows they're under:

```
%LOCALAPPDATA%\claude-cli-nodejs\Cache\<project>\mcp-logs-reasonboard\
```

Those logs also record every tool call (`Calling MCP tool: request_decision`), which is the quickest way to
tell whether the agent actually called reasonBoard.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| The agent answers in text and no browser opens | The agent didn't call the tool (check the logs). Name it in your prompt: "use the reasonBoard request_decision tool" |
| The page loads but shows an error, or no option cards | The running server is older than the page. Reconnect it with `/mcp` |
| The browser doesn't open | Headless machine, or `REASONBOARD_NO_OPEN` is set. Open the URL from the first progress message |
| A tool that exists isn't listed | Claude Code cached the tool list. Reconnect with `/mcp` |
| The agent stops waiting while you're away from the page | `REASONBOARD_AWAY_GRACE_MS` is set: that frees its chat for your answer. Write to it when you're back (even "continue"), or unset it |
| The agent pauses after 45 seconds, or 2.5 minutes | Its client ends a call before 10 minutes, so it waits once. Say "continue" when you're done on the page. In Codex and Antigravity, `reasonboard setup` raises that limit: see [How long one call waits](configuration.md#how-long-one-call-waits) |
| The view says "Agent not responding", or the client asks for permission again and again | The client asks before each reasonBoard call. [Allow the tools once](configuration.md#allow-reasonboards-tools-once) |
| `setup` doesn't find an agent | Its command isn't on the PATH and it has no settings folder yet. Start the agent once, or name it: `setup codex` |
| `setup` says a file is not valid JSON | Fix the file first: reasonBoard leaves it alone rather than risk your settings |
| The agent still asks after `setup` | Start a new session. If it still asks, one of your own `ask` or `deny` rules, or a company policy, comes first |
| Your client ends reasonBoard's tool calls with a timeout | Its tool-call limit is lower than reasonBoard expects. Set `REASONBOARD_WAIT_SLICE_MS` under it: see [How long one call waits](configuration.md#how-long-one-call-waits) |
| `npm run preview` fails with a module or import error | Run `npm run build`: the preview runs the compiled code in `dist/` |
| **Download PNG** saves an `.svg` file instead | The browser refuses to read back a canvas drawn from a `<foreignObject>` (older Safari). The SVG is the same picture: open it in a browser, or use Chrome, Edge or Firefox for PNGs |
| **Copy as image** shows a red icon | The browser can't put images on the clipboard (no `ClipboardItem`), or the page isn't on `127.0.0.1`/`localhost`. **Download PNG** still works. The cause is in the browser console |
| A new `ui/` module fails to load (404 in the console) | It isn't listed in `src/http.ts`, or the server was started before it was. See the rules above |
