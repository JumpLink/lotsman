# Dev fixtures and the states only they can reach

Everything an agent would have to do for real to see a state: the stand-in peer's knobs, the dev hooks
that press controls a pointer would, and the probes that measure libadwaita. Moved out of
`AGENTS.md` because it is **reference** — a flag list and a set of recipes — and the hub rule is that a
listing belongs in `docs/` and is linked from the rule that needs it. The rules stay in `AGENTS.md`; only
the tables and the copy-paste lines moved, and nothing was shortened on the way.

The rules that *change behaviour* rather than describe it are deliberately **not** here — they
belong beside the code they change, so they live in `AGENTS.md` § Run / build / test: **a hook set to
`0` or `false` is off**, and **`LOTSMAN_STANDIN_CHUNKS` takes a prefix** of the stand-in's four fixed
sentences. Everything below is the knob list, the copy-paste line and the measurement behind each one.

## Watching a turn without a model

`scripts/stand-in-agent.mjs` is a real ACP peer over stdio — real framing, real method names, the
`fork` marker `opencode acp` sends and the v1 schema does not define. It answers without a model, a
network or a quota, so a turn can be streamed, stopped and killed as often as needed and looks the
same twice. `LOTSMAN_APP_AGENT=stand-in` selects it; it is reachable through the dev hooks and **not** in
`LAUNCHERS`, which is the table of programs a person installs.

```bash
# a turn that streams and then ends on its own
LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_THINKING=1 ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs

# the two states that are unreachable against a real agent: mid-stream, and a dying agent
LOTSMAN_STANDIN_HANG=1             # never answers end_turn — the running state, and what Stop is for
LOTSMAN_STANDIN_EXIT_MID_TURN=1    # exits with code 3 during the turn — the gone state
LOTSMAN_STANDIN_DELAY_MS=900 LOTSMAN_STANDIN_CHUNKS=2   # a short, slow answer, to shoot mid-stream
LOTSMAN_STANDIN_PERMISSION=1       # asks session/request_permission mid-turn and waits for the answer
LOTSMAN_STANDIN_TOOL='lotsman_mcp_request {"server":"mail","why":"…"}'   # really calls that tool of `lotsman mcp`
LOTSMAN_STANDIN_CALLS='[["notes","add_note",{"text":"…"}]]'   # lists the tools of the session's servers and calls these in the first turn
```

**`LOTSMAN_STANDIN_PERMISSION=1` sends all four option kinds**, so the dialog on screen shows four buttons.
That is the point of the fixture: the two `*_always` kinds used to be filtered out of the projection,
and a stand-in that only sent the `*_once` pair would have let that filter pass.

**The order on screen is not the order lotsman adds them, and neither is the order the stand-in lists
them.** Three orders, all measured (`orderOptions` in `packages/core/src/permission.ts` has the reasoning;
case 9 of `alert-dialog-close.mjs` prints the two GTK facts):

| | order |
| --- | --- |
| the stand-in sends | `allow_once`, `allow_always`, `reject_once`, `reject_always` |
| lotsman **adds** the buttons | `reject_once`, `allow_once`, `allow_always`, `reject_always` |
| they appear on screen, top to bottom | `Always decline`, `Always allow`, `Allow once`, `Decline` |

The screen order is the reverse of the add order — libadwaita fills the row bottom-up — so the first
added is the **bottom** button and the last added is the **topmost**, the one a hand reaches first. The
focus goes to the bottom one, `Decline`, and the topmost is a decline too. **The stand-in's own names
("Always allow in this session") are what such a screenshot shows exactly once, as a caption line in the
body** — the label rule itself, and why the names sit there rather than on a button, is in `AGENTS.md`
§ Run / build / test.

`LOTSMAN_STANDIN_READS=1` sends two concurrent `Read File` permission requests for a path outside the
working directory (completed and failed updates follow) and then one `fs/read_text_file`, which lotsman
refuses (guardrail 3): the shape of the phone report in [ADR 0013](adr/0013-permission-mode-per-chat.md).
`LOTSMAN_APP_MENU=mode` opens the mode sheet, `LOTSMAN_APP_MENU=usage` the usage sheet, `LOTSMAN_APP_MENU=options` the whole options sheet, and `LOTSMAN_APP_DRAFT=<text>` puts a draft into the entry without sending (the action button is Send only then); on a narrow window every page opens inside the one settings sheet. `LOTSMAN_STANDIN_READ_FILE=<path>` names the file for that `fs/read_text_file`: an existing file outside the folder becomes a card, anything else is refused.

Three knobs reach the shapes around this, and **all three are off unless set** (same rule as every other
hook here):

| Variable                              | What it sends                                             | Why it is a knob |
| ------------------------------------- | --------------------------------------------------------- | ---------------- |
| `LOTSMAN_STANDIN_PERMISSION_ONCE`          | only `allow_once` + `reject_once`                          | what an agent with no lasting grant looks like — the minimal two-button dialog |
| `LOTSMAN_STANDIN_PERMISSION_ALWAYS_FIRST`  | all four, `*_always` listed **first**                      | the order that used to decide where libadwaita put the focus, so a screenshot can show lotsman's order winning |
| `LOTSMAN_STANDIN_PERMISSION_NO_REJECT`     | only `allow_once` + `allow_always`                         | **the state with nothing safe to name.** There is no decline, so `default_response` has nothing to point at and libadwaita's fallback lands on `allow_once`; lotsman's own grab in `show()` is the only thing keeping the focus on the diff body (case 10 measures what happens without one). Off by default, because the default keeps a decline available |

