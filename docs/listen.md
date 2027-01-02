# `lotsman listen` — the receiver: questions that ask before they act

`lotsman listen` is a long-running process that **only receives**. It listens for

- **answers to open questions**: `lotsman answer`, a button on the desktop notification, or a paired
  device;

and it sends a desktop notification when an agent needs a decision from you. It starts no task on its
own and has no clock: scheduling was removed (ADR 0007).

A [task](tasks.md) starts instead from one of two places:

- `lotsman run <id>` in a terminal;
- an outside trigger you set up yourself (a systemd timer, cron, a calendar hook) that calls
  `lotsman run <id>`. Lotsman does not ship one; a timer is a few lines of systemd and stays under your
  control. Exit code `3` of `lotsman run` means a question waits for you.

The contract behind it is [ADR 0003](adr/0003-serve-tasks-questions-channel.md); the design it builds on
is [ADR 0002](adr/0002-assistant-in-continuous-operation.md).

```bash
lotsman listen [--quiet]              # listen for answers and carry questions to you
lotsman questions [--all] [--json]   # open questions (--all: also answered, expired, cancelled)
lotsman answer <id> [text…] [--dialog]  # yes/no for a permission, free text for a reply;
                                      # without text (or with --dialog) the answer window opens
```

The startup line says what it does: `lotsman listen — listening for answers, questions via desktop, state in …`.

## The user file (`users.json`)

`$XDG_CONFIG_HOME/lotsman/users.json` (`LOTSMAN_USERS_FILE` overrides it), never in this repository, lists
the people questions go to. Start from [examples/users.example.json](../examples/users.example.json)
and keep the file at mode `0600`; `listen` warns when it is readable by others. With neither users.json nor
profiles.json `listen` works without tasks, for one person: enough for a [server](server.md) that only runs sessions. The schema is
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
`lotsman run`; see [tasks](tasks.md). It always has `read` rights and never asks you a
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

- `channels`: a non-empty list of channel names (today only `desktop`). The task's messages go only
  there. With a list on both, the task gets the channels in both. A channel the profile excludes stays
  excluded when a task names it, and `listen` says so at start. When none of the remaining channels is
  active, `listen` says so at start; the questions are then in `lotsman questions` only. `messenger`
  and `messengerDetail` from older files are still read and ignored.

Use them for tasks that handle private data.
The desktop answer window can answer any question whatever its `channels` (a local, trusted path).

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
30).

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
kinds only, never a prompt or a reply — the one exception is `run-summary`: the final message of a task run, flattened and cut to 300 characters) and `locks/`. Closed questions are kept for 7 days.

## Running it as a service

[data/lotsman-listen.service](../data/lotsman-listen.service) is an example systemd user unit. Nothing
installs it; the install commands are in its header. After an edit to users.json,
profiles.json or `settings.json`, run `systemctl --user restart lotsman-listen`.

Each agent runs in a systemd scope of its own under `app-lotsman.slice`, with a memory limit, and ends with
the service. `lotsman status` shows the limits; `Environment=LOTSMAN_SESSION_LIMITS=0` turns them off
([ADR 0047](adr/0047-a-memory-limit-per-session.md)). An agent that did nothing for 10 minutes and that no
window or device shows ends; its session stays, and the next message starts it again
([ADR 0015](adr/0015-parallel-conversations.md)). When the device itself runs short, no session starts by
itself, then idle agents end, and in an emergency the largest session is stopped; the log says `memory: …`.
`Environment=LOTSMAN_MEMORY_WATCH=0` turns that off ([ADR 0050](adr/0050-reacting-when-memory-runs-low.md)).
Each agent also gets a temporary folder of its session's own, below `~/.cache/lotsman/tmp`, which goes a day after the
session was archived, deleted or ended by the one that started it; `Environment=LOTSMAN_SESSION_TMP=0` leaves
agents in `/tmp` ([ADR 0057](adr/0057-disk-space-and-what-agents-leave.md)).
A worktree Lotsman made for a session is saved and removed an hour after that session was archived, and comes back with
the next message; the log says `working folders: …` ([ADR 0060](adr/0060-a-working-folder-of-its-own.md)). A paired device
with `view` and `start` can start a session in one here; it is made, saved and restored by this device alone.
The log also names what uses the most, and `memory-incidents.json` in the state directory keeps the last ten times
([ADR 0053](adr/0053-finding-what-uses-the-memory.md)).

