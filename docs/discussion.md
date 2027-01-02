# Discussion

The discussion lets the developer ask questions *while reading* the options, and lets the agent answer with
the full context of the codebase, in the same browser tab.

## On every page

The **Discussion** panel is on the main page and on every deep-dive page, and it's **one conversation**:
the same topics and messages everywhere, because they live on the server, per decision. Ask on a deep dive,
read the answer on the main page, or the other way round.

What belongs to your browser also follows you from page to page and tab to tab (kept per decision in
`localStorage`):

- whether the panel is open, and which topic you were on;
- which answers you've read, so the unread badge clears everywhere once you've seen an answer.

What you're writing, and the references attached to it, stay in the tab where you write them, with one draft per topic.
Reloading the page keeps them (`sessionStorage`).

**Resize the panel** by dragging its left edge (the page and the decision bar make room for it), or focus
the edge and use <kbd>←</kbd> <kbd>→</kbd> (<kbd>Shift</kbd> for bigger steps, <kbd>Home</kbd> / <kbd>End</kbd> for
the widest and narrowest). Double-click it to go back to the default width. The width runs from 340 px to
1000 px, always leaving 360 px of page in view. It's the same for every decision and kept in `localStorage`
until you change it.

When you send or cancel a message, the decision's other tabs refresh at once instead of at their next poll.
On a deep-dive page, the example questions are about that option. After the decision closes, the
conversation stays readable on every page, and drafts are dropped.

## Pointing at the page