```sh
# four buttons — the default, and the dialog to photograph
LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_THINKING=1 LOTSMAN_STANDIN_PERMISSION=1 ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs

# two allows and no decline: the focus must land on the diff body, not on "Always allow"
LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_THINKING=1 LOTSMAN_STANDIN_PERMISSION=1 LOTSMAN_STANDIN_PERMISSION_NO_REJECT=1 \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

**A confirmation card without an agent's help.** `LOTSMAN_APP_CONFIRM=pending|approved|declined|expired` puts a fixture action (`npm test` in a directory) through the real `AgentSession.confirm` once a session is filed (send a prompt with `LOTSMAN_APP_THINKING=1`). `pending` stays open, so its age refreshes after a minute; the others settle 2 s later through the book's own `answer` / `expire`, so the card is seen rebuilding in place. Nothing runs unless the answer is yes.

**An answer with every Markdown block.** `LOTSMAN_STANDIN_MARKDOWN=1` streams one in pieces of 12
characters (tables, lists, code, a quote); with `LOTSMAN_STANDIN_DELAY_MS=120` a screenshot catches a
half-received table. `app/tests/probes/markdown-answer.ts` streams a long one into the real
`TranscriptView` and prints CPU per chunk, whether the window grew, whether a finished block moved, the
gap to the end. Its cases then exit 1 on a failure: a streamed table (with and without outer pipes) is built
once, `setStreaming`, grid or stacked, accessible roles, both copy buttons and all 44 rows of them, 360 px at
1.5 times the text size, and a sideways drag on a code card. That drag is emitted on GTK's gesture, because the
headless seat has no touch device: how it shares a finger with the transcript still needs a phone. Measured at 360 px, 6,192
characters in 258 chunks, one label for the whole answer against one widget per block: 17.2 → 1.8 ms per
chunk at the end of the answer, 2,769 → 554 ms in all.

**The follow meeting a card, measured.** `app/tests/probes/card-scroll.ts` builds the real `TranscriptView`, appends a card to a long transcript and asserts the Yes button lies inside the viewport, that a decided (shrinking) card keeps the end in view and that a reader who scrolled up is not moved. Build and run it under `headless-run` (command in its header); it exits 1 on a failed case. It is the check for \"the adjustment says end but the screen does not\": `changed` fires inside the viewport's allocation, so the follow writes from an idle.

**The keyboard opening, measured (#139).** `app/tests/probes/keyboard-inset.ts` takes 300 px off a 360×720 transcript in two ways. One is a spacer under it (Priel's inset helper, JumpLink/priel#2), the other a shorter window (the Atoll shell's resize, JumpLink/atoll#1). It asserts that a following view keeps the last message above the input as the keyboard opens, closes and opens again, that a reader 10 px short of the end counts as following, and that a reader who scrolled up is not moved. The `changed` follow in `transcript-view.ts` is what makes it pass: with that handler disconnected, both keyboard-opens cases fail at `value 1148` against an end of 1448. Run it under `headless-run` like the card probe. On VibeOS there is no `mutter` binary, but `gnome-shell` takes the same `--headless` flags, so a `mutter` shim on `PATH` that runs `exec gnome-shell "$@"` works.

**The jump to a question's card (ADR 0034), measured.** `app/tests/probes/question-jump.ts` puts a `lotsman_ask_person` card at the end of a long real `TranscriptView`, scrolls to the top and presses *Show* on the real `RemoteQuestionStrip` row of that local question. It asserts the row has no answer buttons, the jump carries the local target, the card lands inside the viewport, the window's focus is the card itself (not a button; `has_focus` stays false headless, so it reads `get_focus()`), and that the row goes once its card is on screen. `LOTSMAN_PROBE_WIDTH=1100` lays it out side by side; `LOTSMAN_PROBE_SHOT=<prefix>` saves before/after. Run it under `headless-run --size 360x720` (command in its header).

**A chat on another device when its connection ends (ADR 0059 §13).** `app/tests/probes/remote-break.ts` pairs two real device nodes, opens the real page and sends until the channel ends as `overloaded`. It asserts that the chat goes on while Lotsman still has what is missing, and otherwise opens anew by itself with every line once and the unsent draft. Then no session host answers, the device refuses, the session or the rights are gone: the page stays, says why and tries seldom (it was 976 times in 13 s). Run it under `headless-run` (command in its header).

**`lotsman_screenshot` between two frames, measured.** `app/tests/probes/window-screenshot.ts` calls the real `windowPngBase64` on a mapped window right after a `queue_draw`, after a queued resize and while a label changes every 30 ms. A `Gtk.WidgetPaintable` hands back the render node cached at the last frame, and `queue_draw` drops it until the next paint, so before the fix those cases answered "has drawn nothing yet" with the window in plain view. Now a miss waits (at most 3 s) for the frame clock's `after-paint` and takes the picture there. Run it under `headless-run` like the card probe.

**The updates page, pictured (ADR 0054).** `app/tests/probes/updates-page.ts` runs *Agents and updates* and the new chat card over made-up programs: the question, an update whose new version does not answer, the way back, and the three choices with one that cannot be saved. No process starts and no registry is asked. `LOTSMAN_PROBE_WIDTH=900` for the wide window, `LOTSMAN_PROBE_SHOT=<prefix>` for the pictures.

**The voice in Preferences (ADR 0069).** `app/tests/probes/preferences-voice.ts` opens the real dialog over made-up actions: who hears and which voice speaks are chosen apart, each asks for its own key and the same service for both asks once, a voice is chosen by name and listened to, and a list that cannot be read says why. It asks no service and no keyring and makes no sound. `app/tests/support/fake-elevenlabs.ts` is the stand-in for the service itself, for the tests and the part `voice` of `voice-turn-timing.ts`.

**A conversation heard by a service (ADR 0069).** `app/tests/probes/hosted-hearing-chat.ts` runs the real `LotsmanChat`, bar and talk view, against `app/tests/support/fake-hearing.ts`, which speaks the messages of elbic, Mistral or ElevenLabs (`PROBE_VENDOR`, default elbic) without a network and "hears" a loud stretch as the next words of a script: the mark that a service listens, the words, the message, a refusal with this device taking over, and a lost connection that leaves the words in the entry. `fake-hearing-server.ts` puts the same stand-in behind a real socket (GJS only), for `hearing-socket.test.ts` and the part `talk` of `voice-turn-timing.ts` (`--vendor`).

**The offer of a faster model (ADR 0069).** `app/tests/probes/talk-model.ts` starts conversations in the real `LotsmanChat` with `app/tests/support/timed-agent.mjs`, an agent with three models that notes what it was asked: yes, no, not now, a new chat, a chat that is left, the way back, and pictures of the question. `talk-path.ts` takes the time Lotsman adds before the message and before the voice; the same agent takes the time it is told to.

**Dictating through a service (ADR 0069).** `app/tests/probes/hosted-dictation-chat.ts` holds the button in the real `LotsmanChat`, bar and talk view: the question at the first hold, the mark, the words, and a service that fails with and without a speech model here. `app/tests/support/fake-recording.ts` takes the whole recording as elbic, Mistral and ElevenLabs document it, on 127.0.0.1, for `hosted-dictation.test.ts`.

**An alert dialog laid out like libadwaita's.** `app/tests/probes/alert-dialog-style.ts` presents a plain `Adw.AlertDialog` and the real `FailureDialog` over one window and prints where heading, body and buttons sit on the sheet, with none, each, or all of lotsman's CSS providers (`PROBE_CSS=none|widget|app|accent|all`). It caught `cssClasses` in the constructor wiping libadwaita's `alert` class (heading at y=0 instead of 32, no padding, no button spacing); the unit test `alert-dialog-classes` keeps any `new Adw.AlertDialog({ cssClasses })` out. Run it under `headless-run` (command in its header); it exits 1 when the two dialogs differ.

**Which MCP servers a chat has (ADR 0052).** `app/tests/probes/mcp-page.ts` works the switches of the Preferences page over a list in memory and checks what would be stored; `app/tests/probes/mcp-new-chat.ts` drives the real `LotsmanChat` on the stand-in: defaults on the card, the names on the record, a switch in a running chat, a proposal that asks for a server. Both take `PROBE_WIDTH` (360, 900) and `LOTSMAN_PROBE_SHOT=<prefix>`, and exit 1 on a failed case. `scripts/probes/acp-mcp-switch-on.mjs claude|opencode|pi [own]` measures the real agents in a throwaway home, with a stand-in for the model API. `scripts/probes/acp-mcp-own-files.mjs claude|opencode|pi [hold|cost|files]` counts what an agent starts from its own files, with the rule Lotsman runs (`own-mcp.ts`), and exits 1 when something started that should not have; run it after an adapter update. `LOTSMAN_STANDIN_TOOL` lets the stand-in ask for a server, so the question card can be answered in the real window; window and CLI bundle must share `LOTSMAN_STATE_DIR`.

**The long model list (#597).** `app/tests/probes/model-list.ts` opens the list with 450 synthetic models in the real `LotsmanChat` and prints how long the main loop was held at most while it opens, unfolds a group, searches and shows a whole group of 412. It fails when a search or an unfolding holds a frame, when a model cannot be reached, a target is under 44 px, or the arrow keys stop at the end of a list. `PROBE_WIDTH` (360, 900), `LOTSMAN_PROBE_INPUT` for the keys, `LOTSMAN_PROBE_SHOT=<prefix>`; the command is in its header.

**The model a resting chat shows (ADR 0049).** `app/tests/probes/resting-model.ts` opens stored chats in the real `LotsmanChat` while the options cache names another model for new ones: one never reported on (*Not known yet*), one after it ran and the chat was built again over the same store, and one on a "default" entry. Run it with `LOTSMAN_STANDIN_CONFIG=1`; `PROBE_WIDTH` (360, 900) and `LOTSMAN_PROBE_SHOT=<prefix>`; it exits 1 on a failed case.

**Accounts in Preferences (ADR 0056).** `app/tests/probes/accounts-page.ts` adds, signs in, renames and removes an account over the real edits and a chat behind it, with a script as `claude` whose login makes a file. It refuses a HOME that has a `.claude`. `LOTSMAN_APP_PREFERENCES_PAGE=accounts` opens the page in the app.

**Going on with another account (ADR 0056).** Three probes. `app/tests/probes/change-account.ts` runs the real `claude-agent-acp` over two empty account folders and a local stand-in for the model API, and reads what reaches the model after each move: there, back, over a copy that went on by itself, after a reset, after a used-up plan and after a restart. No login and no cost; it needs an empty environment (command in its header). Run it after an adapter update. `change-account-chat.ts` has the banner, the menu page, a failed move and the usage sheet of two accounts in the real `LotsmanChat`; `change-account-window.ts` has several stopped chats in the real `MainWindow`. Both take `PROBE_WIDTH` and `LOTSMAN_PROBE_SHOT=<prefix>`; all exit 1 on a failed case. `move-large-chat.ts` measures the copy of a very large chat on a made-up file: `PROBE_MAKE=<MB>` writes one into `PROBE_DIR` (it has to be a folder of its own, on a disk with room for it), and without it the probe says the time, the longest wait of the main loop, the peak of the memory and what was copied; `PROBE_BACK=1` moves it back, too. It exits 1 when the main loop waited longer than `PROBE_MOST_MS`. Run it under `nice -n 19 ionice -c 3` and delete the folder afterwards.

**Where a chat runs (ADR 0068).** `app/tests/probes/chat-folder.ts` drives the real window over folders it makes: the folder on the New Chat card, *Always Start Here*, a remembered worktree that is passed over, *Change Folder…* and the setting. It needs a throwaway `HOME` outside `/tmp`. `scripts/probes/acp-load-other-folder.mjs <agent> change` asks the real agents.

**An agent proposes a folder (ADR 0068).** `app/tests/probes/folder-proposal.ts` goes the whole way: the stand-in calls the real `lotsman mcp`, the card is clicked in the real window, the chat moves and goes on. `PROBE_ANSWER=no` stays. Build it as `app/dist/lotsman-app.proposal.gjs.mjs`, with the CLI (`src/index.ts`) beside it as `lotsman.proposal.gjs.mjs`.

**Favourites and the archive by itself (ADR 0067).** `app/tests/probes/favourites.ts` drives the real window over synthetic sessions: the group, the star, both menus, undo, the timer of the host, the card that tells of it and the setting. `LOTSMAN_AUTO_ARCHIVE_MS` says how soon the host looks first and counts only together with `LOTSMAN_DATA_DIR`. `PROBE_MANY=500` counts the rows that are built anew.

**A working folder of its own (ADR 0060).** `app/tests/probes/own-folder.ts` drives the real `LotsmanChat` on the stand-in and git in small repositories of its own: where the switch is offered, that a chat with it runs in a new worktree and is written down, that a taken name gives the message back, what is remembered, and how long the main loop waits. `LOTSMAN_PROBE_SHOT=<prefix>` saves pictures, `PROBE_DARK=1` in the dark style. `scripts/probes/own-folder-listen.mjs` is the same way through the real window with a real `lotsman listen` as the host, in a throwaway home: the wish, a taken name, Stop, *Open Folder*, what is remembered, and a service killed while it makes one; `PROBE_LISTEN` takes an older service, which must show no switch. With `PROBE_CHILD=1` an agent asks for one for a session below it, over the real `lotsman mcp`: run at once, refused, and on cards that wait for a yes. With `PROBE_SETUP=1` the service fetches, copies what `.worktreeinclude` names and runs a setup command typed in the window: waited for, stopped, not waited for (*Start Now*), and failed. With `PROBE_SAVE=1` a folder is saved and removed in *Disk Use* and brought back in the chat, with a changed ignored file, a branch that moved on and a repository that is gone for a while; at the end window and service are killed while one is saved or, with `PROBE_KILL=deleting`, deleted, and the next service has to go on. With `PROBE_ARCHIVE=1` an hour lasts two seconds (`LOTSMAN_FOLDER_HOUR_MS`, which counts only together with `LOTSMAN_DATA_DIR`): a chat is archived in the window, the service saves and removes its folder by itself, and a message brings the same back; also the question about ignored files, a delete, and a sub-session that was ended. The tests on real repositories are two runs of their own, `gjsify run test:folders` and `gjsify run test:keeper` in `app/`, because one run has 120 s. `node scripts/probes/acp-worktree.mjs claude|opencode|pi` asks the real agent, without a login or a cost, what of its rules, settings and servers is there in a worktree. `scripts/probes/own-folder-devices.mjs` with `app/tests/probes/own-folder-devices.ts` pairs two throwaway homes with a real `listen` each and drives the window of one: the switch with what the other device answers, a taken name and the way back to the form, the setup, the archive with its question, the return, a folder removed by hand there and here, and a delete. Run it under `unshare -Urnpf --mount-proc`, so that no device outside hears of them. `PROBE_THERE=<bundle> PROBE_OLDER=1` puts an older `listen` on the other side.

**An app that embeds the chat (ADR 0062).** `app/tests/probes/embedded-chat.ts` works the real `EmbeddedChat` in an empty home with made-up programs: the page without an agent, a download that runs and one that failed, an agent without its adapter and one too old to be held, the chat with the warning before the first message, the limit of the free models. `PROBE_WIDTH` and `LOTSMAN_PROBE_SHOT=<prefix>` as above. `PROBE_DOWNLOAD=1` presses the button instead and fetches the real opencode (114 MB): no message is sent, and it ends when the chat names the free model. **Run it with that after the shipped version changes.** Exits 1 on a failed case.

**Which folder a new chat starts in.** `app/tests/probes/new-chat-folder.ts` drives the real `LotsmanChat` on the stand-in: only a folder the person picked on the card is told to the host as the next default, one an agent proposed never is, and the card says when the folder is temporary or a git worktree. `PROBE_WIDTH` and `LOTSMAN_PROBE_SHOT=<prefix>` as above; exits 1 on a failed case.

**Session info against real server processes.** `app/tests/probes/session-info.ts` puts the real `SessionInfoPage` into an `Adw.PreferencesDialog` at 360×720 over four synthetic stdio servers: one with four tools, one without any, one that exits quoting the made-up token it was configured with, and one that never speaks. It asserts the wording of each row, that only rows with something behind them open, that tools and the failure reason are pushed as a subpage of the same dialog, that the token is not on screen, and that closing the dialog kills the server still being waited for (`pgrep` on a marker in its command line). `LOTSMAN_PROBE_SHOT=<prefix>` saves three screenshots. Run it under `headless-run --size 360x720` (command in its header); it exits 1 on a failed case.

**The session tools on two launchers (ADR 0021 stage 2).** `app/tests/probes/session-tools.ts` runs the six session tools from `lotsman mcp` through a real control inbox against real stand-in subprocesses: the main session on `stand-in`, the child on `stand-in-b`, the same script under another id and `LOTSMAN_STANDIN_SESSION_ID`. The child reaches its launcher through `resolveAgent`, the New-chat path, so the cross-provider start is covered. It checks the start, a model asked for by name applied by its id, the finished notice, that an idle child does not count against the limit, the list, read, send and stop with `end`. Then it starts a session over (ADR 0029) on a third launcher with `LOTSMAN_STANDIN_UNIQUE_ID`, so the fresh process answers another id: the request, the old agent shut down, both records, the carry-over note in front of the first message, the holder told the new id and reaching it, and the main session asking for itself. No GUI needed; run it from the repository root (command in its header), it exits 1 on the first broken step.

**Interrupted sessions go on, in the real window (ADR 0045).** `scripts/probes/continue-sessions.mjs restart|crash|term|reboot|quit|listen|listen-alone|folder|listen-folder|listen-dies` runs the development build in a throwaway home with the stand-in agent. It names one session with `scripts/continue-after-restart.mjs`, has the agents start five more (roots, a child, a grandchild, a child of a parent at rest), ends the window that way and checks that every cut off session is told exactly once, the open one first, and that nothing is allowed without a yes. `reboot` ends the agents 8 s before the window. Build with `build` and `build:app:dev`, then run it under `headless-run --size 900x700`; In `listen` and `listen-alone` the chats run in a `lotsman listen` of the probe's own, with Auto as the stored default: the first restarts it and the window together, the second leaves it alone for its 30 s. Both read every session's mode at the host and check that each one is in Manual, that a permission request is a card and that a message to a waiting or busy session arrives once; `listen` then clicks *Use Auto*. `listen-dies` restarts both on request and then kills only `listen`: the same window must say that the sessions stand still, go on with each once and still deliver a message. `folder` kills the window while two sessions wait for the person and removes the folder of one: that one must start no agent, leave a card that outlives another restart (`PROBE_DISMISS_AT=X,Y` dismisses it, `72,307` at 900 px; `PROBE_FOLDER_AT=X,Y` clicks *Create the Folder and Go On* instead, `130,262` at 900 px and `179,237` at 360 px, and its session must go on; `listen-folder` is the same with the chats in a `lotsman listen` that is killed too) and tell its parent, and the other must be told that it got no answer. Two more kills follow: after the first the two that ran both times go on one at a time, after the second the one that was going on alone stands still (`PROBE_STANDING_AT=X,Y` clicks *Continue All* on that notice). The stand-in refuses `session/load` for a folder that does not exist, as the Claude adapter does. `PROBE_SHOT=<prefix>` saves pictures, `PROBE_CONTINUE_AT=X,Y` clicks *Continue All* after a quit (`130,193`), `PROBE_AUTO_AT=X,Y` answers the question about Auto (`130,262`; `listen` clicks at `130,279` by itself). `PROBE_KEEP_AUTO=1` runs it with the choice *Always* stored: exactly the sessions that ran in Auto go on in it, the one in Manual asks with a card. `PROBE_ALWAYS_AT=X,Y` makes that choice on the card (`180,252` at 360x720 in German, with `PROBE_ALLOW_AT=258,545`).

**"Restart Agent" in the row menu, in the real window (ADR 0038).** `scripts/probes/restart-agent.mjs window|listen` runs the development build in a throwaway home with a stand-in that hangs in its first turn. It opens the row's menu with a right click and restarts the agent twice, once while it works and once while it rests, and checks the question, the cancel, that another process loads the session and that no message is sent. In `listen` it also checks that the agents are `listen`'s own. Build with `build` and `build:app:dev`, then run it under `headless-run --size 360x720` and `--size 900x720`. `PROBE_SHOT=<prefix>` saves pictures, `PROBE_LANGUAGE=de` shows it in German.

**"Send now" on the composer's button, in the real chat (ADR 0010, point 12).** `app/tests/probes/queue-send-now.ts` drives `LotsmanChat` against the stand-in with a slow turn (`LOTSMAN_STANDIN_DELAY_MS=900`), checks the button's three faces (Send, Stop, Send now) and the turn note under the newest bubble, queues two messages and presses the button: both are out as one message long before the turn would have ended, a second press is not a second cancel. Both bars; for Priel's, point `GI_TYPELIB_PATH` and `LD_LIBRARY_PATH` at a libpriel, otherwise that half is skipped with a line. `PROBE_PNG=<prefix>` writes `<prefix>-<bar>-{idle,stop,queued,sent}.png`; `PROBE_WIDTH` sets the window width (default 360); run it under `headless-run --size <w>x800`.

**Background scripts and watchers (ADR 0016).** `LOTSMAN_STANDIN_TASKS=<ms>` lets the first turn leave a stoppable script and a watcher behind; that long later the watcher wakes the agent. `app/tests/probes/background-tasks.ts` shows the strip, the wake line and Stop in the real chat; `PROBE_PNG` and `PROBE_WIDTH` as above.

**Subagents with a channel of their own (ADR 0051).** `LOTSMAN_STANDIN_SUBAGENTS=<ms>` lets the first turn start two subagents the way opencode does: child sessions that go on after the turn. That long later one asks to write a file, under the parent's session id, and ends; the other then fails. `app/tests/probes/subagents.ts` checks the two rows, the labelled card that Auto leaves to the person, and the two lines about the end, in the real chat; `PROBE_PNG` and `PROBE_WIDTH` as above. `app/tests/probes/subagent-page.ts` runs the app's own `main.ts` in an empty home: the rows under the parent, the page, the answer there, a message to one that has ended and to one that works, the way back, Stop. With `LOTSMAN_STANDIN_NO_RESUME=1` the subagents take no message, and it checks the way to the parent's entry instead. Its header says how. Run it a second time with `lotsman listen` of the same profile already up: the log must then say `sessions run in lotsman listen`, or the window hosted them itself.

**"Send now" into the running turn (ADR 0037).** `LOTSMAN_STANDIN_STEER=1` lets the stand-in take a message into its turn, and `LOTSMAN_STANDIN_SCRIPT_MS=<ms>` runs a foreground script in every turn for the message to wait for. `app/tests/probes/steer-running-turn.ts` drives both in the real chat, the waiting line and "Stop and send" included; `PROBE_PNG` and `PROBE_WIDTH` as above. With `LOTSMAN_STANDIN_STEER=background` the message sends the script to the background, as with Claude (`steer-to-background.ts`). A probe ends in `await loop.runAsync()`, not `loop.run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.

