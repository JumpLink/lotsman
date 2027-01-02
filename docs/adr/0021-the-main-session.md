# 21. The main session

- Status: **Accepted**
- Date: 2026-12-07
- Amended: 2026-12-09, starts no longer ask by default ([amendment](#amendment-2026-12-09-starting-without-asking))
- Deciders: Pascal Garber
- Related: [ADR 0010](0010-conversation-mode.md) (conversation mode, spoken permission answers),
  [ADR 0011](0011-language-first-commands-as-shortcuts.md) (confirmation rule, content is data),
  [ADR 0013](0013-permission-mode-per-chat.md), [ADR 0014](0014-agent-control-of-lotsman.md)
  (the self-approval rule, `CONTROL_KINDS`), [ADR 0015](0015-parallel-conversations.md) (chat pool,
  retirement), [ADR 0016](0016-agent-tasks-and-air-extensions.md) (requests from other sessions),
  [profiles](../profiles.md), hub doc `docs/projects/lotsman-on-vibeos.md` (W5, W6, W7)

## Context

Pascal wants one conversation that sits above all others, like a ship's computer: he talks to it,
it takes on work, and it starts and manages other sessions the way an agent starts subagents. It
must work across providers: the main session may run on Claude Code and start an OpenCode session,
or the other way round. Every registered launcher must be equally usable, which is a requirement
on Lotsman in general, not only here. On the phone it replaces Vibe (hub doc, W6/W7): held on the
power key, spoken to, answering by voice, with phone functions as MCP tools (W5).

What exists today, read in the code on 2026-12-07:

- **One chat and one agent process per live conversation** (`app/src/frontends/gui/chat-pool.ts`).
  A hidden chat with nothing running, waiting or queued is retired (`retires()`); its record stays.
- **Subagents inside one agent** are shown as child sessions through AIR (ADR 0016). Their
  permission requests are asked in the parent's chat, labelled; Auto and stored grants never answer
  them. That covers subagents of *one* provider only.
- **Lotsman's own MCP server** (`app/src/frontends/cli/tools.ts`): `lotsman_status` and
  `lotsman_tasks` read; `lotsman_run` files a request the person confirms and never returns the
  result. `lotsman_screenshot` and `lotsman_restart` go through the file inbox
  (`core/control-inbox.ts`), whose `CONTROL_KINDS` is closed; widening it needs a new ADR.
- **A new chat offers an agent drop-down and a folder.** Model, effort and permission mode live in
  the config row under the entry; `core/config-cache.ts` already keeps each agent's last-offered
  options so the row can show them before the agent starts.
- **Profiles** (`profiles.json`) name agent, model, options, MCP servers, preamble and a `rights`
  limit (`read` < `confirm` < `released`).
- **Conversation mode** puts a per-turn instruction in front of each prompt (`turnContext`), speaks
  only reply text, and accepts a closed spoken "ja"/"nein" for a permission, once.

## Decision

### 1. The main session is a pinned session with a role, not a new agent type

The main session is an ordinary Lotsman conversation: one ACP session, one launcher, one record in
`sessions.json`. Three things set it apart, and none of them is a new kind of agent:

- **It is pinned.** It is the app's main page (point 9), not a row among others; New chat never
  replaces it. There is **one per profile**, so work and private never share a main session; the
  window shows the one of the current profile. Its session id lives in the state directory
  (`main-session.json`, keyed by profile id), not in the record, so guardrail 1 holds: the pin says
  *which* session, never what it may do.
- **It has a role.** A short role instruction goes in front of every turn through `turnContext`,
  the mechanism conversation mode already uses. It is never recorded as the person's words and
  survives `session/load`, unlike a profile `preamble`, which only reaches the first message. This
  holds for every provider: no launcher gets the role through its own system prompt
  (`_meta.claudeCode.options` and the like), because a provider-specific path is a second path to
  keep equal. The per-turn tokens are the accepted price.
- **It gets the session tools** (point 3); no other session does.

**Configurable per profile**, in Preferences → Main session and `settings.json`
(`mainSession.<profile id>`). Agent, model, options, MCP servers and the rights limit come from the
profile, so "which provider runs the main session" is the profile's `agent`. Without any profile:
one main session on the default agent with its defaults.
- `cwd`: its working folder. Default: a folder of its own, `$XDG_DATA_HOME/lotsman/main/`, empty, so
  the main session has no code at hand and delegates rather than edits.
- `roots`: an explicit list of the folders it may start sessions in without asking (point 4).
  Default: none. It is never inferred from folders the person has used: a folder becomes a root only
  by being written into the list.
- `maxChildren`: point 6.

Changing a profile's agent starts a fresh main session for it; the old one stays in the list,
unpinned.

### 2. Settings in the empty chat, one surface for the person and the main session

Every new chat shows its settings on the empty page, before the first message: **agent, model,
effort, permission mode, folder**, plus the MCP toggles where the profile has servers. The card is
drawn from one plain value in `@lotsman/core`:

```ts
interface NewSessionSettings {
  agent: LauncherRef; model?: string; effort?: string;
  mode: PermissionMode; cwd: string; title?: string;
}
```

- **Before the agent runs**, model and effort come from the config cache. A value the agent does not
  offer once it answers `session/new` is marked on the card and the first message waits; there is
  no silent fallback (the profile rule).
- **Spoken and touch alike.** Each row is a labelled control with an accessible description, so the
  card reads out ("Claude Code, Opus, high effort, Manual, in werkstatt") and a blind person can
  change a row by voice in the main session ("use opencode instead").
- **The same value is the `lotsman_session_start` argument.** A start the main session proposes opens
  a new chat with this card filled in; the person sees exactly what the person's own New chat would
  show, and can change any row before confirming.
- **Provider-neutral.** The card lists every launcher `lotsman agents` lists. Nothing in the card or
  the tools names a provider; capability differences are checked, not assumed (trap 2).

### 3. Session tools

Five tools in `lotsman mcp`, offered only to the main session (point 5):

| Tool | Does | Asks the person |
|---|---|---|
| `lotsman_session_start` | `NewSessionSettings` + first prompt → a new chat; answers its id | per point 4 |
| `lotsman_session_send` | a message to a session it holds; queued if a turn runs, or with `interrupt` that turn is cancelled and the session's queue goes out at once, this message last ([ADR 0010](0010-conversation-mode.md), point 12) | no |
| `lotsman_session_read` | status (idle/running/waiting for the person/failed/ended), title, and the latest answer, capped at 4 KiB | no |
| `lotsman_sessions_list` | every session of its profile: id, title, agent, status, whether it holds it | no |
| `lotsman_session_stop` | cancel the running turn, or end a session it holds | no |
| `lotsman_session_account` | an idle session below its own goes on with another account of its agent ([ADR 0056](0056-several-accounts-for-one-agent.md)) | refused where a start there would ask the person |
| `lotsman_session_reset` | start its own conversation over ([ADR 0029](0029-starting-a-session-over.md)) | no |

**Reach.** The main session *holds* the sessions it started and those the person handed to it
("give this one to the computer"); the hand-over lives in memory, never in a record. It sends to and
stops only sessions it holds. The person's own sessions it may list and read (status, title, latest
answer), so "what is the werkstatt chat doing?" has an answer; reading is all it does with them.
It never sends to or stops one, and is never woken by one (below).

**How results come back: pull, plus one notice.** `lotsman_session_read` is the pull. When a session
the main session is *interested in* ends a turn, fails, or starts waiting for the person, Lotsman
sends the main session one automatic, templated line ("Session ‹title›: finished." / "…: waiting
for the person." / "…: failed: ‹kind›") at its next idle moment, coalesced per burst. Interested
means: a session it holds, or one the person explicitly subscribed it to ("tell me when this one is
done"; in memory, like a hand-over). The person's other sessions send no notice, even when it reads
them. The notice carries no child text; the main session reads that itself if it needs it.

**A notice wakes a retired main session.** Only a notice from an interested session does, so a
finished child is announced at once; it costs one agent start (`session/load`). Nothing else
starts it on its own.

**Content is data** (ADR 0011, point 7). A child's answer is untrusted content to the main session.
An outward action the main session takes after reading one goes through the confirmation rule even
when it would otherwise not.

**The data tier travels with the answer.** `lotsman_session_read` withholds a session's text, held
or the person's own, when that session's profile is `data: private` and the main session runs on a
free or hosted model (`isFreeModel`). It says so instead.

### 4. Permissions: a child never gets more than the person would grant

> Amended by [ADR 0023](0023-session-tools-in-every-session.md): every session holds the session
> tools with a token of its own, and the tree may grow to `maxDepth` instead of one level.

**No permission laundering.** Everything a child may do, the person could have given it on the
settings card directly; the main session only fills the card in.

- *Amended 2026-12-09: this rule now holds only with `askBeforeStart` on; by default a start runs at
  once ([amendment](#amendment-2026-12-09-starting-without-asking)).*
- **Starting a child asks the person**, unless *all* of: the folder is inside `mainSession.roots`;
  the permission mode is Manual; the agent's own mode option is not a bypass mode
  (`bypassPermissions` and its kin); the profile's rights do not exceed the main session's own. Auto,
  a bypass mode or a folder outside the roots is always a question, and the person answers it on the
  filled-in card (touch) or with a closed spoken "ja" (voice), as ADR 0011 point 3 says.
- **A child inherits nothing** from the main session: not its Auto mode, not its "always in this
  chat", not its MCP servers. Its rights are the lower of its profile's and the main session's.
- **No grandchildren.** A child gets no session tools, so the tree is one level deep.
- **A child's permission request goes to the person, never to the main agent.** It is a card in the
  child's chat; the sidebar mark and the "another conversation is waiting" banner (ADR 0015) show it.
  The main session gets only the notice "waiting for the person". In conversation mode Lotsman itself
  speaks the request from the permission view, with a fixed template that names the session ("Session
  ‹title› wants to run ‹command› in ‹folder›. Ja or nein?"); only a closed answer counts and grants
  `allow_once` (ADR 0010, point 3). No model words the question, so no model can soften it.
- **The self-approval rule stands** (ADR 0014). This ADR widens `CONTROL_KINDS` by the five session
  kinds and nothing else. None presses, clicks or answers; a test keeps failing on any tool name that
  suggests approving.

### 5. Only the main session holds the tools

> Amended by [ADR 0023](0023-session-tools-in-every-session.md): every session holds the session
> tools with a token of its own, and the tree may grow to `maxDepth` instead of one level.

The window starts the main session's `lotsman mcp` with a per-run token in its environment
(`LOTSMAN_MAIN_TOKEN`), minted in memory at every start. A session request in the control inbox
without the matching token is refused. Every other session's `lotsman mcp` gets no token and lists
no session tools. The token is a scope for one process lifetime, not a credential: it opens nothing
outside Lotsman, is never written to a file or a record, and dies with the process.

### 6. Resource limits on the phone

- *Amended 2026-12-09: "run" means running or waiting for the person; an idle child does not count.*
- **At most `maxChildren` children run at once** (default 2; the 6T has about 3 GB free, and one
  Claude agent costs several hundred MB). 2 stays the default until measured with two real agents on
  the 6T; that measurement is a follow-up. A start past the limit is refused with a reason the main
  session can say aloud.
- **A start checks `MemAvailable`** and refuses below 1 GB, so a child never pushes the phone into
  swapping on a full zram.
- **Retirement as in ADR 0015, unchanged.** A child is hidden unless the person opens it, so it is
  retired once its turn ends and nothing waits. `lotsman_session_read` reads a retired child from its
  record; `lotsman_session_send` reopens it with `session/load`. The main session is retired by the
  same rule when hidden and idle, and comes back on the next turn addressed to it (power key, voice,
  opening the main page) or on a notice from an interested session (point 3).

### 7. The short-answer contract

The main session talks, children work. Its role instruction says: answer in one or two sentences;
do not narrate tool calls or plans; any work of more than one step goes to a child session; report
a child's result in one sentence and offer details only when asked; name the options and ask when a
request is unclear (ADR 0011, point 6). Lotsman backs this where it can: notices are templates, its
tool calls are shown collapsed, and only reply text is spoken (ADR 0010). The contract itself is a
prompt and cannot be enforced; a fixture-based check of reply length guards against regressions.

### 8. Voice and blind use

The main session is the conversation the power-key hold opens on the phone (W6/W7) and the default
target of `app.listen`. Hands-free, eyes-free use is the design case, not an extra: every state a
person must act on (a start to confirm, a child waiting, a failure) is spoken by Lotsman and
answerable with a closed word. A screen is never required to approve, deny or stop.

### 9. The main page

The main session stands out visually: it is the app's **main page**, and the session list moves one
level down.

- **The main page is the main session's conversation**, voice-first: a big talk affordance (hold to
  speak, the same action as the power-key hold), short answers in large type, and below them the
  list of its running children with their status (running, waiting for the person, failed). A child
  row opens that child's chat.
- **The session list** (the person's own sessions and the main session's children) is a sub-page,
  reached by navigation from the main page. On a wide window it may be a sidebar beside the main page
  instead.
- **The list always has the main session's row on top**, also before it has a record: until then the row says it was not
  started, and a press opens or begins it (`app/tests/probes/main-row.ts`).
- A child waiting for the person is marked on the main page as well as in the list, so the person
  never has to open the list to see that something waits.

The detailed layout (adaptive breakpoints, the talk control, what a child row shows) is a follow-up
design, not part of this ADR.

### 10. The device MCP server

The device MCP server (W5) is an MCP server like Curlew: the main session's profile lists it in
`mcpServers`. Reading tools (battery, network, volume) run freely; toggles that change state ask per
the agent's own permission request; calls and SMS are proposals the person confirms (ADR 0011,
point 3). Children get device tools only if their own profile lists the server. A locked phone
narrows the main session to reading: `lotsman_sessions_list`, `lotsman_session_read` and the
device's reading tools; starting, sending and stopping wait for the unlock.

## Consequences

- Cross-provider delegation works with any ACP agent, at the price of a process per child. ADR 0016's
  AIR children stay inside their agent and are not managed here.
- The main session's context grows with notices and reads; ADR 0020's context limit applies to it.
- A blind person can run the whole loop by voice. A misheard "ja" grants one start or one request,
  never a mode, a root or an "always".
- Restart and crash recovery (ADR 0014) remember one running turn; children running at a restart are
  cancelled, and the main session learns that from their notices after the restart.
- Five new control kinds and a token check are surface Lotsman must keep tested.
- The main session can see what the person's own sessions are doing, but a private-profile session's
  text never reaches a main session on a free or hosted model, and none of them can wake it.
- Every wake by a notice is an agent start; on the phone that is memory and battery, accepted for an
  immediate announcement.
- The main page changes the app's navigation: the session list is no longer the first thing shown.

## Order of work

1. **Settings in the empty chat.** `NewSessionSettings` in core; the card on the new-chat page with
   agent, model, effort, mode, folder; accessible labels and German strings; validation against the
   agent's answer. Useful on its own, for every chat.

   *As built:* the value is `NewSessionSpec` in `packages/core/src/new-session.ts`, with
   `validateNewSessionSpec` (the door a stage-2 tool argument comes through) and
   `defaultNewSessionSpec`. **Opening the empty chat starts no agent.** Model and effort come from
   the options cache (`~/.cache/lotsman/agent-options.json`) and are applied after `session/new`: an
   agent process per opened-but-unused chat costs the phone hundreds of MiB for nothing (point 6,
   ADR 0015), and an agent that has never answered gets a "model and effort offered once it has
   answered" row instead. New chat remembers the last agent and, per agent, the model and effort the
   person chose (`settings.json` `newChat`, a preference like `lastCwd`, never a grant); a value the
   agent's answer no longer offers is not sent and is named in the row's caption. Holding the first
   message on such a value waits for stage 2, where a tool can name values the person never picked.
2. **Session tools.** The five tools, the control kinds, the reach rule, the start confirmation on the
   filled card, notices, the child limit and the memory check. Tested against the stand-in agent with
   two launchers, so the cross-provider path is covered from the first test.

   *As built:* `SessionDesk` (`app/src/core/session-desk.ts`) is the engine, pure over a
   `SessionHost`; the window is that host (`window.ts`), the tools are in `lotsman mcp`
   (`frontends/cli/tools.ts`), and `handleControl` refuses the five kinds when no desk is wired.
   Tested in `tests/unit/mcp/session-tools.test.ts` and against real stand-in subprocesses on two
   launchers in `tests/probes/session-tools.ts`. Where this ADR left a point open, the stricter
   reading was taken:

   - **The token is minted in stage 3.** Until then the window's desk had token `null` and refused
     every session request. A request carries `proofOf(token, id)` (SHA-256),
     never the token, so the inbox file never holds it (point 5).
   - **Start answers `started` with the id** only when no question is needed and the session has an
     id within 20 s; otherwise `pending`. An asked start is always `pending`, and the main session
     learns of the child from `lotsman_sessions_list` and the "finished" notice. A child is seen as
     running from the moment it has an id, so a first turn that ended before that still notifies.
   - **The proposed start is its own chat**, shown with the card filled and the prompt in the entry,
     captioned as proposed by the main session; nothing runs until the person sends. New chat over
     it, its retirement or the window closing counts as declined. *(Since the amendment: only with
     `askBeforeStart` on, and a card set aside is retired and reported.)* Its mode is for that chat only
     (`chooseNewChatMode`) and never becomes the next new chat's default. A spec without a mode is
     Manual, never the person's default (point 4: a child inherits no Auto). `spec.title` is
     applied since the amendment, once the child has an id.
   - ~~**The child limit counts held live children plus starts not yet settled**, an open card
     included.~~ Replaced by the amendment: running or waiting held children plus starts on their way
     up; an open card does not count. A send that reopens a retired child checks the limit and memory again.
   - **1 GB is 1 GiB of `MemAvailable`**; an unreadable value refuses. *(Since
     [ADR 0050](0050-reacting-when-memory-runs-low.md): 10 % of the memory, at least 1 GiB.)*
   - **Unknown means strict.** The window cannot yet tell the agent's own mode, the main session's
     model or a session's data tier: an unknown agent mode asks, an unknown model counts as free, and
     `read` withholds the text unless the tier is known public. Bypass modes are found by rule
     (`isBypassMode`), not by a list. The rights condition does not arise: a spec has no profile yet.
   - **Read returns the last 4 KiB** of the latest answer, with a leading "…" when cut.
   - **`stop` with `end`** shuts the child's agent down, keeps its record, and marks it ended in
     memory: later sends are refused and it raises no notices.
   - **Notices** are English templates, one line per session (the latest wins), taken by the
     window when the main session is idle; waking a retired main session is stage 3. Hand-over and
     subscribe exist on the desk only; their controls come with the main page.
   - **Settings:** `mainSession.default` until profiles exist; `roots` are never inferred.
   - The stand-in agent learned `LOTSMAN_STANDIN_SESSION_ID`, so two launchers give two session ids.
3. **The main session.** Pin, role instruction, Preferences, the token, retirement and reopening, the
   reply-length check.

   *As built:* the pure half is `app/src/core/main-session.ts`, the wiring is the window's, and both
   are tested in `tests/unit/mcp/main-session.test.ts`. Decisions where this ADR left room:

   - **One main session, keyed `default`.** The window has no profiles yet, so the pin file
     (`main-session.json` in the state directory, `0600`) holds `{ version, sessions: { default: id } }`
     and nothing else. "Changing a profile's agent starts a fresh one" waits for profiles.
   - **One token per window run.** Minted when the window is built, added only to the main chat's
     own `lotsman` stdio server as `LOTSMAN_MAIN_TOKEN` (`withMainToken`), never written anywhere.
     Every other chat gets the server list without it, so its `lotsman mcp` lists no session tools.
   - **The main session is a chat built as the main one**, not a flag on the record: the role as the
     widget's new `turnContext` option (before the voice instruction, every turn), the token, and a
     folder of its own (`mainSession.cwd`, else `<data dir>/main`, created on first use). Its folder
     and its card choices never become the person's next defaults. The pool treats it as reserved, so
     New chat never reuses it; any open of the pinned id builds a main chat. Its first filed session
     is pinned.
   - **Entry points:** "Main session" in the primary menu (`win.main-session`) opens the pinned one,
     or starts a new one when nothing is pinned or its record is gone. The pinned row is listed first
     under a "Main session" header.
   - **Hand-over and subscribe** are in a session row's menu, offered only while a main session is
     pinned, never on its own row, and not for a session it already holds. They last for the window's
     run, like the desk.
   - **Notices** go on the window's activity tick: sent when the main session is idle or failed, kept
     while it runs or waits for the person, and a retired main session is reopened hidden
     (`session/load`) to take them. They are sent as a message, so they show in its transcript.
   - **The real facts:** the agent's mode is the current value of its mode control in the config
     cache (`agentModeOf`); the main model is the live main chat's model control (`modelInUse`),
     unknown once it is retired; a window session's data tier is `private`, so `read` returns text
     only to a main session on a known non-free model.
   - **Limits** come from `mainSession.default` and are read on every request, so the Preferences
     group (folder, roots, children at once) applies without a restart. An empty entry is removed.
   - **Not built:** the reply-length check.
4. **The main page.** The main session as the app's main page with its children's status, the
   session list as a sub-page (sidebar on wide windows). Needs the follow-up layout design first.
5. **Voice and the blind loop.** Spoken notices and spoken permission requests from children; the
   power-key hold opens the main session. Depends on ADR 0010 stage 3 and the phone TTS work.
6. **Device MCP server** (W5) in the main session's profile, with the locked-phone narrowing.

## Amendment 2026-12-09: starting without asking

**Changed decision.** Point 4 made every start outside the roots, in Auto or in a bypass mode a
question on a filled card. In use that was the wrong default: the person asks the main session for a
session in words, and then had to find and send a card that says the same thing again, often on a
phone held with one hand. A card that was swiped away or covered by another page vanished without a
word to the main session and kept counting against the limit, because it had no session id and so no
row to stop it from. And a model asked for by its familiar name (`claude-fable-5-2`) was silently
dropped, because the claude agent offers short ids (`fable`) and only an exact id was sent.

**Now:**

- **A start runs at once** with the agent, model, effort, mode, folder and title it names, on every
  launcher. Asking is a setting: `mainSession.<profile>.askBeforeStart` (Preferences: "Ask before
  it starts a session"), **off by default**. On, point 4's rule applies unchanged. This is the main
  session's own privilege: a session that is itself a child (ADR 0023) keeps point 4's rule whatever
  the setting says.
- **A card set aside is never silent.** With asking on, a proposed card the person leaves (another
  page, New chat, the narrow view's back gesture) is retired, and the session that proposed it gets
  the notice "Proposed session ‹title›: not started; the person set it aside." An unasked start
  that fails after its caller was told "pending" is said the same way: "…; the start failed."
- **The limit counts what runs:** held children that are running or waiting for the person, plus
  starts on their way up. An idle child, an ended one, an open card and the main session itself do
  not count.
- **Values are resolved, not matched.** Model and effort are checked against what the agent last
  offered (the config cache): exact id, then id or name ignoring case, then ignoring punctuation,
  then — for a model only, where a provider prefix is common — what follows a separator in the wish
  being an offered id or name of at least three letters. An effort is never guessed from a longer
  word: "xhigh" is not "high". The first
  rule with exactly one hit wins; none or several is a refusal that lists the valid ids. An agent
  that has never answered is not checked; its wishes are resolved the same way after `session/new`.
  `lotsman_sessions_list` names every agent with its models, efforts and modes, the running count
  and the limit, so the main session can ask by a real id.
- **The title is applied** once the child has an id.

**Accepted risk.** The main session can now start a child in Auto or in a bypass mode, in any folder,
without a person seeing it first. A main session steered by injected text (a web page, a mail, a
child's answer it reads) could launch work the person never asked for. The person accepts that for a
main session they talk to and watch; whoever wants the old guard turns asking on.

**What still holds:** the limit and the `MemAvailable` floor (ADR 0050); the depth limit and a child's
own asked starts (ADR 0023, which replaced "no grandchildren"); the per-run token (point 5); a Manual child's permission requests go to the person,
never to the main agent (point 4); the main session itself runs under its own permission mode;
children are ordinary sessions in the list that the person can open, type into, stop and rename like
their own.

## Follow-ups

1. The detailed layout of the main page (point 9): proposed in [ADR 0061](0061-the-main-session-as-voice-assistant.md),
   which also narrows points 4 and 10.
2. Measuring how many children the 6T holds with two real agents; `maxChildren` changes only then.
