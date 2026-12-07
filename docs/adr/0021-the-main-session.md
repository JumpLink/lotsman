# 21. The main session

- Status: **Proposed**
- Date: 2026-12-07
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

- **It is pinned.** The sidebar shows it first, always, with its own icon; New chat never replaces
  it. There is exactly one per device. Its session id lives in the state directory
  (`main-session.json`), not in the record, so guardrail 1 holds: the pin says *which* session, never
  what it may do.
- **It has a role.** A short role instruction goes in front of every turn through `turnContext`,
  the mechanism conversation mode already uses. It is never recorded as the person's words and
  survives `session/load`, unlike a profile `preamble`, which only reaches the first message.
- **It gets the session tools** (point 3); no other session does.

**Configurable**, in Preferences → Main session and `settings.json` (`mainSession`):

- `profile`: a profile id. Agent, model, options, MCP servers and the rights limit come from it, so
  "which provider runs the main session" is the profile's `agent`. Without one: the default agent
  with its defaults.
- `cwd`: its working folder. Default: a folder of its own, `$XDG_DATA_HOME/lotsman/main/`, empty, so
  the main session has no code at hand and delegates rather than edits.
- `roots`: the folders it may start sessions in without asking (point 4). Default: none.

Switching the profile starts a fresh main session; the old one stays in the list, unpinned.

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
| `lotsman_session_send` | a message to a session it started; queued if a turn runs | no |
| `lotsman_session_read` | status (idle/running/waiting for the person/failed/ended), title, and the latest answer, capped at 4 KiB | no |
| `lotsman_sessions_list` | every session: id, title, agent, status, whether it started it | no |
| `lotsman_session_stop` | cancel the running turn, or end a session it started | no |

**Reach.** The main session reads, sends to and stops only the sessions it started. A session the
person started is listed (title and status only) and can be handed to the main session by the person
("give this one to the computer"); the hand-over lives in memory, never in a record. It cannot read
or write a session it does not hold.

**How results come back: pull, plus one notice.** `lotsman_session_read` is the pull. When a child
ends a turn, fails, or starts waiting for the person, Lotsman sends the main session one automatic,
templated line ("Session ‹title›: finished." / "…: waiting for the person." / "…: failed: ‹kind›")
at its next idle moment, coalesced per burst. The notice carries no child text; the main session
reads that itself if it needs it. A notice to a retired main session waits until the main session
next runs; it never starts the agent on its own.

**Content is data** (ADR 0011, point 7). A child's answer is untrusted content to the main session.
An outward action the main session takes after reading one goes through the confirmation rule even
when it would otherwise not.

**The data tier travels with the answer.** `lotsman_session_read` withholds a child's text when the
child's profile is `data: private` and the main session runs on a free model (`isFreeModel`). It says
so instead.

### 4. Permissions: a child never gets more than the person would grant

**No permission laundering.** Everything a child may do, the person could have given it on the
settings card directly; the main session only fills the card in.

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

The window starts the main session's `lotsman mcp` with a per-run token in its environment
(`LOTSMAN_MAIN_TOKEN`), minted in memory at every start. A session request in the control inbox
without the matching token is refused. Every other session's `lotsman mcp` gets no token and lists
no session tools. The token is a scope for one process lifetime, not a credential: it opens nothing
outside Lotsman, is never written to a file or a record, and dies with the process.

### 6. Resource limits on the phone

- **At most `mainSession.maxChildren` children run at once** (default 2; the 6T has about 3 GB free,
  and one Claude agent costs several hundred MB). A start past the limit is refused with a reason the
  main session can say aloud.
- **A start checks `MemAvailable`** and refuses below 1 GB, so a child never pushes the phone into
  swapping on a full zram.
- **Retirement as in ADR 0015, unchanged.** A child is hidden unless the person opens it, so it is
  retired once its turn ends and nothing waits. `lotsman_session_read` reads a retired child from its
  record; `lotsman_session_send` reopens it with `session/load`. The main session is retired by the
  same rule when hidden and idle, and comes back on the next turn addressed to it (power key, voice,
  opening the row).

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

### 9. The device MCP server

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

## Order of work

1. **Settings in the empty chat.** `NewSessionSettings` in core; the card on the new-chat page with
   agent, model, effort, mode, folder; accessible labels and German strings; validation against the
   agent's answer. Useful on its own, for every chat.
2. **Session tools.** The five tools, the control kinds, the reach rule, the start confirmation on the
   filled card, notices, the child limit and the memory check. Tested against the stand-in agent with
   two launchers, so the cross-provider path is covered from the first test.
3. **The main session.** Pin, role instruction, Preferences, the token, retirement and reopening, the
   reply-length check.
4. **Voice and the blind loop.** Spoken notices and spoken permission requests from children; the
   power-key hold opens the main session. Depends on ADR 0010 stage 3 and the phone TTS work.
5. **Device MCP server** (W5) in the main session's profile, with the locked-phone narrowing.

## Open questions

1. Whether a notice should wake a retired main session in conversation mode, so a finished child is
   announced at once, at the cost of one agent start.
2. Whether `roots` should be a list in settings or follow the folders the person has used before.
3. Whether the role instruction moves into the agent's system prompt where a launcher offers one
   (`_meta.claudeCode.options`), which would cost fewer tokens per turn but is provider-specific.
4. One main session per device, or one per profile (work and private)?
5. How many children the 6T actually holds: 2 is a guess until measured with two real agents.