**A session's temporary folder (ADR 0057).** `node scripts/probes/acp-tmpdir.mjs claude|opencode|pi [length]` runs the real agent with a `TMPDIR` of its own, without a login or a cost and with a `/tmp` of its own, and prints what its shell and its MCP server see and what it leaves where. `app/tests/probes/session-tmp.ts` measures a pass of the cleaner over 200,000 files and 1000 sessions, in a folder it makes below `~/.cache` (command in its header).

**A chat whose folder is gone (ADR 0045).** `node scripts/probes/acp-load-other-folder.mjs claude|opencode|pi` asks the real agent, without a login or a cost, whether it goes on with a session in its folder made again and in another one, by what reaches the model. Run it again before `loadsElsewhere` (`packages/core/src/restore-folder.ts`) names another agent. `app/tests/probes/missing-folder.ts` works the card in the real chat: the folder made again with the waiting messages, another folder, and one that cannot be made; pictures and width as in `mcp-page.ts`.

**What an agent shows in the chat (ADR 0065).** `node scripts/probes/acp-show.mjs [claude|opencode|pi …]` lets the real agent call a tool like ours, without a login or a cost: once, with a mistake, with 16 KB, with a page of 64 KB and one in a file (ADR 0066), and twice from a script, and then another process loads the session. Lotsman's own recogniser (`fragment/calls.ts`) has to find each call exactly once; it exits 1 otherwise. For Claude Code it also counts the questions: none for this tool, one for another tool of the same server. Run it after an agent or adapter update; `RAW=1` prints what the agent says about each call. `app/tests/probes/fragments.ts` draws fragments in the real `TranscriptView` and checks width, roles, hostile text and that nothing is drawn at rest; its header has the knobs for size, text size, dark and high contrast, and the picture. In the app, without a model: `LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_THINKING=1 LOTSMAN_STANDIN_CALLS='[["lotsman","lotsman_show",{"title":"…","summary":"…","blocks":[{"kind":"text","text":"…"}]}]]'`.

