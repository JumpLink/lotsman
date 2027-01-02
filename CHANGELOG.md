# Changelog

Notable changes to Lotsman. The per-release notes that ship in the AppStream metainfo are generated
from the `gjsify.flatpak.releases` block in `package.json`; this file is the developer-facing view
and also records changes that are not a release of their own.

## Unreleased

### Added

- The main session has its row on top of the chat list from the start, before it was ever spoken to; a press opens or begins it.
- Favourites: "Add to Favorites" in the menu of a chat puts it into a group of its own above the days, with a star. It
  works for a chat of a paired device too, when that one has this version. Archiving takes the star off, "Undo" brings both back.
  Agents see favourites first in `lotsman_sessions_list`, and the main session reuses a fitting one before it starts a new chat.
- Chats nobody touched for a week go into the archive by themselves (ADR 0067). "Archive chats by themselves" in Preferences
  changes that to 3 days, 2 weeks, a month or never. Favourites, the main session, and chats that work, wait for you, are
  open or hold unsent words stay. The first time a card over the list says how many went and takes them all back with "Undo".
  The time begins with this update, so nothing goes in the first week.
- "Always Start Here" on the New Chat card: every new chat starts in that folder, whatever was used last (ADR 0068). Preferences
  has the same as "New chats start in".
- "Change Folder…" in the menu of an open chat: it goes on in another folder with its whole conversation, and the agent is told.
  With Claude Code; opencode and Pi cannot do that, and the dialog says so. Not for a chat in a working folder of its own.
- An agent can say that its chat belongs in another folder: a card shows the folder and the reason, and only "Change Folder" moves
  the chat, in Auto too. It then goes on with the task there by itself. At most once per chat until its folder has changed.

- A conversation can be heard by a service: elbic (recommended, from Berlin), Mistral or ElevenLabs (ADR 0069). "Listening" in Preferences
  chooses it, apart from the voice, and says where each is, what it costs and what it keeps. The service hears from your words
  when you have finished, so the message goes out sooner, and no speech model is loaded here. The empty entry and the talk view
  show which one listens. When it is slow, refuses, is lost or is switched off, this device goes on with what you said, never
  another service; where this device cannot hear, your words stand in the entry.
  A profile marked local-only never uses a service. Tried against stand-ins, not with a real account yet.
- What you dictate by holding the button is written down by the same service, if you chose one (ADR 0069). Lotsman asks before the first time.
  The recording goes out when you let go, so a tap or Esc sends nothing, and the line in the entry shows who writes. This device needs no speech
  model for it. When the service fails, this device writes the recording down, or, without a model, asks whether to try again. Tried against stand-ins only.
- Answers can be read by a voice of ElevenLabs (ADR 0069). It takes an API key, which goes into
  the keyring, and a voice from your account, chosen by name and heard before. It speaks from the first piece of sound on, and the
  voice on this device takes over when the service is slow, refuses or is lost. ElevenLabs receives the text of each answer. A
  profile marked local-only never uses it. Tried against a stand-in, not with a real account yet.
- When you start a conversation on a model that thinks before it answers, Lotsman offers a faster one of the same maker, with low effort (ADR 0069):
  in the main session and in a new chat, never in a chat deep in its work or with a long history. It changes nothing without your yes, and "Keep" is remembered;
  "Offer a faster model" in Preferences asks again. After the conversation a button takes you back to the model and effort you had. The fast model
  hands bigger work to sessions on a stronger one.
- A voice can laugh, sigh or whisper where it fits, when it is one that knows how: ElevenLabs from Eleven v3 on and Mistral's Voxtral TTS 3
  (ADR 0069). In a conversation the agent may put one of a few directions before a sentence, and is asked to do so rarely. You never see or hear
  the direction itself. Tried against stand-ins only.
- Below the field for a speech service's key there is a way to its key page, with what the key must be allowed to do for what you
  chose, and no more. After you store a key, the service is asked once, free of charge, whether it accepts it.

### Changed

- No more "Mmh…" before nearly every answer. In a conversation Lotsman is quiet for 2.5 seconds, then says a short phrase such as
  "Let me see.", never the same twice running and not in every turn. "Filler words while waiting" in Preferences switches them off;
  that it is still working after 20 seconds is said all the same.
- The agent starts when you start a conversation, not with your first words: about two seconds less before the first answer.
- A sentence before some work ("I'll check that.") is said right away, not after the work.
- In a conversation the agent is asked to begin with the answer and keep it to one or two sentences.
- Preferences shows the address, the key and the voice only of the services you chose. One key serves the hearing and the voice of a service.
- A conversation that breaks off puts what it had heard and not sent into the entry.
- The working folder and the temporary folder of a chat that went into the archive by itself stay for 14 days, not for an hour and a day.
- "Tidy Up…" leaves favourites out.
- The folder is the first row on the New Chat card, by its name.
- A git worktree is no longer remembered as the folder used last, so the next chat does not start in one.

### Fixed

- Talking to a chat of a paired device: the agent there is told that you are speaking, and answers in short spoken sentences as it does at home.
- "Download" in the question before a voice (or, on a metered connection, a speech model) is downloaded counted as a no, so the
  download never began.
- When a voice service fails, the chat now says so and why. Until now it was only in the log.
- With a voice service chosen, a conversation no longer asks to download the local voice.
- Changing the account of a chat no longer fails because the agent was still writing its last line. Lotsman now waits for the
  programs the agent started, and reads the file again when it changed meanwhile. Taking a chat to another device does the same.

## 0.12.0 — 2026-12-31

Agents can show cards, charts, forms and pages of their own in the chat.

### Added

- An agent can show data in the chat: key figures, tables, bar and line charts and progress bars on one card, drawn
  with native widgets (`lotsman_show`, ADR 0065). A chart can be read as a table. It is on record as text as well, so an
  older Lotsman, a copy and a terminal show that, and only its title and summary are read aloud. Claude Code does not
  ask before this one tool.
- Such a card can have up to four buttons with short answers. A tap sends the title and the words on the button as an
  ordinary message, once, also from a phone. While the agent works it waits in the queue. It never allows anything.
- Or a form: text, a choice, a switch, a number and a day. "Send" puts all of it into one message. What is missing or
  beyond a limit is said at its field, and nothing is sent. What is typed stays while the agent goes on.
- Or sliders that calculate: the results follow while one is moved, without the agent. Where the agent wants to know,
  "Send" gives it the values and the results.
- Or a page: one HTML file the agent wrote, for what the cards cannot show. "Open Page" shows it in a window and a process
  of its own, without network, files or your environment and with at most 1 GB of memory, less on a small device; nothing opens by
  itself. "Save as File…" keeps it. What the page wants to say goes into your message and is not sent, and a link asks first. Needs
  Wayland, bubblewrap, systemd and WebKitGTK 6.0; where one is missing the card says which. The Flatpak has all it needs but
  systemd. Not on Ubuntu as it comes (there the Flatpak can), on macOS or Windows yet (ADR 0066).
- On a phone's screen a page fills it and has a back button, one page is open at a time, and the field you write in stays
  above the on-screen keyboard. The question about a link fits there, also in large text and with the phone on its side.
- A page in a chat of a paired device opens and can be saved on the device you hold, for instance on your phone. It is sent when
  you press, checked, and not kept there. Both devices need this version; the card says so when one is older.
- An app that embeds the chat can have these cards too: `showTool()` of `@lotsman/core` goes into its MCP server, and the
  chat's option `showTool` names it ([embedding](docs/embedding.md#data-as-cards-showtool)). Off when left out.
- Code has colours: in the code blocks of an answer and in what an agent ran, for 18 languages and in a light and a dark
  window. A language Lotsman does not know stays plain (highlight.js, in `@lotsman/core` as `highlightMarkup`).

### Changed

- A long model list is in groups, one per provider. On top stand the model in use and the ones used recently, large groups
  are folded, and a search looks into all of them. Every model stays within reach. Free ones are marked, and the arrow keys
  walk through it all. An app that embeds the chat can name the recent models (`recentModels`).
- When a provider refuses a turn, the pages its sentence names are buttons under it, for instance the privacy setting that
  blocks a model. `lotsman_session_read` gives the sentence as `reason`. Where the agent passes no sentence on, the chat no
  longer blames the model: it names a missing login and an account or region without this model.
- What an agent runs takes one line in the chat: what the agent says it is for, or the start of the command. A script of
  many lines filled the screen. A tap opens the whole command in a card with a copy button; it was cut at 2,000 characters.
- While an agent works, the chat says so under the newest message, with three dots like a messenger's "is typing" and the
  time. The full blue bar over the message field is gone: it read like "done".

### Fixed

- In the Flatpak, your own Claude Code, opencode or Pi has Lotsman's tools, as the opencode that comes with it always had:
  cards, pages, questions to you, other sessions. It was told to start a program that is only inside the Flatpak.
- In the Flatpak, what an agent gets as environment is no longer on a command line, where other accounts of the computer could
  read it. For Pi that was its MCP servers with their keys, and the token of its session.
- A command that a restart or a stop cut off has a small grey cross. It said "Pending" for good.
- The account of a chat can be changed while a script runs in the background. Lotsman names the script and asks whether it
  may end, and tells the agent. It refused before and spoke of an agent at work, also when a used-up limit had stopped it.
- The line that says which script runs no longer comes and goes with every short one. It shows what has run for five
  seconds, and stays for a moment after the end, so the chat above it does not jump.
- A session's own worktree in a submodule whose settings are split per worktree (`extensions.worktreeConfig`) belongs to
  itself. Git looked at the repository's folder there, took every file for deleted, and `git add -A` would have committed that.
- A session of another device has one title. The header bar kept the title of the chat that was open before, and the right
  one stood under it. Now the bar names the session and its device, and the chat has that room.
- An agent that wants to interrupt a session it did not start is told that a plain message works. The refusal read as if it
  could not write there at all.
- Hands-free no longer takes a working microphone for a silent one when the computer stands still twice while the speech
  model loads. It opened the microphone again for nothing, and what was said at that moment was lost.

## 0.11.1 — 2026-12-29

Chats with many background scripts no longer freeze the window.

### Changed