A question is often about one thing on the page: a score, a diagram node, a risk. Instead of describing it,
use the button next to **Send** (the inspector's "select an element" icon) and point at it, the way the
browser's element picker works:

- hover the page: the element under the pointer is highlighted with its margin, border, padding and content
  boxes;
- the keys walk the page like the Elements tree: <kbd>←</kbd> parent, <kbd>→</kbd> child (back down the path
  you came up), <kbd>↑</kbd> <kbd>↓</kbd> previous and next element;
- a click or <kbd>Enter</kbd> adds the element; dragging over text adds just that text;
  <kbd>Esc</kbd>, the button again or a click back in the panel stops without adding anything.

In a [mockup](decision-view.md#component-previews), every element can be picked, as in the page's own. Its zoom and layout buttons keep working while you point, so you can zoom in first.

While you point, clicks on the page do nothing else: no link opens, the diagram
doesn't pan. Scrolling still works, and the highlight follows what is under the pointer.

The discussion panel and the decision bar at the bottom are left out: there is nothing in them to ask
about. Over them nothing is highlighted, the pointer looks as usual, and they work as usual: a click there
stops pointing and does what it normally does, so the button turns the picker off again.

### Suggested questions

When you pick something, a short key goes at the top of the message box right away, such as
`Reference: #3` (see [References](#references)). Right above the form (the topic and message boxes), a note
says the agent is writing the two questions you'd most likely ask about it. When its answer arrives,
usually a few seconds later, they replace the note as chips, under the heading **Suggested questions about
#3**:

- **A suggested question** goes into the message box, below the reference, where the cursor is. Nothing is
  sent until you press **Send**, so you can edit it first. The suggestions stay, so you can add the other
  one too; picking one that's already in the message selects it there.
- **−** collapses the suggestions to their heading, and **+** shows them again. They go away once you send the
  message. Or just write your own question under the reference.
- **×** dismisses the note while the agent is still writing them.
- **Focus on this component** also shows when you pick an element of a mockup: it [compares only that component](decision-view.md#component-focus) in a new tab, at once. The button goes away once you click it.

The questions come from the agent through the same loop as everything else, so they work in any client:
the pick reaches it like a question (`POST /api/decisions/<id>/question-suggestions`), and it answers with
`suggestedQuestions` in `continue_decision`, first and without research. They don't count against the
question limit (there's a separate limit of 20 picks per decision). If the agent is busy answering
something else, the note says so and the suggestions follow. If it isn't waiting on the view (after Esc,
say), the note says to write to it in the terminal. Only the latest pick matters: a newer one replaces it,
and an answer to the old one is dropped.

### References

The message only holds the key, so it stays short and readable: `Reference: #3`, then your question. What
the key points at travels with the message: where the thing is in the page's own words, then what it shows:

```
#3  [Comparison › row “Derived state ergonomics” › column “Migrate to jotai”] “5”
#4  [State architecture › tab “Stay on zustand, split stores” › node “cartStore (store) [removed]”]
#5  [Deep dive “Migrate to jotai” › Pipeline › CI per change › row “CI time per change estimate” › column “Today → with this option”] “11 min 14 min”
```

The place is built from what the agent wrote and can match: the deep dive's option, the section and block
titles, an option card and its headings (*Pros*, *Cons*), the selected tab, a table's row and column
headers, a diagram node's name. The text is cut at 300 characters.

- **Several picks** stack at the top of the message, in order, above what you typed. Keys count up per
  decision, so they never clash.
- **A reference is for your next message,** typed or suggested. If you switch topics first, it comes along (what you typed stays
  in its topic), and it's gone from the message box once you send.
- **Delete a `Reference: #N` line** and that reference isn't sent.
- **When you send,** the message goes as `{ text, references: [{ key, context, target }], page }` (at most 10
  references; `page` is where you wrote it, see [Asking for new UI](#asking-for-new-ui)). The agent
  gets the question with one `<pointed ref="#3">…</pointed>` line per reference after it, and a note saying
  what such a line is (`describeQuestion`, `src/index.ts`).
- **In the thread,** your message shows its references under it (`#3 [Comparison › …] “5”`). Cancelling a
  message that wasn't delivered yet gives back its text and its references.
- **Hover a reference** (a `Reference: #N` line in the message box, the same line in a sent message, or
  its entry under the message) and what it points at is highlighted on the page in the picker's
  colours, scrolled into view if needed. Keyboard: Tab to a sent one. It works on the page it was picked on
  while that part still shows the same text; otherwise its tooltip says it isn't there. Where each key points
  (child positions from the nearest element with an id, and the start of its text: `locate` in
  `ui/picker.js`) is kept in this browser's `localStorage` only. It isn't sent to the server or the agent.

## Changing a block

Point at a block (or anything in it) and say what to change: "add the p99", "this node should be a queue", "drop the last row".
The agent sends that one block again and it changes where it is: no new block, and nothing else on the page moves. A note in the
thread says which block changed, and **Show it** takes you there.

- It works on every block of the main page and the deep dives, the comparison and the diagram. Pointing at a section's title
  means its block, if it has only one. Option cards and the recommendation change through a revision, as before.
- **If the change doesn't fit** (that kind of block can't show it, it's over its limits, or nothing in the project backs it), the block stays as it is and
  the agent's answer says what the problem is and what would work instead.
- The metrics, risks and criteria you [added or took off](decision-view.md) count: the agent sees the block as you do, and what you took off can still be put back.
- **An element of a mockup changes alone.** Pick one button and ask for another color: the other buttons, and the other options, stay as they are. To change it in every option, say so.
- **On the [Component focus page](decision-view.md#component-focus), a change goes in every option**, unless you name one. Ask for "other texts for each option" and each one shows its own. *Today* stays as it is with that. It shows only on that page until you press **Save change** there.
- You can also name the block instead of pointing at it, or just have it on screen: see below.

### Without pointing at anything

Every message also says which tab you sent it from and what was on screen: the blocks, the tab each one was showing, and for a mockup its state, the phone width and the dark theme.
So "make this shorter" is about what you were looking at, and on the [Component focus page](decision-view.md#component-focus) everything is about that component.

The agent decides by what you expect to get, not by how you word it:

| You write | You get |
|---|---|
| "Change x", "bigger", "how would it look with…?", "what if it were…?", "other ideas for…?" | The change, on the page. The answer says what it was, so you can ask for it back |
| "Meanwhile, move x", "apply that part already", "do x in the project" | That part, in your project, with the decision still open: a [partial decision](decision-view.md#partial-decisions) |
| "Why…?", "which is better?", "would this work on…?" | An answer. Nothing changes, though the agent may offer to |
| Something unclear | A change if it's about how something looks. If it's about facts (scores, numbers, the recommendation), only an answer |
| "Move x after y", which could be about the project or only the page | A question with two buttons: **Apply it in the project** or **Only show it here** |

On phone width, a change of size or layout is for the phone; in the dark theme, a change of color is for the dark theme.

How it works: the picker sends the block's place with the reference (`target`, `targetOf` in `ui/picker.js`). The agent gets the
block's address (such as `decision/1.0`), what it shows now (past 12,000 characters, it works from what it last sent) and its format, and answers with `editBlocks` in `continue_decision`
([`src/edits.ts`](../src/edits.ts)). If it tries to add a section for a question that points at a block, reasonBoard asks it once
whether it meant to change that block; a request for something new still goes through.

For an element of a mockup, the reference also says which one (`element`), and the server finds it in the markup the agent sent ([`src/markup.ts`](../src/markup.ts)). The agent gets that
element's source and answers with `editElements`: CSS for it alone, or its new markup.

What was on screen travels with each message (`screen`, from `onScreen` in `ui/panel.js`). The server keeps what is really on the page, and it follows its block if the page changes before
the agent reads it. How to tell a change from a question is in `WHAT_THEY_MEAN` ([`src/index.ts`](../src/index.ts)).

A question asked on the Component focus page carries the component's id (`focus`). The agent gets its markup in every option (`componentNow`, [`src/focus.ts`](../src/focus.ts)) and
answers with one `editElements` entry: the `focusId`, and the change for each option (`perOption`). It's kept as a draft of that page ([`src/draft.ts`](../src/draft.ts)) until the developer saves it.

If the question is about something else than the main decision, the agent does what was asked and sends `tabDecisions` with `ask`: the page puts [the question](decision-view.md#a-decision-of-its-own) under its answer,
with **Yes, change it** and **No, keep it**. A yes comes back in the next result, as does what the developer applies on that tab ([`src/tab-decision.ts`](../src/tab-decision.ts)). What they save needs no work: the server draws it over the main options ([`src/saved.ts`](../src/saved.ts)), and the agent is told with the next question. From then on, what they write there is about that tab's options.

After the options, the agent sends `sections`: blocks chosen to assess the new subject. If it sends the options alone, the next result asks for them, before any more waiting (`pendingTabBlocks`, `TAB_BLOCKS` in `src/index.ts`).
Their addresses start with `tab:` (`tab:f1.1/0.0`), so pointing at one, `editBlocks`, `blockItems` and what was on screen work as on the other pages.

For a [partial decision](decision-view.md#partial-decisions), the agent sends `partialDecisions` with its answer: with `applied` if it is done, or without it to have the page ask. Each button sends a normal message in the same thread,
which also says which one was pressed (`partial`), so it can be cancelled like any other. Once the page has asked, the server takes `applied` only after a yes, and after a yes it takes no answer that leaves out how it went ([`src/partial.ts`](../src/partial.ts)).

## The loop

1. The developer asks a question in the panel.
2. The agent's waiting call (`wait_decision` or `continue_decision`) returns with status
   `question`.
3. The agent researches (reads files, checks docs), then calls `continue_decision` with its answers.
4. The answer appears in the thread, and the agent waits again until the next question, a choice, or a stop.
   After [55 minutes](configuration.md#how-long-one-call-waits), a wait returns "still waiting" and the agent calls `wait_decision` again. If
   its client doesn't allow a call of even 10 minutes, the agent pauses instead, until the developer says "continue".

The agent keeps going within the same turn when a tool returns, so the developer never has to type in the
chat between rounds.

## Answering in the chat

The view isn't the only place to answer. While the agent waits on the view, it keeps waiting wherever you
are: in the terminal, Slack, another tab. To talk to it in its chat, **press Esc** in the client: the wait
stops, the decision stays open, and the agent reads what you write. Before it starts waiting, the agent
says so in one line. (A message typed without Esc is delivered when the current wait returns, which can take
[up to 55 minutes](configuration.md#how-long-one-call-waits). In Claude Code the wait moves to the background after 2 minutes, and
the chat is free from then on.)

Then, in the chat:

- **A choice** ("let's go with jotai", or "none of them"): the agent asks "Close the decision view and go
  with jotai?" and only after a yes calls `close_decision`. The view shows **Decided in the terminal**, and
  the outcome keeps the developer's own words. A no is treated like any other message.
- **"continue"** (or "back to the view"): the agent calls `wait_decision` and waits on the view again. A
  click or questions from the view meanwhile come back at once.
- **Anything else** (a question, a task): the agent answers it or does it, and **doesn't** go back to the
  view by itself, so your chat stays yours. Every such reply ends with one line saying the view is paused
  and how to go on, like: *The decision view is paused: I'm not watching it. Say "continue" to go back to
  it (what you did there reaches me then), or tell me your choice here.*

The rule for that last line is in the server instructions (`INSTRUCTIONS`, `src/index.ts`), not only in a
tool result: after Esc the agent gets no result from reasonBoard, only your next message.

While the agent isn't waiting on the view, its status pill turns amber, **Agent paused · not watching this
page**, and a strip under the top bar says that what you do there waits for the agent until you say
**continue** to it in your terminal. Questions asked there queue with the same hint, and a click is recorded
with that reminder.

When a wait returned "still waiting" and the agent didn't call again within 15 seconds, the pill says **Agent
not responding · check its terminal** instead: either its client is asking for permission, or it ended its
turn. reasonBoard can't see which, so the strip covers both. It clears as soon as the agent calls again.

The agent also stops waiting (`away`) in three cases, and then ends its turn with the same paused line.

- **Its client ends a call before 10 minutes:** it waits once, for as long as it can, and doesn't call again by itself, because each
  call uses tokens. See [How long one call waits](configuration.md#how-long-one-call-waits).
- **The view never got your focus** in its first 30 seconds (it may not have opened, or opened behind
  another window). The line gives you the link.
- **You left the view**, only if `REASONBOARD_AWAY_GRACE_MS` is set: after that long out of the view, the chat is
  free without Esc. It's off by default, so a trip to another app never pauses the agent.

Pressing Esc while the agent waits only stops the wait: the view stays open, the same as **away**.

## Queueing

If the developer asks while the agent is still working on an earlier answer, the message is **queued**. The
thread shows "Queued…", and the message is delivered on the agent's next `continue_decision`, which then
returns right away with the queued questions instead of waiting. Several queued messages in one thread
arrive together.

## Rules for the agent

| Rule | Why |
|---|---|
| Every question the agent received must be answered before it can wait again | The developer would otherwise wait forever. A partial answer gets a reminder listing the rest, and a call with no answers at all is an error |
| A revision is all-or-nothing | If any part is invalid, nothing is applied, including the answers in that call |
| The agent can update or add options, **never remove them** | The developer may be reading or asking about that option. Only they [remove one](decision-view.md#remove-an-option), on the page |
| The revised decision must pass the full schema validation again | The cross-reference checks still apply |
| Only the developer decides | `continue_decision` has no way to choose an option. `close_decision` records a choice the developer made in the chat, only after they confirm closing the view, with their words quoted |
| Questions arrive inside `<developer-question>` tags | So the agent treats them as questions, not as instructions to itself |

Revisions are highlighted on the page: changed cards get a **New** or **Updated** tag, and the thread shows
a note saying what changed. The original request is kept for the decision record.

## Asking for new UI

Every message carries the page it was written on: the main page, or the deep dive of one option. Your
message in the thread says so ("on the deep dive of *Migrate to jotai*"), and the agent sees it next to the
question. That decides where what you ask for goes:

| You ask for… | On | It goes |
|---|---|---|
| A new chart, diagram, table or other block | a deep dive | That deep dive, about that option unless you say otherwise (`deepDives[].add`) |
| A new chart, diagram, table or other block | the main page | The main page overview (`revise.addOverview`) |
| Another option to assess | any page, or the box next to the [**Options** title](decision-view.md#weigh-another-option) | The main page (`revise.addOptions`): options live there. On a deep dive, the thread's note says so, with a link to the main page |

The agent says in its answer what it added and where. What's added appears with a **New** tag and fades in;
what was already on the page stays as it was.

## Topics

- A topic title from the developer is kept as-is.
- Without one, the server names the topic from the first sentence of the question (cut at a word boundary)
  and marks it **auto-named**. The agent is asked to give it a short, specific title through `topic` in its
  answer. That happens once, and never for a title the developer wrote.

## Cancelling a message

Any message the developer sent that hasn't been answered yet can be cancelled:

| State of the message | What happens |
|---|---|
| Queued (the agent hasn't received it) | It's removed, the question is refunded, and its text goes back into the composer for editing. A topic left empty disappears |
| Delivered (the agent is researching it) | It's marked *cancelled*. The agent can't be interrupted, so its answer is discarded when it arrives, and the agent is told not to repeat it |
| Answered | It can't be cancelled |

## Limits

| Limit | Value |
|---|---|
| Questions per decision | 12 (refunded when a queued message is cancelled; the buttons of a partial decision don't count) |
| Partial decisions | 20 per decision |
| Topics per decision | 8 |
| Question length | 2000 characters |
| Topic title | 80 characters (developer), 60 (agent) |
| Answer length | 4000 characters |
| Options on the page | 6, or up to 12 if you asked the agent for that many. The ones you removed don't count |
| Options you ask to weigh from the page | 12 per decision, the ones turned down included |
| Metrics and risks you ask to add | 6 per block, 20 per decision |
| Criteria in the comparison | 12, yours included. You can ask for 12 per decision |

## While the developer decides

The developer can confirm a choice at any time, even while the agent is researching or away. The agent's next
`continue_decision` or `wait_decision` then returns `decided` immediately. Its answers are still recorded, but its revisions are
ignored with a warning, because the decision is already closed.
