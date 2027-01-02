# Configuration

## Requirements

- Node.js 20 or later
- An MCP client that supports stdio servers, such as Claude Code, OpenCode, Codex or Antigravity

## Set up your agents

```bash
npx reasonboard setup
```

There is nothing to clone or build, and your projects can be in any language: Node only runs the server.

It finds the coding agents on this machine, shows what it would change, and asks two separate questions:

1. **Where do you want to set up reasonBoard?** All the agents are checked: uncheck the ones to leave as they are. It's registered for all your
   projects, and an existing registration is kept as it is.
2. **Allow reasonBoard's tools?** This one is optional. It shows the exact rule and the file it goes in for each agent. If you say no,
   reasonBoard works the same, but the agent may ask you before each call: see [why that matters](#allow-reasonboards-tools-once).

It covers Antigravity CLI, Claude Code, Codex, Cursor, Gemini CLI, Cline CLI, Zed and OpenCode. Comments and
other settings in their files are kept, a file that doesn't parse is left alone, and running it again changes
nothing. Then start a new session in each agent.

```
Already registered: Claude Code

Where do you want to set up reasonBoard?

  [x] Codex   register
> [ ] Cursor  leave as it is

Up/Down: move   Space: check or uncheck   A: all or none
Enter: continue with 1 of 2   Esc: cancel

Optional: let them use reasonBoard's 5 tools without asking each time. It covers only reasonBoard's tools:
everything else your agents do is asked as before. This is what would be added:

  Claude Code  mcp__reasonboard__* in permissions.allow
               /home/you/.claude/settings.json
  Codex        default_tools_approval_mode = "approve" in [mcp_servers.reasonboard]
               /home/you/.codex/config.toml

Allow reasonBoard's tools? [y/N]
```

| Option | Effect |
|---|---|
| `setup codex zed` | Only the agents you name, without the list: `antigravity`, `claude`, `codex`, `cursor`, `gemini`, `cline`, `zed`, `opencode` |
| `--dry-run` | Show the changes and stop |
| `--yes` | Don't ask (for scripts). Only registers, unless you add `--allow` |
| `--allow` | Allow reasonBoard's tools too, without the second question |
| `--no-allow` | Don't allow them, and skip the second question |

An agent you uncheck isn't touched: no registration, no rule. It doesn't remove reasonBoard from one that has it: for that, see [Uninstall](#uninstall).
Where the terminal can't show checkboxes, the list is numbered and works the other way round: type the numbers of the agents you want, like `1 3`, or `all`.
With a single agent to set up, it's a yes or no question.

Cursor gets a question of its own: the rule goes in a file whose list replaces the one in Cursor's settings.

In Codex and Antigravity, `setup` also raises the time limit of reasonBoard's calls to 1 hour, and only of those, so that one wait can last 55 minutes: see
[How long one call waits](#how-long-one-call-waits). If they had reasonBoard already, run `setup` again to raise it, also if `setup` itself raised it to 15 minutes in
version 1.0.0. A limit of your own stays as you set it.

An agent counts as installed when its command is on the PATH or its settings folder exists. reasonBoard is registered
as `npx -y reasonboard`, so you don't need to `npm i` it in your projects.

**To undo it**, see [Uninstall](#uninstall).

### If you ran `npm i reasonboard`

It does no harm, but it only adds the package to that project: your agents don't know about reasonBoard until you run `setup`. You can
take it out with `npm uninstall reasonboard`, and reasonBoard keeps working in your agents.

`setup` registers `npx -y reasonboard` from an installed copy too, in a project or global, and not the path of that copy. Each time an agent
starts reasonBoard, npx uses the copy installed in the project you're in, if there is one, and otherwise its own cache, downloading the
package if it isn't there. So deleting a project, or the package, doesn't break it.

**In version 1.0.0**, `setup` registered the path of the installed copy, like `node /path/to/project/node_modules/reasonboard/dist/index.js`. If
reasonBoard stopped starting after you deleted a project or its `node_modules`, register it again. `setup` keeps an existing registration,
so remove it first:

```bash
npx reasonboard@latest uninstall
npx reasonboard@latest setup
```

The sections below do the same by hand.

## Uninstall

```bash
npx reasonboard uninstall
```

It shows what it will remove, asks, and takes out of each agent reasonBoard's registration and the rules that allow its tools,
including ones you added by hand to the same lists. Everything else in those files stays, comments included, and so do the decision
records in your projects. It takes agent names, `--dry-run` and `--yes`, like `setup`.

What it leaves for you, and says so when it finds it:

- **Registrations inside a project**, like a `.mcp.json`: it doesn't search your projects.
- **A settings file that doesn't parse**, or a Codex entry written in a form it doesn't edit.

It doesn't remove the package itself. If you ran `npm i reasonboard` in a project, also run `npm uninstall reasonboard` there (the command
reminds you when you run it in that project). If you installed it globally, run `npm uninstall -g reasonboard`.

To remove only the rule and keep reasonBoard, delete it from the file in [the table below](#allow-reasonboards-tools-once).

## Register with Claude Code

```bash
claude mcp add --scope user reasonboard -- npx -y reasonboard
```

`--scope user` makes reasonBoard available in every project. Leave it out to register it only for the current one.

Check it with `claude mcp list` (it should say `✔ Connected`). Remove it with
`claude mcp remove --scope user reasonboard`.

## Register with other clients

Always the same command: `npx -y reasonboard`. After editing a file, start a new session in the client.

> **On Windows**, `npx` is a batch file, which some clients can't start directly. If the server doesn't start, use
> `cmd` as the command and `/c`, `npx`, `-y`, `reasonboard` as its arguments. `setup` registers it that way on Windows.

**Codex**, in `~/.codex/config.toml`:

```toml
[mcp_servers.reasonboard]
command = "npx"
args = ["-y", "reasonboard"]
startup_timeout_sec = 60
tool_timeout_sec = 3600
env = { REASONBOARD_WAIT_SLICE_MS = "3300000" }
```

Codex gives a server 10 seconds to start by default, and the first `npx` run also downloads the package:
`startup_timeout_sec` leaves room for it. The last two lines are optional, and go together: they let
[one call wait](#how-long-one-call-waits) 55 minutes.

**OpenCode**, in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "mcp": {
    "reasonboard": { "type": "local", "command": ["npx", "-y", "reasonboard"], "enabled": true }
  }
}
```

In OpenCode 2 the servers go in `mcp.servers` instead of `mcp`, without `enabled`.

**Antigravity**, in `~/.gemini/config/mcp_config.json` (or `.agents/mcp_config.json` in a project):

```json
{
  "mcpServers": {
    "reasonboard": {
      "command": "npx",
      "args": ["-y", "reasonboard"],
      "timeoutSeconds": 3600,
      "env": { "REASONBOARD_WAIT_SLICE_MS": "3300000" },
      "tools": { "request_decision": { "eager": true } }
    }
  }
}
```

`"eager": true` matters: by default Antigravity shows the model only the names of a server's tools, and
reads a tool's description from disk when it thinks of using it. With it, `request_decision`'s description
(which says when to open a view) is in front of the model all the time, as in the other clients.
`timeoutSeconds` and `env` are optional, and go together: they let [one call wait](#how-long-one-call-waits) 55 minutes. In Antigravity
that limit also covers starting the server.

**Cursor, VS Code, Windsurf, Gemini CLI and Cline CLI** use the same shape:

```json
{
  "mcpServers": {
    "reasonboard": { "command": "npx", "args": ["-y", "reasonboard"] }
  }
}
```

| Client | File |
|---|---|
| Cursor | `~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project |
| VS Code (Copilot) | `~/.copilot/mcp-config.json`. Add `"type": "stdio"` and `"tools": ["*"]` to the entry |
| Windsurf (now Devin Desktop) | `~/.config/devin/mcp_config.json`, or `%APPDATA%\devin\mcp_config.json` on Windows |
| Gemini CLI | `~/.gemini/settings.json` |
| Cline CLI | `~/.cline/data/settings/cline_mcp_settings.json` |

VS Code's older `mcp.json` (**MCP: Open User Configuration**, or `.vscode/mcp.json`) calls the list `servers`, not
`mcpServers`. It belongs to the Local harness, which VS Code removes in February 2027.

**Zed** calls them `context_servers`, in its `settings.json` (`~/.config/zed/`, or `%APPDATA%\Zed\` on Windows):

```json
{
  "context_servers": {
    "reasonboard": { "command": "npx", "args": ["-y", "reasonboard"], "env": {} }
  }
}
```

## Run it from source

To work on reasonBoard itself, or to try a change before it's released:

```bash
npm install
npm run build        # compiles src/ to dist/
node dist/index.js setup
```

This registers `node <this copy's dist/index.js>` instead of `npx`. An agent that already has reasonBoard registered
keeps the entry it has: remove it first to switch between the two, or if you move the folder. By hand, use the
**absolute** path, because clients start the server from your project's directory:

```bash
claude mcp add --scope user reasonboard -- node /absolute/path/to/reasonboard/dist/index.js
```

> **After every `npm run build`, reconnect the server** (`/mcp` in Claude Code). A running server keeps the
> code, and the page, that it started with.

## Allow reasonBoard's tools once

Many clients ask before each MCP tool call. With reasonBoard that is a lot of prompts: every answer or deep dive is a
call, and so is every [wait](#how-long-one-call-waits) for you, which starts again when you say "continue". The prompt
appears in the client, not in the view, so the agent looks stuck until you go and approve it.

Only you can allow the tools: a server can't do it for itself. `setup` offers it as an optional question. If you said no there,
or registered reasonBoard by hand, this adds only the rule, wherever reasonBoard is registered in your user settings:

```bash
npx reasonboard allow
```

`--dry-run` shows what it would do. Name the agents when reasonBoard is registered only inside a project
(`allow antigravity claude`).

To do it by hand, this is what it writes:

| Agent | File | Rule |
|---|---|---|
| Antigravity CLI | `~/.gemini/antigravity-cli/settings.json` | `"permissions": { "allow": ["mcp(reasonboard/*)"] }` |
| Claude Code | `~/.claude/settings.json` | `"permissions": { "allow": ["mcp__reasonboard__*"] }` |
| Codex | `~/.codex/config.toml` | `default_tools_approval_mode = "approve"` under `[mcp_servers.reasonboard]` |
| Cursor | `~/.cursor/permissions.json` | `"mcpAllowlist": ["reasonboard:*"]`. This list **replaces** the one in Cursor's settings, so `setup` asks about it separately, and `allow` only starts it when you name `cursor` |
| Gemini CLI | `~/.gemini/settings.json` | `"trust": true` in `mcpServers.reasonboard` |
| Cline CLI | `~/.cline/data/settings/cline_mcp_settings.json` | The five tool names in `autoApprove`, in `mcpServers.reasonboard` |
| Zed | `settings.json` | `"mcp:reasonboard:<tool>": { "default": "allow" }` for each tool, in `agent.tool_permissions.tools` |

Agents the command doesn't cover:

- **OpenCode** allows tools by default: nothing to do, unless your own rules ask.
- **VS Code, Windsurf, Copilot CLI, the Antigravity app** and others: when the prompt appears, choose the option that
  remembers the approval instead of allowing it once. It may cover only the tool being asked about, so expect it
  up to five times.

On a machine managed by a company, an admin policy can override these rules.

The rules use the name `reasonboard`: if you registered the server under another name, add them by hand.

**What you're allowing:** reasonBoard's tools show a page on your machine and read files of the project; they don't
write files or run commands. `close_decision` records a choice you made in the chat: with the rule, only the
agent's own question ("Close the decision view and go with *X*?") stands before it. To keep a prompt there,
allow the other four by name instead.

## When the agent opens a view by itself

You don't have to ask for reasonBoard. The agent opens a view when its answer would compare two or more
engineering paths (libraries, architectures, data models, APIs, infra, migrations, designs) at more than a
few short paragraphs: a question like "X or Y?", "how should we…?" or "what are our options for…?", or a
fork with real trade-offs in the middle of a task. The rule of thumb it's given: if it would write a table,
or pros and cons for each option, it shows the view instead. Short answers with one clear path stay in the
chat.

The rule is given twice, because clients show different things to the model:

| Where | Seen by |
|---|---|
| The server's MCP `instructions` (the first 512 characters hold the whole rule, as Codex advises) | Claude Code, OpenCode and Codex put them in the prompt, even when the tools themselves are deferred |
| The start of `request_decision`'s description | Every client, once it shows the tool (Antigravity: with `"eager": true`, see above) |

To open one on purpose, just ask: "show me the options in reasonBoard".

## macOS, Linux, WSL and remote machines

The page opens in your default browser. If it can't, the agent has the link and gives it to you: open it yourself.

| Where | How the page opens |
|---|---|
| Windows, macOS | The default browser |
| Linux with a desktop | `xdg-open` (package `xdg-utils`), or `gio` |
| WSL | Your Windows browser. The links to project files open in [VS Code, Cursor or Zed on Windows](decision-view.md#on-wsl) |
| Remote through VS Code (SSH, containers) | VS Code opens it on your computer and forwards the port, when the agent runs in its terminal |
| Remote through plain SSH, or no desktop | It doesn't open. The page is served on the remote machine's `127.0.0.1`, on a port that changes: forward the one in the link, e.g. `ssh -L 41234:127.0.0.1:41234 user@host`, then open the link |

**The server doesn't start in a desktop app (Cursor, Zed…)**, but `npx` works in your terminal: apps opened from the Dock or
a menu may not see a Node installed with nvm, fnm or similar. Use the full path that `which npx` prints as the
command, or open the app from the terminal.

## Environment variables

| Variable | Default | Effect |
|---|---|---|
| `REASONBOARD_TIMEOUT_MS` | *(unset: no timeout)* | Give up waiting for the developer after this many milliseconds (outcome `timeout`). The clock runs across "still waiting" and "away" results and restarts after each question |
| `REASONBOARD_WAIT_SLICE_MS` | *(by client)* | The longest one call waits. At 10 minutes (`600000`) or more, the agent then calls again by itself; under that, it pauses until you say "continue". Keep it under your client's tool-call limit. See [How long one call waits](#how-long-one-call-waits) |
| `REASONBOARD_AWAY_GRACE_MS` | *(unset: off)* | End the wait (`away`) once the developer has been out of the view this long, so the agent's chat is free without Esc. Off by default: the agent keeps waiting wherever they are |
| `REASONBOARD_OPEN_GRACE_MS` | `30000` | Before the developer has looked at the view at all: how long the first wait lasts before `away`, with the link for the agent to pass on |
| `REASONBOARD_NO_OPEN` | *(unset)* | Don't open the browser. The URL still appears in the first progress message. Useful on headless machines and in tests |
| `REASONBOARD_IDLE_SHUTDOWN_MS` | `30000` | How long the HTTP server stays up after the last open decision settles |
| `REASONBOARD_EDITOR` | *(detected, else `vscode`)* | The editor that clickable references open: `zed`, `vscode`, `cursor`, `windsurf`, `vscodium`, `idea`, `webstorm`, `pycharm`, `phpstorm`, `goland`, `rider`. Detection only works when the agent runs in an editor's terminal. Without it, links open in VS Code, or in the first editor found if VS Code isn't installed. The page's **Linked editor** picker overrides it until the MCP server restarts |
| `REASONBOARD_UI_LIVE` | *(unset)* | Re-read `ui/` files on every request instead of once at startup. Set automatically by `npm run preview` |

To pass one through Claude Code:

```bash
claude mcp add --scope user reasonboard -e REASONBOARD_TIMEOUT_MS=900000 -- npx -y reasonboard
```

## Timings

| What | Value |
|---|---|
| One wait, at most | 55 min, 2.5 min or 45 s, [depending on the client](#how-long-one-call-waits) (configurable) |
| The shortest wait after which the agent calls again by itself; after a shorter one, it pauses | 10 min |
| Progress message while the agent waits | every 22.5 min in Claude Code, every 45 s in OpenCode |
| The developer out of the view before the agent stops waiting | never (configurable) |
| The agent's next call is overdue after "still waiting" (the page says to check its terminal) | 15 s |
| The agent has been working on a question this long (the page suggests the same) | 60 s |
| Page status poll | every 2 s |
| An open decision with no activity and no waiting agent is dropped | after 2 h |
| A settled decision stays viewable | 10 min (2 h if the agent wasn't listening, so that it still gets it) |
| HTTP server shutdown when idle | 30 s (configurable) |

## How long one call waits

While you decide, the agent waits inside a tool call. Every client ends a call that takes too long, so reasonBoard ends it first. If the
agent calls again, its model reads the whole conversation again, which uses tokens. So one wait lasts 55 minutes where the client
allows it, and most decisions need no second call. Where a call can't last even 10 minutes, the agent waits once and then pauses:

| Client | It ends a call after | Progress message | One wait lasts | Then the agent |
|---|---|---|---|---|
| Claude Code | 30 min **of silence** | every 22.5 min | 55 min | calls again |
| OpenCode 1.19 or later | 60 s **of silence** | every 45 s | 55 min | calls again |
| Codex 0.174 or later, and Antigravity, with `setup` | 1 h in total | | 55 min | calls again |
| Codex 0.174 or later, without it | 5 min in total | | 2.5 min | pauses |
| Antigravity, without it | 3 min in total | | 2.5 min | pauses |
| Others, and older versions | unknown, 60 s in some | | 45 s | pauses |

- **Of silence or in total:** Claude Code and OpenCode only end a call that has said nothing for that long. reasonBoard sends them a progress message before that,
  which starts the count again, so a wait can last longer than the limit. The model doesn't see it, so it uses no tokens. In the others the limit is for the whole call.
- You can take as long as you need. While the agent is paused the page says so, and you can keep reading, asking and deciding there: say
  **continue** to it in its terminal and it gets all of it. Each question it answers starts a new wait.
- If you ran `setup` with version 1.0.0, Codex and Antigravity wait 10 minutes: run `npx reasonboard@latest setup` again for 55.
- Why not longer: Claude keeps a conversation cached for an hour at most, and reading it again costs several times more after that.
- If you set `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` in Claude Code, the messages follow it. If you gave reasonBoard a `timeout` in OpenCode, keep it at 60 seconds or more.
- For another client, raise its limit for reasonBoard, if it has one, and set `REASONBOARD_WAIT_SLICE_MS` a few minutes under it: from 10 minutes
  (`600000`) on, it calls again too, instead of pausing.
- **What you write in the agent's chat waits too.** Press Esc first, so that it reads it at once. Claude Code moves a call to the background
  after 2 minutes: from then on you can write without Esc, and your choice still reaches the agent. After each "still waiting" there is
  a new call, so those 2 minutes start again.
- In Claude Code, a limit set with `MCP_TOOL_TIMEOUT` is respected: under about 13 minutes, the agent pauses. If you gave reasonBoard's entry a `timeout`, set
  `REASONBOARD_WAIT_SLICE_MS` under it: reasonBoard can't see that one.

## No timeout by default

Discussions can take a while, so a decision stays open as long as the developer needs. That doesn't keep
the agent stuck:

- Each call ends before the client's [time limit](#how-long-one-call-waits), and then the agent calls again by
  itself, or pauses if that limit is under 10 minutes. Leaving the view doesn't stop it, unless `REASONBOARD_AWAY_GRACE_MS` is set.
- **Esc** while the agent waits stops the wait, not the decision: the view keeps working. The agent handles
  what the developer writes, ending each reply with a line saying the view is paused. When they say
  "continue", it calls `wait_decision`, which picks up what happened there.
- If you decide while the agent is paused, your choice is kept for 2 hours: say "continue" before that.
- A view left open with no activity and no waiting agent is dropped after 2 hours. **Stop task**
  or `REASONBOARD_TIMEOUT_MS` close it sooner.