**A page on its card (ADR 0066).** `app/tests/probes/page-card.ts` draws every state with pretended pages: 360 px, dark, large text and German by its variables, pictures into a folder. It also checks in a real chat that the words of a page stay unsent. `scripts/probes/open-page.mjs` goes the whole way in the real window: the stand-in agent shows a page with `LOTSMAN_STANDIN_CALLS='[["lotsman","lotsman_show",{…}]]'`, the probe opens it and closes the window. It answers the question about a link with no: a yes would start a browser. Under `--size 360x740` the page has to fill the screen, and the probe goes back with its button. With `device` the session is on another device, `standin-device.ts` as a process of its own, once over the window's own node and once through `listen` (`device listen`); it runs in a network of its own, so no beacon gets out. The pieces, the rights and the way over a relay are a test with two processes: `gjsify run test:devices` in `app/`.

**A page on a small screen, and with little memory (ADR 0066).** `app/tests/probes/page-small.ts` opens a real page and its question about a link and measures both: 360 px, German, large text and a phone on its side by its variables. `app/tests/probes/page-memory.ts` lets real pages eat the memory of a made-up device with 6 and 8 GB, beside the clock of the watchdog, and fails when an agent would have been ended for one. The shrinking window of the on-screen keyboard is a test, `packages/page/tests/box/small-screen.test.ts`. mutter without a screen drops touches, so scrolling with a finger and a real keyboard are only seen on a phone: [the check for it](../packages/page/README.md#can-this-device-open-a-page).

**Probes with a real agent and a stand-in model run without a network** (`onlyLocal` in `scripts/probes/mcp-bench.mjs`, `unshare -rn`). opencode 2.6 did not take the stand-in as a changed `anthropic` provider, and asked its own free model on the internet without a word. It gets a provider of its own now, and no other is allowed.

**What a window costs that nobody sees.** `scripts/probes/hidden-window.mjs` runs the real `main.ts` on a throwaway profile (42 sessions) paired with a stand-in PC (120 sessions, one moves every 5 s), locks or minimizes the window (`LOTSMAN_PROBE_HIDE=lock|minimize|none`) and prints the main thread's processor time, wake-ups, reads and every timer with its cost. `LOTSMAN_PROBE_WAIT=1` measures instead how long a question of the other device takes to become a notification, and one answered there to go away. It has a network of its own, since a probe's beacon would reach the person's devices. How to build and run it is in the file. Compare two builds on the same machine; the numbers are no phone's.

**What a window keeps.** `scripts/probes/window-memory.mjs` runs the real `main.ts` on a throwaway profile of synthetic sessions (`LOTSMAN_PROBE_SESSIONS`, `_LONG`, `_LONG_KB`), opens the same chat again and again, then others, the settings menu, searches, and with `LOTSMAN_PROBE_STREAM_SECONDS` lets several chats stream at once. After every step it collects and prints memory by kind (malloc, JS cells, what JS keeps in malloc), how long the collection and the longest stall took, and how many chats, rows and menus are alive. **It fails on what stays**: alive though no longer on screen, or the heap growing per round, so the size of the machine and of the window do not matter. `LOTSMAN_PROBE_DUMP=<file>` writes a heap dump at the end, with a small store. Why widgets stay at all: [toolchain-traps.md](toolchain-traps.md#a-widget-out-of-the-window-is-not-freed).

**Messages that never reached the agent.** `app/tests/probes/undelivered.ts` takes the folder away and brings it back under the real chat: the marks, what goes out with the next message, an old transcript, a new chat that cannot start. `LOTSMAN_PROBE_SHOT` and `PROBE_WIDTH` as in `mcp-page.ts`.

**A message between sessions that is lost.** `app/tests/probes/undelivered-notice.ts` runs the real window on a session host behind a link as slow as a busy `listen`: a session in the middle of a turn writes to one without a folder and to one whose agent does not start. Checked are the answers of the tools and the notice after the turn. Run it like `spoken-children.ts`.

**"Reset to here" (ADR 0044).** `LOTSMAN_STANDIN_REWIND` lets the stand-in name positions and go back: `1`, or a JSON list of the messages a loaded session already holds. `LOTSMAN_STANDIN_REWIND_FROM=<n>` makes the first ones unreachable, as after a compaction. `app/tests/probes/reset-menu.ts` drives the menu, the question and a reset in the middle of a turn in the real chat, with injected clicks and keys. Two things about the input helper: each run is a keyboard of its own and the window misses its first key, and a mouse held on selectable text selects, so press and hold is tried on a caption. **Not covered headlessly: a finger's long press on the text itself.** The virtual seat has no touch device.

`LOTSMAN_APP_THINKING=1` sends the prompt, `LOTSMAN_APP_PROMPT=<text>` says which. The two rules about *reading* a
knob — what `LOTSMAN_STANDIN_CHUNKS` does with a number, and that both spellings of "off" are off — are stated
once, in `AGENTS.md` § Run / build / test, and the front matter above says why they are not here again.
What a fixture needs from them is only that the stand-in's `flag()` and lotsman's
`frontends/gui/hook-value.ts` read one value the same way, which is tested on both runtimes.

**The config row, in the same spirit: one flag, and the values it carries.** `LOTSMAN_STANDIN_CONFIG=1`
makes the stand-in report a model / effort / mode row and answer `session/set_config_option` with the
**full** option list, the way `opencode acp` does — a bare `[]` would empty the row on every pick, which
is a different state ("this agent has no configuration") dressed up as an answer.

| Variable                   | Default | What it does                                                              |
| -------------------------- | ------- | ------------------------------------------------------------------------- |
| `LOTSMAN_STANDIN_CONFIG`        | unset   | Report `model` / `effort` / `mode` and answer a config-option set.          |
| `LOTSMAN_STANDIN_CONFIG_MODELS` | `3`     | How many models the list holds. `400` is opencode's real size, and the one the dropdown's search field is for. |
| `LOTSMAN_STANDIN_CONFIG_REFUSE` | unset   | Refuse **every** configuration change — the fail-closed state, which no real agent in reach produces. |
| `LOTSMAN_STANDIN_CONFIG_PUSH`   | `1`     | Push `config_option_update` after a *model* change. `0` leaves only the answer, so both doors can be exercised. |

**`LOTSMAN_APP_CONFIG` sets an option through the real path, and its format is `configId=valueId`** — both
halves, because a control id says which option and not to what, and a value id cannot be resolved on
its own (`parseConfigOptionSpec`, and a half-spec is refused with a line in the log rather than quietly
picking something). It **sends the prompt itself when no turn has run**, because the agent is started on
the first prompt and an option can only be set on a live agent: so `LOTSMAN_APP_PROMPT` (or a fixture
sentence) goes out, `session/load` answers with the options, and only then is
`session/set_config_option` sent. It is therefore applied **before** `LOTSMAN_APP_THINKING` — one prompt, one
turn, one set. What a screenshot shows is the row in the state a person's click produces.

```bash
# a real set, over the real chain, with the stand-in's 400-model list
LOTSMAN_APP_AGENT=stand-in LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_CONFIG_MODELS=400 \
  LOTSMAN_APP_SESSION=fixture-2 LOTSMAN_APP_CONFIG=model=openrouter/vendor/model-012 LOTSMAN_APP_PROMPT=hi \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs

# the refusal: the agent says no, the row stays on what the agent last answered
LOTSMAN_APP_AGENT=stand-in LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_CONFIG_REFUSE=1 \
  LOTSMAN_APP_SESSION=fixture-2 LOTSMAN_APP_CONFIG=mode=plan LOTSMAN_APP_PROMPT=hi \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

**One line while the three controls fit, wrapped when they do not, and the row raises no floor.** The
controls sit in a `Gtk.FlowBox` (`max-children-per-line: 3`) with each dropdown inside an `Adw.Clamp` that
caps what it asks for (`CONFIG_CONTROL_WIDTH_PX`), so a long model id cannot force a wrap. The row sits on
the composer's card rather than in a strip of its own, so the width cap around it is the composer's clamp.
The window stops at 360 however the row wraps — so the floor is `Adw.NavigationSplitView`'s and not lotsman's content's. The row's own
minimum is 293 px with a 32-character model id, which is where "raises no floor" comes from rather than
from the clamp: a clamp caps a natural width and passes the minimum through
(`scripts/probes/window-min-width.mjs` prints both, and the sweep).

What the row may show and when is decided in `packages/core/src/config-row.ts` and tested on both runtimes;
the widget only renders.

**Two known limits of the row, written down rather than discovered later.**

- **Every answer rebuilds every dropdown.** A whole-row rebuild (`Composer` and `SessionList` do the same)
  is what keeps a half-updated row from existing, and it costs a rebuilt `Gtk.StringList` — 400 rows for
  the model control — on each agent answer. Cheap enough today; if a future agent pushes
  `config_option_update` on every keystroke of a thinking level, that is where it will show.
- **A notification that lands while a set is in flight is discarded, not merged.** The set's answer wins,
  because the answer is the state *after* the change and both carry the whole list. The cost is that an
  agent-side change to a *different* option arriving in that window is not shown until the next answer or
  the next `session/load` (`#takeConfigUpdate`). Reached from a real agent? Unmeasured — see
  `config-row.ts` and the fixture knob `holdConfigAnswer`, which is what makes the race testable at all.

**One agent session's options at a time, kept for the sessions this window has prompted.** The last
list the agent reported is cached per session id, in memory only, up to eight (`CONFIG_MEMORY_LIMIT`) —
nothing is written to disk, and nothing is merged or re-interpreted: the agent's `currentValue` still
wins on every answer. The cache exists because `bind(A) → bind(B) → bind(A)` with no prompt in between
re-binds nothing (selecting a session starts nothing, plan §6), so there is nothing to re-ask. An agent
that dies takes the cache with it, because live dropdowns over a process that has exited are controls
pointing at nothing.

**Four stand-in knobs for the states no real agent in reach produces**, same off-rule as `flag()`
(`LOTSMAN_STANDIN_AUTH` / `LOTSMAN_STANDIN_PROMPT_AUTH` / `LOTSMAN_STANDIN_NO_RESUME` / `LOTSMAN_STANDIN_USAGE`). They exist
because each of the four is a failure or a line that a healthy agent produces in the middle of a
conversation, and lotsman's surface has a decision for each that nothing else here reaches:

```sh
# trap 1: initialize succeeds, session/load answers -32000 → the auth dialog with its login button
LOTSMAN_STANDIN_AUTH=1

# trap 2: neither loadSession nor resume → the refusal dialog, not an empty transcript
LOTSMAN_STANDIN_NO_RESUME=1

# a turn that brings no answer, after LOTSMAN_STANDIN_DELAY_MS: `limit` (opencode's used-up usage limit),
# `free-limit` (opencode's free models without an account), `model` (one the account's settings do not allow), `empty` (`end_turn` with nothing said)
LOTSMAN_STANDIN_PROMPT_ERROR=limit

# with LOTSMAN_STANDIN_CONFIG=1: the first model declines (`stopReason: 'refusal'`), the others answer
LOTSMAN_STANDIN_REFUSAL=1

# with LOTSMAN_STANDIN_CONFIG=1: another model answers, for good (`persistent`) or this once (`once`)
LOTSMAN_STANDIN_FALLBACK=persistent

# issue #2: session/prompt answers the *same* -32000 → the model dialog, not the auth one
LOTSMAN_STANDIN_PROMPT_AUTH=1

# a usage_update with the cost a double really carries → the rounded line in the transcript
LOTSMAN_STANDIN_USAGE=1
```

`LOTSMAN_STANDIN_RICH=1` also sends Claude-shaped usage: context updates, a 5-hour limit in
`_meta["_claude/rateLimit"]` and a cost, which fill the usage line above the composer
([ADR 0017](adr/0017-usage-indicator.md)).

### `LOTSMAN_STANDIN_PROMPT_AUTH=1` — the same error code, a different kind

**The one knob that is not a trap but a misreport.** Measured 2026-10-02 against `opencode acp` 2.0.19
with **no login**: the anonymous default model `opencode/fledge-alpha-free` is geo-blocked from Germany
(HTTP 403), and opencode answers any provider 403 on `session/prompt` with
`-32000 "Authentication required: provider authentication required"` — the same class and the same
code as `LOTSMAN_STANDIN_AUTH`'s answer at `session/load`. Nothing on the wire separates the two except that
one has a prompt behind it, which is what `failureKind`'s `promptSent` reads. Upstream:
<https://github.com/JumpLink/lotsman/issues/2>.

**Nothing streams first.** The measured turn carries no `stopReason` and no text at all, so a fixture
that echoed the prompt or wrote a thought before refusing would photograph a window that looks as though
the agent had started answering. `LOTSMAN_STANDIN_CONFIG=1` is what puts a model dropdown on the row, and the
dialog's **Choose another model** button is only there when it is.

```sh
# the model-refusal dialog, over the real chain, with a model list behind it
LOTSMAN_APP_AGENT=stand-in LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_PROMPT_AUTH=1 \
  LOTSMAN_APP_SESSION=fixture-2 LOTSMAN_APP_THINKING=1 LOTSMAN_APP_PROMPT=hi \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs

# the same refusal with no configuration row → the dialog still appears, Close only
LOTSMAN_APP_AGENT=stand-in LOTSMAN_STANDIN_PROMPT_AUTH=1 \
  LOTSMAN_APP_SESSION=fixture-2 LOTSMAN_APP_THINKING=1 \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

**The dropdown opening is the state only a button can reach,** like the dialog's own dismissal: a
`Gtk.DropDown` is a widget the devtools plane cannot operate (`hooks.ts`), and `ActivateWidget` on an
`Adw.AlertDialog` response reports `true` and emits no `response`. There is no hook for pressing it —
the button is pressed from inside the process, by `ConfigRow.openModelDropdown()`, and the run's log
line `the model dropdown is open` (or `… is not on the row — nothing to open`) is what says afterwards
whether it reached. `scripts/probes/` has the measurement behind the one call that does it:
`gtk_drop_down_get_popup()` is not introspectable on GTK 4.22.5, so the widget calls `activate()` —
see `activateDropdown` in `frontends/gui/config-row.ts`.


## `LOTSMAN_APP_MODEL_POLICY` — the state lotsman's own window cannot reach

**A hook rather than a setting, because this app is the host that has no policy.** `LotsmanChat` takes a
`modelPolicy` (`packages/core/src/model-policy.ts`) so that an app embedding the widget beside data of
its own — the accounting app beside its receipts, say — can say where that data may travel. lotsman's own
window carries nobody's data but the person's own conversation, so it passes nothing and behaves exactly
as it did before the option existed. Without a variable the one state a policy creates would be written,
tested on both runtimes, and never once seen.

| Value | The policy it builds |
| --- | --- |
| unset (or `,`) | **none** — the default path, the widget option absent |
| `free` | `denyFreeHostedModels`, the ready-made rule over `isFreeModel` (`-free` suffix plus exceptions) |
| `id[,id…]` | deny exactly those model ids, allow the rest |

Read as a list by `hookList` for `LOTSMAN_APP_SWITCH`'s reason — a variable's syntax is read where every
variable's syntax is read. What the list *means* is `frontends/gui/model-policy-hook.ts`, which is the
file a host's own composition root corresponds to.

**An empty list has to mean no policy, and that is a regression test, not a nicety.** `hookList` answers
an unset variable with `[]`; a `denied.includes(…)` predicate built from it denies nothing, which reads
like "no rule" and is not one. A policy that is merely *present* makes a model the agent has not reported
yet `unknown`, `modelBlock` fails closed on `unknown` — and lotsman's own window then refused the **first
turn of every ordinary run** with "This model is not allowed here". The policy's own suite could not catch
it: every case there passes a policy on purpose. `app/tests/unit/gui/model-policy-hook.test.ts` is where
the distinction between *absent* and *present and permissive* is now held.

```sh
# the blocked composer: the stand-in's own model denied, the refusal dialog closed behind it
LOTSMAN_APP_AGENT=stand-in LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_APP_PROMPT=hi LOTSMAN_APP_THINKING=1 \
  LOTSMAN_APP_MODEL_POLICY=openrouter/vendor/model-000 LOTSMAN_APP_DISMISS_FAILURE=1 \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

Shot with `shot.sh model-policy` (`docs/design/screenshots/model-policy.png`): the model dropdown reads
**Choose…**, Send is off, and the composer says the sentence instead of the agent's status. The person's
own `hi` is in the transcript — the prompt *was* recorded — and nothing after it, because nothing was sent.

**`Gtk.DropDown` has no unselected state, and that is why there is a placeholder row.** Measured by
`scripts/probes/dropdown-no-selection.mjs` on GTK 4.22.5 / GJS 1.88.1: setting `selected` to
`Gtk.INVALID_LIST_POSITION` leaves it at `0`, both at construction and on assignment, and picking row 0
out of that state emits **zero** `notify::selected`. So a row whose model a policy removed would show the
first *allowed* model as though it were in use, and choosing that model would emit nothing at all — a dead
end whenever one allowed model is left. `ConfigRowControl.placeholder` (`'Choose…'`, set exactly when
`selected < 0`) is prepended as row 0 and `configSelection` subtracts the offset, answering `null` for it.

## `LOTSMAN_APP_SPEECH` — the Conversation toggle, silently

A hook for `LOTSMAN_APP_MODEL_POLICY`'s reason: `LotsmanChat` takes an optional `speech` engine from its
host (ADR 0009, point 12) and **lotsman's own window passes none** — the app bundles no TTS, so there is
no Conversation toggle in it and nothing of the read-aloud path is reachable from a run.

`LOTSMAN_APP_SPEECH=1` (a flag) installs a stand-in engine and switches the toggle on through
`LotsmanChat.setReadAloud`, the call the button itself makes, before `LOTSMAN_APP_THINKING` sends its
prompt — so the sentences the chunker finds appear as the answer streams, not at the end.

**The stand-in is silent, and it is the only engine a test or screenshot run may use.** It records
what it was asked to say and prints one line per sentence instead:

```
lotsman: would speak — The first sentence.
lotsman: would stop speaking
```

A real engine here would talk out loud on the machine running the suite. What the stand-in is lives in
`frontends/gui/speech-hook.ts`, with `app/tests/unit/gui/speech-hook.test.ts` holding the off case —
the flag unset must build **no engine at all**, because an engine that merely exists and says nothing
would show the toggle in a window that cannot speak.

`LOTSMAN_APP_SPEECH_VOICE=download` gives the stand-in a fake 67 MB voice download (first-use dialog and
progress, nothing fetched); `=unavailable` shows the toggle insensitive with its reason.

```sh
# a streamed answer, read sentence by sentence into the log — synthetic store, pinned cwd
mkdir -p /tmp/x/project
LOTSMAN_SESSIONS_FILE=/tmp/x/sessions.json LOTSMAN_SETTINGS_FILE=/tmp/x/settings.json \
  LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_CWD=/tmp/x/project \
  LOTSMAN_APP_SPEECH=1 LOTSMAN_APP_THINKING=1 LOTSMAN_STANDIN_CHUNKS=4 \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

The bundle is `build:app`'s, not the one `npm run build` makes (that is the CLI's `lotsman.gjs.mjs`),
and the store files have to be pinned: `LOTSMAN_APP_THINKING` sends into the **pending** chat an empty
`LOTSMAN_SESSIONS_FILE` opens, and without them the run reads the person's own sessions.

## `LOTSMAN_APP_DICTATION` — push to talk, with a fake microphone

The window passes the widget a recogniser and a microphone (`LotsmanChatOptions.dictation`, ADR 0010
stage 2). By default they are the real engine (`frontends/gui/dictation-engine.ts`): where the sherpa backend
is missing (GStreamer itself is a hard dependency of the GUI) the microphone button is insensitive and its tooltip gives the reason. `LOTSMAN_APP_DICTATION=1` (a flag; `0`/`false`
is off) swaps in a fake that "records" a quarter second of synthetic silence and answers with a fixed
line, so hold **F9** (or press and hold the button), release, and the text lands in the entry — not
sent — without a microphone or a sound. It is the only engine a test or screenshot run may use
(`frontends/gui/dictation-hook.ts`, `app/tests/unit/gui/dictation-hook.test.ts`).

## The five pointer-only controls

Five states are unreachable from outside the process, and each has one hook. They are read at startup by
`readHooks` (`frontends/gui/hooks.ts`) and passed down rather than read at the point of use, so a hook
cannot be flipped between two states inside one run.

| Variable | What it presses |
| --- | --- |
| `LOTSMAN_APP_STOP=1` | the composer's **Stop**, once the turn is running |
| `LOTSMAN_APP_CLOSE=1` | the window's close button, 1.5 s after the start hooks: with a turn running the window goes to the background and closes once it is done (plan session-host 3.8) |
| `LOTSMAN_APP_STOP_ESCAPE=1` | the open permission dialog, the way Escape does |
| `LOTSMAN_APP_DISMISS_FAILURE=1` | the failure dialog's own **Close**, or the limit banner's |
| `LOTSMAN_APP_CHOOSE_MODEL=1` | **Choose another model** on the limit banner a `'model'` or `'rate-limit'` refusal puts over the composer (issue #2), or on a `'quota'` dialog |
| `LOTSMAN_APP_SWITCH=id[,id…]` | `#open` — sessions in turn, once a failure is on screen |

`LOTSMAN_APP_STOP_ESCAPE` records a dismissal as `not-answered: dismissed`, sends `cancelled` over the wire,
and stops nothing else — the two strings are not the same, so the hook passes the reason and not the
outcome. `LOTSMAN_APP_CHOOSE_MODEL` presses the one button **issue #2** exists for. A `'model'` or
`'rate-limit'` refusal is a banner over the composer, not a dialog (`core/limit-notice.ts`): it asks for no
decision, and as a modal it came back on every refused turn. Shot: `LOTSMAN_APP_AGENT=stand-in
LOTSMAN_APP_THINKING=1 LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_PROMPT_AUTH=1`.

```sh
# Stop, mid-turn
LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_THINKING=1 LOTSMAN_APP_STOP=1 ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs

# Escape on an open permission dialog, and nothing else
LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_THINKING=1 LOTSMAN_STANDIN_PERMISSION=1 LOTSMAN_APP_STOP_ESCAPE=1 \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs

# Close on the refusal dialog, then the session moving on underneath it
LOTSMAN_APP_AGENT=stand-in LOTSMAN_STANDIN_NO_RESUME=1 LOTSMAN_APP_DISMISS_FAILURE=1 LOTSMAN_APP_SWITCH=fixture-1,fixture-2 \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs

# issue #2: the model dialog's button, with a model list behind it
LOTSMAN_APP_AGENT=stand-in LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_PROMPT_AUTH=1 LOTSMAN_APP_CHOOSE_MODEL=1 \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

**Why a hook for each, measured rather than assumed.** `ActivateWidget` on an `Adw.AlertDialog` response
button reports `true` and emits no `response` (the permission dialog too, so it is libadwaita),
`SendKey` answers `false` for Escape, nothing in devtools moves a `Gtk.ListBox` selection, and a real
pointer cannot stand in: under Wayland `XTestFakeMotionEvent` does not move it, and under
`GDK_BACKEND=x11` a dialog is mapped but never painted. **The failure dialog's close-response is
`close`, so `close()`, Escape and pressing Close are the same call** — `scripts/probes/alert-dialog-close.mjs`
case 1 measures it, and the fourth fact it prints is in [## Probes](#probes); the same case records that
`Adw.AlertDialog` has no callable `response()` at all, which is why `LOTSMAN_APP_CHOOSE_MODEL` emits the signal
itself.

The two rules these five all follow — each hook goes **through the surface** rather than around it, and a
hook's value is read by `frontends/gui/hook-value.ts` and not by `hooks.ts` — are stated once, with the
reason for each, in `AGENTS.md` § Run / build / test.

## The preferences dialog

Not a sixth pointer-only control in the table above, but the same reason: radio rows are not operable from the devtools plane. `LOTSMAN_APP_PREFERENCES=1` opens the dialog through `app.preferences`, the action the menu and `<Ctrl>comma` run. `LOTSMAN_APP_PREFERENCES_AGENT=<key>` opens it and chooses a row through the dialog's own handler; keys are `auto`, `<id>:host`, `<id>:bundled`. `LOTSMAN_APP_PREFERENCES_PAGE=<name>` opens it on a page (`agent`, `providers`, `session-info`) through `showPage`, which reads `visiblePageName` back. `LOTSMAN_APP_SESSION_INFO_SERVER=<name>` opens the Session info page and, once that server has answered, what its row leads to (its tools, or the reason it failed); it gives up after 45 s. All four follow `flag()`/`hookValue` rules, and each logs one line saying whether it reached.

```sh
# 360 px: with GJSIFY_DEVTOOLS=1, resize afterwards:
#   gdbus call --session --dest eu.jumplink.Lotsman --object-path /eu/jumplink/Lotsman/devtools \
#     --method org.gjsify.Devtools.ResizeWindow 360 600
GJSIFY_DEVTOOLS=1 LOTSMAN_SETTINGS_FILE=/tmp/x/settings.json LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_PREFERENCES_AGENT=opencode:bundled \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

Rows are action rows with radio buttons rather than an `Adw.ComboRow`: a combo row has no per-item subtitle (path, version, "not found") and wraps badly at 360 px. Versions are never probed here (`--version` is skipped), so a host row shows no version. `app/src/core/settings-view.ts` decides the rows, and an unavailable agent stays listed rather than disappearing. **Inside a Flatpak the dialog opens before the host has answered** — rows read `Checking…` and fill in asynchronously — because waiting would show nothing at all for as long as `flatpak-spawn` takes.

**A save never destroys a settings file lotsman could not read** (`saveDecision`): a `version` newer than this build refuses the write outright, and anything else unreadable is first moved to `settings.json.bak`. A change applies the next time lotsman starts, because the window resolves its agent once and keeps it.

## The login dialog

`LOTSMAN_APP_LOGIN=1` opens it the way the auth dialog's **Log in…** does, on the real path: a private `opencode serve` and its real provider list, so it needs opencode v2 on `PATH`. Rows are `Adw.ActionRow`s, which the devtools plane can activate. A window that is not visible renders nothing (`Screenshot` answers `empty-snapshot`); a headless `mutter --headless --wayland --virtual-monitor 1280x800` on its own session bus is a display that always draws.

## Provider onboarding

`LOTSMAN_APP_ONBOARDING=1` (a flag) stages the page as if the probe had found no connected provider and a login could run (`LotsmanChat.stageOnboarding`): the stand-in agent has no login API, so the real probe can never reach this state against it. Counts on the page are the 2.0.22 catalog's (10 browser logins, 228 keys). **Connect a provider…** then opens the real login dialog, which says it is unavailable for the stand-in. Shot with `shot.sh onboarding` (`docs/design/screenshots/onboarding.png`). The real path is `providerOnboarding: true` on `LotsmanChat` against opencode v2 with an empty store; `node scripts/probes/provider-connections.mjs` measures the signal it reads.

## First run and New chat

**First run is an empty `LOTSMAN_SESSIONS_FILE`** (the window opens on the `new` page with a live composer, and no process until a prompt is sent). The first prompt connects, sends `session/new` for the resolved cwd, writes the record (`conversationRecord`, shared with `lotsman start`: title from the prompt, `agent`, `agentSource`, `cwd`, `reattach`) and then prompts; the sidebar gets the row on top and marks it. **New chat** is `win.new-chat`: the button in the sidebar header bar, `<Ctrl>n` and `LOTSMAN_APP_NEW_CHAT` all activate that one action.

**The cwd** is `LOTSMAN_CWD` → the directory lotsman was started from (inside a Flatpak: the host shell's, asked once before the window exists, up to 5 s) → `$HOME`; one that is not an absolute existing directory falls through (`packages/core/src/cwd.ts`). The window shows it as one dim line under the composer, home as `~`. The host question is not measured here — this machine is not a Flatpak — only its pure half and the argv are tested.

- `LOTSMAN_APP_NEW_CHAT=1` — press New chat through `win.new-chat`. With a turn running it waits for the turn to end, so `LOTSMAN_APP_THINKING=1 LOTSMAN_APP_PROMPT=… LOTSMAN_APP_NEW_CHAT=1` photographs the empty composer *after* a chat exists. The action is activated with `lookup_action('new-chat').activate(null)`: `this.activate_action('win.new-chat', null)` resolves to `Gio.ActionGroup`'s on a window, takes no prefix, returns nothing and did nothing (measured).
- `LOTSMAN_APP_WIN_ACTION=<name>` — activate `win.<name>` once the window is up (e.g. `received-files`), so a dialog behind a menu entry can be photographed. Logs which action it ran, or that there is none.
- `LOTSMAN_APP_AGENT_CHOICES=1` — with `LOTSMAN_APP_AGENT=stand-in`, offer OpenCode and Claude Code in New chat's agent drop-down, both answered by the stand-in (the picker is hidden with one agent). Combine with `LOTSMAN_APP_NEW_CHAT=1`.
- `LOTSMAN_APP_NEW_CHAT_MIDTURN=1` — press New chat **while the turn is streaming**: polls (50 ms) until the agent has said something and the turn is still running, then activates `win.new-chat`. New chat stops the turn the way Stop does (`session/cancel`; an open permission settles `cancelled`, `turn-cancelled`), the turn ends `idle` (never `Stopped.` on the new chat), and anything the old turn still says goes to its own record and never to the visible pane — the same holds for opening another row mid-turn (`bind`). After the agent has exited (`gone`), New chat retires the dead handle (awaiting its `close()`) so the next prompt starts a fresh agent; a record that cannot be written after `session/new` says so (`unsavedMessage`: not saved, why, press New chat).
  ```sh
  GJSIFY_DEVTOOLS=1 LOTSMAN_SESSIONS_FILE=/tmp/x/sessions.json LOTSMAN_SETTINGS_FILE=/tmp/x/settings.json \
    LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_CWD=/tmp/x/project LOTSMAN_STANDIN_DELAY_MS=1500 \
    LOTSMAN_APP_THINKING=1 LOTSMAN_APP_PROMPT='Say hello.' LOTSMAN_APP_NEW_CHAT_MIDTURN=1 \
    ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
  ```
- `LOTSMAN_APP_CWD=<path>` — pin the cwd so a screenshot never shows a private path; beats `LOTSMAN_CWD`. `LOTSMAN_APP_THINKING` + `LOTSMAN_APP_PROMPT` also send into the pending chat.
- The stand-in answers `session/new` with `ses_standin_0001`, then `…_2`, `…_3`: two chats in one window must not collide in the store. The window starts one process per chat, so two chats there still answer the same first id: `LOTSMAN_STANDIN_UNIQUE_ID=1` names it after the process (`ses_standin_p<pid>`), which a run that starts a session over needs.
- A session opened from the list is reattached on the copy of the agent its record names (`resolveRecorded`), asked on its first prompt. **Not wired with `LOTSMAN_APP_AGENT`**: that pins one agent for the whole window, otherwise a fixture record naming `opencode` would start a real one.

```sh
# first run, a prompt, then the empty composer again — synthetic file, pinned cwd
mkdir -p /tmp/x/project
GJSIFY_DEVTOOLS=1 LOTSMAN_SESSIONS_FILE=/tmp/x/sessions.json LOTSMAN_SETTINGS_FILE=/tmp/x/settings.json \
  LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_CWD=/tmp/x/project LOTSMAN_APP_THINKING=1 LOTSMAN_APP_PROMPT='Say hello.' LOTSMAN_APP_NEW_CHAT=1 \
  ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

Two defects found on the way, both fixed: `agentStatus({status: 'none'})` was `attached: false`, so Send stayed disabled until an agent existed — and the agent only starts on the first prompt (only `LOTSMAN_APP_THINKING` could send one); and `#open` re-read nothing, so a chat revisited after streaming showed the startup copy of its transcript.

## The bundled-agent notice and the no-agent page

The bundled copy exists only inside a Flatpak, so two hooks stand in for it. Both are flags (`0`/`false` = off) and both go through the window's own paths.

- `LOTSMAN_APP_NOTICE=1` — force the bundled-agent condition: the `Adw.Banner` under the content header shows (fixed English text from `packages/core/src/empty-state.ts`, one **Got it**). Not shown for a host install, with no agent, or once dismissed. The text is kept to three lines at 360 px: `Adw.Banner` ellipsizes beyond that, which cut the statement itself.
- `LOTSMAN_APP_NOTICE_DISMISS=1` — press **Got it** by emitting the banner's own `button-clicked`; logs one line. The id lands in `$LOTSMAN_NOTICES_FILE` (default `$XDG_DATA_HOME/lotsman/notices.json`, 0600 in 0700, atomic write); a corrupt or unreadable file shows the notice again and never stops startup.
- `LOTSMAN_APP_MEMORY=tight|idle|elsewhere|cause` — show the banner of a device short of memory (ADR 0050) without being it; nothing is ended. `cause` names an invented main cause, and *Memory Use* (ADR 0053) shows invented numbers with the window's sessions; `LOTSMAN_APP_MEMORY_PAGE=1` opens that page. With `cause` the page also shows invented left-over processes (nothing is ended), and *Find the Cause* starts the stand-in agent. `app/tests/probes/memory-watch.ts` is the real thing on two small synthetic processes, with marks so high that any device counts as out of memory (commands in its header).
- `LOTSMAN_APP_PROCESSOR=session|container|fine` — show the banner of an overloaded processor (ADR 0063) without being it; nothing is started. `session` names the first session of the list, and *Processor Use* shows two invented starts that wait; `LOTSMAN_APP_PROCESSOR_PAGE=1` opens that page. `app/tests/probes/processor-page.ts` looks at both in the real window at 360 px. `app/tests/probes/processor-use.ts` is the real thing: a synthetic agent with a scope and a container of its own, each held to less than one processor (commands in their headers).
- `LOTSMAN_APP_DISK=low|full` — show the banner of a device short of disk space (ADR 0057) without being it; *Disk Use* then shows invented numbers, worktrees and temporary files, and nothing can be removed. `LOTSMAN_APP_DISK_PAGE=1` opens that page. `app/tests/probes/disk-use.ts` is the real thing: it makes a repository with seven worktrees in `app/dist`, removes some through the page's own question, and checks that one that changed meanwhile, and every branch, stays (commands in its header). `app/tests/probes/old-files.ts` does the same for *Old Temporary Files* over a folder it makes in `app/dist`; `PROBE_MANY=200000` measures a look at that many files.
- `LOTSMAN_APP_NO_OPTIONS_PROBE=1` — skip the options probe (ADR 0038, amendment on the options before the first chat): no agent is started after the window is drawn. A pinned `LOTSMAN_APP_AGENT` skips it too.
- `LOTSMAN_APP_NO_AGENT=1` — force the nothing-found resolution (beats `LOTSMAN_APP_AGENT`): the content pane shows the first page (`FirstRun`, [ADR 0006](adr/0006-per-user-agent-install.md)): one button that downloads the pinned OpenCode, and **Other Ways** with the links and the install command. The button is real: it downloads into `$XDG_DATA_HOME/lotsman`, so point that at a throwaway folder. `lotsman start`, `lotsman auth` and `lotsman agents` print the same remedy (`NO_AGENT_REMEDY`).

```sh
# synthetic everything; a missing sessions file is first run
GJSIFY_DEVTOOLS=1 LOTSMAN_SESSIONS_FILE=/tmp/x/sessions.json LOTSMAN_SETTINGS_FILE=/tmp/x/settings.json \
  LOTSMAN_NOTICES_FILE=/tmp/x/notices.json LOTSMAN_APP_CWD=/tmp/x/project LOTSMAN_APP_AGENT=stand-in \
  LOTSMAN_APP_NOTICE=1 ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs   # or LOTSMAN_APP_NO_AGENT=1
```

## The permission dialog

**The three GTK facts behind it are measured, not read from the signal docs**: `Adw.Dialog` emits
`closed` **before** `response` (so a dialog that settles on `closed` can never allow anything),
`force_close()` emits neither (so it would hang the turn), and with no `default_response` libadwaita
focuses the **first added** response — not the last, which is what `Adw-1.gir` says. The probes that
print the numbers, and the split between the two kinds of probe, are in [## Probes](#probes).

**The rank behind the order** (`orderOptions`) is `reject_once`, `allow_once`, `allow_always`,
`reject_always`, stable within a kind, and the row appears **bottom-up from that** — the order on screen
is the mirror of the order lotsman adds in. The rules that follow from it (both end slots a decline,
`buildDialog` naming `default_response`, `show()` grabbing the focus, and the four short button labels
with the agent's wording moved into the body's caption line `agentNames`) are in `AGENTS.md` § Run /
build / test; what is measured here is why they hold — case 9 prints both the focus and the layout
direction, and case 10 builds a look-alike three ways (grab in `map`, grab in an idle, no grab) of which
**only the third reads `allow_once`**, so **a grab is what matters, not which kind of grab**.

**Stop is not pointer-reachable while the permission dialog is up, and that is libadwaita's doing.** An
`Adw.AlertDialog` grabs input on the window it is presented over, so the composer's Stop button cannot
be clicked from underneath it — measured under `GDK_BACKEND=x11` with a real `XWarpPointer` click at the
button's coordinates: the click is swallowed and the turn keeps running. The controller enforces Stop's
rule anyway (`stop()` settles the open question `cancelled` first), so the fail-closed behaviour does
not depend on the pointer; the dialog's own **Decline** covers the case a person can reach, answering
`reject_once` and letting the turn continue. A dialog is the right place for the answer to "may this
run?", not for "end this turn".

**`LOTSMAN_APP_PERMISSION` is a fallback, not a competitor**, and the wait is a poll rather than a fixed
delay (`window.ts`): with `LOTSMAN_STANDIN_PERMISSION=1` the agent's question is the better thing to
photograph and it arrives an unpredictable moment after the prompt goes out, so a fixed delay would
either beat it or lose to it. It stages only once the gate has not been asked; with no turn running
that is the first tick, because there is no agent that could ask.

```bash
# the agent's own question, mid-turn, over the real chain
LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_THINKING=1 LOTSMAN_STANDIN_PERMISSION=1 ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs

# just the dialog, with no agent at all
LOTSMAN_APP_PERMISSION=1 ./node_modules/.bin/gjsify run app/dist/lotsman-app.gjs.mjs
```

## The window floor

The floor itself — 360 px, `WINDOW_MIN_WIDTH_PX` — is stated once, in `AGENTS.md`, along with whose
limit it is. What is here is how to reproduce it, and what it costs elsewhere: the same 360 px is what
makes the config row on the composer's card wrap.

```sh
gjs -m scripts/probes/window-min-width.mjs        # the sweep, with no floor of its own
gjs -m scripts/probes/window-min-width.mjs 320    # what a different floor does
```

Pass a number to reproduce a different floor, or nothing to see what the window does without one.

**Run it on a headless mutter, not on the desktop session.** `set_default_size` on a mapped window is a
request, and this machine's session compositor granted none of them: the sweep printed the window's
two-pane minimum seven times, which reads like a layout that refuses to be narrow. The probe's own header
has the `dbus-run-session`/`mutter --headless` invocation and the numbers that come out of it.

## Driving Lotsman (Dev) from an agent — and never its own window

An agent may use gjsify's devtools plane (`gjsify debug`, `@gjsify/devtools-mcp`: screenshot, keys,
actions, widget tree) against **another** Lotsman instance, never the window it runs in: that window
asks a person to approve the agent's tool calls, and an agent that can press its buttons approves
itself ([ADR 0014](adr/0014-agent-control-of-lotsman.md), #151).

The guard: before any agent starts, the window adds its own resolved devtools bus name to
`GJSIFY_DEVTOOLS_DENY` (`devtoolsDenyValue` in `@lotsman/core`). Agents inherit it, and the bridge
refuses a listed name locally (gjsify ADR 0154; needs the gjsify release after 0.64.67, older bridges
ignore the variable). The name is resolved with the instance label, so a second instance stays
reachable. It guards against accidents, not against an agent with a shell, which can unset it.

Recipe: the agent talks through the installed app (`eu.jumplink.Lotsman`) and tests the dev build.

```bash
gjsify workspace lotsman-cli build:app:dev
GJSIFY_DEVTOOLS=1 gjsify run app/dist/lotsman-app-dev.gjs.mjs        # eu.jumplink.Lotsman.Devel
gjsify debug --bus-name eu.jumplink.Lotsman.Devel                   # MCP bridge, run by the agent
```

Two dev windows side by side need an instance label on the one under test
(`GJSIFY_DEVTOOLS_INSTANCE=test`, bridge with the same variable). Pointing the bridge at the window
the agent runs in fails with an error that names `GJSIFY_DEVTOOLS_DENY`. Screenshots run under
`headless-run`, never on the real desktop.

## Probes

**Two kinds of GTK probe, and which is which.** `scripts/probes/` measures *libadwaita* with
look-alikes (`gjs -m scripts/probes/<name>.mjs`); `app/tests/probes/` measures *lotsman's own widget*,
so it is a TypeScript entry that imports the widget and has to be bundled first:

```sh
./node_modules/.bin/gjsify build app/tests/probes/permission-focus.ts --app gjs --outfile /tmp/focus.gjs.mjs
DISPLAY=:0 ./node_modules/.bin/gjsify run /tmp/focus.gjs.mjs
```

The split exists because a look-alike cannot answer a question about our widget — the first version of
the permission dialog left libadwaita's focus fallback in place, and the plain probe said the focus was
on the allow button while the app's own screenshot showed a highlighted label instead.

**A voice conversation without a sound.** `app/tests/probes/voice-turn-timing.ts` feeds synthetic speech through the
app's engines and `HandsFree` and times every step; `voice-gaps.ts` shows in the real chat what stays silent;
`assistant-layout.ts` is the staged page of ADR 0061. Results: [assistant-baseline.md](voice/assistant-baseline.md) and
[design/assistant.md](design/assistant.md). A probe that waits in a main loop ends with `await loop.runAsync()`: the
bundle is a promise job itself, and `loop.run()` inside one never settles another.

`dropdown-no-selection.mjs` is a look-alike of the first kind and the reason the config row has a
placeholder row: `Gtk.DropDown` has no unselected state, and it says so in numbers rather than in a
comment — see [the model-policy hook](#lotsman_app_model_policy--the-state-lotsmans-own-window-cannot-reach).

**The focus case measures both readings of `default_response`.** Case 9 of `alert-dialog-close.mjs`
builds the dialog twice, `allow_once, reject_once` and `reject_once, allow_once`, because the two
readings agree on every single-order dialog: measured both ways on libadwaita 1.9.3, the focus follows
the **first** add — which is *not* what `Adw-1.gir` says ("the last added response will be focused by
default"). The same case prints the layout direction from `get_allocation().y` — the row is filled
**bottom-up from the add order**, so the last added response is the *topmost* button — which is why
`orderOptions` puts a decline in both end slots.

The permission-focus probe carries six cases for this, four of them with the `*_always` kinds, and its
allow-button test matches the *rendered* label of **any** allowing kind rather than `allow_once` alone: a
focused "Always allow" answers Enter exactly as a focused "Allow once" does, and also widens the answer.
It also samples the focus **every main-loop turn until it settles**, not once, so a focus that passes
through an allow button and lands somewhere safe afterwards cannot pass. The last two cases exist only
because lotsman began passing the `*_always` kinds through: an agent offering `allow_once` and
`allow_always` and nothing rejecting leaves no safe button, and the probe fails if any sampled turn names
one.

**The two probes do not cover the same turn, and which covers what is worth knowing.** Case 10 of
`alert-dialog-close.mjs` is the look-alike version: two allows, no `default_response`, the same dialog
built three times — grabbing synchronously inside `map`, deferring the grab to an idle, and not grabbing
at all. The first sample is the body in the first two and `Allow once` in the third, which stays there.
So **a grab is what matters**, not which kind; the synchronous form is kept because an idle libadwaita
queues after ours, which is a structural argument and not a measured one. That
case cannot be reproduced against `PermissionDialog` at all: `present()` maps synchronously, so by the
time `permission-focus.ts` has a timer running, lotsman's grab has already happened and the pre-idle frame
is not observable from outside. The widget probe therefore covers the **settled** focus and the
turn-by-turn sequence; neither result is stretched to answer the other.

The fourth fact is the failure dialog's: an external `close()` emits `closed` and *then*
`response("close")` — the same pair, with the same argument, that the one response button produces — so
on that dialog "the person pressed Close" and "the window closed it" are the same call, and there is
nothing to simulate. `Adw.AlertDialog` has no callable `response()` at all; the signal is reachable only
through `emit`, which is what `AdwAlertDialog` does internally.

**That measurement still holds now that the `'model'` dialog has a second response, and it is why.**
`FailureDialog` names its dismissal `close`, and `close` is libadwaita's default `close-response` — so
`close()`, Escape and pressing Close all arrive as `response("close")`, and never as the remedy. So
`LOTSMAN_APP_DISMISS_FAILURE` still photographs a *dismissed* dialog on the one dialog that has something to
dismiss, and the window's single `close()` still takes down whichever dialog is up. The rule was "one
response, so there is one dismissal"; the rule that survives is the stronger one, "the dismissal is the
response named `close`".

*The GUI run recipe — detached start, `GJSIFY_DEVTOOLS=1`, a synthetic `LOTSMAN_SESSIONS_FILE`,
`LOTSMAN_APP_SESSION` — is in `AGENTS.md` § Run / build / test, where it belongs: it is how the work is
run, not a fixture.*

### GTK Behaviour (moved from AGENTS.md)

**The GUI is looked at, not believed:** start it detached (a foreground GJS process is killed by the
agent sandbox), with `GJSIFY_DEVTOOLS=1` for `org.gjsify.Devtools` on `/eu/jumplink/Lotsman/devtools`
(`Screenshot`, `DumpTree`), `LOTSMAN_SESSIONS_FILE=<synthetic file>` so no real conversation ends up in a
screenshot, and `LOTSMAN_APP_SESSION=<id>` to open a session without a pointer. GTK behaviour a comment
relies on gets a probe in `scripts/probes/` that prints the numbers the comment quotes.

**Three GTK facts behind the permission dialog, measured not read from signal docs:**
- `Adw.Dialog` emits `closed` before `response`, so a dialog that settles on `closed` can never allow anything
- `force_close()` emits neither signal (so it would hang the turn)
- With no `default_response` set, libadwaita focuses the **first added** response — contrary to
  `Adw-1.gir` which says "the last added response will be focused by default"

**Lotsman owns the button order, not just the button set** (`orderOptions`). The agent's order is chosen
by the agent; the rank is `reject_once`, `allow_once`, `allow_always`, `reject_always`, stable within a
kind, and the row appears **bottom-up from that**, so the first added is the bottom button and the last
added is the topmost. Two measured libadwaita facts fix it: with no `default_response` **the focus goes
to the *first* added response** (not the last — `Adw-1.gir` says otherwise and case 9 measures both
directions), and the layout is bottom-up from the add order. So the first slot is a decline and the
topmost button is a decline. `buildDialog` names `default_response` explicitly rather than letting the
add order choose it, and `show()` grabs the focus — **case 10 builds a look-alike three ways** (grab in
`map`, grab in an idle, no grab) and only the third reads `allow_once`, which is the whole justification
for that grab. It is not observable from outside `PermissionDialog` (`present()` maps synchronously), so
the widget probe measures the settled focus and every turn in between instead.

**The button labels are lotsman's four short sentences and the agent's own names are not on them.** A
button is the decision, so its label has to fit one line — the labels were once "lotsman's word + the
agent's name" and read "Always decline: Always decline in thi…" at the 360 px floor. The agent's wording
moved into the body as one caption line (`agentNames`), shown only when a name says something the kind
does not. The terminal prompt follows the same rule: it prints `y = Allow once`, the option a `y` actually
grants, in the same words as the button.

**The phone floor is 360 px** (`WINDOW_MIN_WIDTH_PX` in `constants.ts`), and it is the width
`Adw.NavigationSplitView` stops at on its own — not a preference. Narrower than that the window is
unusable, and `gjs -m scripts/probes/window-min-width.mjs [floor]` prints the sweep that says so; pass a
number to reproduce a different floor, or nothing to see what the window does without one.

**GJS is mandatory, not optional.** A pure Node test would be green and would not answer the real
question. Both runtimes, as in curlew and beifahrer:

- **Node**: fast, injected `Transport` and `FixtureAgent` (`app/tests/support/fixture-agent.ts`), no
  subprocess. The fixture is a real ACP peer, not a mock — it speaks the protocol including the
  inconvenient parts (a `_meta` bag it invented, a mid-turn `request_permission`, a paginated
  `session/list`), so a client that only passes against a polite peer is not tested.
- **GJS**: one integration test that proves the real stdio chain against a real agent
  (`lotsman-cli test:real-agent`).

If a change makes the Node run impossible, the change is in the wrong file — that dual run is the
entire point of the `packages/acp` ↔ `app` split.

## Rewind against the real adapter

`app/tests/probes/rewind-real-agent.ts` runs `AgentSession.rewind` against the installed
`claude-agent-acp` ([ADR 0044](adr/0044-rewind-the-transcript.md)): it stops a running turn and one
that waits for a permission, asks the agent what it still knows, and loads the exported session file from
another folder, as the target of a take-over does. A real fallback cannot be provoked; the fixture agent
stands in for that. It costs a few short
turns on the person's own login and uses a temp directory for the store. It deletes its session at the end,
but the adapter keeps Claude Code's transcript file: remove `~/.claude/projects/-tmp-lotsman-rewind-real-*`
by hand.

```bash
cd app
gjsify build tests/probes/rewind-real-agent.ts --app gjs --outfile dist/rewind-real.gjs.mjs
gjsify run dist/rewind-real.gjs.mjs
```

## "Send now" against the real adapter

`app/tests/probes/steer-background-real-agent.ts` steers a message into a running command of the installed
`claude-agent-acp` ([ADR 0037](adr/0037-steer-a-running-turn.md), point 9), twice at once: 0.3 s after the
command's input, where it must run to its end in the foreground, and 5 s after, where it must go on in the
background. Run it after an update of the adapter. It costs four short turns, uses a temp directory and
deletes its sessions; remove `~/.claude/projects/-tmp-lotsman-steer-real-*` by hand.

```bash
cd app
gjsify build tests/probes/steer-background-real-agent.ts --app gjs --outfile dist/steer-background-real.gjs.mjs
gjsify run dist/steer-background-real.gjs.mjs
```

**The example app ([`examples/embed`](../examples/embed/README.md)).** `scripts/check-embed-host` packs the four packages, installs them with npm into an empty folder, type-checks and builds the app there, and drives it headless on the stand-in: one message, the reading and the writing tool, a yes, the window closed, no program left. It finds a file that is missing from a package and an option of the widget that broke. It takes about a minute; name a folder to keep the result. CI runs it as the job `embed-host`.
