# Guardrails and privacy — full text

Moved from `AGENTS.md`. The short form of each rule stays there; the reasons and the incidents behind them are here so a rule is never "simplified" back into the bug.

## Privacy — this repo is PUBLIC

- The session file holds **the text of a person's conversations with an agent**. It lives in
  `$XDG_DATA_HOME/lotsman/sessions.d/` (`sessions.json` beside it is a marker), mode `0600` in a `0700` directory, **never** inside the
  repository. `.gitignore` is the second line of defence; not writing there is the first, and it
  lives in `app/src/core/paths.ts`. Backup tier: `state` — declared in `.werkstatt-state.json`.
  **Through 0.1.1 that directory was `kurier`**, so both entry points resolve their paths through
  `migratedPaths()` (`app/src/core/migrate.ts`), which renames each old directory once if the new
  name is free, never merges two of them, and keeps using the old one — out loud — when the move
  fails. Every `LOTSMAN_*` knob also answers to its `KURIER_*` spelling (`envKnob`), new name wins,
  and a pinned path turns the move off.
  Lines a rewind dropped stay beside the transcript in `<id>.rewound.jsonl`, same mode, until the session is
  deleted ([ADR 0044](adr/0044-rewind-the-transcript.md)).
- **Words typed or queued and not sent** are in `<state dir>/unsent.json`, `0600`, per session id (`:new` for a
  chat that has none yet), until
  they are sent or deleted from the entry; the file is removed when nothing is unsent. Backup tier: `state`.
- **What newer versions are asked of**: the person's npm registry by package name, and `downloads.claude.ai`,
  `opencode.ai` and `pi.dev` for an agent of theirs, at most once a day; the installed version is not sent.
  `<state dir>/agent-updates.json` (`0600`) holds how the last update went ([ADR 0054](adr/0054-updating-the-agents.md)).
  `~/.local/state/lotsman/agent-updates/` (`0600` in `0700`), shared by every Lotsman of the person: the lock,
  which agent ids are in use, and the last version tried of each program. No session, folder or grant.
- **An agent is updated without a question only while the person's setting is `auto`** (ADR 0054): known
  programs, from their own source, a day old, with a way back. No tool lets an agent change that setting.
- **What was unfinished** is in `<state dir>/interrupted.json`, `0600` ([ADR 0045](adr/0045-interrupted-sessions-go-on.md)):
  session ids and times, notices not delivered yet, and messages of other sessions that waited in a queue.
  Never the person's words. `ranAuto` only makes the window ask, unless the person chose Auto after every
  restart (`autoAfterRestart` in `settings.json`, off by default; no agent and no paired device can set it).
  Then `ranAuto` here and in `hosted-turns.json` decides that a session goes on in Auto: whoever can write these
  files as the user could put one into Auto, and could write `settings.json` as well. Gone when nothing runs.
  Backup tier: `derived`.
- **A further account of an agent** is a name and a folder in `settings.json`
  ([ADR 0056](adr/0056-several-accounts-for-one-agent.md)). Lotsman never reads a credential in that folder: who is
  signed in there is the exit code of `claude auth status`. Removing an account leaves the folder as it is. A
  session of an account that is gone starts nothing, never on another login. A session goes to another account
  only when a person chooses it, or an agent for a session below its own under the rules of a start. The copied
  file carries no login, account or organisation.
- **What providers reported of their allowances** is in `<state dir>/quota/`, `0600`: percentages, times,
  window and provider names, and the id the person gave a further account (`claude@work`), never a session,
  whose account it is or an amount of money ([ADR 0046](adr/0046-asking-for-the-allowance.md)). Lotsman asks the agent, never the provider, and
  never reads the agent's credential for it. Backup tier: `derived`.
- **A git worktree Lotsman did not make is removed only by a person's yes** in a dialog that names it
  ([ADR 0057](adr/0057-disk-space-and-what-agents-leave.md)), after everything that could keep it was looked at again,
  and never with `--force`. No tool lets an agent do it. What cannot be told keeps it. `<state dir>/disk-told.json`
  (`0600`) holds mount points and stages, no path of a project. Backup tier: `derived`.
