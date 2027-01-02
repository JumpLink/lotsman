# 61. The main session as a voice assistant

- Status: **Proposed**
- Date: 2026-12-25
- Amended: 2026-12-25, the same voice in a host app (point 8); slices 1 to 3 built. 2026-12-26, the page (point 7,
  slice 4) built. 2027-01-02, the fast model (point 1.2, slice 5) built
- Deciders: Pascal Garber
- Related: [ADR 0021](0021-the-main-session.md) (the main session; its follow-up 1 is answered here, points 4 and 10
  are narrowed), [ADR 0010](0010-conversation-mode.md) and [0009](0009-voice-as-a-surface.md) (conversation),
  [ADR 0011](0011-language-first-commands-as-shortcuts.md) (confirmation),
  [ADR 0020](0020-context-limit.md) and [0029](0029-starting-a-session-over.md) (context, starting over),
  [ADR 0001](0001-lotsman-as-an-embeddable-widget.md) and [0062](0062-a-hosts-limits-for-every-agent.md) (host apps),
  [ADR 0030](0030-devices.md), [0040](0040-continuing-a-session-on-another-device.md) and
  [0059](0059-devices-over-the-internet.md) (devices), [where we stand](../voice/assistant-baseline.md),
  [the layout](../design/assistant.md)

## Context

The person wants to talk with the main session as with ChatGPT's voice mode or Sprechstunde: start and watch other
sessions, at the PC and on the way. ADR 0010 built the conversation and ADR 0021 the main session. They do not yet make
an assistant together. Measured ([baseline](../voice/assistant-baseline.md)):

- From the last word to the first sentence of the answer pass 3.4 s **without any agent time**. The budget is 2.5 s.
- "Stopp" and "Warte mal" do not stop the voice.
- Questions of agents are not spoken, "ja" does not answer them, and long work is silent.

ChatGPT's voice mode now listens and speaks at the same time and hands long work to stronger models while the talk goes
on. That is OpenAI's own description ([1], [2]), not something we tested.

## Decision

**A small, fast model talks. Strong agents work in sessions of their own. Everything that must be reliable (questions,
notices, "Stopp") is done by Lotsman itself, without a model.**

Points marked **(P)** are the person's choice; the text gives the recommendation.

### 1. What it does

1. **It starts, steers, watches and sums up sessions, answers questions, and reminds.** All but reminding exists as
   tools (ADR 0021, point 3). Work of more than one step goes to a session.
2. **The main session has a model of its own, a fast one (P).** Lotsman proposes one when the voice assistant is set up
   and never changes it by itself. Target: 2.5 s from the last word to the first sentence, at the median.
   Built so: the question comes when a conversation starts, and in a fresh chat too ([ADR 0069](0069-a-conversation-through-hosted-speech.md),
   point 9).
3. **While it waits it says little.** Nothing for the first 2.5 s. Then a short phrase such as "Lass mich sehen.", after
   8 s one such as "Einen Moment.", after 20 s once "Ich bin noch dran." Then nothing. The progress of a session is
   spoken only when asked for.
   Built so: each phrase once per turn, the last one also after the agent has begun to answer and then fell silent.
   Each is chosen from three, never the one said last, and the short one never comes in two turns running. The first
   word of the answer cancels the first two, so none of them starts while the answer is being fetched from a voice service.
   **Changed on 2027-01-02.** It was "Mmh…" after one second, and "Einen Moment." after four. In real conversations
   most answers take longer than a second, so nearly every one began with the same "Mmh…". It came from Lotsman alone:
   the documentation of ElevenLabs and Mistral does not say that a voice adds one by itself, and the agent is told to
   begin with the answer.
   **"Filler words while waiting" in Preferences switches them off** on this device; the choice can be copied to another
   one ([ADR 0070](0070-copying-settings-to-another-device.md)). The sentence after 20 s stays: whoever listens without looking cannot tell long work from a
   breakdown, so it is news and no filler.
4. **Reminders** are a local list with a time and a sentence, made by a tool, shown and deletable in the app. Lotsman
   must be running; one that was missed is told at the next start.