## Questions on other devices

`listen` is also the peer node of [ADR 0030](adr/0030-devices.md). It listens on a TLS port for devices
paired with `lotsman devices pair` (`--device-port` fixes the port, default any free one), announces
itself with the signed UDP beacon and dials every paired device, by beacon sighting, at the address from the
pairing code, or at one given with `lotsman devices address`. A beacon of a connected device is checked only now and then, and where to send one is worked out again
only when an address of this machine changed (`beacon-thrift.ts`). `devices.json` is re-read every five seconds, so `devices allow`/`revoke` apply without a restart.

- **Over the internet** ([ADR 0059](adr/0059-devices-over-the-internet.md)): with a relay of the person's own and the
  switch on for a device, `listen` waits for it there and dials it there when no direct path works. A direct path takes
  over as soon as there is one, and open chats move along. The two must have met on the same network once.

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

**Copy Settings to …** ([ADR 0070](adr/0070-copying-settings-to-another-device.md)) on the same page takes what is set
up for speaking and listening the person's own MCP servers, agents and models and the other preferences, with the keys if wanted, to a connected
device. Folders, accounts and sign-ins stay. The window there shows each change
and waits for a yes; a key or a server it has already is replaced only with a switch of its own, and a server whose command
is not found there arrives switched off. Undo stands on its Devices page for seven
days. Lotsman has to be open on both: `listen` only passes it on to its window, and the other device needs `start` there.

### Your own window's requests on other devices

A permission request in an interactive window chat is also put to your other devices (plan 2.4): the window writes it to the question store as `#W1`, and `listen` mirrors it like any open question. The window's own card stays first. The first answer wins: a yes on another device closes the card and answers the agent's `allow_once` option from the window; a click in the window closes the question everywhere. An "always" is never offered remotely, and a remote answer needs the same rights as for any permission question.

### An agent asks you: `lotsman_ask_person`

Any window chat's agent can ask you a question and wait (ADR 0032, plan 2.7). The question shows as a card in that chat, with its choices and a text field, and the sidebar marks the session "waits for you". It is also written to the question store as a `#W…` reply question with its choices numbered, so `listen` mirrors it to your paired devices; answer with a choice's number or words, or your own text (`reply` right). The first answer wins; the card then says "Answered on <device>". Nothing answers it but you: no answer returns "Not answered" to the agent.

![An agent's question in the chat, and the sidebar mark](design/screenshots/ask-person.png)

On a locked screen the notification for a question from another device says only "Lotsman has a question (session X)": no device, no text, no answer buttons. When you unlock, it is replaced by the full one. The lock state comes from the desktop's screen saver service (GNOME or freedesktop); without one the screen counts as unlocked.

## Channels

Messages go through one `QuestionChannel` (`packages/core/src/questions/channel.ts`): a desktop
notification over `org.freedesktop.Notifications` (stderr when there is no session bus), and the
paired devices ([Questions on other devices](#questions-on-other-devices)). A task may narrow them
([Which channels a task uses](#which-channels-a-task-uses)). The first answer wins: every answer
ends in `answerQuestion`, so the other side is told the question is already answered.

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

### The chat channel is gone

Through 0.8.0 a question could also go to a chat, through an MCP server you set up, and a message there
could start a run (`/ask`, `/run`). That channel is removed ([ADR 0041](adr/0041-messenger-removed.md)).
Questions reach you on the desktop and on your paired devices ([ADR 0030](adr/0030-devices.md)).
An older `settings.json` or `profiles.json` that still names `messenger` stays valid; the entries are
ignored, and a profile left with no channel reaches nobody (its questions are in `lotsman questions`).