- **A worktree Lotsman made for a chat** ([ADR 0060](adr/0060-a-working-folder-of-its-own.md)) is in
  `$XDG_DATA_HOME/lotsman/worktrees/`, and `worktrees.d/` beside it (`0600`) says which session has which, with the path of
  the repository. It goes by itself an hour after the person archived the chat, or a day after the session that started
  it ended it: the archive is the yes. A chat that went into the archive by itself had none, so its folder stays 14 days
  ([ADR 0067](adr/0067-favourites-and-the-archive-by-itself.md)). `keepArchivedFolders` in the settings turns that off. The time is counted while
  Lotsman runs, never read off a clock, and only sessions that are in the store and over count (`<state dir>/archived-folders.json`,
  `0600`, backup tier `derived`). *Remove Now* in *Disk Use* is a person's yes as well, and no tool has one; the folder goes only after
  everything in it that git does not ignore was saved and read back. **At every moment the whole folder or that file is
  there**, also after a crash. `worktrees.d/<id>.bundle` (`0600`) is that file: commits, changes and untracked files, so
  it can hold a secret, and none of it ever gets into the repository but what was committed or staged there before. It
  goes with the note, and with its session when the question before the delete said so. Ignored files that nobody can make
  again are never removed by themselves: they are named first, and a yes is to exactly these. An agent
  can neither remove nor bring back. Only one that no session ever got is taken back by itself: after a
  start that failed, or ten minutes after a crash by the process that hosts the sessions, never when a file of somebody's is in it. By force only one that git was
  still making, and only at `worktrees/<id>/<name>` of this very directory. Backup tier: `state`. One that somebody else
  removed is never called saved, nothing is removed because of it, and it is made again only by a button. **A paired
  device only asks**: a start with a worktree and what it would be need `view` and `start`, and nothing it can send names a
  path to remove.
- **The setup command of such a worktree is the person's own** (same ADR, point 17): `folderSetup` in `settings.json`, typed
  in New Chat or Preferences. Nothing is read from the repository, no tool and no message over a link has a field for it, and a
  paired device neither sees it nor can skip it. Its output is `worktrees.d/<id>.log` (`0600`), and goes with the note.
- **The one thing of a session removed without a question is its own temporary folder** (same ADR, point 18), a day after
  the session was archived, deleted, or ended by the one that started it, or 14 days after it went into the archive by itself. `<state dir>/session-tmp/` (`0600`) says
  which session has which folder; a folder that is not written down there is never touched. No tool, no setting and no
  paired device reaches it. Backup tier: `derived`.
- **Chats nobody touched go into the archive by themselves** ([ADR 0067](adr/0067-favourites-and-the-archive-by-itself.md)):
  only the process that holds the sessions does it, no tool and no paired device starts it, and nothing is deleted.
  `<state dir>/auto-archive.json` (`0600`) holds the time that was seen and whether the person was told; it names no session.
  Backup tier: `derived`. `favouriteAt`, `touchedAt` and `archivedBy` on a record are for the list and allow nothing.
- **Old files in `/tmp` and `/var/tmp` go only after the person's yes in *Disk Use*** (same ADR, point 17). Those two
  folders are named in one place (`main.ts`); tests and probes hand in a folder they made, never these.
- **`LOTSMAN_ACP_TRACE=1`** writes the ACP wire of every agent this process starts (each line out, each
  line in, the close) to `<state dir>/acp-trace.jsonl`, `0600` in a `0700` directory. At 64 MB the file
  becomes `acp-trace.1.jsonl` and replaces the one before, so 128 MB is the most there is; the handshake
  of an agent that has run for long can be gone. Off by default, and it holds session text, so it never
  goes into an issue or a commit: quote the few lines that matter, by hand. It exists to tell "the agent
  never answered" from "lotsman lost the answer" (a turn shown running after the agent ended it). An
  agent reads it with `lotsman_session_read {id, trace: n}`, under the same reach and free-model rule as
  the answer. Backup tier: `derived` (a debug log).