### 2. When it speaks up by itself

1. **In a conversation**, "‹title› ist fertig", "… ist gescheitert" and "… wartet auf dich" are fixed sentences spoken
   by Lotsman in the next pause, several as one. They never cut into the person's words. The agent gets the notice too,
   but the person does not wait for its turn.
   Built so: a pause is when nobody speaks, no question waits for its answer and the answer of the agent has rested for
   1.5 s. The agent's own turn about the notice waits until the sentence is said, and no longer reports a question that
   has been answered meanwhile. A title that cannot be said (point 3.3) becomes "Eine Sitzung ist fertig".
2. **After a conversation** Lotsman stays silent and shows a notification, as today, with **one exception (P)**: a
   notice it promised ("Ich sage dir Bescheid") is spoken once. Recommended, because the microphone closes after 30 s of
   silence and most work takes longer.
   Built, **off until the person has answered this (P)**: *Auch danach Bescheid sagen* in the preferences. Promised is
   every session that still worked for this conversation when it ended. There was no notification for a session on the
   same computer, unlike written here before; there is one now for these, and none while the window is in use.
3. **That exception never applies** at night (22 to 7 o'clock, adjustable), with Do Not Disturb on, or on a locked
   device without a headset. Then it is a notification; on a locked screen without content.
   Built stricter: never on a locked device, since nothing recognises a headset yet (slice 8). Do Not Disturb is read
   from GNOME; where it cannot be read, as in the Flatpak, it counts as on.
4. **In company:** a switch *Text only* on the page. Lotsman listens and answers in writing. Text from a `private`
   profile is read aloud only in a conversation the person started.
   Built as a row in the options sheet of the chat, which the page leads to. It silences notices, questions and waiting phrases too, and
   a "ja" is then a message, for no question was said.
5. **Lotsman never opens the microphone by itself**, not after a notice and not for a question.

### 3. Interrupting, and closed answers

1. **A few words are commands, not messages**, and Lotsman handles them at once, without the agent:

   | Word | While it speaks | While it works |
   |---|---|---|
   | "Stopp", "Halt", "Ruhe" | silent, listens | stops the main session's turn, like the Stop button; other sessions go on |
   | "Warte", "Moment" | silent, waits up to 2 minutes | the same; the work goes on |

   They count only as the whole utterance, and need neither the 300 ms of voice nor the long pause of a sentence.
   Built so: over the voice, "Stopp" only silences it and a second one ends the turn, like Esc. With nothing to stop it
   is a message, it may be an answer. In half duplex the microphone is closed while Lotsman speaks: there only a tap
   stops it. **A command word that Lotsman says itself counts for nobody**, while the voice runs and 0.7 s after it.
2. **A correction goes ahead.** An utterance that starts with "nein", "halt" or "ich meinte" during a turn is sent now
   (ADR 0010, "Send now"); others wait in the queue.
3. **A question is spoken by Lotsman from a fixed template** (ADR 0021, point 4). Only "ja" or "nein" as the whole
   utterance counts, and only if it **began after the question was spoken**: the echo must not answer. After two unclear
   answers the question stays on screen and Lotsman says so.
   Built so: the first question ("Darf der Agent greeting.ts in src ändern?") contains neither word. Only the second one
   adds "Sag bitte ja oder nein", and then an answer counts from 0.7 s after it. A question that was cut off, or that the
   voice could not say, counts as not asked. **Once anything else was read aloud after it**, "ja" is a message and the
   question is said again, at most three times. Once Lotsman has left it to the screen, no word answers it any more.
   **A question of another session** that works for this one follows the same rules: "Die Sitzung Tests hat eine Frage.
   Darf dort im Ordner lotsman geändert werden: greeting.ts?" The title comes from a model, so it must not pass for the
   question. It stands in a sentence of its own, and what is heard last is Lotsman's own full question with the folder.
   A title is said only with at most six words of Latin letters and digits, without a word that asks, allows or answers,
   and only if no other session sounds the same. Otherwise Lotsman says "Eine andere Sitzung wartet auf dich. Das geht
   nur mit einem Tipp", and neither "ja" nor "nein" counts. **What remains:** a title can still be untrue about what its
   session does. So the "ja" is for the named file or command, never for the title.
4. **"Ja" grants this one request, once. Never by voice:** "always", Auto or a bypass mode, a new root folder, switching
   on an MCP server, sign-ins and accounts, pairing and device rights, deleting anything. Lotsman says "Das geht nur mit
   einem Tipp" and shows it. This narrows ADR 0021, point 4: a start in Auto or in a bypass mode needs a tap.
   Built as a list of what **may** go by voice, everything else needs a tap: reading or changing named files inside the
   chat's folder, none of them hidden; a command of at most 60 characters without shell signs, single-letter switches,
   words a voice swallows (`.`, `--`, `.env`, `../`) or words like `rm`, `clean`, `checkout`, `push`, `sudo`; opening a
   plain https address. **What the voice cannot say in full, it cannot allow.** That list of words is a help, not a
   proof: `npm test` runs whatever the project says. "Nein" declines everywhere except where the host or the agent asks
   its own question.
   **A proposed start** is said with title, folder, agent and model, and "ja" starts it only in Manual, in a folder the
   person already works in, without servers the asking session lacks and without a worktree. The first message is not
   said, it is on the card: what it leads to is asked about in the new session. Every other start needs a tap.
5. **On a locked phone** a conversation reads and tells only (ADR 0021, point 10). **One change (P):** a conversation
   begun on the unlocked phone keeps its rights until it ends, or a phone in the pocket could start nothing.

### 4. At the PC and on the way

1. **One assistant, on one device.** The person picks which device's main session is theirs, normally the PC. The phone
   shows that one.
2. **The phone hears and speaks itself; only text crosses.** Audio never travels between devices. This fits a bad
   connection, keeps the voice on the phone and needs no new channel: another device's chat already uses the phone's
   voice parts. This was read in the code, not tried.
3. **What works when:** at home, or through a VPN, with the pairing of today. Elsewhere it needs the relay of ADR 0059,
   which is not built **(P)**.
4. **When the connection breaks**, Lotsman says so once. What was said stays visible as "nicht gesendet". It goes out by
   itself if the connection is back within 2 minutes in the same conversation, later only by a tap: an old order must
   not surprise anybody.
5. **Going on elsewhere** is opening the same chat on the other device. Moving a session (ADR 0040) is needed only when
   the PC is switched off.
6. **Headset button:** a press does what a tap on the control does. The way there is to appear as a media player
   (MPRIS), which the desktop sends the button to. Assumed for GNOME and Phosh, not tested. A Bluetooth headset with an
   open microphone usually sounds worse; that is to be measured too.

### 5. Speech in and out

| | Local (default) | Server, chosen per device (ADR 0022) |
|---|---|---|
| Hearing | 162 MB, 1.7 s to the end of a turn; phone: 332 MB, about 6 s to load (ADR 0010) | Mistral realtime: $0.008 a minute, under 0.5 s claimed ([3]) |
| Voice | Piper Thorsten: 0.1 to 0.5 s a sentence | Mistral: $13 per million characters ([3]); or Pocket on a computer of one's own, about 0.2 s claimed ([4]) |
| Privacy | nothing leaves the device | the provider hears every word |
| Battery | not measured | not measured |

1. **Local stays the default on every device.** Off by default, a mark whenever the microphone is open, and a local-only
   profile never reaches a server: unchanged.
2. **No second hearing (P).** ADR 0010 measured it as worse and slower and says it is not built, but the app does it
   since 2026-12-11 (`2cb1e458`). The new measurement agrees with the ADR. It is switched off (slice 1).
3. **The recogniser stays loaded for the whole conversation**, and the voice is started with the microphone.
4. **The voice stays Thorsten (P)** until a listening test with Pocket's German voice, which needs more memory. Piper's
   German voices have an unclear licence for commercial use.
5. **Speech-native models are not built now.** They would hear and speak instead of our loop:

   | Model | Price, looked up 2026-12-25 |
   |---|---|
   | OpenAI GPT-Live 1.2 | $0.05 a minute, $0.02 on standby ([5]) |
   | Google Gemini Live | about $0.005 a minute in, $0.018 out ([6]) |
   | Kyutai Moshi (open) | wants a 24 GB graphics card, no German stated ([7]) |

   They interrupt better, but the voice always leaves the device, and the model would be a second agent beside ACP with
   its own tools and its own gate. If one comes, then as an option per profile, off, and never for local-only.

### 6. What it remembers

1. **A new day starts a new conversation.** The first words after a night, or after 4 hours of silence, start the main
   session over (ADR 0029) with a short note: open sessions, open questions, reminders. At most 2,000 characters. The
   old conversation stays in the list.
2. **A notebook (P):** one text file of at most 4,000 characters with lasting facts ("Berichte immer auf Deutsch"). It
   changes only when the person says so ("merk dir …"), each change is shown, and the person can edit or empty it.
   Nothing from a `private` session goes in. It is never in a repository.
3. **The context limit of ADR 0020 is the safety net**, not the plan. Each day starts with about 6,000 characters plus
   the role. What a long day costs is to be measured with the chosen model.

### 7. The page

The main session gets a page of its own: **the direction *calm***. One control for talking in the thumb's reach, the
last exchange in large type, the sessions with their state, typing and all chats one tap away. The control never moves,
says in words what a tap does, and a tap always does the one likely thing: talk, interrupt, or end. Pictures, the second
direction and the measurements: [the layout](../design/assistant.md) **(P)**.

**Built in this direction on 2026-12-26, but not chosen by the person.** The session that runs this work decided it, so
that the page can be judged in use. It is easy to turn back: the chat as it was is one tap away and complete, Lotsman
opens the main session with the one used last, and no data and no session depends on the page. Without a voice the page
is for writing, the last exchange and the sessions, with one offer to set up speaking. A proposed start stands on the
page as a question and no longer takes the screen or ends the conversation.

### 8. In a host app

Lotsman stays a widget other apps embed, first of all a bookkeeping app with tax data. Such an app has **one
conversation in a side panel** of 320 to 360 px, tools of its own, a confirmation of its own for some of them, and
perhaps no voice at all.

1. **What a host gets, and what is Lotsman's own:**

   | Part | Where | In a host app |
   |---|---|---|
   | The loop: end of turn, command words, interrupting, echo, waiting phrases, spoken questions | `@lotsman/core` | yes, with the voice |
   | The talk view: control, last exchange in large type, typing | `@lotsman/widget` | yes, when the host switches it on |
   | Microphone, recogniser, voice, their downloads | `app/` today, a package of its own later | yes, if the host adds the package |
   | Main session, session tools and list, notices, promised notices, night | `app/` | no |
   | Notebook, reminders, the start of a day, devices, headset button | `app/` | no |

   Lotsman's page (point 7) is the widget's talk view with the app's parts around it, not a second one.
2. **The talk view is one new, optional setting of `LotsmanChat`, off by default.** It is another face of the same
   chat: one button leads to the text and back. It needs `conversation`; without that it is not offered. The host can
   put a widget of its own under the words, where Lotsman's page has the sessions. Nothing in the present options
   changes, and a host that sets nothing new sees nothing new.
3. **The engines become an LGPL package**, for example `@lotsman/voice`, when the first host wants them. Today they are
   about 900 lines in the AGPL app, so a host with another licence would have to write them again. The widget never
   imports the package: a host without a voice carries no speech engine.
4. **`voice: 'local-only'` is checked, not promised, once the package is used.** For hearing it already is: an engine
   that says it is not local is refused. A voice given as `speech` is the host's word until then. A host with tax data
   says `local-only`.
5. **Local speech is not a local conversation.** What was said goes as text to the agent's model, like typed text. Where
   that model runs is `modelPolicy` and the choice of provider. The host must not call the assistant local because the
   voice is.
6. **What the host confirms itself, no voice answers.** For a tool in `hostTools.hostConfirmed` the host's
   `confirmTool` is asked, as today. Lotsman says one fixed sentence ("Das bestätigst du im Fenster") and takes no
   "ja". Spoken answers to Lotsman's own questions are a switch of the host's, off by default
   (`conversation.questions`, built). `gate` comes first in
   every case.

## Order of work

Each slice is useful alone.

1. **A loop that is quick and can be stopped.** Second hearing off, recogniser kept loaded, voice warm, command words.
   Done when the probe shows under 2 s to the first sentence without agent time, under 0.5 s back to listening, and
   "Stopp" working. **Built 2026-12-25** ([numbers](../voice/assistant-baseline.md#after-slice-1)): back to listening in
   0.2 to 0.3 s; first sentence after 1.9 s with the patience *Short*, **2.9 s with *Normal***, whose own waiting time
   is 2.5 s. **(P)** The default stays *Normal*, chosen after people were cut off; recommended is to offer *Short* when
   the assistant is set up. Its price: a pause of 2.5 s inside a sentence makes two messages of it.
2. **Spoken questions, closed answers,** and the list of what never goes by voice. **Built 2026-12-25** for the chat
   that is being talked to ([numbers](../voice/assistant-baseline.md#after-slice-2)); while the screen is locked it only
   tells. Questions of its child sessions stand in other chats and came with slice 3.
3. **Notices, questions of child sessions, and waiting phrases** as fixed sentences, promised notices, night and
   *Text only*. **Built 2026-12-25** ([what was tried](../voice/assistant-baseline.md#after-slice-3)). The card of a
   proposed start still took the screen and ended the conversation, until slice 4.
4. **The page**, its talk view in the widget from the start; the talk key and `app.listen` go to the main session.
   **Built 2026-12-26** ([numbers](../design/assistant.md#as-built)): `talkView` in the widget, the page in the app.
5. **The fast model**: proposal at setup, a check of answer length, measured with a real agent. **Built 2027-01-02**
   ([numbers](../voice/assistant-baseline.md#what-lotsman-adds-around-the-agent)); the length of answers is asked for, not checked.
6. **New day, notebook, reminders.** Three small changes.
7. **In a host app**: the talk view as a setting of `LotsmanChat` (the page of slice 4 is built from it), and the package
   for the engines when a host asks for it.
8. **On the way**: choose the assistant's device, prove a conversation from the phone at home, headset button. Then
   ADR 0059.

## Consequences

- The assistant is usable without looking after slice 3, not only after the new page; one chat alone after slice 2.
- Command words and answers are German first; other languages need lists of their own.
- Fixed sentences sound less natural than a model's. They are quick, free and cannot be talked into anything.
- A small model misunderstands more. It cannot grant anything, so a mistake costs a wrong session, not a permission.
- Interrupting on a phone speaker depends on echo cancelling, which is uneven on the 6T (ADR 0010). Until that is
  measured in a room, a tap is the sure way there.

## Alternatives

- **One strong model for everything.** Simple, but the talk stands still while it works.
- **Audio from the phone to the PC.** Better models on the PC, but every gap in the network becomes a gap in hearing,
  and the voice leaves the phone.
- **Speaking up whenever something happens.** Rejected: an assistant that talks unasked is switched off.
- **LiveKit as in Sprechstunde.** Still no (ADR 0010, point 8). Taken over from it: few and short waiting phrases, and
  facts put into the instruction instead of fetched by a tool, which costs a round of the model.

## Sources

Looked up on 2026-12-25. Prices and speeds are the vendors' statements.

[1]: https://help.openai.com/en/articles/8400625-voice-mode-faq
[2]: https://help.openai.com/en/articles/20001638-retiring-advanced-and-standard-voice-in-chatgpt
[3]: https://docs.mistral.ai/inference/pricing
[4]: https://github.com/kyutai-labs/pocket-tts
[5]: https://developers.openai.com/api/docs/pricing
[6]: https://aistudio.google.com/docs/pricing
[7]: https://github.com/kyutai-labs/moshi

[1] and [2] OpenAI, ChatGPT voice · [3] Mistral, prices · [4] Kyutai, Pocket TTS · [5] OpenAI, prices · [6] Google,
prices · [7] Kyutai, Moshi
