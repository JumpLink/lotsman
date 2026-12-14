# `lotsman listen` — the receiver: chat requests and questions that ask before they act

`lotsman listen` is a long-running process that **only receives**. It listens for

- **requests from the chat**: `/ask <text>` (and a plain message when requests are on), `/run <id>`,
  `/tasks` and `/status` — see [Requests from the chat](#requests-from-the-chat);
- **answers to open questions**: a reply in the chat, `lotsman answer`, or a button on the desktop
  notification;

and it sends a desktop notification (or a chat message) when an agent needs a decision from you.
It starts no task on its own and has no clock: scheduling was removed (ADR 0007).

A [task](tasks.md) starts instead from one of three places:

- `lotsman run <id>` in a terminal;
- `/run <id>` in the chat that `listen` listens to;
- an outside trigger you set up yourself (a systemd timer, cron, a calendar hook) that calls
  `lotsman run <id>`. Lotsman does not ship one; a timer is a few lines of systemd and stays under your
  control. Exit code `3` of `lotsman run` means a question waits for you.

The contract behind it is [ADR 0003](adr/0003-serve-tasks-questions-channel.md); the design it builds on
is [ADR 0002](adr/0002-assistant-in-continuous-operation.md).

```bash
lotsman listen [--quiet]              # listen for chat requests and answers
lotsman questions [--all] [--json]   # open questions (--all: also answered, expired, cancelled)
lotsman answer <id> [text…] [--dialog]  # yes/no for a permission, free text for a reply;
                                      # without text (or with --dialog) the answer window opens
```

The startup line says what it does: `lotsman listen — listening for chat requests and answers, questions via
desktop + messenger, state in …`. With no messenger configured it listens for `lotsman answer` and the
desktop buttons only.

## The user file (`users.json`)

`$XDG_CONFIG_HOME/lotsman/users.json` (`LOTSMAN_USERS_FILE` overrides it), never in this repository, lists
the people questions go to. Start from [examples/users.example.json](../examples/users.example.json)
and keep the file at mode `0600`; `listen` warns when it is readable by others. The schema is
`USERS_SCHEMA` in `@lotsman/core`.

- **users**: `{id, addresses}`. The desktop channel needs no address.

Which person, channels and detail level a session uses is set on its profile in
[profiles.json](profiles.md); tasks are [`tasks/<id>/SKILL.md`](tasks.md). Unknown keys are errors, and
every problem is reported at start.

### Editing the files while `listen` runs

`listen` reads users.json, profiles.json and `settings.json` at start: restart it after editing them
(`systemctl --user restart lotsman-listen`). A task's SKILL.md is read on every run, so an edit applies to
the next run. A **run in progress is never interrupted.**

A legacy `tasks.json` is copied once to users.json, profiles.json and `tasks/<id>/SKILL.md` when those
are missing; `listen` prints one notice, never changes the old file and does not read it afterwards.

Runs of one task never overlap, across `listen`, `lotsman run` and `lotsman answer` alike.

### Window and `listen` must share a profile

The window of `build:app:dev` (profile `development`) keeps questions, the answer inbox and devices in
`~/.local/state/lotsman-devel/`; the normal `lotsman listen` reads `~/.local/state/lotsman/`. Questions
of one never reach the other. Start the matching `listen` with the profile of the window:

```sh
lotsman listen --profile development      # installed binary
LOTSMAN_PROFILE=development gjsify run …  # from a checkout
```

Under `gjsify run`, `--profile` is swallowed by `gjs` itself and never reaches Lotsman: use the
environment variable there. `LOTSMAN_PROFILE=development` works for every command (`questions`,
`answer`, `devices`, `status`, `listen`); the installed binary takes either. To run both pairs on one
machine, copy `data/lotsman-listen.service` to `lotsman-listen-devel.service` and add
`Environment=LOTSMAN_PROFILE=development` (or `--profile development` to `ExecStart`).

### Precheck

A task's precheck (a cheap turn that answers `WORK` or `NOTHING`) runs when the task starts, by
`lotsman run` or `/run`; see [tasks](tasks.md). It always has `read` rights and never asks you a
question. `NOTHING` records outcome `nothing` in `runs.json`; a missing verdict or a failed precheck
records `failed` and the task does not run. lotsman puts the time and outcome of the task's last run in
front of the precheck prompt, so it can ask "is anything newer than that?".

### Rights

- `read`: every permission request is declined, and no question is asked.
- `confirm` (default): every permission request becomes a question to you.
- `released`: the areas in `released` (`{tool, kind?}`, exact tool title) are allowed once per
  call; anything else becomes a question.

lotsman strips every `allow_always`/`reject_always` option and never selects one.

### Question limits

`questions: {expiresIn, maxOpen, maxPerHour}`, defaults `12h`, `3`, `6`. A task at its ceiling is
skipped before an agent starts.

`notify: "questions"` (default) notifies only when the agent asks. `"always"` also sends the
run's final message.

### Which channels a task uses

By default every message goes to every active channel. Two optional keys narrow that, on a profile
for all its tasks or on a task. A task can only narrow its profile, never widen it:

- `channels`: a non-empty list of `desktop` and `messenger`. The task's messages go only there.
  With a list on both, the task gets the channels in both. A channel the profile excludes stays
  excluded when a task names it, and `listen` says so at start. A reply in the chat cannot answer a
  question that was not sent to the chat. When none of the remaining channels is active, `listen`
  says so at start; the questions are then in `lotsman questions` only.
- `messengerDetail`: `full` (default) sends the question to the chat. `notice` sends only its id
  and that a question waits in the task, without the question text or the run's message. Read it
  with `lotsman questions` or on the desktop; you can still answer in the chat with its id. `notice`
  on the profile or the task wins; a task cannot set `full` over a profile's `notice`.

Use them for tasks that handle private data when the messenger path is not end-to-end encrypted.
Two things they do not cover: the desktop answer window can answer any question whatever its
`channels` (a local, trusted path), and a notice still names the task id, so pick neutral task ids
when an id would name something private.

## Question → answer → resume

1. **Permission questions.** The agent asks for a tool the rights do not cover. You get a notification
   with an id such as `#A1`, and the run waits. `lotsman answer A1 yes` (or `ja`, `ok`, `no`, `nein`)
   decides it; a yes allows that one call with those arguments, once. An unanswered question
   expires to `cancelled`. If the run ends or `listen` restarts first, the question is cancelled too,
   and a later yes allows nothing.
2. **Reply questions.** A turn that ends normally with a last line ending in `?` becomes a
   question. `lotsman answer A2 <text>` continues the session: `session/load`, else `session/resume`,
   else a new session that carries the question and your answer as context. The command says which
   one it used. The agent's reply goes to stdout.

Write prompts so that an agent that needs you ends its message with a question.

**Propose first, write after the yes.** Give the first turn a read-only MCP server in `mcpServers`
and the writing one in `answerMcpServers`: the agent proposes a whole batch in one reply question, and
the write tools exist only in the turn that your answer starts. Nothing depends on the model keeping
a promise or on the agent asking permission for an MCP tool.

### When only you can continue: `person_needed`

A task with `personNeeded: {enabled: true, timeoutMin?}` gets an MCP tool, `person_needed`, served by
`listen` itself on 127.0.0.1 (a random path per run, never written to disk). The agent calls it when a
step is yours alone, for example a beifahrer recipe that returns `status: "needs_person"`:

```
person_needed({kind: "login"|"code"|"approval"|"device", origin, prompt, acceptsCode, link?, timeoutMin?})
  → {outcome: "done" | "code" | "timeout" | "declined", code?}
```

You get "I need you: <origin> wants <kind>." through every channel and a `person` question (`#A3`).
The run waits (default 30 min; the call's `timeoutMin`, else the task's `personNeeded.timeoutMin`, else
Preferences → "Wait for you", `lotsman messenger --person-needed-minutes`).

- Reply `done` (`fertig`): you did it yourself → `done`. `no` → `declined`.
- With `acceptsCode: true` you may reply with the code (4–10 letters or digits) → `code`, and the agent
  enters it. The code lives only in `listen`'s memory: never in the question store, the log, a transcript or a
  message from lotsman (`••••`).
- With `link` (a login QR code's content, from `person.link`) the message carries "Open or scan this: <link>".
  It is a session challenge: it goes into the message only — not into the question store or the log — and,
  like a code, is refused on a free or hosted-for-free model.
- No reply in time → `timeout`. The run goes on without you and the question stays open as *deferred*:
  `lotsman questions` lists it. A later `done` continues the session; a late code is refused.

Prompt it like this:

> If a beifahrer `recipe_run` returns `needs_person`, call `person_needed` with its `person` fields
> (`acceptsCode` from `person.acceptsCode`, `link` from `person.link` when there is one). On `done`, `recipe_run` again with `from: <next>`. On `code`,
> the same with the code as the param named `person.codeParam`. On `timeout` or `declined`, stop and
> report what is still open. Never call it twice in a row.

Rules: only one waiting call per conversation. A task that may receive a code or a link must not run on a free or
hosted-for-free model, and the profile must name its model; otherwise the call is refused with a clear
error. The deferred item reaches the daily reminder task only if its prompt reads `lotsman questions`
(the reminder MCP has no write tool).

## Where the state lives

`$XDG_STATE_HOME/lotsman/` (`LOTSMAN_STATE_DIR` overrides it), mode `0600` in a `0700` directory:
`questions.json`, `runs.json` (last run, outcome, precheck verdict and session per task; outcome is
`done`, `asked`, `declined`, `nothing`, `skipped` or `failed`), `listen.log` (JSON lines, ids and
kinds only, never a prompt or a reply — the one exception is `run-summary`: the final message of a task run, flattened and cut to 300 characters), `pending-requests.json` (ids and times of chat requests not yet answered, never their text) and `locks/`. Closed questions are kept for 7 days.

## Running it as a service

[data/lotsman-listen.service](../data/lotsman-listen.service) is an example systemd user unit. Nothing
installs it; the install commands are in its header. After an edit to users.json,
profiles.json or `settings.json`, run `systemctl --user restart lotsman-listen`.

## Questions on other devices

`listen` is also the peer node of [ADR 0030](adr/0030-devices.md). It listens on a TLS port for devices
paired with `lotsman devices pair` (`--device-port` fixes the port, default any free one), announces
itself with the signed UDP beacon and dials every paired device, by beacon sighting or a manual
address. `devices.json` is re-read every five seconds, so `devices allow`/`revoke` apply without a restart.

- A device with the `view` right receives every open question asked here, and again all still open ones
  whenever it reconnects. Closing a question (answered anywhere, expired, cancelled) is told to it too.
- The receiving `listen` keeps a **mirror** in its question store: id `R1`, `R2`, …, marked with the
  device it was asked on (`lotsman questions` prints `(on <device>)`). A mirror holds no session, no
  call and no token.
- Answering a mirror sends the text to the asking device. That device needs `view` plus `grant` (a
  permission) or `reply` (a reply or person question) for you, else it refuses and nothing changes.
  Then it calls `answerQuestion` as for any channel: the first answer wins, a yes mints its single-use
  token there only, and every mirror ends as "answered on <device>".
- `lotsman answer R1 …` as a separate process cannot forward (no node in it) and says where to answer;
  the chat reply and the notification button go through `listen`, and so does the window.
- **The window** (plan 2.3) shows each mirror above the session list: the question, "Asked on <device>",
  and the same answers a local question takes (Decline / Allow once, Done, or "Answer…" for a reply).
  The same question also comes as a notification with those buttons. The window runs no peer node: it
  files the answer under `answer-requests/` in the state directory and `listen` hands it to
  `answerQuestion` within a second. Only a mirror's id is accepted there, and a file nobody takes within
  ten minutes is dropped, so a yes filed while `listen` was down is never applied later. When the
  question is closed elsewhere the row reads "answered on <device>" for 30 s and the notification is
  withdrawn. A row still open 15 s after an answer says `lotsman listen` may not be running.

![Questions from other devices in the window](design/screenshots/remote-questions.png)

- **Open questions point at their card** ([ADR 0034](adr/0034-questions-are-answered-on-their-card.md)).
  The strip is titled *Open questions* and also lists this window's own open questions (a chat's
  permission request or `lotsman_ask_person`), "Waiting in this window". A question that has a card
  gets *Show* instead of answer buttons, and its notification has no buttons: a tap opens the session,
  scrolls to the card and focuses the card itself, never a button. Every question has one target
  (device, session, question id on that device), so a local and a remote question take the same path.
  A row whose card is on screen is not repeated, and a local question is not notified while the window
  is active. Only a question without a card (a task question of another device's `listen`) keeps its
  answer buttons. A mirror from an older origin carries no session and stays answerable in the strip.

![The question list leads to the card](design/screenshots/question-jump.png)
- An agent never answers: the only way in is a paired device's channel, and it carries a person's answer.

### Devices page and the window's own node

*Preferences → Devices* does what `lotsman devices` does, on one shared core (`DeviceManager` in
`@lotsman/core`): the paired devices with connected now / last seen, the four rights as switches
(view, reply, grant, start), rename, revoke; "Pair a device" shows this device's code as a QR and as text
(valid 5 minutes, used once, like `devices pair`) and takes another device's code. It works at 360 px.

The window runs the device node itself when no `listen` of the same profile does, so a phone with only
the window open receives and answers questions. Never two nodes per profile: the node holds
`devices/node.lock` in the state directory (pid, kind, heartbeat; stale after 30 s). A starting
`listen` wins: it asks the window to hand over (`devices/node.lock.yield`) and takes the node; the
window takes it back when `listen` ends. A second `listen` is refused. `LOTSMAN_DEVICES=0` keeps the
window from running a node.

### Your own window's requests on other devices

A permission request in an interactive window chat is also put to your other devices (plan 2.4): the window writes it to the question store as `#W1`, and `listen` mirrors it like any open question. The window's own card stays first. The first answer wins: a yes on another device closes the card and answers the agent's `allow_once` option from the window; a click in the window closes the question everywhere. An "always" is never offered remotely, and a remote answer needs the same rights as for any permission question.

### An agent asks you: `lotsman_ask_person`

Any window chat's agent can ask you a question and wait (ADR 0032, plan 2.7). The question shows as a card in that chat, with its choices and a text field, and the sidebar marks the session "waits for you". It is also written to the question store as a `#W…` reply question with its choices numbered, so `listen` mirrors it to your paired devices; answer with a choice's number or words, or your own text (`reply` right). The first answer wins; the card then says "Answered on <device>". Nothing answers it but you: no answer returns "Not answered" to the agent.

![An agent's question in the chat, and the sidebar mark](design/screenshots/ask-person.png)

On a locked screen the notification for a question from another device says only "Lotsman has a question (session X)": no device, no text, no answer buttons. When you unlock, it is replaced by the full one. The lock state comes from the desktop's screen saver service (GNOME or freedesktop); without one the screen counts as unlocked.

## Channels

Messages go through one `QuestionChannel` (`packages/core/src/questions/channel.ts`): a desktop
notification over `org.freedesktop.Notifications` (stderr when there is no session bus), and the
messenger channel below. `channel.active` in the settings file picks which ones ask, and with both
active a question goes to both, unless the task narrows it
([Which channels a task uses](#which-channels-a-task-uses)). The first answer wins: every answer
ends in `answerQuestion`, so the other channel is told the question is already answered.

### Answering from the desktop

When the notification server can show actions (`GetCapabilities` lists `actions`), a question's
notification gets buttons: **Answer…** (and a click on the notification itself) opens the answer
window; a permission question also gets **Allow once** and **Decline**. A button answers through the
same `answerQuestion` as `lotsman answer <id> yes|no`, so the run that waits picks it up as before. A
server without actions gets the plain notification, whose text still names `lotsman answer`.

Every notification carries the `desktop-entry` hint `eu.jumplink.Lotsman`, so the shell files them
under one "Lotsman" app instead of one source per process. That only works where the desktop entry is
installed (`npm run packaging:install`). Only questions stay in the notification list; reports are
transient and show as a banner only.

The answer window shows the task, the question (selectable, scrolls when it is long) and when it
expires. A reply question gets a text field; a permission question gets only its two buttons.
<kbd>Ctrl</kbd>+<kbd>Enter</kbd> sends, <kbd>Esc</kbd> or **Later** closes it and leaves the
question open. `lotsman answer <id>` with no text opens the same window, and `--dialog` asks for it
explicitly; without a display the command says so and nothing opens.

`channel.desktop.mode` in the settings file (`$XDG_CONFIG_HOME/lotsman/settings.json`, also under
*Preferences → Questions* in the app) picks how a question arrives:

```json
{ "version": 1, "agent": null, "channel": { "desktop": { "mode": "dialog" } } }
```

- `notification` (default): the notification with its buttons.
- `dialog`: the answer window opens right away. Without a display, or without the window, the
  notification is sent instead.

`listen` reads the setting for every question, so a change needs no restart; it lives in the settings
file rather than the task file because channels are opened once, at start.

The window is part of the GUI bundle (`lotsman-app.gjs.mjs`, built by `gjsify workspace lotsman-cli
build:app`) and is looked up next to the CLI bundle, else as `lotsman-app` beside it.
`LOTSMAN_ANSWER_DIALOG` names another program (split on spaces); it is started with
`--answer <id>` and writes one line `lotsman-answer:{"text":…}` on stdout, or nothing for Later.

### Answering in a chat (the messenger channel)

Lotsman sends Markdown and the messenger server renders it for its protocol, splits long text and strips
quoted replies; see [the messenger contract](messenger-contract.md). A server older than the contract
(Curlew before 0.2.0) gets plain text, and Lotsman logs one notice.

lotsman speaks no XMPP. The channel is an MCP client: it starts the configured MCP server (for example
curlew's `curlew mcp`) over stdio, sends a question with the server's send tool, and long-polls its
wait-for-reply tool for the answer. Any MCP server with those two tools fits; their names are settings. Nothing is assumed: with no
`command` the messenger does not start, and `listen` says so at start.

```json
{
  "version": 1,
  "agent": null,
  "channel": {
    "active": ["desktop", "messenger"],
    "messenger": {
      "command": "curlew",
      "args": ["mcp"],
      "account": "xmpp-abc123",
      "peer": "person@example.org",
      "sendTool": "send_message",
      "waitTool": "xmpp_wait_reply"
    }
  }
}
```

`command`, `args`, `sendTool`, `waitTool`, `account` and `peer` have no defaults; the values above
are curlew's, as an example (`capabilitiesTool`, default `messaging_capabilities`, names the optional
capability tool).
`account` is the messenger account to send from (for curlew its account id, not the address), `peer`
the address to talk to. No secret belongs in
`args` (the settings file refuses secret-looking keys). The same fields are under *Preferences →
Messenger* in the app. `listen` reads `active` and `messenger` once at start, so **restart `listen`
to apply a change**. Incomplete settings (no command, tool, account or peer) are reported at start and `listen` runs
with the desktop channel alone.

For curlew, three things must hold ([XMPP via Curlew](listen-xmpp-curlew.md) is the step-by-step
guide, with the tool contract and a round-trip test):

- `curlew daemon` is running; replies only arrive while it is.
- The account may send. Add a grant to curlew's configuration:
  `{"capability":"xmpp.send","target":"<account>/<address>"}` (same account and peer as above).
- `curlew mcp` is on `PATH` (inside the Flatpak, on the host: lotsman starts it through
  `flatpak-spawn --host`).

A question arrives as one message whose first line carries the id, with a reply hint:

```
lotsman · backup · #A3

Allow rm -rf build/?

Reply: #A3 yes or #A3 no
```

Replies are read like `lotsman answer`:

- `A3 yes` or `#A3 only the first one`: answers that question.
- Plain text while exactly one question is open **in this chat**: answers it, no id needed. Questions
  kept off the chat (`channels`, `notice`) do not count as open here.
- Plain text while several are open: nothing is answered; lotsman replies with the open ids only.
- An unknown or already answered id: lotsman replies with that.
- A permission question takes `yes`, `no`, `ja`, `nein`, `allow`, `decline` (and `deny`); anything
  longer is refused with a reply.

#### Reply to the question's message

Use your messenger's *Reply* on the question's message: the answer then belongs to **that** question,
whatever else is open. This beats the rules above (one open question, several open) but not an id you
type yourself (`#A1 yes` still answers `#A1`). The quote the messenger puts before your text is dropped.

- lotsman keeps the id the send tool returned (`originId`) for each question message in
  `messenger-refs.json` in the state directory (message id, user and question id, never a text; the
  last 200), and matches it against the `replyToId` the wait tool returns.
- A reply to the message of a question that is already settled, expired or kept off the chat is told so
  ("#A1 is already answered."); it is never applied to another question.
- A reply to any other message, or one the server gives no `replyToId` for, is read by its text as before.

The deadline ("Valid until Tue, 10/13, 18:14") is shown in the machine's local time and locale. The
chat hears a short "Got it, #A1." after an answer; how the session was continued goes to the log, not
the chat. A reply the server delivers without a timestamp is still read, and the cursor moves to the
result's cursor.

The position in the conversation is kept in `messenger-cursor.json` in the state directory, so a
restart neither replays old replies nor loses one. The first start begins at "now". If the MCP
server dies, `listen` restarts it with a growing pause (5 s up to 5 min). A channel that fails while another one
delivers is never silent: `listen` prints `<channel>: <error>` on stderr and writes an `error` entry
(channel, kind, message) to `listen.log`. A question the messenger could not send is sent again by the
receive loop after 30 s, 1, 2, 5 and 10 min, while it is still open; after the last try `listen` says
it gave up (`lotsman questions` still lists it). The retry list lives in memory, so a restart of
`listen` drops it. lotsman adds no encryption of its own: a
question is as private as the messenger path it travels, and it names the task and the action. To
keep a task's questions out of the chat, set its `channels` or `messengerDetail: "notice"`.

The position is a time plus the ids of the messages already read at that millisecond, so two
messages sent in the same millisecond are both read even when the server lists them in different
polls (`{"cursor": "…", "seen": ["…"]}`; a file with `cursor` alone still reads). Handling a reply
never waits for an agent: an answer that continues a session runs beside the receive loop, and the
next message is read at once.

### Requests from the chat

With `channel.messenger.requests.enabled`, a message that answers no question starts an agent
session, and its final answer comes back over the same chat. It is off by default.

Which message is a request is decided without a model, in this order:

1. A message that starts with the `prefix` (default `/ask`, any case; a prefix ending in a letter or
   digit must be followed by a space or the end) is **always** a new request, never an answer. The
   bare prefix gets a short "what should I do?".
2. Otherwise the message is read as a reply, exactly as above.
3. When that finds **no open question in this chat**, the message is a request — unless it is a bare
   yes or no (`yes`, `ja`, `nein`, `decline`, …), which still hears "No question is waiting".

So with one question open, plain text answers it (rule 2); a request then needs the prefix. A
message that starts like an id (`A4 …`) is read as one. With `enabled: false` nothing of this applies
and replies work as before.

**Follow-ups.** For `followUpMinutes` after an answer reached the chat, a request without the prefix
continues that session (`session/load`, else `session/resume`). A request with the prefix always
starts a new one. After the window, or when the session can no longer be continued, a new session
starts and the answer says so first.

**Runs never block the chat.** At most `maxConcurrent` requests run at a time; another one is queued
and hears "Busy with another request; yours is queued (position n)". Two follow-ups of one session
never run at once. A long answer is sent as up to three numbered messages of at most 1,500
characters; beyond that the last is cut short with a note.

```json
"messenger": {
  "…": "…",
  "requests": {
    "enabled": true,
    "prefix": "/ask",
    "profile": "assistant",
    "preamble": "Answer briefly; the reply is read on a phone.",
    "cwd": "",
    "mcpServers": [{ "name": "calendar", "command": "reminder", "args": ["mcp"] }],
    "rights": "read",
    "followUpMinutes": 30,
    "maxConcurrent": 1
  }
}
```

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Requests on or off. |
| `prefix` | `/ask` | Marks a message as a new request. |
| `profile` | — | A profile id of profiles.json: agent, model, user. Required when enabled. |
| `preamble` | `""` | Put before the first message of a new session. |
| `cwd` | `""` | The session's working directory; empty: the home directory. |
| `mcpServers` | `[]` | Stdio MCP servers the session gets (`name`, `command`, `args`, optional `env` as `[{name, value}]` like ACP; a credential-looking name is refused). |
| `rights` | `read` | `read`: every permission request is declined, nothing is asked. `confirm`: each one becomes a question in the chat (and on the desktop), and a write needs your yes. |
| `followUpMinutes` | `30` | How long after an answer a plain message continues that session; `0`: never. |
| `maxConcurrent` | `1` | Requests running at the same time. |

Set them from the CLI with `lotsman messenger` (without flags it shows them):

```sh
lotsman messenger --requests on --request-profile assistant --request-rights confirm \
  --request-mcp-server 'calendar=reminder mcp; mail=curlew mcp' --follow-up-minutes 30
```

The other flags are `--request-prefix`, `--request-preamble`, `--request-cwd` and
`--max-concurrent`; `--request-mcp-server none` clears the list. `--request-mcp-env 'calendar:NAME=value; …'` sets the servers' environment (`none` clears it); setting servers again keeps the env of servers with the same name. The same fields are under
*Preferences → Requests from the chat*. A running `listen` applies a change within a minute: a request in progress finishes as it was started, new messages use the new settings, and a `reload` entry is logged. A profile profiles.json does not define is reported, and the chat then answers questions only.

Requests accepted and not yet answered are noted in `pending-requests.json`. If `listen` dies meanwhile, its next start tells the chat once "not completed, please send it again"; it never re-runs a request, since it may already have written something.

`listen.log` gets a `request` entry when a request is queued, starts and ends (request number,
profile, `new`/`loaded`/`resumed`/`fresh`, outcome, session id, number of messages sent) and an
`error` entry (`phase: request`) when a run throws — never what was asked or answered. A request
runs as the synthetic task `@chat` (no `run-summary`).