- There is **no `secret` tier, and adding one needs a reason.** The one exception is a hosted speech
  provider's API key, kept in the desktop keyring and never in a file ([ADR 0022](adr/0022-speaking-through-a-server.md)).
  Otherwise lotsman stores no credential:
  `lotsman auth` runs the agent's own login. The agent keeps its credentials and lotsman never reads them
  back; a pasted API key (`lotsman login`, login dialog) is held in memory for one call, never written. Do not
  put a token in a session record, in a launcher `env`, or in any file here — there is no file here
  with a safe place for it.
- **Settings and speech keys go to another device only by the person's hand** ([ADR 0070](adr/0070-copying-settings-to-another-device.md)):
  a tap on the device that has them and a yes on the one that gets them, over the paired channel. No tool has a field
  for it, and the host refuses every principal but the person for `devices.copy*`. A key goes from keyring to keyring and
  never into a file, a log, the ACP trace or an error text. For Undo the receiver keeps
  `<state dir>/settings-copy.json` (`0600`): earlier settings and MCP servers and the names of the keys, no key. A key that was
  replaced waits in the keyring under `undo:<service>`, that of an MCP server under the header `undo:<header>`. **Auto
  (permission mode, after a restart) never comes in passing**: a switch of its own, off at first, on both devices. **A replaced
  server loses its key and sign-in before its new address is written**: the keyring knows them by the server's name only. Both go after seven days, with the next copy or with Undo. Backup tier: `derived`.
- **Deleting a session deletes all of it** ([ADR 0055](adr/0055-archiving-and-deleting-sessions.md)). Whatever is
  written under a session's id anywhere belongs into `forgetSessions` (`app/src/core/session-leftovers.ts`) or into
  the store's `remove`, and into the ADR's table. An archive is no protection: the record stays as it is.
- Test fixtures are **synthetic only**. A real session id, a real prompt or a real model reply from
  a machine's history never goes into a test.
- The transcript is a *record of what happened*, not a re-derivation of it. The agent's own
  `session/load` is the authority on history; lotsman's copy exists so `lotsman sessions` can show
  something without spawning a process. Do not add filtering to it as "protection" — a filter with
  no gate behind it is a policy in the wrong place.

## The four guardrails

1. **A session is a scope, not a permission.** A stored or bound session may never be
   pre-authorized. It says what is *reachable*; every call inside it is checked again. A session
   with "may use Troedler" is a corridor, not a key — otherwise a group chat is a handed-around
   permission key. Derived from beifahrer [ADR 0006](../beifahrer/docs/adr/0006-recipes-are-data-run-as-ordinary-calls.md).
   `assertScopeIsNotAuthority` (`gate.ts`) is the runtime canary: it throws if a persisted record
   ever grows an `allow`/`permissions`/`grants`/`capabilities`/`policy` key, because a TypeScript
   type alone cannot stop a later `{ ...session, grants: [...] }` from type-checking.
   **A session Lotsman continues by itself starts in Manual**, whatever the default mode is, and goes back to
   Auto only after the person's yes in this run, in memory, or by their choice *Always* for every restart,
   which is in `settings.json` and never on a session record
   ([ADR 0045](adr/0045-interrupted-sessions-go-on.md)).
