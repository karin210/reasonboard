# Changelog

## 1.1.0 (2027-01-02)

- **`setup` after `npm i reasonboard`:** it registers `npx -y reasonboard`, like everywhere else, instead of the copy in that project, which stopped working in every
  project once that one was deleted. If you set it up that way, run `npx reasonboard@latest uninstall` and then `npx reasonboard@latest setup`.
- **Far fewer tokens while you decide:** the agent is woken every 55 minutes in Claude Code and OpenCode, instead of every 10. In Codex and Antigravity too, if you run
  `reasonboard setup` again, which raises their time limit for reasonBoard's calls only. To write to the agent in its chat meanwhile, press Esc first.
- **No more calls every few seconds:** where a client ends a call before 10 minutes (Cursor, Gemini CLI, Cline, Zed and others, older versions, and Codex and Antigravity
  without `setup`'s longer limit), the agent waits once and then pauses, instead of reading the whole conversation again every 45 seconds or 2.5 minutes. The page says so,
  and what you do there waits until you say **continue** to it in its terminal.
- **Progress messages only when they are needed:** they keep a long wait open in Claude Code too, which ends a call after 30 minutes of silence. One goes out every 22.5 minutes there and
  every 45 seconds in OpenCode, instead of every 15 seconds. They use no tokens. If you gave reasonBoard a `timeout` in OpenCode, keep it at 60 seconds or more.
- **A choice made while the agent is paused is kept for 2 hours** instead of 10 minutes, so a late **continue** still finds it.
- **`uninstall` says when the package is still in your project,** and how to remove it.

## 1.0.0 (2026-12-31)

- **The page opens sooner:** it shows the options and the recommendation as soon as the agent has them. The comparison, the diagram and the rest come in one by one,
  with a note of what is on its way, and you can already ask or decide.
- **Mockups copied from your files:** the agent names the file and the lines of a component, and reasonBoard copies its markup and styles. It takes the agent less
  time and fewer tokens, and the mockup is closer to the real one.
- **Fewer tokens per conversation:** the option format is told to the agent once instead of three times.
- **Fewer tokens while you decide:** the agent is woken every 10 minutes in Claude Code and OpenCode, instead of every 45 seconds. In Codex and
  Antigravity, every 2.5 minutes, or every 10 if you run `reasonboard setup` again, which raises their time limit for reasonBoard's calls only.
  To write to the agent in its chat meanwhile, press Esc first.
- **Pick the agents in `setup`:** `reasonboard setup` lists the agents it found, all checked. Uncheck the ones to leave as they are.
- **Weigh another option:** type one next to the **Options** title and press **Add**. The agent assesses it like the others, and its card,
  scores, diagram and mockup join the page. If it can't be an option here, the page says why.
- **Remove an option:** press **×** on its card and everything about it goes too: its mockup, its column, its tabs, its part of the charts and its deep dive. Put it back
  whenever you like, as it was. If it was the recommended one, the agent recommends another.
- **Two designs of an entire view, not more:** next to today's, unless you ask for a number. Then you get that many, up to 12.
- **Add and remove metrics and risks:** type what else you want considered under any **Metrics** or **Risks** block, on the main page or a deep
  dive, and the agent fills in its numbers or its place in the matrix. Take off what doesn't matter to you with **×**, and put it back whenever you like.
- **Make the comparison yours:** click the dots in the **Weight** column, marked **editable**, to set how much each criterion matters and press
  **Recalculate** to update the totals. Remove criteria, or add your own and the agent scores every option by them.
- **Change a block from the discussion:** point at any block, the comparison or the diagram and ask for a change. The agent edits it in place instead of adding
  another one, and the thread links to it. If that kind of block can't show what you ask for, the answer says why.
- **See a component before building it:** ask the agent to compare designs of a UI component, or how one would look with a change ("the hero without the logo's grey
  background"), and the view shows it as it is today and as each option leaves it. It uses your own code and your project's images, and only what the option changes differs:
  hover, states, phone width and dark theme included. Your project isn't touched.
- **See an entire view before building it:** ask for designs of a whole page or screen and compare them as mockups. The first section shows at once and the rest
  come in one by one, with a note of what is still on its way or couldn't be drawn.
- **Simulated components in mockups:** what can't run or load in a mockup (a map, a chart drawn by a script, a payment field) is no longer left out. The agent recreates it
  from your code, and a warning says which ones and why. **Not drawn** is only for what couldn't be recreated either.
- **Look at the mockups your way:** put them **Side by side** or **Stacked**, zoom in and out, or drag to move around (the pointer turns into a hand). They take the full width of the window, and all of them move
  together, section by section, so you always compare the same part. Turn off **Sync views** to move each one on its own.
- **Mockups easier to tell apart:** each one has its option's name on a band joined to it, with more space between them. The band of the option you choose turns orange.
- **Point at any element of a mockup:** the context picker now goes inside them. Zoom in, pick a button, ask for another color, and only that button changes, only in that option.
- **Component focus:** press **Focus on this component** after picking it, or ask for it in the discussion, and the Component focus page opens in a new tab, comparing only that component across the options,
  without its neighbors: just the component and what is behind it.
  What you write there is about that component, in every option: "bigger", "how would it look in green?" or "suggest other texts" change the mockups, and "why?" only gets an answer.
  Those changes stay on that page until you press **Save change** in one main option or in all, or **Discard**.
- **A decision of its own for one component:** if you move on to something else on the Component focus page (from the art style to the font of a title), the agent asks whether the page should be about it.
  Say yes and the page compares options for that alone, with new blocks (metrics, risks, code, charts…) chosen to assess it. Then **Apply now**, and the agent changes that component in your project while the main decision stays open, with how it's going right above the bar; or **Save change**, and it becomes part of the main decision.
  You pick which main options have it, all or some, and their mockups show it. If your choice needs something of a main option that your project doesn't have yet, a warning above the bar says so: apply only what it needs, or that whole option.
  If you choose another main option later, the agent adapts what it had added.
- **Mockups that follow your code:** when you apply something from the page, the agent draws the mockups again from the code right after, so **Today** and every option have it, and no two end up showing the same. If you change your code yourself while you decide,
  press **Update mockups**: reasonBoard compares the files they come from and asks the agent only about the ones that changed. You keep the old mockups until the new ones are ready, and what you saved stays on top.
- **Partial decisions:** apply one part of an option without choosing it. Write "meanwhile, move the quick start right after the hero" and the agent does only that in your project, with the main decision still open.
  If it isn't clear whether you mean the project, two buttons ask: **Apply it in the project** or **Only show it here**. The main page lists what is applied and the files that changed, and the option you choose later builds on it, or adapts it.
- **Each tab has its own message:** what you type in the discussion, and what you attach with the context picker, no longer shows up in the decision's other tabs.
- **A reference goes with your next message:** switch topics after attaching it and it comes along, so a suggested question is always sent with its reference and none is left behind.
- **No need to point at everything:** each message tells the agent which tab you sent it from and what was on screen (the blocks, their tab, the phone width, the dark theme), so it knows what "this" is
  and changes it on the page when that is what you want.
- **No more Record decision switch:** the agent documents every decision you submit. If you don't want a record for one, tell the agent in its chat before you submit.
- **More help links:** the **Add** button of the options, **Sync views**, **Update mockups**, **Focus on this component** and the controls of a Component focus page (**Original options**, **Seen as in**, **Show it in** and **Save change**) have a **?** too. All of them, and **Docs**, open the guide at its new address, [reasonboard.site](https://reasonboard.site/).
- **Your editors only:** the **Linked editor** picker lists the editors installed on your computer, instead of every one reasonBoard supports.
- **File links on WSL:** they open your project's files in VS Code, Cursor or Zed on Windows.

## 0.1.0-beta.4 (2026-12-23)

- **Why, if you like:** the decision bar has an optional text box for your reason, to the left of your choice.
- **Decision records (ADRs):** once you choose, the agent documents the decision in your project, following its conventions, or as a
  Markdown file in `docs/` if it has none. It builds the reasoning on what you wrote, without quoting you, and sums up the other criteria that weighed most.
- **Record decision:** a switch in the decision bar turns the record off for that decision, and folds the reason's box away.
- **Asks before building:** if your choice changes what the project has today, the agent asks in its chat before it starts.
- **Recommendation:** the agent's recommendation stands out in blue, as does the **Recommended** tag on its option.
- **Visuals that explain the choice:** the agent starts from what you need to understand to choose. For state managers, caching or events it
  leads with a data-flow graph per option, following the same action through each, instead of a snippet of the setup code.
- **Setup asks about permissions separately:** `reasonboard setup` first asks to register reasonBoard, then, as an optional question, to
  allow its tools, showing the exact rule and file for each agent. **Changed:** `--yes` now only registers; add `--allow` to allow the
  tools too.
- **`reasonboard uninstall`:** removes reasonBoard's registration and rules from your agents, after asking, and nothing else.

## 0.1.0-beta.3 (2026-12-22)

- **Link in the chat:** the agent writes the decision view's link in its chat as soon as it opens, so you can get back to
  the page if you close its tab.
- **Deep dives start sooner:** the page opens with the option's pros, cons and criteria scores, under **From previous
  reasoning**, and the agent is asked for one short section first, before it reads more code for the rest.
- **Visuals that fit the decision:** the page no longer ends with a diagram every time. The agent picks what shows the
  difference best, often a small code snippet before and after for each option.
- **Discussion panel:** it slides in and out, and the page moves with it (at once if your system asks for reduced motion).
- **Focus outline:** it goes around the whole control, instead of cutting it before its **?**.
- **Fixed:** picking something on the page to add to a discussion message failed, and nothing was added.

## 0.1.0-beta.2 (2026-12-22)

- **Languages:** the page's own text follows the language you write to the agent in, in English and Spanish. See
  [Languages](docs/languages.md).
- **Decision bar:** choosing, confirming and stopping the task are all in the bar at the bottom, on every page. The button that sends your choice is now **Submit decision**.
- **Diagrams:** text in graphs and sequence diagrams is never smaller than 11 px by default, also with several in one
  section, and all of them can be zoomed, as the architecture diagram could.
- **Help:** a **?** inside the main controls opens the part of the website's guide that explains them, and **Docs** in the top bar opens the whole guide.
- **New look:** the logo, colours and fonts of the website, in light and dark. The fonts come with the package: nothing is loaded from the internet.
- **Top bar:** the project's folder name is no longer shown.
- **Fixed:** a file path used as a label in a diagram was left blank.

## 0.1.0-beta.1 (2026-12-21)

First public beta.

- **Decision view:** options with pros and cons, a weighted comparison and diagrams, opened in the browser by the
  agent when its answer compares engineering paths.
- **Discussion:** ask the agent about anything on the page; it can revise the options, add new ones and add charts,
  diagrams or tables on demand.
- **Deep dives:** each option in its own tab, with links that open project files in your editor.
- **`reasonboard setup`:** registers reasonBoard in Antigravity CLI, Claude Code, Codex, Cursor, Gemini CLI, Cline CLI, Zed and
  OpenCode, and allows its tools, after asking.
- **Platforms:** Windows, macOS and Linux, including WSL, with Node.js 20 or later.
