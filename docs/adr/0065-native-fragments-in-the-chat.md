# 65. Native fragments in the chat

- Status: **Accepted** (both points marked (P) as recommended, 2026-12-30)
- Date: 2026-12-30
- Deciders: Pascal Garber
- Related: [ADR 0001](0001-lotsman-as-an-embeddable-widget.md) and [0062](0062-a-hosts-limits-for-every-agent.md)
  (host apps), [ADR 0014](0014-agent-control-of-lotsman.md) (no self-approval), [ADR 0032](0032-asking-the-person.md)
  and [0034](0034-questions-are-answered-on-their-card.md) (questions on their card), [ADR
  0051](0051-subagents-of-every-agent.md) (subagents), [ADR 0061](0061-the-main-session-as-voice-assistant.md)
  (voice), #75, #76

## Context

An agent's answer is Markdown. A comparison, a course over time, a form or a small calculation reads badly as text,
above all at 360 px. #75 asks for richer output that fits the place where it is shown.

There are three stages. This record is about the first only:

1. **Fragments**: data from the agent, drawn by us with native widgets in the chat.
2. A full page or local HTML in a process of its own. A separate experiment.
3. MCP Apps (`ui://` resources of MCP servers).

"The tool" below is `lotsman_show`. The app may be renamed and the tool with it, so nothing stored may depend on that
name.

Points marked **(P)** are the person's choice; the text gives the recommendation.

## What was measured

On 2026-12-30, with the bench of `scripts/probes/acp-host-limits.mjs` (a throwaway home, a scripted local model, no
network): one MCP tool with nested input, called by claude-agent-acp 0.120.1, opencode 2.7.0 and Pi 1.12.0 with
pi-acp 0.0.36.

| | Claude Code | opencode | Pi |
|---|---|---|---|
| The call's title for tool `show` of server `my-app` | `my-app: show` | `my-app_show` | `mcp__my_app__show` |
| Input in the ACP stream, 16,034 bytes of JSON | whole | whole | whole |
| A tool error | `failed` | `failed` | `failed` |
| Called from the agent's code mode | not applicable | in `rawOutput.metadata.toolCalls`, with input | as a call of its own, with input |
| Without limits, the tool is in the model's list from the start | no | no, behind `execute` | no, behind `codemode` |
| Asks the person first in Manual, with nothing allowed | **yes, also for a tool marked `readOnlyHint`** | not measured | not measured |
| The same with this one tool in the session's `allowedTools` | no, and it still asks for another tool of the server | not applicable | not applicable |

A Pi without limits refuses a direct call of a tool it has not loaded. The call is `failed` and the tool does not run.

The definitions of today's 19 tools (name, description, schema) are 20,807 characters of JSON.

## Decision

### 1. It travels as a tool call, and the chat reads it from the agent's stream

1. **One tool in `lotsman mcp`.** It checks its input and answers "accepted", or says what is wrong. It does nothing
   else: no request to the window, no file, no waiting.
2. **The controller (`AgentSession`) takes the fragment out of the ACP stream**: the input of a completed call of our
   tool. The whole name counts, server included, in the three forms measured above, and the server of that name in the
   session's list has to be ours by what it starts; another server's tool of the same name stays an ordinary row. The
   same check runs again, because a stream is not a proof. A call that is told twice (a replay, a script's list of
   calls) gives one fragment, by its id and what is on record. So it works wherever the transcript is written: in the
   window, under `lotsman listen` without a window, and on a subagent's own page. Asking the window, as
   `lotsman_ask_person` does, works in none of the last two: the inbox is served by a window, and the token names the
   chat, not its subagent.
3. **What is stored is one more line of the agent**: `kind: 'agent'`, `text` with the whole fragment as Markdown
   (point 5), and beside it `fragment` with an id and the checked data. The fragment is drawn in the row of its call,
   and the input is not stored a second time. A failed call stays an ordinary row, and so does a script that did
   something else as well.