2. **Fail closed on `request_permission`.** `denyAll` remains the default `PermissionGate`; the Adwaita
   surface passes its own, which asks a person and answers `cancelled` on every path where nobody chose
   — Escape, Stop, a closing window, an agent that died, a closed dialog. Never "auto-allow because the
   agent asked". **`allow_always`/`reject_always` are passed through**, not filtered: the **agent**
   remembers an "always" (ACP has no `allowed_always` — the answer is `selected` plus the agent's own
   option id, and it decides whether to ask again), while lotsman stores no policy at all. What still
   holds is everything about *how* the choice is made: no allow option holds the focus in any frame, only
   `allow_once` is `SUGGESTED`, the terminal's `y` takes `allow_once` when both allows are offered *and
   says so on the prompt line*, and there is **no timeout** — a diff takes longer than any deadline
   lotsman could pick. **`lotsman listen` amends this** ([ADR 0002](docs/adr/0002-assistant-in-continuous-operation.md), built per [ADR 0003](docs/adr/0003-serve-tasks-questions-channel.md), `serve/gate.ts`):
   its gate answers `allow_once` only for a question the person answered yes or an area the person
   released in the task configuration, and that policy only narrows what the owning app allows. It
   strips every `*_always` option and never selects one; a yes mints one single-use token bound to
   session, tool and a digest of the call arguments; a question expires to `cancelled`. Guardrail 1
   stands: a session record never holds a grant. **A per-chat Auto mode amends the "never auto-allow"
   rule** ([ADR 0013](adr/0013-permission-mode-per-chat.md)): only because the person chose it, only
   `allow_once` for read/search/fetch/think/edit/move, never an `*_always`, every answer visible in the
   transcript; execute, delete and unknown kinds are still asked. The mode is never in a session record.
   **A spoken "ja" is a person's yes, for `allow_once` only** ([ADR 0061](adr/0061-the-main-session-as-voice-assistant.md),
   point 3, `spoken-question.ts`): it must have begun after Lotsman said the question to its end, and the question must
   have said in full what is allowed. Everything else needs a tap; a locked screen takes no spoken answer. A question of
   another session is held to the same, and only if its title can be said safely (`spoken-name.ts`): a title is a model's
   text and must not pass for the question. A proposed start takes a "ja" only in Manual, in a folder the person already
   works in, and with nothing the asking session lacks (`spoken-start.ts`).
   **A session Lotsman may start by itself is always asked ([ADR 0053](adr/0053-finding-what-uses-the-memory.md)):**
   no Auto, no stored grant, no `*_always`, and only on an agent that can be held in a mode that asks. The mark
   `supervised` on its record only takes away.
   **Subagents ([ADR 0016](adr/0016-agent-tasks-and-air-extensions.md)):** a request from a subagent's
   child session is asked in the parent's chat, labelled with the subagent's name, also outside a turn
   and never by Auto; one from a session the chat does not hold is answered `cancelled`. An AIR request
   names only its call, so `AcpClient` completes it from the call's earlier updates before any gate sees
   it: a person is never shown less of a call than a plain request shows. opencode asks for a child under
   the parent's session id; the child is known by its call id
   ([ADR 0051](adr/0051-subagents-of-every-agent.md)), and the same rules hold. The question also stands on the
   subagent's own page; it is one question, and the person's first answer counts.
3. **`fs/read_text_file` and `fs/write_text_file` are answered `false`** in the capability
   announcement, and answered a refusal error if an agent asks anyway. The agent gets no file
   access through that channel at all. File access is a decision, not a default — these two may be
   enabled later for a **canvas surface**, where lotsman would hold the real buffer and hand it over
   deliberately rather than proxying a path the agent named.
   **Amendment ([ADR 0013](adr/0013-permission-mode-per-chat.md)):** a read of an existing file *outside* the
   working folder is turned into a permission card that is always asked (also in Auto) and served only after a
   yes; "always in this chat" covers that directory. Writes stay refused.