- `@lotsman/core`, `@lotsman/widget` and `@lotsman/device-mcp` take any patch release of the gjsify version they were built
  with. An app on a newer one no longer bundles the runtime twice (#581).

### Fixed

- A chat no longer repeats every background script it ever ran when its agent loads the session again: hundreds of lines
  "Background script finished", each with the whole command. Those an older Lotsman wrote are no longer shown.
- The window stood still for such a chat, because the lines were one text of up to 76,000 characters. A line now names a
  command in at most 120 characters, a row holds at most twelve lines, and a long text is laid out at a given width instead
  of a searched one.
- An agent can start a session on a paired device that was online before its session host was up. One failed question for
  its agents refused every start until the device had been offline once. Now it is asked again, and a start asks too (#580).

## 0.11.0 — 2026-12-28

Speaking works in sessions on other devices too.

### Added

- Speaking to a session on another device: dictation, reading aloud and the hands-free conversation work there too, with
  this device's microphone and speech models. The other device gets text and answers with its own model.

### Changed

- Bumped gjsify to 0.66.5.

### Fixed

- A conversation no longer opens the microphone twice when the computer stood still for a moment while the speech model
  loaded.
- The same when it stood still at the moment the microphone's first sound was overdue.
- A short notice such as "Session archived" stands above the message field and no longer covers it.
- "Look Again" on the first page no longer takes a running download off the screen.

## 0.10.2 — 2026-12-27

Very long chats can move to another account.

### Changed

- Bumped gjsify to 0.66.3.

### Fixed

- A paired device that lost its connection can connect again at once, also while this side still takes the old one for
  open. It was turned away for up to 45 s, and its chats could end.
- Lotsman can end after a window or a device left in the middle of an answer. That connection was never closed, and the
  background service waited for it.
- A very large Claude Code chat can move to another account ([ADR 0056](docs/adr/0056-several-accounts-for-one-agent.md)).
  Lotsman compared the size of the agent's whole file with its limit, and most of a long file is not the conversation. Now
  only what is copied counts. Above 64 MB the copy begins at an earlier summary of the agent; the chat still shows
  everything, and says so.
- The window and the other chats no longer stand still while a chat moves to another account.
- After a move to another account or device, the agent again has the messages it had kept word for word when it last
  summarized the chat. It got the summary without them.
- When a chat cannot move, the reason is in your language and says what you can do, also when the disk is too full.

## 0.10.1 — 2026-12-27

Chats on other devices survive a bad connection.

### Changed

- Bumped gjsify to 0.66.2. A paired device or a relay can no longer use up the memory by sending without ever reading.

### Fixed

- Lotsman no longer freezes when it gives up the connection to a device that has stopped reading, for example a phone
  that lost its network in the middle of a busy chat.
- A chat of another device goes on after a break of up to 45 s, also while its agent is busy. After about 9 s of a fast
  answer it had to be opened anew, because Lotsman kept only 1024 updates. It now keeps 12 MiB for each device.
- After a longer break the chat opens anew by itself once the device is back, with the text and pictures that were not
  sent. Until then it says why it cannot. It used to stay as it was, still said *Session on …*, and took no message.
- A message that was on its way when the connection to the other device ended comes back into the entry.
- The transcript of a session on another device can be read when its last lines are very long. The answer was larger than
  one message may be.

## 0.10.0 — 2026-12-26

Paired devices reach each other over the internet, through a relay of your own. The package for Intel Macs is gone.

### Added

- **Reach your devices over the internet** ([ADR 0059](docs/adr/0059-devices-over-the-internet.md)), through a small relay
  you run yourself. *Preferences → Devices → Over the internet* takes the line the relay prints, and each device has a
  switch, off at first. On the command line it is `lotsman devices relay`. The relay passes everything on and can read none
  of it. A device says "Connected now, over the internet" while it is used.
- ***Lost a device?* under the paired devices** locks one out and says what is left to do: the other devices and the relay.

### Changed

- Bumped gjsify to 0.66.0, which has the relay. The window goes on drawing while Lotsman has a lot of small work to do,
  and a stream whose data arrives faster than it is read no longer hangs.

### Removed

- **There is no package for Macs with an Intel processor any more.** 0.9.2 is the last version with one. It goes on
  working and gets no updates, no security fixes either. gjsify, which Lotsman is built with, has stopped supporting these
  Macs ([its ADR 0161](https://github.com/gjsify/gjsify/blob/main/docs/adr/0161-intel-macos-is-no-longer-a-target.md)).
  Macs with Apple silicon are not affected.

## 0.9.2 — 2026-12-26

Fixes for apps that embed the chat, and for messages between sessions.

### Fixed

- **An app that embeds the chat can show it in the person's language.** `initWidgetI18n` was in the guide and not in
  the package. The example uses it, and CI checks a German chat there.
- **A person with only local models is not greeted with "This model is not allowed here"** in an app that holds agents to
  its tools ([ADR 0062](docs/adr/0062-a-hosts-limits-for-every-agent.md)). The chat starts on a model that may be used, or on
  the one they chose before. If there is none, the page for a provider shows.
- **The chat does not call itself Lotsman in another app**: the login, the notices about failures, the providers and the
  installation of an adapter. Where a login needs a terminal, they name the agent's own command, not `lotsman auth`.
- **A message between sessions is no longer lost without a word**
  ([ADR 0035](docs/adr/0035-agents-talk-to-agents.md#amendment-2026-12-26-a-message-that-does-not-arrive)). With the
  sessions in `lotsman listen`, a window put the hidden chat away before its message had left, or before it saw the
  agent fail to start. `lotsman_session_send` now says at once when the session's folder is gone. A message that is
  lost after "sent" comes back to its sender as a notice, and `lotsman_session_read` says that it was not delivered,
  and why.

## 0.9.1 — 2026-12-26

Fixes for the Flatpak and for apps that embed the chat.

### Fixed

- **The Flatpak knows its version** (#562). It said 0.3.0 in *About* and "unknown" for `lotsman --version`, because it
  was built with an old copy of gjsify. CI now compares that copy with the pinned version.
- **An app for macOS or Windows that embeds the chat gives its agent the app's tools.** The program between the agent and
  the app's MCP server was started with `gjs` there, which those packages do not have.
- **How a question ended is in the person's language in the chat too**, and no longer names the id of the agent's button.

## 0.9.0 — 2026-12-26

Talking with the main session, a Flatpak that installs, sessions that move, are archived, reset and go on after a restart.

### Added

- **Somebody without an agent sets one up with one button**
  ([ADR 0006](docs/adr/0006-per-user-agent-install.md)): the window says what OpenCode is, how large the download is and
  where it comes from, shows the progress, and opens a chat without a restart. Without an account it starts with a free
  model and the usual warning. If the download fails, the page says why in plain words and offers *Try Again*. This works on
  macOS and Windows too. Claude Code, Pi and the install command are behind *Other Ways*. For hosts: `FirstRun` in the
  widget is this page, and `emptyStateView` holds only why nothing can be sent.
- **The main session has a page for talking**
  ([ADR 0061](docs/adr/0061-the-main-session-as-voice-assistant.md), slice 4): the last exchange in large type, your
  sessions under it, and one large button at the bottom that says what a tap does. Typing, all chats and the chat as it
  was are one tap away, and Lotsman opens the one you used last. Without a voice it is a page for writing, with one offer
  to set up speaking. Nothing is downloaded and no microphone opens before a tap.
- **Questions of your other sessions and proposed starts are answered on that page**, by tap, or by "ja" and "nein" in a
  conversation. A proposed start no longer takes the screen and ends the conversation. "Ja" starts one only in Manual and
  in a folder you already work in; every other start needs a tap.
- **Lotsman notices when the processor is overloaded for minutes**
  ([ADR 0063](docs/adr/0063-when-the-processor-is-overloaded.md)): one notice says which session, container or program
  uses the most, with the scopes and Podman containers a session started counted as its own. *Processor Use* in the main
  menu shows the rest. Sub-sessions that agents start wait until it is over, one after the other, and the person can
  start them at once. No session is ended for it. `lotsman_status` and `lotsman_memory` tell agents to hold back large
  builds. `LOTSMAN_PROCESSOR_WATCH=0` turns it off.
- **`lotsman agents --check [id]`** starts an agent as a chat does, opens a session and ends it, without a message. CI
  does it with the pinned opencode, so a copy that does not start (0.6.0 to 0.8.0) cannot be released again.

- **In a conversation, Lotsman says aloud what an agent asks**
  ([ADR 0061](docs/adr/0061-the-main-session-as-voice-assistant.md), slice 2): "Darf der Agent greeting.ts in src ändern?"
  "Ja" allows that one call, "Nein" declines it. Only a short answer after the question counts, never Lotsman's own
  voice. What the voice cannot say in full, deleting, and everything that lasts needs a tap, and it says so. While the
  screen is locked it only tells. An app that embeds the chat switches it on with `conversation.questions`.
- **In a conversation, Lotsman tells when another session is done, has failed or waits**
  ([ADR 0061](docs/adr/0061-the-main-session-as-voice-assistant.md), slice 3), in the next pause and never into your words
  or an open question. A question of such a session is said with its title and can be answered with "ja" or "nein" under
  the same rules; if the title cannot be said safely, it needs a tap. If an answer takes long, you hear "Einen Moment."
  and once "Ich bin noch dran."
- **A large view for talking, for apps that embed the chat** (`talkView`,
  [ADR 0061](docs/adr/0061-the-main-session-as-voice-assistant.md), slice 4): the last exchange in large type, one large
  button that says what a tap does, an entry, and a place for a widget of the app's own. Questions are answered on it. One
  button leads to the text and back without ending a conversation. Off by default.
- ***Text only* in the options of a chat**: Lotsman listens and answers in writing.
- ***Tell me afterwards too* in the preferences**, off by default: a session that a conversation left working is announced
  once when it is done, not at night (22 to 7 o'clock, adjustable), with Do Not Disturb on or on a locked screen. Then you
  get a notification.
- **`EmbeddedChat`: an embedded chat that knows about agents as Lotsman does**
  ([ADR 0062](docs/adr/0062-a-hosts-limits-for-every-agent.md)). An app names a folder and its MCP servers. It gets the
  person's agents with picker, accounts and last choice, the offer of a missing adapter, and the shipped opencode where
  there is none; if that is missing too, one page with one button fetches it. Agents are held to the app's tools unless
  the app writes `limits: 'none'`. `AgentSetup` in `@lotsman/core` is the part without a widget, and Lotsman's own
  window uses it.
- **The limit of opencode's free models is said as what it is**, also when such a model is gone, with a button to connect
  a provider. The warning about free models is there before the first message of a new chat.
- **Under `limits` nothing promises a free model**: opencode's free models do not answer an agent held to the app's tools.
  The chat asks for a provider before the first message, and asks the agent again after a login.
- Under `limits`, resources and prompts of the app's server are asked about like its tools.
- **An example app that embeds the chat**, `examples/embed`. CI installs it from the packed packages, builds it and drives
  it, so a file missing from a package or a broken option is found before a release. The [host guide](docs/embedding.md)
  is shorter, starts with it, and says how to move from 0.7 or 0.8.
- **The question about an app's tool has the app's words on top** (`toolPresenter`), under `limits`. What is really called
  and its input stay below them.
- Under `limits` a new chat has no switch for the app's own MCP servers: without them the agent has nothing.
- While an embedded chat looks for an agent or asks it for its providers, it says so, with a spinner after half a second.
- **The notice that a provider is needed has its button for the agent of the chat**: somebody who picks opencode beside
  Claude Code gets the login of opencode.
- An app that embeds the widget type-checks without a declaration of its own for Priel.
- `createToolServer` sends a tool's `annotations`, which under `limits` say what only reads.

- **An app that embeds the chat can limit every agent to the app's own tools**
  ([ADR 0062](docs/adr/0062-a-hosts-limits-for-every-agent.md)): `limits: { tools: 'host-only', dir }` for `LotsmanChat`
  and `runJob`. No shell, no files, no web, no servers, hooks or memory of the person's. Lotsman stands between the agent
  and the app's MCP servers, so `hostConfirmed`, `gate` and the person decide about each call, whichever agent it is.
  Claude Code, opencode and Pi can be held; an agent that cannot be is not offered, with the reason. **Without `limits`
  these rules see only what an agent asks about, and opencode asks about nothing**: measured with the shipped copy.

- **A website**, <https://jumplink.eu/lotsman/>, in English and German: what Lotsman is, pictures with invented content,
  the downloads of the newest release with a note on Windows and macOS, privacy and legal notice. Built from the metainfo;
  how to renew it: [docs/website.md](docs/website.md).

- **A new chat can have a working folder of its own** ([ADR 0060](docs/adr/0060-a-working-folder-of-its-own.md)). In a git
  repository New Chat offers *Own Working Folder*: with the first message Lotsman makes a git worktree on a new branch, from
  the default branch as it was last fetched, so chats do not get in each other's way. The name of the branch is optional.
  If it cannot be made, the message is back in the entry with the reason. The choice is remembered per repository. *Open
  Folder* in a chat's menu shows its folder, and *Disk Use* says which worktrees are Lotsman's own.

- **Agents can ask for a working folder of its own for a session they start**
  ([ADR 0060](docs/adr/0060-a-working-folder-of-its-own.md)): `worktree` in the settings of `lotsman_session_start`, with
  a branch name and a start if wanted. The answer names path and branch. Where a start waits for your yes, the card shows
  the switch, the branch and where it starts, and names the repository if it is not in the chosen folder. Agents are told
  to prefer this to `git worktree add`; a repository's own rules come first.

- **A working folder of its own is ready to work** ([ADR 0060](docs/adr/0060-a-working-folder-of-its-own.md)). Lotsman
  fetches the default branch first, for ten seconds at most and without asking for a password. Ignored files named in
  `.worktreeinclude` are copied, and never overwrite anything. A setup command per repository, such as `gjsify install`,
  is typed in New Chat and can be changed in Preferences; the first message waits for it, *Start Now* does not, and Stop
  ends it with everything it started. Only you can set it: no repository, agent or paired device can.

- **A chat's own working folder can be put away and brought back** ([ADR 0060](docs/adr/0060-a-working-folder-of-its-own.md)).
  *Disk Use* lists these folders with their chats and says what keeps one. *Remove Now…* saves the commits, what was
  staged, and the changed and new files to a file beside the sessions, checks it, and only then deletes the folder. A
  button in the chat brings everything back to the same place, on a new branch if the old one has moved on. Ignored files
  that nobody can make again are named first, and without your yes the folder stays.

- **An archived chat gives its working folder back** ([ADR 0060](docs/adr/0060-a-working-folder-of-its-own.md)). An hour
  after you archive a chat with a working folder of its own, Lotsman saves its commits and changes and removes the
  folder; for a session an agent started and ended it takes a day. Your next message brings folder, branch and changes
  back before the agent starts. The chat says under its banner what happened or why the folder stays. Ignored files such
  as `.env` are never removed without asking. Deleting a chat deletes what was saved too, and the question before says
  how much exists only there. *Remove working folders of archived chats* in Preferences turns it off.

- **A working folder of its own on a paired device** ([ADR 0060](docs/adr/0060-a-working-folder-of-its-own.md)). New Chat
  offers the same switch there, with what that device answers. If the folder cannot be made, the message is back in the
  entry, and *Change Folder or Branch* leads back to the form. A device with an older Lotsman shows no switch.

- **A chat whose own working folder somebody removed says so** ([ADR 0060](docs/adr/0060-a-working-folder-of-its-own.md)),
  and so does *Disk Use*. *Make the Folder Again* brings it back on its branch with what was committed. If the branch or
  the repository is gone, the chat says that, and nothing else is touched.

- **Archive sessions, and delete them for good** ([ADR 0055](docs/adr/0055-archiving-and-deleting-sessions.md)).
  Swipe a row, or use its menu: the session leaves the list with everything it started, and *Undo* brings it back.
  Archived sessions have a page of their own; a message in one, or *Unarchive*, puts it back into the list. *Tidy
  Up…* in the main menu archives what nobody touched for a while. *Delete…* asks first and then removes the session
  everywhere Lotsman keeps it, and at the agent where the agent can. Paired devices see the same and may do the same
  with the right to start sessions. `lotsman sessions --archived` lists them.

- **Lotsman watches the disk space and helps to tidy up** ([ADR 0057](docs/adr/0057-disk-space-and-what-agents-leave.md)).
  One quiet line when the space for your files, the system or temporary files runs out. *Disk Use* in the main menu lists
  the git worktrees agents left, with size and state. Those that are merged, hold nothing else and are used by nobody
  can be removed after a question that names each; the branches stay. The others say why they are kept. Agents ask with
  `lotsman_disk` before a large build.

- **Every session has a temporary folder of its own** ([ADR 0057](docs/adr/0057-disk-space-and-what-agents-leave.md)).
  Agents get it as `TMPDIR`, on disk instead of in `/tmp`, and keep it over restarts and account changes. A day after
  the session was archived, deleted or ended by the session that started it Lotsman removes it, unless a program uses
  it or it holds work that is nowhere else; then the log says why it stays. A `TMPDIR` you set yourself stays yours.
  `LOTSMAN_SESSION_TMP=0` turns it off.

- **Old temporary files can be removed in *Disk Use*** ([ADR 0057](docs/adr/0057-disk-space-and-what-agents-leave.md)).
  It shows what programs left in `/tmp` and `/var/tmp`, how much that is, and that `/tmp` is memory where it is. What
  one program made is one row. Files that may be written by hand stand apart and are not ticked, and what is still
  used, changed within a day or holds a git folder stays. Lotsman asks once and looks at each again before it goes.

- **A paired device has a picture of what it is**: desktop, laptop, phone, tablet or server, with the sign of Linux,
  macOS or Windows in it. It stands on the rows of its sessions, on the *Devices* page and where a session is moved
  to, and it stays while the device is away. A device says its form itself; on Linux `CHASSIS=` in
  `/etc/machine-info` sets it where the firmware is wrong. Both devices need this version.

- **Lotsman on a server without a screen** ([guide](docs/server.md)). `lotsman listen` starts without `users.json` and
  `profiles.json`. A pairing code now also names the port the device stays reachable at, so a server on another network
  is found after pairing; before, only devices on the same network were. `lotsman devices pair` shows the QR code in
  the terminal and takes `--address` for a public name or a tunnel, `lotsman devices address` adds one by hand.
  Both devices need this version for that. The log no longer repeats a line every five seconds in a container or with
  a VLAN, where the device beacon named the network wrongly.

- **After a restart, a server asks whether the interrupted sessions go on**
  ([ADR 0058](docs/adr/0058-interrupted-turns-on-a-server.md)). One question for all of them, on the paired devices that
  may answer; before, they stood still and nobody was told. The same on a PC whose window is closed. A session you
  went on with yourself is not started a second time, and questions a crashed `lotsman listen` left behind are closed.

- **A real app icon**: a pilot boat with a rainbow flag, in place of the placeholder, and the same
  boat as the symbolic icon.

- **Search sessions** (Ctrl+F): titles, folders, and what was written in this device's sessions, archived ones too.

- **Several accounts for Claude Code**, a private and a work subscription say. A further account is a name and
  the folder Claude Code is signed in to, `agentAccounts` in `settings.json`. New chat,
  `lotsman start --account` and `lotsman_session_start` offer it, and a session stays on its account
  ([ADR 0056](docs/adr/0056-several-accounts-for-one-agent.md)).

- **Go on with another account when one is used up.** The banner of a used-up limit offers the other account
  of Claude Code: one press moves the chat there with its whole conversation, and the agent goes on. *Account*
  in the chat options does the same at any other time. Lotsman says beforehand that the conversation is copied
  to that account's folder and sent under it, and never moves a chat by itself. When it does not work, the chat
  stays where it was. Other chats that stopped at the same limit can come along, and an agent can move the
  sessions below its own with `lotsman_session_account`
  ([ADR 0056](docs/adr/0056-several-accounts-for-one-agent.md)).

- **Accounts of Claude Code in Preferences**, under *Agent*: add one, sign in with Claude Code's own login, rename
  it, or take it off the list. The list says who is signed in and what is left. A new account is there without a
  restart, in the window and in `lotsman listen`. Removing one leaves its folder and login alone; its chats can be
  read and go on when the account is added again ([ADR 0056](docs/adr/0056-several-accounts-for-one-agent.md)).

- **The usage sheet shows what is left on each account**, when an agent has more than one: tap the usage line.
  Figures the window did not just hear say from when they are. The accounts in the chat options name the limit
  nearest its end instead of only saying that something is left
  ([ADR 0056](docs/adr/0056-several-accounts-for-one-agent.md)).

- **Restart Agent in a chat's row menu**, by right click or long press, for a chat whose agent runs: in the
  window, in `lotsman listen` or on a paired device that lets this one start sessions. The conversation is
  loaded again. While the agent answers or runs something in the background, Lotsman first says what is lost
  ([ADR 0038](docs/adr/0038-the-persons-own-agents-first.md)).

- **Copy Session ID in a session's menu**, in the list and in the open chat, also for subagents and the
  sessions of other devices. Name it to an agent that shall look at that session.

- **The new-chat card keeps its MCP switches as the default.** Switch the servers on the card and choose *Use
  as Default for New Chats*; until now only Preferences had the defaults ([ADR 0052](docs/adr/0052-which-mcp-servers-a-session-starts-with.md)).

- **Agents and updates.** Preferences → Agent → *Agents and updates* lists each agent and its adapter with
  the installed version, who installed it, the newer version and how the last update went; `lotsman agents`
  prints the same. *Update…* and `lotsman agents --update <id>` now update Claude Code, OpenCode and Pi
  themselves, not only their adapters, with the tool that installed them, and never to an older version.
  Afterwards Lotsman checks that the agent answers and offers the way back when it does not
  ([ADR 0054](docs/adr/0054-updating-the-agents.md)).

- **Agents update by themselves, if you want that.** *Agents and updates* has three choices: *Off*, *Tell me*
  (the default) and *By itself*; `lotsman agents --updates off|tell|auto` does the same. *By itself* installs
  a version that is at least a day old while the agent rests, not on a metered connection, a low battery or
  short memory. A version that does not answer is taken back at once and not tried again. The window says in
  one line what was updated. Claude Code updates itself, and what your distribution installed stays with it
  ([ADR 0054](docs/adr/0054-updating-the-agents.md)).

- **Choose which MCP servers new sessions start with.** Each server in Preferences → MCP servers has a switch
  "on in new sessions"; one tap leaves only Lotsman's own on ([ADR
  0052](docs/adr/0052-which-mcp-servers-a-session-starts-with.md)). Servers you already have stay on; one you
  add from now on is off until you switch it on. A session keeps the servers it had through restarts, *Start
  Over* and a move. In a running chat a server can be switched on or off from the next message. An agent can
  ask for one with `lotsman_mcp_request`, and a session it starts gets none it does not have itself without
  your yes. Preferences also lists the servers an agent starts from its own files. An older Lotsman does not
  read the new setting: restart the window and `lotsman listen` together after the update.
- **A server that is off in Lotsman stays off.** Agents also start MCP servers from files of their own
  (`.mcp.json`, also of a folder above, `~/.claude.json`, `opencode.json`, Pi's `mcp.json`), so one you had
  switched off could run all the same. Now your switch decides. For servers only the agent's files name there
  is one switch per agent in Preferences → MCP servers, "Start Its Own Servers Too"; it is on until you change
  it. Pi needs the current version of Lotsman's Pi extension for it
  ([ADR 0052](docs/adr/0052-which-mcp-servers-a-session-starts-with.md) point 8).
- **Subagents of every agent.** A subagent OpenCode starts by itself now shows like one of Claude: a running row with
  its name and what it does, also after the turn, and the chat counts as working. pi's subagent calls get a row
  too. How a subagent that ran in the background ended is a line in the transcript, for Claude as well
  ([ADR 0051](docs/adr/0051-subagents-of-every-agent.md)).
- **A subagent has a page of its own.** The subagents that OpenCode and Claude start stand in the sidebar under their
  chat, folded, with the mark *Subagent*. Opening one shows what it was asked to do and everything it did, while it
  runs and after a restart. You can answer its question and stop it there without stopping its chat; the header
  leads back. pi's subagents have no page, because pi sends nothing but the call
  ([ADR 0051](docs/adr/0051-subagents-of-every-agent.md)). Restart the window and `lotsman listen` together after the
  update.
- **You can write to an OpenCode subagent** on its page, while it works, after its end and after a restart. While it works, a
  message waits for the end; *Send now* puts it into the work. Claude lets nobody but the chat write to its subagents, so
  there *Write to its chat instead* opens the chat with the subagent named in the entry
  ([ADR 0051](docs/adr/0051-subagents-of-every-agent.md)). A paired device needs the right to start sessions.
- **Every interrupted session goes on.** After a restart, a crash or a reboot, Lotsman continues every
  session that was working, sub-sessions and hidden chats included, two at a time and the open one first.
  After quitting, the next start offers it: *Continue All*. The agents are told what happened and which
  related sessions go on too, and the end of a sub-session still reaches the one that started it. All of
  them start in Manual; one question asks whether those that ran in Auto may again, and *Always*, there or in
  Preferences, answers it for every later restart. *Stop All* ends it
  ([ADR 0045](docs/adr/0045-interrupted-sessions-go-on.md)). For the first restart from an older copy, name
  the sessions with `scripts/continue-after-restart.mjs`. Where `lotsman listen` runs the chats and was
  restarted too, the window goes on with them the same way; `listen` does so alone, in Manual, only when no
  window comes within 30 seconds.
- **"Send now" sends Claude's running script to the background.** The script goes on, Claude reads the message
  at once, and the transcript says so. It works for one command at a time, once that has really started (after
  about 3 seconds); otherwise the message waits as with every other agent. `LOTSMAN_CLAUDE_BACKGROUND=0` turns it off
  ([ADR 0037](docs/adr/0037-steer-a-running-turn.md), point 9).

- **Background scripts and watchers say what they are.** The strip over the entry tells a script, a watcher
  and a turn the agent started by itself apart, shows for how long each runs, and has a Stop for a script.
  The transcript says how a script ended and after how long, and why an agent goes on without a message
  from you, for example because a watcher reported something. A subagent's scripts are listed and stopped in
  the same place. The sidebar marks a chat whose agent only background work keeps running, and its menu can
  end that agent ([ADR 0016](docs/adr/0016-agent-tasks-and-air-extensions.md)).

- **Reset a chat to an earlier message.** A right click, a long press or the menu key on a message opens a
  menu with *Reset to here*: the message and everything after it go, its text comes back into the entry, and
  the chat goes on from there. It asks first and says how many messages go, which sessions keep running and
  that changed files stay changed. It works in a chat that rests too: the agent is started for it. On the first
  message it starts the chat over, and the old one stays in the list. Messages you had waiting are kept and
  marked *Not sent*. Where the agent
  cannot go back, the entry is there with the reason ([ADR 0044](docs/adr/0044-rewind-the-transcript.md)).
- **A memory limit per session.** Each agent runs with everything it starts in a systemd scope of its own,
  and all of them in one slice, so a runaway build or test run ends its own session and not the computer.
  The limits follow the device: 15.7 GB per session and 50.1 GB for all on a 62.7 GB desktop, 3 GB and 6 GB on
  an 8 GB phone. The chat says "Stopped because memory ran out" with the amount, and the next message starts
  the agent again. `lotsman status` shows the limits; `LOTSMAN_SESSION_LIMITS=0` turns them off. Needs
  systemd 254 or newer; in a Flatpak, and without a user manager, sessions run as before
  ([ADR 0047](docs/adr/0047-a-memory-limit-per-session.md)).
- **Lotsman reacts when the device runs short of memory.** Agents start no new sessions below 10 % available
  memory (1 GiB on a phone, as before); below 6 % idle agents end and come back with your next message; below
  3 %, when work waits for memory, the largest session is stopped. Its chat says so with the amount and offers
  **Continue**. If something else holds the memory, nothing is ended and the window says that. Works in a
  Flatpak too. `LOTSMAN_MEMORY_WATCH=0` turns it off
  ([ADR 0050](docs/adr/0050-reacting-when-memory-runs-low.md)).
- **Lotsman says what uses the memory.** When memory runs low, the banner names the main cause in one sentence
  ("181 copies of example use 21 GB"), and its button opens **Memory Use**, also in the main menu: the sessions, which
  you can open or whose idle agent you can end, the programs with their number of processes, and the last ten times
  memory ran low. Agents read the same with `lotsman_memory`. Only program names are kept, never a command line or a
  path ([ADR 0053](docs/adr/0053-finding-what-uses-the-memory.md)).
- **An agent can look for the cause of low memory.** *Memory Use* offers *Find the Cause*: a session of its own that
  gets the report, explains it and asks before every act; Auto and stored grants never answer in it. In Preferences it
  can start by itself, once per time and twice a day at most, or be switched off. Only Claude Code can do it today.
- **End what ended agents left behind.** *Memory Use* lists the processes that agents of this Lotsman started and that
  outlived them, and ends them after a confirmation. Other programs are never in that list
  ([ADR 0053](docs/adr/0053-finding-what-uses-the-memory.md)).
- **Going back to an earlier message, the mechanism.** `AgentSession.rewind` drops a message and everything
  after it from the agent's conversation and from the stored transcript, and takes back a model fallback the
  agent made by itself. A running turn and background work of that session are stopped; other sessions keep
  running. The send queue can hold the person's waiting messages back over a rewind, to be sent or dropped
  one by one, and still deliver what other sessions sent. Measured with `claude-agent-acp` 0.117.1 and 0.119.2. The dropped lines are kept in
  `<id>.rewound.jsonl` until the session is deleted. The hidden
  `lotsman rewind <id>` drives it without a window ([ADR 0044](docs/adr/0044-rewind-the-transcript.md)).
- **"Send now" joins the running turn.** Claude, opencode and pi take a message without being stopped, so
  the work of the turn is kept. The chat marks it *Added to the running turn*. While a script still runs,
  a line says that the agent reads the message afterwards and offers *Stop and send*. If the turn
  ends before the agent has read it, the chat says so and offers *Send again*. Agents without
  steering are interrupted as before; Enter still queues and Stop still stops
  ([ADR 0037](docs/adr/0037-steer-a-running-turn.md), [#322](https://github.com/JumpLink/lotsman/issues/322)).

- **Markdown answers drawn as what they are.** Tables were raw `| a | b |` text; they are a grid with a
  header and column alignment now, and one entry per row (`header: value`) where the columns do not fit,
  as on a phone. Code stands in a card with its language and a copy button and scrolls sideways instead
  of wrapping. Lists have a hanging indent, nesting and task boxes; headings have sizes; strikethrough,
  rules and nested quotes are drawn. *Copy answer* in an answer's caption gives its original Markdown.
  Only the last block of a streaming answer is redrawn: at the end of a 6,200-character answer a chunk
  costs 1.8 ms instead of 17 ms. A selection ends at its block. In `@lotsman/core`, `markdownBlocks`,
  `MarkdownDocument` and `inlineMarkup` replace `markdownToPango`.

- **`lotsman_quota`: an agent asks how much of an allowance is left.** Every session gets a read-only tool
  that lists, per agent and provider, each limit with percent used and left, reset time, and when it was
  seen: Claude's 5-hour and weekly limits from its adapter, OpenCode Go's rolling, weekly and monthly ones
  from opencode's own server, asked at most once a minute. What nobody reported is said to be unknown. A
  used-up limit is remembered across a restart; `lotsman_sessions_list` marks it and
  `lotsman_session_start` warns of it ([ADR 0046](docs/adr/0046-asking-for-the-allowance.md)).

- **"Another version of the adapter is installed" in running chats.** A chat keeps the adapter process it
  started with, and with it the old model list. After an adapter install or update in the window, or when
  the window comes to the front and finds an adapter changed on disk (at most once a minute), every chat
  whose agent started earlier says so, with *Restart agent*. That restarts only this chat's agent, loads
  the conversation again at once, and so offers the new models before the next message
  ([#433](https://github.com/JumpLink/lotsman/issues/433)).

- **Move a session to another device.** *Move to Device…* in a session's row menu picks a paired device
  that runs the same agent, lets the agent hand over first if you like, shows its report here, and the
  session goes on there. A device that lacks a right is listed greyed out with what to allow. The other
  device needs an open window and must allow this one to start sessions. **By default it does not ask**: with
  *Ask before a session is started* off, a session offered for a folder that device already works in moves
  there and its agent starts without a card. Turn the setting on to be asked there first; a folder it never
  worked in is asked about either way ([ADR 0040](docs/adr/0040-continuing-a-session-on-another-device.md)).
- **Adapter updates.** An ACP adapter behind the npm registry is now noticed and offered an update: an
  *Adapter updates* group on the new chat card with *Update…*, an `update available:` line in
  `lotsman agents`, and `lotsman agents --update <id>`. `claude-agent-acp` carries its own copy of the
  Claude Agent SDK, so new Claude models only show up once the adapter is updated; updating Claude Code
  alone is not enough. The registry is asked at most once a day, with package names only
  ([#433](https://github.com/JumpLink/lotsman/issues/433), ADR 0038 amendment).
- **Models and options before the first chat.** After the window is drawn, Lotsman asks each agent
  without a cached entry, or updated since, what it offers (`session/new`, no prompt), so the new chat
  card is filled and current ([ADR 0038](docs/adr/0038-the-persons-own-agents-first.md), amendment).
- **"Restart now" after an adapter install.** The dialog that says the adapter is installed now has
  *Restart now* and *Later*. Restart now does what `lotsman_restart` does (the open conversation and
  unsent text come back), so a new agent can be used without closing Lotsman by hand. A host that cannot
  restart itself keeps the single Close button.
- **Priel in the Intel macOS package**: the x86_64 zip now carries `libpriel` and its typelib from
  `@atoll-os/priel-darwin-x64` (Priel 0.0.2). Only the Windows build ships without Priel.
- **Pictures to another device's session while `lotsman listen` runs**: the window hands the file to
  `listen`, which holds the device link, instead of refusing it. Up to about 6 MiB per file; a larger
  one is refused before anything is sent.

### Changed

- **The power key's hold, F8 and `app.listen` talk to the main session**, whatever chat is on screen, and bring it to the
  front ([ADR 0061](docs/adr/0061-the-main-session-as-voice-assistant.md), slice 4). A conversation that is on in another
  chat keeps them. F9 and the microphone button of a chat still talk to that chat.
- **`lotsman_sessions_list` answers short** (#550, [ADR 0023](docs/adr/0023-session-tools-in-every-session.md)): 15
  sessions, first those that work, wait or failed, then the caller's own and the latest, and of an agent with more than
  12 models its default, those in use and a count. The rest is reached with `word`, `status`, `limit` and `skip`, and all
  models of one agent with `agent`. The same holds for archived sessions and for a paired device. With hundreds of
  sessions and models an answer was over 100,000 characters; it is now below 8 KB. A start with an unknown model of such
  an agent names the nearest ones instead of all.
- **A conversation is quicker and can be stopped by voice** ([ADR 0061](docs/adr/0061-the-main-session-as-voice-assistant.md)).
  "Stopp" and "Warte", said alone, are commands: "Stopp" silences the voice, and while Lotsman works it ends the turn;
  "Warte" keeps Lotsman silent for up to two minutes. "Nein, …" and "Ich meinte …" go to the agent at once instead of
  after the turn. Talking over the voice needs echo cancelling, as before. Lotsman listens again a quarter of a second
  after an answer instead of 2.4 s, answers half a second sooner, and says "Mmh…" only when an answer takes
  longer than a second. The second, larger speech model is no longer loaded in a conversation (about 900 MB).

- **Lotsman is written with a capital L** in the app, and the texts of the website, the package and *About* are short:
  an AI assistant that works with different providers, without how it works inside.

- **A host's `gate` is asked about every approval** ([ADR 0062](docs/adr/0062-a-hosts-limits-for-every-agent.md)), also
  one that Auto or an earlier "always" gives. Before, those went past it.

- **"Select text" on a touch screen opens the whole message on a sheet**, with a handle at both ends of the
  selection. In the chat a selection had none and never reached past its paragraph. Hold a word or tap it twice; the
  handles stay until you tap beside them, and *Copy* and *Select All* are buttons below the text.

- **Lotsman stays quick while agents build and test.** When the processor is full, agents and what they start wait
  before the window and other apps do. The example unit of `lotsman listen` now has a higher weight as well.

- **A chat keeps lines that could not be saved at once.** They were dropped when a write failed; now they are
  tried again for about half a minute, and one broken chat no longer costs the others their lines.

- **Lists of sessions no longer read the conversations.** With a paired device connected, every request for the
  list read the whole store, every few seconds, and stopped every chat for as long; the same for each session
  tool an agent called. Devices are also asked less often while nobody looks at the list.

- **A window nobody sees rests.** Behind the lock screen a window counted as shown, so it kept asking paired devices
  for their sessions and built every row of the list again whenever one of them had moved. A locked window is out of
  sight now, like a covered one; then no list is asked for, and all of them at once when you are back. A list that did
  not change is not sent again, only rows that look different are built again, and the device beacon no longer starts
  a program every five seconds. Questions, answers and notifications come as fast as before.

- **The session list says what a session does as a messenger does**: a badge on its picture, and *Working…* or
  *Waiting for you* in colour below the title. The turning spinner is gone, the title has its whole line, and a
  list with sessions at work no longer redraws the window all the time.

- **Agents of chats nobody looks at end again.** With `lotsman listen` running, every chat once opened, and every
  session an agent wrote to, kept its agent and its MCP servers until the next restart, up to 1 GB each. After ten
  minutes without work and without a viewer the agent ends now. The chat stays as it is, and the next message starts
  the agent again.

- **The debug log of the agents' traffic (`LOTSMAN_ACP_TRACE=1`) has a limit**: two files of 64 MB. It grew without
  end, and a file from before, larger than that, is deleted with the next line written.

- **A session that waits for a background script goes on after `lotsman listen` was restarted.** Only running turns
  were recorded, so one that had ended its turn to wait stood still: the script was gone and nothing woke it.

- **A chat opened or started from a paired device has this computer's MCP servers**, by the switches of the chat.
  It had none, Lotsman's own included, also when the window opened it later. When `lotsman listen` runs it, a
  server that needs the keyring or a sign-in is still left out.

- **One file per session.** Sessions move out of `sessions.json` into `sessions.d/`, a record file and an
  appended transcript per session ([ADR 0042](docs/adr/0042-one-file-per-session.md)). Writing a
  streamed line no longer rewrites every conversation: 0.2 ms instead of 416 ms on a copy of a 66 MB
  store. The move happens once, on the first start; the old file stays as `sessions.v1-backup.json`.
  Restart the window, `lotsman listen` and running agents together after the update: older Lotsman
  stops writing once the move is made.

- **A long conversation opens in steps.** The newest rows are drawn in the first frame and the rest of the
  window a few per frame after it, and so is each older page when you scroll back; it waits while the view
  moves, and the text you read stays where it is. All rows in one frame held the window up for up to half a
  second.
- **A chat that is not on screen draws nothing while its turn runs**; it catches up when you open it.
- **The first chat of a run no longer loads the speech engine** when reading aloud is off. The voice is
  looked for when the options sheet shows the *Read answers aloud* row.
- **Opening or switching a session reads one session, not all of them.** The window read and parsed every
  transcript of the store for each open, rename and naming, which grew with the store. At startup the
  store is now read once instead of twice.
- **Saving a running turn starts no process.** The store's lock was a hard link, and GJS has no call for
  one, so every save (once a second while a turn streams) ran `ln` and held up the window for it. The lock
  file is now created exclusively and written directly; an older Lotsman running beside it still respects
  it, and it respects theirs.

- The tests no longer leave folders behind: each run makes one temporary folder and removes it at the end.
  `LOTSMAN_KEEP_TEST_FILES=1` keeps it.
- Bumped gjsify to 0.64.75. Renaming and deleting files no longer goes through GNOME's file metadata service
  (`gvfsd-metadata`), which rewrote its whole database after each change and could make Lotsman wait.
- Bumped gjsify to 0.64.74. The message field without Priel grows when a narrower window wraps its text.
  The workaround for a lock released at the wrong moment is gone: gjsify now answers that case itself.

### Removed

- **The messenger.** The chat channel of `lotsman listen`, requests from the chat (`/ask`, `/run`,
  `/tasks`, `/status`), `lotsman messenger` and the two settings groups are gone; it is to be designed
  again on devices ([ADR 0041](docs/adr/0041-messenger-removed.md)). An older `settings.json` or
  `profiles.json` that names `messenger` stays valid and the entries are ignored. The files
  `messenger-cursor.json`, `messenger-refs.json` and `pending-requests.json` in the state directory are
  left in place; delete them if you like. A headless `lotsman listen` no longer takes `lotsman_run`
  requests; the window does.

### Fixed

- **More of the window speaks German**: what is said about privacy where a provider or a server of your own is
  added, how a login ends, when an agent cannot be reached, "Model" under a chat, and others. In a conversation the
  notice that a session is done, and a proposed session, are said in German too. CI now fails on a text of a window
  that nobody marked for translation (`dev/unmarked-texts.js`).
- **"Open questions" and the notification say what the agent wants in your language**: "The agent wants to run a
  command: Publish the website" instead of "Allow once: … kind: execute input: {…}". The words are those of the spoken
  question, and a paired device says them in its own language. How a question ended ("allowed once in the
  window") is in your language too. Where a question is answered without a card (a task's
  question, `lotsman questions`), every field of the call is still there in full, now one per line.
- **The window and the About dialog say "Lotsman"** with a capital letter, like the website and the app's entry.
- **An open chat with a session on another device goes on when the connection changes**
  ([ADR 0059](docs/adr/0059-devices-over-the-internet.md) §13), for example when a phone changes the network. It ended with
  "The session host went away." before. Frames that got lost are sent again. If none of that works within 30 s, the chat
  ends as before. It needs this version on both devices.
- **The main session is told when a session is done, also when its hidden chat was put away in the same instant.** Before,
  that notice was lost now and then.
- **When Lotsman dies unexpectedly, its sessions go on by themselves, also shortly after a restart**
  ([ADR 0045](docs/adr/0045-interrupted-sessions-go-on.md)). A session that had gone on after a requested restart
  counted as crashed already, so the first real crash left it standing still: once 19 of 20. Now only deaths count, and
  a turn that ends or 30 minutes of work start the count again. After a second death in a row sessions go on one at a
  time, and the one that is going on alone when Lotsman dies again stands still, not the others.
- **Sessions that stand still are shown.** One notice names them, with *Continue All* and *Dismiss*, and stays over
  restarts. Without a window `lotsman listen` sends a desktop notice.
- **An open window goes on with its sessions when `lotsman listen` ends.** It kept showing them as running and never
  connected to the next `listen`. It now says that they stand still, connects again and goes on with them; cards that
  nobody can answer any more go away.

- **Old temporary files and saved worktrees can be cleaned up while Goldwarden runs.** The password store lets nobody see
  what it has open, so everything counted as in use.

- **A test that hangs in a session no longer ends Lotsman.** `gjsify run`, which starts Lotsman, ends its program when the
  deadline in `GJSIFY_UNIT_HEARTBEAT` has passed. Agents inherited that variable, so a hanging test wrote the deadline.
- **The Flatpak installs and starts.** The file on the release page could not be installed (a Flatpak in one file cannot
  fetch opencode), and the app in it lacked two native libraries. opencode is part of the file now, about 95 MB, and every
  release installs and starts it before it is published.
- **The Flatpak speaks German.** Its translations went to an extension that a Flatpak in one file does not carry, and the
  app looked for them in the wrong place. The release checks it now, and builds opencode last, so that no other module
  strips it: a stripped opencode does not start.
- **The page for an API key is translated**, and the heading "Privacy" in the settings of the providers. They stayed
  English.
- **`lotsman_session_ask` waits for its answer.** The tool gave up after 10 s while the window waits up to 30 s for the
  turn, so a question that had arrived was reported as "No Lotsman window answered" and asked again. A call nobody
  answered now takes its request back and says that nothing was done, or that it was taken up and may still happen.
- **The window no longer grows for as long as it is open, and stands still less.** Every chat you had opened stayed in
  memory until Lotsman was closed, and so did every settings menu; the list kept the whole transcript of every session;
  and a row of the list cost so much to build that a few searches among 300 sessions took a gigabyte. A chat that is
  closed is now really gone, the list holds no transcripts, and its rows stay when only their time changes or a search
  ends.

- **Many agents no longer slow down the whole desktop through gvfs.** Each file an agent's programs renamed or deleted
  with GLib went to `gvfsd-metadata`, which held 10 GB and a full core after two days of test runs. Agents, their MCP
  servers and the shipped `lotsman listen` unit now start with `GIO_USE_VFS=local`; set the variable yourself to keep gvfs.

- **What a finger opens on the message field is above the line**: the bubble with *Paste* and the menu of a long press
  opened under a phone's keyboard, where only the arrow was to be seen.

- **A chat that went on elsewhere keeps its earlier turns after a reset.** Continued on another device, reset
  to an earlier message and moved once more, it lost everything before the first move. Files moved by an older
  Lotsman are mended when they are read.
- **A usage bar near its limit is in the warning colour**, as its figure is.
- **A used-up plan of Claude Code shows the limit banner**, with the time it ends when Claude names one.

- **Reading a long line aloud no longer holds up the window.** Many links that never end on one line took four
  times as long for twice the text (0.4 s for 96,000 characters); now it is a few milliseconds.
- **Auto and "Always in this chat" no longer answer for an OpenCode subagent.** Its question came under the chat's own
  session, so both could allow its edit without saying whose it was. It is now asked, with the subagent's name on the card. This also holds for one
  that was announced while another conversation was open.
- **A message to a session at work in `lotsman listen` is no longer lost** when the window has no chat open
  for it: it waits until the session is free, like in any other chat.
- **The model and effort you pick in a chat stay.** Lotsman ends the agent of a hidden, idle chat, and the
  next one started on the agent's own defaults, so *High* was *Medium* again after a while, after a restart
  and after an adapter update. The pick now belongs to the session and is set again before your next message
  goes out. An opened chat shows both settings before its agent runs, and a pick made then goes out with the
  next message. Two quick picks are sent one after the other instead of the second being lost, and a value
  the agent no longer offers is named. Picking the agent's *Default* forgets yours. The agent's own mode is
  never kept ([ADR 0049](docs/adr/0049-the-model-and-effort-of-a-session.md)).
- **Unusable fields in a session's record file are dropped on read again.** Since every session has its own
  file, a hand-edited name or mark was checked but still handed on.
- **The session list no longer loses its left edge.** A nested sub-session or one that waits for you asked for
  more width than the sidebar, or a phone, has. Such rows now shorten their text instead.
- **No lines are lost when two Lotsman processes save at once.** On GJS a lock released at the wrong moment
  was read as "permission denied", and that save was dropped.
- **Read-aloud named the pipes of some tables**: one column, no outer pipes, single dashes, a pipe inside a
  cell, a table in a quote. A line of thousands of `>` no longer stops it.
- **A chat opens again.** The stale-adapter notice added four `adapter*` ids to `chat.blp` but not to the
  hand-written `InternalChildren` in `chat.ts`, so `LotsmanChat` threw on construction and no conversation
  could be shown. The unit suite never builds the real template, so CI stayed green. A new check
  (`check:blueprint`, in CI) asserts every template child a `.blp` declares is listed in its consumer, so
  this class of drift fails the build instead of the window.
- **A message the model declined, and a model that was switched, are said in one line.** When a model's
  safeguards stop a message, the chat says "The model declined this message", offers another model and
  *Send again*, and links the page the agent names. The agent's explanation with its request ids opens on
  demand. When the agent moves the chat to another model by itself, a small "Now running on …" row says so
  instead of a block of quoted text. Other notes of Claude Code, such as an MCP server that did not start,
  are such rows too ([ADR 0043](docs/adr/0043-session-notices.md)). An agent that started a session through
  the session tools now hears `failed` with the kind (`refusal`, `usage-limit`, …) instead of `finished`.
- **A used-up usage limit is said, not swallowed.** When the provider refused a message in a chat that was
  not on screen, Lotsman shut the chat down and the warning went with it: only the person's own message was
  left. The failed turn now stays in the conversation with the agent's own reason and *Send again*, the
  warning is there again when the chat is opened, and the session list marks the session. The warning reads "Usage limit
  reached" with the day it ends ("in 15 days"), also from opencode's `retryAfterMs`. A turn that ends without
  any answer says so too.
- **A restart while sessions run now restarts.** `lotsman_restart` and *Restart now* closed the window the
  way the close button does, and with a session running that only hid it. The old process kept the app
  id, so the relaunched copy handed over to it and exited. Now a restart ends the process like Quit.
- **`lotsman agents` names an agent that only lacks its adapter**: Claude Code or Pi installed without
  `claude-agent-acp` / `pi-acp` shows `needs adapter` and the npm command that installs it, instead of
  "not found".
- **`lotsman_session_ask` waits for the turn its own question started.** Asking a session whose chat
  had to be reopened answered at once, with an empty reply, while the question was still running:
  the history the reopened agent replays counted as the new turn. The wait now looks for the turn
  that carries the question itself.

## 0.8.1 — 2026-12-25

### Fixed

- **The shipped opencode starts again.** Since 0.6 (opencode 2.1.4) Lotsman gave its own copy a blank `OPENCODE_DB`.
  opencode then took its data folder for the database file, closed that folder (`0600`) and ended at once, and so did
  every later start. The variable has a name now, and a folder that was closed is opened again.

## 0.8.0 — 2026-12-18

### Changed

- **The messenger channel assumes no curlew.** `channel.messenger` has no default command or tool names;
  an active `messenger` channel without a command is reported at start as a configuration problem.
  Curlew remains a documented example ([ADR 0008](docs/adr/0008-messenger-channel-as-mcp-contract.md)).

### Added

- **Priel in every Linux and macOS arm64 package**: the deb, rpm, AppImage, arm64 deb and the Apple
  Silicon zip now carry `libpriel` and its typelib from `@atoll-os/priel`. The deb and rpm require
  GTK 4.22 and libadwaita 1.9, so they no longer install on Debian trixie or Ubuntu 24.04. The
  Windows and Intel macOS builds ship without Priel and run as before.
- **Devices** ([ADR 0030](docs/adr/0030-devices.md)): `lotsman devices pair|list|rename|revoke|allow|deny`
  pairs another Lotsman instance and sets its rights (`view`, `reply`, `grant`, `start`, `files`). Pairing
  grants all of them; `deny` takes one away (this entry said "none" until 2026-12-25). Identity and device list live in the state directory, `0600`.
- **Images in a message** ([ADR 0028](docs/adr/0028-images-in-a-prompt.md)): a picture on the
  clipboard can be pasted into the message on both bars. By touch: hold a finger on the entry and
  choose "Paste image", or "Insert image from clipboard" in the options sheet. On a desktop: Ctrl+V,
  Shift+Insert or the context menu. "Attach image…" in the options sheet picks a file. Attached
  pictures are chips above the bar with a remove button, at most four per message. A picture is sent
  at up to 1568 px (PNG up to 1 MiB, JPEG beyond); the transcript keeps a 256 px preview and shows
  it above the message. An agent that does not accept images is not sent any, the chat says so and the text of the
  message returns to the entry. A picture above 40 megapixels is refused.
- **Start Over** ([ADR 0029](docs/adr/0029-starting-a-session-over.md)): the window menu and the row
  menu of the session list start a session over. A fresh conversation with the same agent, folder,
  model, effort and permission mode takes its place in the tree; the conversation so far stays in the
  list, a running turn is stopped, and text not yet sent stays in the entry. The main session keeps
  its role and the sessions it holds. An agent asks for it with `lotsman_session_reset`, for itself
  only, and may leave a short note for the fresh conversation.
- **Session info**: Preferences → Session info lists every MCP server the conversation runs with and,
  read from the server itself, the tools each one offers. Nothing is started until the page is on
  screen. At most two servers are connected at a time, each has 15 s for handshake and `tools/list`,
  and closing the dialog ends what is still running. A server that fails is one row saying whether it
  could not connect or did not answer in time; the reason is one tap away, with every configured
  value (env, headers, URL user, path and query, secret-looking arguments) removed from it.
- **Context limit** for Claude Code ([ADR 0020](docs/adr/0020-context-limit.md)): Preferences → Agent →
  Context limit (Agent default, 200k, 400k, or another value of at least 100k) is passed as
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW` when the agent starts. Saved per agent in `settings.json`
  (`contextLimits`). The chat on screen restarts its agent between turns to use it. The usage
  indicator then shows "X % free until auto-compact", and its popover lists the window and the
  compaction point.
- **Read aloud** ([ADR 0010](docs/adr/0010-conversation-mode.md), stage 1): the Conversation toggle in the composer
  row reads each finished sentence of an answer aloud. Off by default and remembered in `settings.json`
  (`readAloud`). The first switch-on explains the one-time voice download and its size, shows a progress
  that can be cancelled, and only then turns on. Without a usable engine the toggle is shown insensitive
  with the reason. Inline code, file paths and URLs are skipped along with code blocks and tool output.
  The engine is `@gjsify/speech-synthesis`: libspiel when the host has a Spiel provider, else Piper's
  German voice (Thorsten) through the `@gjsify/sherpa-tts-linux-<arch>` helper, x64 and arm64. Its
  63 MB voice is the one-time download. On a OnePlus 6T the first sentence starts about 3.4 s after
  the request (model load included) and synthesis runs at a real-time factor of about 0.18.
- `LOTSMAN_APP_SPEECH_VOICE=download|unavailable` dev hook for the first-use dialog and the insensitive toggle.
- **Rename a session** ([ADR 0019](docs/adr/0019-session-rename-is-local.md)): "Rename…" in a sidebar
  row's menu (right-click, or a long press on touch), in the header menu and on `F2`. The name is kept in
  lotsman's own record and wins over the agent's title; an empty name brings the agent's back.
- The agent's own session title (`session_info_update`) now labels the session where the first line of
  the prompt used to.

### Changed

- **A conversation keeps the message bar**: the bar is the same bar in every voice state: same
  height, same rounded shape, the options button, the action button in its place. The conversation's
  state ("Starting… just speak.", "Listening…", the words being heard, "Thinking… keep talking.",
  "Speaking…") stands where the placeholder stands, and the action button is the headset. The entry
  stays an entry: a tap puts the cursor there, typed text gets Send, also while the agent works
  (it is queued), and the empty entry has the headset again. The microphone stays open while typing,
  and what is said then is its own message. The level bar and the draining countdown bar are gone
  ([ADR 0010](docs/adr/0010-conversation-mode.md), point 10).
- **Voice button**: a tap starts a hands-free conversation and a tap on the headset ends it; a hold
  is push to talk. There is no mode to switch any more, and nothing listens after a restart. While
  the conversation model loads the bar says "Starting… just speak." A tap no longer
  flashes the recording look, the clock or the tick, also when opening the microphone stalls the
  window ([ADR 0010](docs/adr/0010-conversation-mode.md), point 7).
- **A dictation sends itself**: on release a "Transcribing…" message appears in the queue above the
  entry at once, the words fill it in, and after 4 s ("Sends in 3 s") it goes to the agent — or waits
  for the running turn like any queued message. A tap on it takes it into the entry to correct it,
  the × discards it. Every queued message can be taken back into the entry this way. "Send dictation
  automatically" in the bar's options (`dictationAutoSend`) turns it off; the text then lands in the
  entry as before ([ADR 0010](docs/adr/0010-conversation-mode.md), point 9).
- **Holding the voice button no longer moves it**: the recording time and "Transcribing…" stand in
  the entry where the placeholder was, not on a line under it that made the bar taller.
- **On a narrow window the composer row shows one settings button** instead of the model and
  permission-mode buttons. Its sheet lists the model, effort, permissions and further options, each
  opening the page the wide window's buttons open. A wide window keeps both text buttons.
- The composer buttons no longer repeat a word: the effort is left out while it is the agent's
  default, and the agent's own mode is left out when it has the same name as the permission mode
  ("Auto Auto").
- The chat no longer draws the `usage: …` and `title: …` lines as notes. The usage indicator above
  the composer and the chat header already show them; the session record and `lotsman sessions` keep
  both lines.
- Bumped gjsify to 0.64.72.

### Fixed

- **Pasting a picture, five follow-ups** ([ADR 0028](docs/adr/0028-images-in-a-prompt.md)). Ctrl+V
  pastes a picture on every keyboard layout, not only where that key types `v`. A message sent while
  its picture is still being read waits for it (up to 3 s) instead of leaving the picture to the next
  message. The pictures waiting in the queue and the entry are capped at 16 MiB together, with a
  sentence when a paste is refused. Pictures of a draft that is dropped on close or restart are named
  in the log. The clipboard probe binds the catalogue, so its German screenshots are German.
- `lotsman login` and `lotsman provider` end on their own on GJS. Before, a child process kept the main
  loop alive; the fix is in gjsify ([#2388](https://github.com/gjsify/gjsify/pull/2388)), so the
  forced `process.exit` after 50 ms is gone.
- A finished tool call no longer goes back to "Pending" or "Running". Claude Code can send a progress
  update for a background command after its result, and the row took that newer status. A call's
  status now only moves forward (pending, running, done or failed); a failure can still replace a
  "done".

## 0.7.0 — 2026-11-21

### Added

- **Push-to-talk dictation in the composer** ([ADR 0010](docs/adr/0010-conversation-mode.md)): hold <kbd>F9</kbd> or the
  microphone button to dictate, <kbd>Esc</kbd> cancels. The text lands in the composer and is never sent
  automatically. The app recognises speech locally with parakeet through `transcribe()` from gjsify 0.64.53.
- The Flatpak and the deb and rpm packages get the PulseAudio socket for microphone capture.

### Changed

- **GStreamer is now a hard dependency of the GUI.** CI installs it for tests, release, deb and rpm
  ([packaging](docs/packaging.md)).
- Bumped gjsify to 0.64.53.

## 0.6.0 — 2026-11-12

### Added

- **Voice text preparation in `@lotsman/core`** ([ADR 0009](docs/adr/0009-voice-as-a-surface.md)): `speakableText` (Markdown to plain text for a TTS), `sentenceChunker` (streamed deltas to whole sentences) and the `voice` policy (`any`, `local-only`, `off`) on profiles, narrowed with `narrowVoice`.
- **The chat reads the agent's answers aloud** (ADR 0009, points 11 and 12). `LotsmanChat` takes an
  optional `speech` engine — `{ synthesis, utterance }`, shaped like the W3C `speechSynthesis`, so a
  browser passes `window.speechSynthesis` and a GNOME app `@gjsify/speech-synthesis`; lotsman imports
  neither and bundles no engine. With it, the composer offers a **Conversation** toggle, and each
  finished sentence of a streamed answer is spoken as soon as it is complete, code and tables
  dropped. <kbd>Esc</kbd>, the next prompt, a cancelled turn and switching off all stop it at once.
  No `speech`, or a profile `voice` of `off`: no toggle (`chat.readAloudOffered`). The driver is
  `readAloud` in `@lotsman/core`, pure and tested on both runtimes against a fake.
  See [docs/embedding.md](docs/embedding.md#read-the-answers-aloud-speech).

### Changed

- **`lotsman serve` is now `lotsman listen`.** Breaking, no alias: update the `ExecStart` of a systemd unit (the example is
  now `data/lotsman-listen.service`). The action log moved from `serve.log` to `listen.log` in the state directory;
  an old `serve.log` stays where it is. The guide is [docs/listen.md](docs/listen.md).
- **Users moved to `users.json`, `tasks.json` is gone.** Users live in `$XDG_CONFIG_HOME/lotsman/users.json`
  (`LOTSMAN_USERS_FILE`), profiles in profiles.json, tasks in `tasks/<id>/SKILL.md`. With no users.json, a
  legacy tasks.json is copied once to users.json, profiles.json and the task directories, with one notice;
  it is never changed and not read afterwards. `listen` reads users and profiles at start (restart after
  editing) and the SKILL.md of a task on every run; the reloader is gone. A task no longer sets its own
  question limits, `notify`, `answerMcpServers`, channels or `messengerDetail`; the profile does.
- **`lotsman serve` only receives.** What was left of the task loop is gone: `runServeTask` (its work is
  `runTask`) and exports no host used (`ceilingReached`, `followUpPrompt`, `requestTask`, `userOf`,
  `actionOf`, `isReleased`, `toolOf`), and `emptyMcpToggles()` (use `NO_MCP_TOGGLES`). The startup line and
  the reload messages no longer count tasks. [docs/listen.md](docs/listen.md) describes the receive-only
  role, how tasks start instead (`lotsman run`, `/run`, an outside trigger).

### Added

- **Profiles are Lotsman's own concept** (ADR 0007, step 1–3). A standalone `Profile` with its own
  `profiles.json` (agent, model, `configOptions`, `mcpServers`, `preamble`, `rights`, `data`) is shared by
  `lotsman serve`, requests from the chat and, exported as `resolveProfile`, the widget and `runJob` hosts.
  An existing tasks.json with `profiles` is migrated to profiles.json once, with one notice; tasks.json is
  never changed and keeps working. See [docs/profiles.md](docs/profiles.md).
- **Tasks run on demand** (ADR 0007, items 4–11). `runTask(id, params, deps)` in `@lotsman/core`, tasks as
  `tasks/<id>/SKILL.md`, a one-shot migration of `tasks.json`, `lotsman run`, `lotsman tasks`, `lotsman status`
  and the chat commands `/run`, `/tasks`, `/status`. See [docs/tasks.md](docs/tasks.md).

- **MCP server toggles in the widget.** One toggle per MCP server in the composer config row; a change
  applies from the next turn via ACP `session/resume` and is disabled when the agent lacks that
  capability. The widget accepts a resolved `profile` besides `mcpServers`. Boolean agent config
  options now show as switches, and Lotsman advertises the `boolean` config-option capability. See
  [docs/profiles.md](docs/profiles.md).

- **Messenger contract** (ADR 0008, phase 5b). Lotsman sends Markdown and the messenger server renders,
  splits and strips quotes; the optional `messaging_capabilities` tool (setting `capabilitiesTool`)
  is negotiated per connection, and an older server gets plain text with one notice. Receiving sits
  behind the `MessageSource` seam (long-poll today). Needs Curlew 0.2.0 for the full behaviour. See
  [docs/messenger-contract.md](docs/messenger-contract.md).

### Removed

- **Local messenger rendering.** `xmpp-style.ts` (XEP-0393 renderer, image splitting, Curlew
  constants) and the local `stripQuote` are gone; the server does this now.
- **Time-based scheduling in `lotsman serve`.** The `schedule` task key, the scheduler loop, `serve --once`
  and the due-time bookkeeping are gone; `serve` now only answers chat requests and handles questions.
  An old `schedule` key in `tasks.json` is ignored with one notice per task. `precheck` stays in the
  schema, unused. Running a task on demand (`lotsman run`) is planned.

### Changed

- **Toolchain:** gjsify 0.54.0 → 0.64.11 (also the committed `build-aux/gjsify.gjs.mjs` and the offline
  Flatpak sources), `@girs/*` 5.5.0, oxlint 1.89, oxfmt 0.74, `@modelcontextprotocol/sdk` 1.32.2.
- **Bundled opencode 2.0.22 → 2.1.4.**

### Fixed

- The Flatpak manifest's source tag is `v0.5.0` in `package.json` too, so regenerating it no longer
  builds the 0.4.0 sources.

## 0.5.0 — 2026-10-22

### Added

- **A per-user install of the pinned agent.** `lotsman agents --install [id]` downloads the catalog's pinned
  opencode into `<data dir>/agent-binaries/`, after asking (`--yes` skips the question). Size and sha256 are
  checked before anything is unpacked; the copy then counts as the bundled one, between the shipped copy
  and the person's own install. `@lotsman/core` exports `installAgent`, `effectiveCatalog` and friends for
  host apps. See [ADR 0006](docs/adr/0006-per-user-agent-install.md).

## 0.4.0 — 2026-10-22

### Added

- **Tools the embedding host confirms itself.** `hostTools.hostConfirmed` marks a tool by name or kind,
  and lotsman then never approves it through `session/request_permission` — not from its own dialog, not
  from an "always allow", not from a grant given earlier in the session. The host's `confirmTool` shows
  its own dialog (a PIN, a signature) and a `true` is worth one call: what goes on the wire is the
  agent's own `allow_once`. Everything else — `false`, a throw, no callback — is a decline. See
  [docs/embedding.md](docs/embedding.md#tools-you-confirm-yourself).

- **An "always allow" that ends with the conversation.** With `hostTools.alwaysAllow: 'session'` an
  "Always allow" press is sent to the agent as its narrower `allow_once` and remembered by lotsman itself,
  in memory and keyed by the ACP session id, so it is written nowhere and a new conversation asks again.
  Where the agent offers no `allow_once`, the button is withdrawn rather than shown as a promise lotsman
  cannot keep that narrow.

- **The provider settings and the onboarding page are mountable by a host.**
  `createProviderSettingsPage` and `createOnboardingPage` (plus `probeConnections`) are exported from
  `@lotsman/widget`, for an app with its own preferences dialog and its own welcome screen. Both are the
  pages lotsman builds for itself — the same provider file, the same private login server, the same
  `modelPolicy` — and `createOnboardingPage` returns `null` where `onboardingView` says the ordinary chat
  is the right page. See [docs/embedding.md](docs/embedding.md#mount-the-two-pages-yourself).

- **Reply to the question's message in the chat.** A messenger reply (XEP-0461) binds the answer to
  the question that message carried, ahead of the one-open-question guess; the quote fallback is dropped.
  Needs a Curlew that returns `replyToId`. See [docs/listen.md](docs/listen.md#reply-to-the-questions-message).

- **Translations.** The app, the widget, the CLI and the notifications are translated with gettext
  (English msgids, German catalogue). Two domains: `eu.jumplink.Lotsman` (app) and `lotsman` (widget and core).
  Hosts compile the shipped `.po` files themselves; see [docs/i18n.md](docs/i18n.md) and
  [docs/embedding.md](docs/embedding.md#translations).

- **`person_needed`: a running task can ask for you.** A task with `personNeeded: {enabled}` tells you
  that only you can go on (a login, a code, an approval), waits, and continues on `done` or on a code you
  reply with. No reply in time leaves a deferred open question in `lotsman questions`. The code never
  reaches the store, the log or a transcript, and a task that may receive one is refused on a free model.
  The wait is a setting (Preferences, `--person-needed-minutes`). See `docs/listen.md`.

- **A warning while a free model is in use.** A card above the composer says that free-model providers
  may store what is sent and train on it, so it is not for tax or client data. Closing it holds for that
  model in that conversation; it comes back for another free model and in the next conversation.

### Fixed

- **A never-run `at` task now starts.** The schedule measured "after now" on every tick, so the candidate
  time slipped past just as it arrived and the task moved to tomorrow forever. `serve` now fixes a task's
  baseline when it first sees it (start or reload) and runs it at the first matching time after that.

### Changed

- **The fallback note names no CLI command unless the caller supplies one.** `resolveAgent` and
  `ResolveContext` take an optional `remedy`; only the lotsman CLI passes ``choose again with `lotsman agents --use` ``,
  so a host app such as an embedded chat pane no longer tells people to run a command that cannot run there.
- **Free models are detected, not listed.** `isFreeModel` is a rule over the id (`-free` suffix plus
  `opencode/big-pickle`); `packages/core/data/free-models.json` and its exports (`FREE_MODELS`,
  `FREE_MODEL_IDS`, `FreeModelList`) are gone, and no model is called zero-retention any more.
  `freeModelFirst` keeps the agent's order in both groups.

- **Chat messages are styled for XMPP and carry images.** The messenger channel turns the agent's Markdown
  into XEP-0393 styling (`*bold*`, `_italic_`, `• ` lists, `text: url` links) and sends a standalone
  `![alt](https://…)` line as its own image message (curlew's `send_message` `image_url`), in order, at most
  8 per message. A server without `image_url` gets the plain link.
- **The bundled opencode is the default agent; your own is an opt-in.** With no `agent` setting, lotsman
  now starts the shipped opencode (own isolated config and login) and falls back to an opencode on your
  `PATH` only where no copy is bundled, such as a dev checkout. Other people configure the shipped
  copy; your own global opencode is never picked up unasked. To keep using it, choose **Your own opencode
  (global configuration)** in Preferences or run `lotsman agents --use opencode:host`. A setting that
  names something unavailable now falls back to the same default. Sessions recorded on your own
  opencode still resume on it. Preferences lists the bundled copy first, marked *recommended*.

## 0.3.0 — 2026-10-11

First release published by CI with provenance: the app and the four libraries share this version.

### Added

- **Answering from the desktop.** A `lotsman serve` question's notification gets an **Answer…** button
  and, for a permission, **Allow once** / **Decline**, when the notification server shows actions.
  `lotsman answer <id>` without text (or with `--dialog`) opens an answer window. The setting
  `channel.desktop.mode` (`notification` | `dialog`, also in Preferences) can open the window
  right away instead. See [docs/listen.md](docs/listen.md#answering-from-the-desktop).
- **Answering over a messenger** (#57). `lotsman serve` reaches its person through an MCP server
  (curlew by default); lotsman itself speaks no XMPP. Settings `channel.active` and
  `channel.messenger` (also in Preferences). The first answer wins across desktop and messenger,
  and `parseAnswer` also reads `allow` / `decline` / `deny`.
- **Structured tool calls in the transcript** (#43). Each tool line now also stores `tool`: ACP kind,
  title, status, the input up to 8 KiB (`rawInputOmitted` above that) and `mcp`, the MCP tools the
  call reached (opencode's code-mode report, or a reading of the code while it runs). `text` is
  unchanged, and older files read as before. `ToolItem.call` folds a call across its lines;
  `mcpCallsOf` and `fitsInputCap` are exported from `@lotsman/core`.
- **`LotsmanChatOptions.toolPresenter`**: a host draws its own MCP calls with its own title, subtitle
  and icon. The status stays the agent's; a presenter that throws falls back to lotsman's row.
- **Host entries**: `LotsmanChat.appendHostItem({type, text, data?, icon?})` (core:
  `AgentSession.appendHostEntry`) records a line of kind `host` in the open conversation. It
  rejects without an `appendTurns`, and for `data` that is not JSON or over the 8 KiB cap. A line
  of a kind this lotsman does not know shows as a note instead of breaking the transcript.
  **Downgrade limit:** lotsman versions before this one crash when resuming a session that contains a
  `host` line.
- **Custom providers** (#17): local models (Ollama, LM Studio, llama.cpp, vLLM presets) and any
  OpenAI-compatible endpoint for the bundled opencode, via `lotsman provider list|add|remove` and
  `@lotsman/core` (`planCustomProvider`, `checkEndpoint`, `createProviderApi`, `withProvider`, …).
  lotsman writes its own `lotsman-providers.json` through `OPENCODE_CONFIG`; keys go only to opencode's
  `connect/key`. https and loopback are accepted, LAN http needs `--allow-lan`, anything else is
  refused, and a catalog id is never shadowed. A keyless local provider counts as connected for the
  onboarding. See [docs/custom-providers.md](docs/custom-providers.md).
- **Provider settings page** (#45, `@lotsman/widget`): `LotsmanChat.providerSettingsPage()` and
  `openProviderSettings()` list connected providers (connect, log out), custom providers and the
  privacy notes; lotsman's preferences gain it as the `providers` page. The host option
  `allowCustomProviders` (default off) enables add and remove; a `modelPolicy` also filters the login
  dialog (`providerOffered`). The logic is core's `ProviderSettingsController`.
- **Headless jobs** (`@lotsman/core`): `runJob<T>` runs one prompt with no widget and returns your
  `parse`d JSON value or a typed `JobError`. One agent per job, a required `modelPolicy`, every
  permission declined by default, timeout and abort as cancel-then-close, nothing persisted
  ([ADR 0004](docs/adr/0004-headless-job-api.md)).

## 0.2.0 — 2026-10-11

Libraries only: `@lotsman/{acp,session,core,widget}@0.2.0` were published to npm by hand from c0839df. The app was
never released as 0.2.0; its first release is 0.3.0, which also carries everything listed under 0.3.0.

### Added

- **The libraries are on npm.** `@lotsman/acp`, `@lotsman/session`, `@lotsman/core` and `@lotsman/widget`
  (LGPL-3.0-or-later) are published to npm (by hand, without provenance). They ship TypeScript sources, the `.blp` templates and the data JSON; see
  [docs/releasing.md](docs/releasing.md). The `@girs/*` packages are peers of the widget.
- **`@lotsman/widget`**, the embeddable chat (`LotsmanChat`), with the host's `mcpServers`, its own
  permission gate and an onboarding page for a host without an agent.
- **Host model policy** (`@lotsman/core`): a host narrows which models a chat may use
  (`allowOnlyProviders`, `denyFreeHostedModels`), and the widget takes it.
- **Flatpak module generator** (`@lotsman/core`): the module that bundles the agent is generated from
  `bundled-agents.json` instead of written by hand.
- **`lotsman serve` precheck.** A task can have `precheck: {profile?, prompt | promptFile}`: a cheap
  read-only turn whose last line is `WORK` or `NOTHING`. Only `WORK` starts the real run, and
  `NOTHING` is recorded as outcome `nothing`.
- **`SERVE_CONFIG_SCHEMA`** (`@lotsman/core`): the task file as a JSON Schema with a title and a
  description on every field. The parser takes its allowed keys from it.

### Changed

- **`lotsman serve`: the model is optional** on every profile. Without one, the agent's default
  applies. A private profile on a free model is a note at start, no longer an error (ADR 0002 §5,
  amended).
- **The login offers xAI** (Grok, including the "SuperGrok Subscription" device login), under
  **Other**. The exclusion list in `login-providers.json` stays, now empty.

- **The project is now called lotsman** (German for the pilot who comes aboard a ship and steers it
  through unfamiliar water). Everything up to and including 0.1.1 was released as **Kurier**; the
  rename happened before the first npm publish, so no published package name changes:
  - npm packages `@kurier/{acp,session,core,widget}` → `@lotsman/{acp,session,core,widget}`
  - the command and the binary `kurier` → `lotsman`
  - the application id `eu.jumplink.Kurier` → `eu.jumplink.Lotsman`. The metainfo carries
    `<provides>` and `<replaces>` for the old id, so an installed Kurier is upgraded rather than
    duplicated.
  - the data and config directories `$XDG_DATA_HOME/kurier` and `$XDG_CONFIG_HOME/kurier` →
    `.../lotsman`. Each one is renamed **once** on startup when the new name is free; two
    directories are never merged, and a move that fails leaves lotsman on the old directory and
    says so.
  - every environment knob `KURIER_*` → `LOTSMAN_*`. The old spelling is still read as a fallback —
    the new name wins when both are set.
  - the development hooks `KU_APP_*` / `KU_STANDIN_*` → `LOTSMAN_APP_*` / `LOTSMAN_STANDIN_*`, with
    no fallback: those are for working on lotsman, not for using it.

## 0.1.1 — 2026-10-10

Released as **Kurier**. The first release with installable packages: login to a model provider
from the app, a Flatpak that brings its own copy of opencode, a distinct message for an account
without credit, Windows and macOS fixes, and packages for `.deb`, `.rpm`, AppImage, macOS,
Windows and Flatpak (all unsigned).

## 0.1.0 — 2026-10-01

Released as **Kurier**. The first release: the session list, one real agent turn with streaming
and Stop, the permission dialog, and the agent resolution that prefers your own opencode over the
bundled copy.