4. **Who does not know the field shows the text.** An older Lotsman, `lotsman sessions` and a search read the line as
   an answer, tables included. The text begins and ends with a blank line, because older versions join neighbouring
   lines.
5. **Other devices** get the field with `s.read` and with the live entries. The rule that no tool input crosses stays:
   this is what the agent showed the person, not what it gave a tool. A viewer checks it like everything from a peer.
6. **What it costs unused.** Name, description and schema together stay under 1,600 characters, held by a test. The
   schema names the kinds of blocks and not their fields. The agent gets the full format of a kind by asking the tool
   for it (`help`), and with each error about that kind. Since no agent lists the tool up front, the server's
   `instructions` get one sentence that names it, and so does the Pi extension.
7. **Where it is listed**: in every chat that has a token, also with the session tools off, as `lotsman_ask_person`
   is. Not in a supervised session, and not without a token, since then nobody draws.
8. **Claude Code would ask "May I show this?"** each time in Manual. **(P)**: Lotsman names this one tool in
   the `allowedTools` of the session options it already sends to Claude Code, only when the server in the list is our
   own, and never in a supervised session. That is not an answer to a permission request and nothing is stored: a tool
   that only checks its input is not worth a question. Measured before it was built: the adapter honours it, for this
   tool alone, also together with the options that keep other servers off. If one stops doing so, the question is back.

**The limit of this way:** the tool cannot know whether the chat drew anything. Its answer says so and does not claim
that the person has seen it. An agent that does not report a call's input shows an ordinary tool row and no fragment.

Rejected:

- **A fenced JSON block in the answer.** It needs no server, crosses to every device and would suit embedders. But a
  mistake never comes back to the agent; an older version, a terminal and a notification show raw JSON; half a block
  is on screen while it streams; and the format has to be in the prompt of every session, used or not.
- **A request to the window** (the control inbox): see point 2. It would also need a second way for host apps.

### 2. A small format of our own, not A2UI