4. **`_meta` is passed through, never parsed.** `opencode acp` sends
   `_meta: {"opencode/child-session-updates": true}` and a `sessionCapabilities.fork` marker the v1
   schema does not define. Unknown `_meta` must never be an error — otherwise every agent with an
   extension lotsman doesn't know breaks.
   **Note ([ADR 0016](adr/0016-agent-tasks-and-air-extensions.md)):** the chat window's AIR
   advertisement in `initialize` is lotsman *writing* `_meta`, and the `async_task_*` and `subagent_*`
   kinds are narrowed by their top-level fields; neither reads the agent's `_meta`. The same goes for
   `opencode/child-session-updates` ([ADR 0051](adr/0051-subagents-of-every-agent.md)): written, never read.
   And for `_meta.claudeCode.options` on `session/new`, `load` and `resume`
   ([ADR 0052](adr/0052-which-mcp-servers-a-session-starts-with.md) point 8): lotsman writes there which MCP
   servers of Claude Code's own files stay off. One function builds it, also for a supervised session
   (`packages/core/src/session-meta.ts`); only that one gets `settingSources`, so in every other session the
   person's rules, hooks and skills load as ever. It only ever takes away, and nothing the agent answers there is read. An adapter that ignores it shows
   in `scripts/probes/acp-mcp-own-files.mjs`, which counts the servers that start.
   **One exception ([ADR 0065](adr/0065-native-fragments-in-the-chat.md) point 1.8):** `allowedTools` there names
   exactly one tool, `lotsman_show`, so that Claude Code does not ask before an agent shows something. The tool only
   checks its input. It is named only where the server in the list is our own, never in a supervised session, and it
   is an option of that session, not a stored grant. `scripts/probes/acp-show.mjs` measures that every other tool of
   the server is asked for as before. Add no second one.
   Session cursors (`cursor_update`, `session_rewound`,
   [ADR 0044](adr/0044-rewind-the-transcript.md)) are read the same way.
   **Amendment ([ADR 0037](adr/0037-steer-a-running-turn.md)):** `_meta.steering.supported` on the
   `initialize` answer is read as a capability, in `packages/acp/src/steering.ts` only. Exactly `true`
   counts; anything else is an agent without it, never an error. `_meta.lotsman.background` beside it,
   and on a steering answer, is lotsman's own key, written by its lines in Claude's adapter (ADR 0037,
   point 9), never by an agent. It decides how "Send now" delivers a message the person sent and what the
   transcript says about the script, and grants nothing.
   **Amendment ([ADR 0017](adr/0017-usage-indicator.md)):** the usage indicator reads exactly one key of
   the agent's `_meta`, `_claude/rateLimit`, for display only. Every field is narrowed on its own; a
   missing, malformed or unknown value is skipped, never an error, and no other key is read.
   **Amendment (compaction status):** the chat also reads `opencode/compaction` on
   `session_info_update`, for display only (`core/compaction.ts`): a compaction opencode runs before
   a turn took minutes in silence, the person read it as a hang and stopped it. Same rules: narrowed
   field by field, an unknown status changes nothing, nothing waits on it or is decided by it.

Plus two more that are in the code, not just the plan: **no central capability registry** (not
even in gjsify — it would be exactly the gate beifahrer forbids, one level up and worse because it
looks neutral; manifest and policy stay in the app that holds the gate), and **MCP is passed
through, not known** (`newSession` forwards `mcpServers` to `session/new` as opaque objects and
never reads past `type`, so the project stays standalone-publishable and gets suite integration for
free). A session record names the servers it has on ([ADR 0052](adr/0052-which-mcp-servers-a-session-starts-with.md)):
names only, so it is scope and no grant; `cleanMcp` drops anything else.

## A page an agent made

[ADR 0066](adr/0066-a-page-in-a-process-of-its-own.md). A page is code somebody else wrote. What holds:

- **In its box or not at all.** Bubblewrap (in a Flatpak: Flatpak's own box), the scope with the memory limit, Wayland and
  WebKitGTK all have to be there.
  Never add a way to open one with less, not as a setting and not for a test. Saving is what is left, and a saved file
  is never opened from here: a browser has none of our walls.
- **The limit is an eighth of the memory**, at least 640 MB and at most 1 GB, and pages go before any agent when memory
  runs low. Raise neither without measuring: `app/tests/probes/page-memory.ts`.
- **Nothing starts before the person presses "Open Page"**, and no agent can press it.
- **The file an agent names is read once**, in the session's working folder or its temporary folder, links followed first.
  The answer of the tool says what is wrong with it and never what is in it.
- **What a page says is data.** Text goes into the entry behind the person's words, and only they send it. A link is a
  question of ours with the whole address, and "Open" is theirs to press. Both only while that chat is in sight. A page
  answers no permission request, no question of an agent and no form.
- **The page is session text**: `0600` beside the transcript, gone with the session or with the line that has it. The
  transcript and the log never have its contents.
- **A paired device gets it when the person there presses**, with the right `view`, by session and name, never ahead. It checks
  size and SHA-256, opens it in its own box and keeps no file of it.
