# The decision view

The page reasonBoard opens in the browser, with all the options. When there are others (the [deep dive](deep-dive.md) of an option, the Component focus page), this one is **the main page**. It follows your system's light or dark theme.

**Closed the tab by accident?** The agent writes the page's link in its chat when it opens ("Decision view: http://127.0.0.1…").
Open it again: everything is still there. It works while the decision is open and the agent's session is running.

## Language

The view is in the language you write to the agent in. The page's own text (buttons, labels, messages) is available in
**English** and **Spanish**; in any other language it stays in English. See [Languages](languages.md).

## Top bar

- **Status pill**: the agent's connection to the page, with a coloured dot.
  - Green, "Agent connected · waiting for you": the agent is waiting on your decision. To talk to it in its
    chat first, press Esc there: without it, the agent may not read what you write until you answer on the page. See
    [How long one call waits](configuration.md#how-long-one-call-waits).
  - Grey (pulsing), "Agent connected · answering…" (or "working…"): the agent is busy with something from
    the page. "Writing the rest…" means that sections of the page are still [on their way](#the-page-opens-before-all-of-it-is-there).
  - Amber, "Agent paused · not watching this page": the agent isn't waiting on the page (you pressed Esc,
    wrote to it in its chat, its client [doesn't let it wait longer](configuration.md#how-long-one-call-waits), or the page didn't get your
    focus in its first 30 seconds). A strip under the top
    bar says so. A click here is still recorded, and questions asked here wait, until you say **continue** to
    it in your terminal. See [Answering in the chat](discussion.md#answering-in-the-chat).
  - Amber, "Agent not responding · check its terminal": the agent should have called again and didn't. Its
    client may be **asking for your approval** there. The strip says so; if there's no prompt, say **continue**.
    To avoid these prompts, see [Allow reasonBoard's tools once](configuration.md#allow-reasonboards-tools-once).
  - If the agent works on something for over a minute, the pill stays grey and the strip suggests looking at its
    terminal, for the same reason.
  - Green with a check, "Decided · you can close this tab" (or "Stopped", "Closed"), once the
    decision is closed.
  - A countdown after "waiting for you", only if a timeout is configured.
- **Linked editor**: the editor that project references open (Zed, VS Code, Cursor, JetBrains IDEs…). It lists the ones found on your computer, and appears once that is known. The choice applies to every open reasonBoard tab. It only appears when the page has a reference that can be opened, and shows up as soon as one does (for example when a deep dive's files or an answer with a file path arrive).
- **Docs**: opens the [guide](https://reasonboard.site/guide) in a new tab.

### Help

The **?** inside a control opens the part of the [guide](https://reasonboard.site/guide) that
explains it, in a new tab, in English or Spanish like the page. There is one for the status pill, the linked editor, your
reason, your choice, **Stop task**, **Submit decision**, the **Discussion** button, the discussion's topics,
**Start topic**, the context picker, the **Add** button of the options, **Sync views**, **Update mockups**, **Focus on this component** and, on a Component focus page, **Original options**, **Seen as in**, **Show it in** and **Save change**.

## Header

The decision title (always a sentence, never a question) and its context. The context sits in its own box under a
**Context** heading, set apart from the title, and is rendered as Markdown: headings, lists, bold, italics, code, quotes and code
blocks. Long context collapses, fading out at the bottom of the box, behind **Show full context** (below the
box) so the options stay on the first screen.

The agent's **recommendation** appears as a blue callout naming the option (its card has a **Recommended** tag in the same blue), in a column
beside the title and context (below them on narrow screens). It's never preselected.

## Project references

Files, functions and types the agent mentions are clickable when they're real:

- **Files** (`app/stores/auth.ts`, `auth.ts:42`) open in your editor, at the line when one is given.
  Partial paths work when they match exactly one file in the project.
- **Functions and types** (`ensureReady()`, `RequireUid`) open where they are **defined**. reasonBoard looks up
  the definition in the project's source files.
- **Folders** (`app/stores/`) copy their path when clicked. Opening a folder in an editor would open a new
  workspace window.

Linked references are shown in orange with an underline. Library methods, routes and anything
not found in the project stay plain. The first time, your browser asks whether to open the editor: tick
"always allow" to skip that afterwards.

### On WSL

When the agent runs inside WSL, the links open the editor you have on Windows, with the project's path as Windows sees it
(`//wsl.localhost/Ubuntu/home/…`, or `C:/…` for what is under `/mnt/c`).

- They work in **VS Code**, **Cursor** and **Zed**, and the **Linked editor** picker only offers those. The others haven't been tried:
  one set in `REASONBOARD_EDITOR` is offered too, but it may not open the file.
- The first time, VS Code asks whether to allow the host `wsl.localhost`, which is your own WSL. Tick **Permanently allow host** and press **Allow**.

## Option cards

Each card shows:

- the name, a summary, and tags (*Recommended*, *New* or *Updated* when the agent changed it during the discussion);
- badges for **effort**, **risk** and **reversibility**, coloured by level;
- **weighted fit**, the option's scores weighted by criterion importance, as a percentage;
- pros (+) and cons (−);
- a **Dive into →** link that opens the option in its own tab, with the deep dive's status next to it (*Preparing deep dive…*, *Deep dive ready*). See [Deep dive](deep-dive.md).

The cards are for reading and comparing: you choose in the [decision bar](#decision-bar). The card of the option
chosen there is outlined and tagged *Your choice*, its column in the matrix is highlighted, and the diagram and the
overview's tabs switch to it.

### Weigh another option

Type an option next to the **Options** title and press **Add** (or Enter). The agent researches it and
judges it like the others. Meanwhile, a dashed card with what you typed holds its place, and says whether the agent
is weighing it, is busy with something else, or is paused. The button reads **Loading...** and the agent's status in
the header is highlighted until it answers; type another option and the button goes back to **Add**. Then its card arrives with a **New** tag, and the
option joins the comparison, the diagram, the blocks with a tab per option, the mockups and the list in the decision bar.

- If it can't be an option here, or it's the same as one on the page, nothing is added and a highlighted note under the title says it can't be compared on this subject, and why.
- A decision holds up to 6 options, counting the ones being weighed, or up to 12 if you asked the agent for that many. At the limit, the box is disabled.
- An option you removed doesn't count. Type its name and it comes back at once, as it was.
- It doesn't use up one of your questions. You can still ask for an option in the [discussion](discussion.md#asking-for-new-ui).

### Remove an option

Press **×** on its card. Everything about it leaves the page with it: its column in the comparison, its tabs, mockups and diagram, its deep dive, its place in the
decision bar, and its bars, columns or rows in the charts and tables that show every option.

- **Put it back** from **Removed**, under the cards, or from its own tab if you had it open. Nothing is lost, and the agent isn't needed.
- **If it was your choice**, the decision bar goes back to **Select an option**.
- **If it was the recommended one**, the agent recommends another of those left. That is the only case where it is called for this; otherwise it finds out with the next
  thing you ask it, and stops working on that option.
- **One option has to stay**, so the last card has no **×**. In a design, you can still compare it with **Today**.
- The [decision record](#decision-record) lists the options you removed as ruled out.

A text that only mentions the option, such as another one's cons, stays as it is. Ask in the discussion if you want it changed.

## Overview

Below the option cards, the agent composes the sections that best compare **these** options, in the order
that matters for this decision. A monorepo question might show the repository tree per option, then the CI
diagram, then how an endpoint change flows; a performance question might lead with metrics; a library question might
show the same few lines of your code today and with each option. The blocks are
the same as on the [deep-dive pages](deep-dive.md#what-the-page-shows):

- a block can show **one thing for all options** (a cost chart with a series per option, a note);
- or **one per option, as tabs** (with a *Today* tab when the agent sent the current state). The tabs
  follow the option you choose in the decision bar.

The comparison and the diagram below are part of the overview: the agent places them where they belong and
names their sections. There isn't always a diagram: the agent includes one when the options change the parts of the
system or how they connect, and otherwise picks something clearer.

Ask in the discussion, from this page, for another chart, diagram or table, and the agent adds it to the
end of the overview. It gets a **New** tag and fades in; the rest of the page stays as it was. See
[Asking for new UI](discussion.md#asking-for-new-ui).

### The page opens before all of it is there

The agent opens the page as soon as it has the options and its recommendation, and sends the other sections one by one. Until each arrives,
its title holds its place with "The agent is preparing this part". You don't have to wait for them: read the options, ask, or decide.

- A section that arrives fades in where its title was. What you are reading stays as it is.
- The fit on the cards appears when the comparison arrives.
- If you decide or stop first, what was missing isn't shown.

### Add and remove metrics and risks

**Metrics** and **Risks** blocks are yours to adjust, here and on the [deep dives](deep-dive.md).

- **Add:** press **+ Add a metric** or **+ Add a risk** under the block and type a few words ("memory use", "the library is abandoned").
  A row holds its place while the agent works on it, and you can cancel it. Then it's filled in with a **New** tag: a metric with its numbers, a risk with its dot in the matrix
  and a mitigation. The agent sends only that entry, so the rest of the page stays as it was.
- **In a block with a tab per option**, a metric is filled in for every option, so the comparison stays fair. A risk goes only to the options that
  carry it; the other tabs say it doesn't apply.
- **If it can't be added**, a note under the block says why. The agent is told never to make a number up: it says *estimate* when it reasoned one out, and
  declines when it has nothing to base it on.
- **Remove:** press **×** on a row. It goes at once, from every tab, and its name waits under the block: click it to put it back.
  The agent isn't interrupted: it hears what you removed with the next thing you ask it, and when you decide.

You can add up to 6 to a block and ask for up to 20 in all. It doesn't use up your questions. Only the block you
used changes: the other blocks, the comparison and the recommendation stay as they were. If what you added makes you doubt the recommendation, ask in the
[discussion](discussion.md).

### Before you start

What applies **whatever you pick** (prerequisites, setup, warnings) goes **above** the option cards, right
after the recommendation, so you read it before comparing. The agent marks those sections with
`placement: "before"`. They show one thing for everyone: no per-option tabs, no comparison or diagram.

## Component and view previews
<a id="component-previews"></a>

Ask the agent to compare designs of a UI component ("show me two ways to restyle the product card") or of an entire view ("give me two directions for the
home page"), or to see one with a change ("how would the hero look without the logo's grey background?"). The page shows it as it is **Today** and as each option
leaves it. Nothing in your project changes.

- **It's your component, not a drawing of it:** the agent copies its markup and styles, and reasonBoard puts in your project's own images.
  Each option holds only what it changes, so that is the only difference you see.
- **An option that looks like today** isn't drawn twice: its name goes next to **Today**.

- **How many designs:** for an entire view, or a section that spans the window, the agent proposes 2 at most, next to today's. Say a number ("give me four directions") to get
  that many, up to 12. You can also [add one](#weigh-another-option) or [remove one](#remove-an-option) on the page, like in any decision.
- **They are live HTML and CSS:** hover and focus them. **State** switches between the component's own (default, disabled, error…).
- **Screen width** shows them as on a desktop (a 1440 × 900 window) or a phone (375 × 812), following your styles for each. What spans the window, such as a hero, is shown whole, scaled down to fit.
- **Theme** appears when the mockups have a dark version.
- **Each mockup has its option's name on a band above it**, orange for the one you choose.
- **Side by side** or **Stacked:** by default, phones and small components go in one row and wide views one under the other. A row with many options scrolls sideways.
- **Zoom** with **−** and **+**, <kbd>Ctrl</kbd> + scroll, or the <kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd> keys on a mockup, up to 400%. Drag to move around. The number is the real scale; click it to go back.
- **They take the full width of the window,** or what the discussion leaves when it's open, so there is as much room as possible to compare.
- **The buttons, the zoom and the scroll position apply to every mockup at once,** so you always compare like with like. If one doesn't have the state you picked, it says so.
- **Sync views** is on by default. Turn it off to zoom and move each mockup on its own: the zoom buttons then act on the outlined one, the last you used. Turn it on again and the others go to where that one is.
- They can also appear on a [deep dive](deep-dive.md), and [saved as an image](#saving-sections-as-images) as you see them.
- **To change one,** [point at it](discussion.md#changing-a-block) in the discussion and say what: "make the button smaller". The picker goes inside the mockup: pick one button and only that button changes, only in that option. **Today** doesn't change with that: it's your project as it is.
- **An entire view comes in parts:** its first section shows at once and the others join it as the agent draws them. **Still drawing** names the ones to come. An option can also drop, add or reorder sections.
- **What can't be shown for real is simulated:** a mockup runs no scripts and loads nothing from the web, so a map, a chart drawn by a script, a payment field or content from a CMS can't be there. The agent
  recreates how it would look from the code that draws it (markup, types, variables, styles), and a warning above the mockups names each one and says why. It may look different from the real one.
- **Not drawn** names what couldn't even be simulated, because nothing in the code says how it looks.

reasonBoard copies the code from your files, and the agent fills in what only your app would work out (texts, lists, conditions), so the final result may differ a little. Fonts and images from the web (Google Fonts, a CDN) aren't
loaded: a font shows if it's a file of your project or installed on your computer, and a similar one takes its place if not. Entrance
animations are shown finished. For flows, and for what goes where rather than how it looks, the agent uses wireframes.

### Keeping them up to date

**Today** is your code as it is now, also if it changes while you decide.

- **When something is applied in your project from the page** (with [**Apply now**](#a-decision-of-its-own), or as a [partial decision](#partial-decisions)), the agent is asked right after to draw the mockups again from the code. Every option gets it.
- **When you change your code yourself,** press **Update mockups**, beside the other buttons of a mockup. reasonBoard compares the files that the mockups come from with how they were, and asks the agent only about the ones that changed. Nothing is watched or compared until you press it.
- **If nothing changed in those files,** it says so and the agent isn't asked. **Check everything anyway** has the agent compare the mockups with the code: for a change in a file that the mockups don't name, such as a helper that writes a price.
- **Meanwhile you keep the old ones.** A line under the buttons says that they are being updated and with which files, and the new ones take their place when they are ready.
- **The options follow.** They are changes on top of today's, so most need nothing. The agent corrects the ones that draw that part themselves, and an option that ends up like today goes [next to its name](#component-previews) instead of being drawn twice.
- **What you saved, and what you are trying on a Component focus page, goes back on top.** If the component isn't there any more, a warning names what no longer shows, and in which options.

### Component focus

Pick an element inside a mockup and press **Focus on this component** in the discussion, or point at it and ask the agent ("let's focus on this component").
The **Component focus** page opens in a new tab and shows only that component, as it is today and in each option, enlarged, with a line on how it differs. The same buttons work there.

- You see the component and what is really behind it (the section's background, a photo). What is next to it is hidden, and so is anything built outside it, like an arrow between two cards. **Back to the main page** (or **Back to the deep dive**, if you opened it from one) takes you to the whole mockups.
- It's the same decision: the discussion and the decision bar are there too.
- What you write there is about that component, without pointing at it. Ask for a change, ideas or "how would it look bigger?" and the mockups show it, in every option. *Today* doesn't change with that. Ask "why?" and you only get an answer.
- **A change you ask for there shows only there** until you save it. The bar at the bottom then has, instead of your main choice:
  - **Show it in** and **Save change:** pick one of the main options that changed, or all of them, and save. Each one gets its own version, and shows it on the main page too. In the ones you didn't pick, the change is dropped.
  - **Discard:** goes back to how the main options are.

  Both go away once you press either, and come back with the next change. What you don't save isn't part of the decision. What is around the component changes only from the main page.
- If the component has several states (default, disabled…), a change is for the one shown. Ask for the others on the main page.
- reasonBoard finds the component in the other options when its markup is alike. The agent finds it in the rest, and the page says so when an option doesn't have it.
- Up to 12 per decision. If the browser blocks the tab the agent opens, the link is in the thread.

#### A decision of its own

You may open Component focus to compare art styles and end up looking for a font. When what you ask for there is no longer about the main decision, the agent answers and asks:
"Seems like you're focusing on the font of this title. Do you want to change the decision focus for this tab?"

- **Yes, change it:** the page gets its own title, options, pros and cons and, if it helps, a comparison, all about that. **No, keep it:** nothing changes, and it doesn't ask about that again. If you already said it ("let's compare fonts here"), it changes without asking.
- **The blocks are chosen again for the new subject.** For fonts, that may be what each one downloads, how it reads at that size, the code to add it and what can go wrong: nothing from the main decision is reused. The options show first and the blocks follow, with a note of what is on its way.
  They work as on the main page: tabs that follow your choice, metrics and risks you can add or remove, and changes from the discussion. Ask there for another chart or table and it goes on that page.
- The main decision stays as it was, on its own page. **Original options** takes the page back to it, and you can switch whenever you like.
- **Seen as in** picks which main option the component is drawn as in, or *Today*. What you choose is applied as you see it there.
- **Apply now** asks the agent to do it in your project, **for that component only**, as you see it there, with what the component itself needs from that main option. A line right above the bar says how it's going and, once done, which files changed. **OK** closes it. The main decision stays open, and it doesn't choose the main option. The mockups are then [brought up to date](#keeping-them-up-to-date): it's part of your code now, so *Today* and every option have it. On this page, **Without change** still shows how the component was.
- **Save change** leaves your project as it is. The change becomes part of the main options: their mockups show it, on the main page too, and it's built with the one you choose in the end. A line above the bar says what is saved, until you press **OK**.
- **Show it in** says which main options have it: all of them (also the ones added later) or one. It goes with **Save change**, beside it. To have it in several but not all, save it in one and then in the next. You can save one choice for some options and another for the rest. What you had saved here gives way to what you apply after it.
- **Remove** takes a saved change out of the main options, on Component focus or on the main page. What is applied has no **Remove**: it's in your code. Apply another choice, or ask the agent to take it out.
- **If your choice needs the main decision** (the panel you are coloring only exists in one of its options, say), a warning above the bar says what is missing and gives two ways:
  - **Apply only what it needs:** the agent adds the least of that option that your choice needs. The warning says what that is, and the main decision stays open. It isn't there when that would be nearly the whole option.
  - **Apply all of** that option: the whole option, with your choice. This makes the main decision and closes the page, as **Submit decision** does, and the agent asks you before building.
- **If you change your mind later** and choose another main option, the agent adapts what it had added to that option. It removes it only if the two can't work together, and tells you.
- **When you choose the main option,** the changes saved in it are part of it, and so is what you applied, unless you saved something else in that option later.
- A saved change stays as it was when you saved it. If you ask for a change to that option later, the page says so, and you can save or apply it again.
- A Component focus page can have several of these, such as the font and then the color. Each is compared with the others already in place.
- The main page lists them under **Chosen for one component**. A saved change shows in the mockup the component comes from, not in other mockups of the same page (a deep dive's, for example).
- If a font isn't in your project or on your computer, the page says that another one is showing.

From 2 to 6 options, and up to 6 of these decisions per page. **Stop task** isn't in the bar while the page has its own decision; it's on the main page.

## Comparison

A matrix of criteria × options:

- Each criterion shows its importance (●●●○○), which you can [change](#change-the-comparison).
- Each cell shows a 1–5 score with the agent's one-line note.
- The best score in each row has a ring, and the bottom row shows the weighted fit.

It only appears when the agent sent criteria and scores.

### Change the comparison

- **Weights** (the column marked **editable**): click the dots of a criterion to set how much it matters to you, from 1 to 5 (the arrow keys work too), then press **Recalculate**. Until you do,
  the old totals are dimmed. **Back to the agent's weights** undoes all your changes. The weights change the totals, never the 1–5 scores: those say how good an
  option is at something, not how much it matters.
- **Remove** a criterion with **×**: the totals update at once, and its name waits under the table to be put back.
- **Add** one with **+ Add a criterion**: the agent scores every option by it, with a weight you can change, or says why it can't.

Changing weights and removing criteria is instant and doesn't involve the agent. It hears about it with the next thing you ask it, and the decision record uses
your weights and criteria. Only the comparison changes, along with the same **weighted fit** where it's repeated: on the option cards and the
deep dives. The agent's recommendation stays as it was. A comparison holds up to 12 criteria.

## Diagram

The agent names this section after what the diagram shows (*Service topology*, *CI pipeline*, *Module
dependencies*…); it's *Architecture* by default. Tabs for **Today** and each option that has a topology. The
agent sends each option's diagram as changes to today's, and reasonBoard draws the full graph.

| In the diagram | Meaning |
|---|---|
| Green box with **+** | Added by this option |
| Amber box with **~** | Modified |
| Red dashed, struck-through box | Removed |
| Green line | A connection that doesn't exist today |
| Red dashed line | A connection that exists today but not in this option |

The line under the heading summarises the change, for example
`vs today: 2 added · 4 modified · 1 removed · 6 new / 6 dropped connections`.
**Show dropped connections** toggles the red lines. Dropped connections of a removed node are always hidden,
because the struck-through node already says it.

### Size and zoom

This applies to every diagram: this one, and the graphs and sequence diagrams in the overview and the deep dives.

- A diagram shrinks to fit the page only while its smallest text stays at 11 px or more. Past that, it scrolls
  sideways. Next to other blocks, a diagram that doesn't fit its column gets the whole row.
- Zoom with the **−** and **+** buttons, **Ctrl + scroll** (or a trackpad pinch), or the `+` and `-` keys when the
  diagram has the focus. Zooming out goes down to the whole width, whatever the text size.
- Drag to move around. The percentage button, or `0`, goes back to the default size.

## Saving sections as images

Every section (the comparison, the diagram, each overview section, and each section of a deep dive) has two
small buttons next to its title, shown when you point at the section: **Copy as image** puts a PNG on the
clipboard, ready to paste into a chat or a document, and **Download PNG** saves it. In a section with several
blocks, each block has the same buttons in its top-right corner, to export it on its own.

The image is drawn at twice the screen resolution, in the page's current light or dark theme. It shows the
whole content: a diagram at its natural size (whatever the zoom), and a wide table or a long file tree
in full, without scrollbars. Buttons such as the zoom controls are left out. Per-option tabs show the tab
that is selected, as on the page. The file is named after the section or block, for example
`comparison.png`.

The button turns into a green check when it's done, and red if the browser refused. Copying needs a browser
that can put images on the clipboard; where it can't, use **Download PNG**. A browser that can't turn the
picture into a PNG (older Safari) downloads it as an `.svg` instead. See
[Troubleshooting](development.md#troubleshooting).

## Discussion panel

The **Discussion** button in the bottom-right corner opens a full-height panel on the right. It shows a
badge when there are answers you haven't read. On wide screens the page shifts left so you can read the
options next to the conversation.

- **Topics are tabs.** Each topic is its own thread. **+ New topic** starts one, and offers example questions
  built from your options.
- **The topic title is optional.** Leave it empty and it's named from your question ("auto-named"). The
  agent may then give it a better title.
- **Cancel** under a message you sent withdraws it, as long as it hasn't been answered.
- **Point at what you mean.** The button next to **Send** works like the browser inspector's element
  picker. Hover the page: the element under the pointer is highlighted (margin, border, padding and
  content). Click to add a short key for it to the top of your message (`Reference: #3`), or drag over
  text to point at just that text. What the key points at is sent along with the message, in the page's own
  words, then what it shows, for example `[Comparison › row “Migration cost” › column “Migrate to jotai”] “2”`.
  The agent then suggests two questions about it, under a heading right above the topic and message boxes:
  one click puts a question in the message, unsent. The keys walk the page like the Elements panel:
  <kbd>←</kbd> parent, <kbd>→</kbd> child (back down the path you came up), <kbd>↑</kbd> <kbd>↓</kbd>
  previous and next, <kbd>Enter</kbd> adds, <kbd>Esc</kbd> cancels. While you point, clicks don't
  follow links. The panel and the decision bar are left out: over them the pointer looks
  and works as usual, so the button turns the picker off again. On narrow screens the panel steps aside until you're done.
- **Ask for new UI.** Each message says which page you wrote it on (shown in the thread, e.g. "on the deep
  dive of *Migrate to jotai*"). A chart, diagram or table you ask for goes on that page; another option to
  assess goes on the main page. See [Asking for new UI](discussion.md#asking-for-new-ui).
- <kbd>Ctrl</kbd>+<kbd>Enter</kbd> sends, and <kbd>Esc</kbd> closes the panel.
- The footer shows how many questions you have left (12 per decision).

How answers, queueing and revisions work: [Discussion](discussion.md).

## Partial decisions

Sometimes you aren't ready to choose, but one part of an option is already clear to you. A **partial decision** puts that part in your project now and leaves the main decision open.

**An example.** You are deciding the order of the sections of a home page, with three options. You don't know yet which one you want, but one thing is already obvious: the *Quick start* belongs right after the hero.
Write in the discussion: "Meanwhile, move the quick start right after the hero". The agent moves that section in your project and nothing else. The three options are still there, brought up to date with what is already done, and you keep comparing.

- **Say that you want it in the project,** with words like "meanwhile", "apply that already" or "in the project". The agent does it without asking again.
- **If it isn't clear** ("move the quick start after the hero" could also be about the page you are looking at), the agent changes nothing, says what it would do, and the page asks you:
  - **Apply it in the project:** the agent does it now.
  - **Only show it here:** the options and blocks on the page change, and your project doesn't.
- **Only that part.** The agent changes the least that the part needs to work, and never takes it as your choice of an option. If it makes no sense without the rest of the option, it says what else it needs and changes nothing.
- **The page keeps track.** **Partial decisions**, on the main page, lists what is in your project already, the option it comes from and the files that changed.
- **To take one out,** ask in the discussion.
- **When you choose an option,** the agent builds on the partial decisions that are part of it. If the option goes another way, it adapts them, and removes one only if the two can't work together, telling you which and why. They go in the [decision record](#decision-record), a line each.
- **If you stop the task,** what was applied stays in your project.

Up to 20 per decision. Answering with the buttons doesn't use up your questions.

If the page has mockups, they are [brought up to date](#keeping-them-up-to-date) right after.

On a Component focus page with [a decision of its own](#a-decision-of-its-own), **Apply now** does the same for that component.

## Decision bar

The final step, and the only place to finish. It's pinned at the bottom of every page of the decision, the deep
dives included, and tinted so it isn't mistaken for the discussion panel's message box
beside it. A line at its top says how to finish:

- **Why? (optional)** ("Custom decision reasoning"): your reason, as short as you like (up to 2,000 characters). It goes to the agent with your choice, for
  the [decision record](#decision-record), and is shared by the decision's tabs too.
- **Your choice**, then **Submit decision**: pick an option from the list and send it to the agent. The choice is
  shared by the decision's tabs, so you can pick on one page and confirm on another. See
  [Deciding from a deep dive](deep-dive.md#deciding-from-a-deep-dive).
- **Stop task**: tells the agent to stop working on the whole task, without choosing. It needs two clicks: the first
  turns it red ("Click again to stop"), and it resets by itself after 4 seconds.

If none of the options fit, tell the agent so in its chat: once you confirm, it closes the view without
recording a choice. To drop the work altogether, use **Stop task**.

## Decision record

Once you choose, in the view or in the chat, the agent is told to document the decision (an ADR) in your project right away:

- **Where:** wherever your project keeps its decision records, with their naming, numbering and template. If the agent finds
  no convention, it writes a Markdown file in the documentation folder (usually `docs/`), and creates `docs/` if there is none.
- **Why:** the agent builds the reasoning on what you wrote and develops it for your project, without quoting you or saying it came
  from you. If you left it empty, the record explains the choice from the comparison and doesn't mention that there was no reason.
- **The rest, in short:** the other criteria that weighed most, the trade-offs you accepted, and why not the other options.
- **Revisiting a decision:** the old record isn't rewritten. The agent writes a new one, marks the old one as superseded and links
  them, unless your project does it another way.

If you don't want a record for a decision, tell the agent in its chat before you submit (press Esc there first if it is waiting).

If you end without choosing (**Stop task**, or declining in the chat), nothing is recorded.

reasonBoard itself writes no files: the agent does, with its usual permissions.

## Before building

Submitting a decision doesn't start the work. If the option you chose is different from what your project has today, the agent
writes the record, says what it would change first, and asks in its chat whether to start. It changes no code, configuration or
dependencies until you say yes there. If you chose to keep things as they are, there is nothing to build, so it doesn't ask.

This is an instruction to the agent, like the rest of what reasonBoard sends it: your agent's own permissions still apply.

## After it closes

When you confirm, the decision bar turns into the answer, right where you clicked: **Decision sent:
*option*** and "The agent has it. It documents the decision, and asks you in its chat before changing your project". If the agent wasn't waiting on the page (after Esc,
say), it's **Decision saved: *option*** and a line saying to say **continue** to it in your terminal: do it within 2 hours, or the choice is dropped. Either
way, the last line is in bold: **You can close this tab and continue with the agent in your terminal.** The
status pill says it too ("Decided · you can close this tab"), the label above the title changes from
"Decision needed" to "Decided", the controls are disabled, and the discussion stays readable.

**Stop task** ends the same way, with **Task stopped** in the bar.

The agent also says it in its chat: one line that it got your decision and the view is closed (or that
it stopped). Then it writes the [decision record](#decision-record) and, if your choice changes the project,
[asks before building](#before-building).

Other endings show a banner at the top: **Decided in the terminal: *option*** (or
**Dismissed in the terminal**) if you answered in the chat, with the card showing which option it was; and
**reasonBoard has stopped** if the agent session that opened the page ended. The page notices that within a few
seconds, or as soon as you try to send something, and tells you to give your answer in the agent's chat
instead. The agent is told the same: if a reasonBoard call fails because the server stopped, it says so in the
chat and asks for your choice there.