[A2UI](https://a2ui.org/) is the obvious candidate: data only, a catalogue the client owns, Apache-2.0. We looked at
it on 2026-12-30. Version 1.0 is marked current; the specification is dated 2026-06-08, last changed 2026-12-15.

Why not, in the order of weight:

1. **It has nothing to show instead.** Neither a component nor a surface has a fallback text. Its MCP binding only
   recommends a text item beside the data. For us the text is the base (point 5).
2. **What we need is not in it.** The basic catalogue has 18 components and no table, chart, progress or key figure.
   It does have pictures, video and audio by address, which we do not want. A catalogue of our own is allowed, but
   then no model knows it and no other renderer draws it, and the gain of a standard is gone.
3. **It describes layout, we want meaning.** Rows, columns and cards by id, a data model, bindings, 14 functions,
   messages that change a surface later. A model writes more and can get more wrong, and we would have to make any
   layout fit 360 px. The basic catalogue alone is 42,686 characters, twice all our tools together.
4. **It still moves.** 0.8 is deprecated. From 0.9 to 1.0 messages and keys were renamed, and 0.9 catalogues do not
   work with 1.0. A transcript has to be readable for years.
5. No renderer for GTK is listed, so we would write the same widgets either way.

Taken over from it: the client owns the catalogue, ids, data without code, a version, and its names where the meaning
is the same. If agents come to speak A2UI by themselves, one translation in front of our check is enough.

**The format.** One object, for example:

```json
{
  "title": "Three nights by the sea",
  "summary": "The trip costs about 410 €, more than half of it for the room.",
  "blocks": [
    { "kind": "figures", "items": [{ "label": "Total", "value": "410 €", "note": "two people" }] },
    { "kind": "chart", "type": "bar", "unit": "€", "labels": ["Room", "Train", "Food"],
      "series": [{ "name": "Cost", "values": [240, 98, 72] }] },
    { "kind": "buttons", "items": ["Look for a cheaper room", "Plan it like this"] }
  ]
}
```

- **Data only.** No code, no markup, no colours, sizes or icons. All text is escaped like an answer's. Where Markdown
  is allowed (`text`), it is our reader for answers. Nothing loads an address by itself: there is no picture block,
  and a link is opened only by a tap.
- **Strict.** An unknown field or kind, a wrong type or a value over a limit is an error with the path, the reason and
  the format of that kind. All errors come at once. A fragment is accepted whole or not at all: a form without its
  unknown field would ask something else than the agent meant.
- **`v: 1` is stored.** A reader that meets a newer version or an unknown kind draws the text of the line. New kinds,
  a `page` for stage 2 or an app for stage 3, are added without touching the old ones.

### 3. The first catalogue

A flat list of blocks, without nesting: nothing to lay out, and one column at every width.

| Kind | What | At most |
|---|---|---|
| `text` | Markdown as in an answer | 2,000 characters |
| `figures` | label, value, note | 8 |
| `table` | columns with alignment, rows of text or numbers | 6 columns, 50 rows |
| `progress` | label, value, maximum | 8 bars |
| `chart` | `bar` (3 series, 24 labels) or `line` (4 series, 60 points), unit | 1 chart per block |
| `form` | fields: text, choice, switch, number, date; a note, a start value, limits | 12 fields, 12 choices each |
| `sliders` | name, label, minimum, maximum, step, start, unit; results; with or without "Send" | 6 sliders of 1,000 steps, 6 results |
| `buttons` | short answers | 4, of 60 characters |

- A fragment has at most 12 blocks and 16 KiB of JSON (UTF-8), a title of 100 and a summary of 500 characters. The
  tool takes at most 6 a minute.
- **One way to answer per fragment**: a form, buttons, or sliders with a send button. So it is always clear what was
  sent.
- **No password field**, and the description says not to ask for secrets: what is typed becomes text in the
  transcript.
- **A fragment does not change once shown**, except for its answer. `progress` is the state at that moment, and a new
  state is a new fragment. Replacing one by its id can come later.

**Results of sliders** come from a small language of our own, for example `room * nights + 98`: numbers, names of
sliders and of earlier results, `+ - * /`, parentheses, `min`, `max`, `round`. At most 200 characters and 50 parts. It
is read into a tree and walked, never handed to `eval` or `Function`. There are no loops and no other calls, and a name
can only point backwards, so it always ends. A result that is not a finite number is shown as a dash. The agent hears
of an unknown name when it calls the tool. A result is shown with at most two decimals. The message has the results
too, and each side works them out itself, so nobody can send one that the formula does not give. Without "Send" sliders
are only there to try out, and can stand beside something to answer. Rejected: sliders without results, which are
number fields that take more room; and formulas as nested JSON, which are longer and which nobody can read in a
transcript.

### 4. An answer is a message of the person

1. **A tap sends a visible message**, on the path of a typed one. It names the fragment, then each field with its
   value, or the words on the button. **Nothing goes to the agent that the person cannot read there**: the format has
   no hidden values and no ids to send along, and the tool refuses them. Marks that nobody sees are dropped from
   labels, those that turn the words around too. The title comes first and in quotes, so a message can never begin
   with a slash command or with a line that says who wrote it.
2. **It is never an approval.** It answers no permission request, no `lotsman_ask_person` and no question of Lotsman's
   own, and a stored fragment holds no right. An "Allow" button drawn by an agent sends the word "Allow" and nothing
   more. So that it does not look like more, a fragment has no accent-coloured or red button and never the head of a
   question card.
3. **Sent once.** The message's line carries `answers` with the fragment's id and the values. The projection folds
   that into the fragment, as it does with `delivery`: it is drawn as sent, with the values, and cannot be sent again.
   A rewind that cuts the message opens it again. A message that was not delivered says so as today, with **Send
   again**. The controller refuses a second answer, so two devices cannot both send one. It believes `answers` only
   when its own record has the fragment, the value is one of its answers and the message says exactly that; else it is
   an ordinary message. An agent on another device answers nothing in the person's name.
4. **While the agent works** the message waits in the queue, as a row of its own that is never joined with others. The
   fragment says that it waits. Taking the row out opens the fragment again. "Send now" puts it into the running turn
   like any other.
5. **Where the person cannot write** (a moved chat, a subagent that takes no messages, a device without the `start`
   right) the fields and buttons are off, with the reason. Sliders still calculate. **On another device** with that
   right it is the same message over the same link. An older Lotsman there drops `answers`: the message arrives, and
   the form stays open.
6. **What is typed but not sent** is kept in memory with the chat, not in the widget, because the transcript drops
   rows that are far from the view. It is gone after a restart.
7. **Focus.** A fragment that arrives never takes it, no button is a default, and Enter in a field sends nothing.
   While the focus is in a field, the chat does not follow new messages: the field would move away under the hand.
8. **The values of a form are the same in every language**: a point in a number, a day as `2026-08-01`, ✓ or ✗ for a
   switch. The host checks the message against its own record, and it may speak another language than the phone. The
   field itself shows them as the language writes them. An empty field is in the message too, as "–".
9. **Nothing is corrected in silence.** What is missing or beyond a limit is said at its field when the person sends,
   the first one comes into view, and nothing goes out. So a number is an entry with two buttons and not a
   `Gtk.SpinButton`, which makes 14 of a typed 99. A number is read with the decimal sign of the language only, because
   "1.500" is not the same number for everybody.

**Beside `lotsman_ask_person`.** That tool waits, inside the turn, for one decision the agent cannot go on without. It
marks the chat, notifies and reaches every device. A fragment waits for nothing: the turn ends, and the person
answers, writes something else, or does not. Both descriptions say which one to use. A form inside
`lotsman_ask_person` would be useful and could use the same blocks. It is not part of this.

### 5. Every fragment is a text first

`summary` is required: one to three sentences that say what the person should take from it. From the whole fragment
Lotsman makes one Markdown text: title, summary, then each block. A chart becomes a table, a form a list of its
fields, sliders their start values and results. We make it from the same data, so it cannot say something else than
the picture.

| Where | What is used |
|---|---|
| Reading aloud | title and summary; never a table or a list of fields |
| Notification, label of a session | the start of the text |
| Copy, search, `lotsman_session_read`, terminal, older version | the text |
| Screen reader | the widgets themselves; a chart is one picture with title, summary and its table within reach |

A form can also be answered by voice: whatever the person says is a message, as always.

### 6. How it looks

1. **A plain card in the agent's column**, the shape of today's tables and code. Native widgets: `MarkdownTable`,
   `Gtk.LevelBar`, `Gtk.Entry`, `Gtk.Calendar`, `Gtk.Scale`. Not libadwaita's rows for forms: they cut long labels off
   at 360 px. Priel only where the app already uses it, since it may be
   missing.
2. **360 px first.** One column, targets of 44 px, long labels wrap. Figures stand two in a row and use more width
   where there is some. A drag that starts on a slider and goes up or down scrolls the chat: `Gtk.Scale` would take
   every touch, so its own gestures are off and ours waits for the direction. While a slider is moved, the chat does not
   follow new messages.
3. **Charts are our own widget on `Gtk.Snapshot`**, as `talk-disc.ts` is, with `Gsk.Path` for lines and Pango for
   text. Bars lie on their side, because labels are long and phones are narrow. A chart always starts bars at zero,
   names its unit and writes the value at each bar. **Show as table** is under every chart: a finger cannot hover, and
   nothing of a chart takes a drag from the transcript. Rejected: cairo, which is drawn by the processor and whose
   contexts GJS has to be told to free; and a chart library, because none is native to GTK 4 and light enough for two
   kinds of chart.
4. **Colours are ours**: the accent for one series, a fixed set for up to four, for light and dark, each at least 3:1
   against the card. Colour is never the only sign: lines differ in dashes and marks, and names stand beside them.
   With high contrast, the lines of a scale and the frames take the text colour.
5. **One caption for what belongs together.** A card right under words of the same agent has no "Agent · time" of its
   own. The copy button is in the title's line, so it is there either way.
6. **Numbers have the decimal sign of the interface language** on the card. The stored text keeps the point, so that
   every reader and every agent finds the same one. Words are shown as the agent wrote them.
7. **Nothing moves** ([surface rules](../surface-rules.md#motion-costs-a-whole-frame)). No growing bars, no counting
   numbers, no moving progress. A slider redraws its own results, once per frame, while a finger is on it.

### 7. Host apps

An embedded chat has none of our tools, and its person may never have heard of Lotsman. So `@lotsman/core` offers the
tool as a finished `ToolDefinition` that a host puts into its own server (`createToolServer`), under a name of its
choice, and one option of the chat names it. Off when left out. Under limits it is a `read`, so `unasked` can cover
it. The format, the check and the text are in core, the widgets in `@lotsman/widget`, and `app/` only lists the tool.

The option is `showTool: { server, tool }`. A host names every server itself, so the name is enough there. Where people
can add servers, as in Lotsman, `ours` says by what a server starts whether it is the host's (point 1.2).

### 8. Room for the other stages

- **Stage 2** would be another kind of fragment, with the same title, summary and text, and a button that opens the
  page.
- **Stage 3** reads `ui://` resources that other servers announce. It can use the line with a text and the message as
  the only way back.
- Neither is prepared in code. The only provision is that an unknown kind falls back to its text.

## Tests and probes

- **Pure, on Node and GJS:** each kind and each limit, also one over it; random JSON never throws and is never half
  accepted; markup in every text field comes out escaped; the text of every kind; the expression language with
  invented input; the size of the tool's definition; colours against 3:1.
- **The record:** the three forms of a call from the stream, a failed call, a replay, a rewind over an answer, a line
  without the field and one with a newer version; the projection batch by batch equals the whole.
- **Other devices:** the field over the wire, broken and too large; an old peer on either side; two devices that
  answer.
- **`scripts/probes/acp-show.mjs`**: the measurement above as a probe, to be run when an agent is updated.
- **`app/tests/probes/fragments.ts`**: every kind in the real window at 360 and 900 px, light, dark and high contrast,
  with large text; type, send, queue, reopen; focus stays in the entry. It counts frames: none while a fragment rests.
- **`long-transcript.ts`** with fragments among the rows: the frame of a streamed chunk stays as it is today.
- The stand-in agent reports a call of the tool as the real agents do, so that all of this runs without a model.

## Order of work

Small pull requests, each useful or harmless alone.

1. **Format in core**: types, check, limits, the text, for the kinds of slice 3. Used by nothing yet. Each later slice
   brings its kind whole: check, text and widget.
2. **On record**: from the stream into the transcript, the projection, the wire, `acp-show.mjs`. Drawn as its text.
3. **Text, figures, table, progress** as widgets, with `fragments.ts` as the probe, and **the tool**, which lists only
   the kinds that are built, with the measurement for point 1.8. From here on agents can use it.
4. **Charts.**
5. **Buttons**: the answer as a message, `answers`, queue, read-only chats, other devices.
6. **Form.**
7. **Sliders** and the expression language.
8. **Host apps**: the tool for their server, the option, `docs/embedding.md`, the example.

## Consequences

- Every kind is work in three places: check, text, widget. That is why the catalogue is small and grows only on
  request.
- A model does not know our format. It learns it from the tool, which costs one more call the first time in a session.
- We depend on agents reporting the input of a call. The probe shows when one stops.
- A transcript line can be up to 16 KiB larger, plus its text.
- An agent can now ask for something in a friendlier form. What protects the person is unchanged: permission cards
  look different, and no message is ever a permission.
- #75 is answered for the chat. Its messenger half has no place while there is no messenger (ADR 0041), and #76
  belongs to stage 2.

## Questions

Answered on 2026-12-30:

1. **(P)** May Claude Code use this one tool without asking (point 1.8)? Yes, if the measurement shows that the
   adapter honours it. It does.
2. **(P)** Is one answer per fragment right, or should a form be sendable again with other values? Once; a
   correction is a message.

Open: the tool's name, if the app gets another one.
