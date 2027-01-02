# 10. Conversation mode

- Status: **Proposed**
- Date: 2026-10-29
- Deciders: Pascal Garber
- Related: [ADR 0009](0009-voice-as-a-surface.md) (voice as a surface, amended here),
  [speech recognition measurement](../voice/spracherkennung.md),
  [issue #89](https://github.com/JumpLink/lotsman/issues/89),
  [Stamped's semantic search](https://github.com/correctiv/stamped) (the machine-fit pattern)

## Context

ADR 0009 makes voice a surface and builds read-aloud first; hands-free conversation is its last
step. The owner wants that conversation as the goal, not a speaker button: Lotsman notices when the
person has stopped speaking and answers, as the phone assistant sprechstunde does with Silero VAD
(300 ms silence), LiveKit's turn detector and Voxtral in the cloud.

Three things differ from sprechstunde:

- **The agents are slow.** sprechstunde talks to a fast model directly. Lotsman talks to coding
  agents that call tools for seconds or minutes.
- **Recognition must be able to run locally.** A profile with `voice: "local-only"`
  (Steuererklärung) must never send speech to a cloud.
- **The machine varies.** A desktop with a free GPU, a laptop on battery and a desktop whose GPU is
  busy with something else need different engines.

The measurement of 2026-10-28 ([spracherkennung.md](../voice/spracherkennung.md)), taken while
another program held the GPU: whisper.cpp `large-v3-turbo` on Vulkan 412 ms at 7 % WER; on the
CPU, parakeet-tdt-0.6b-v3 240 ms at 12 % and a German streaming zipformer 32 ms at 15 %. whisper.cpp
on the CPU misses 500 ms from `small` up, and Voxtral does not transcribe locally. Every engine
mishears the project's own words (gjsify, Paperless).

Stamped decides per machine whether its local embedding model runs on the GPU, the CPU or not at
all: a Vulkan hint, a guard file that pins the CPU after a GPU crash, a short probe, a one-time
automatic choice that never overrides the person, and no probe on battery.

## Decision

1. **Conversation is a mode of the voice surface, switched on with one toggle ("Conversation").**
   It is built in four stages, each usable on its own:
   1. **Read aloud**: answers are spoken sentence by sentence; Esc or a new prompt stops it.
   2. **Push to talk**: hold a key, speak, release; local recognition.
   3. **Hands-free**: voice activity detection and end-of-turn detection decide when the person
      has finished. The microphone is closed while Lotsman speaks (half duplex).
   4. **Barge-in**: the person interrupts Lotsman mid-sentence. Needs echo cancellation (PipeWire's
      `echo-cancel` module); without a working canceller Lotsman stays at stage 3.
2. **A slow agent must not sound dead.** Lotsman acknowledges the turn itself at once with a short
   local phrase, speaks the first sentence as soon as it is streamed (0009, point 11), and
   announces tool calls briefly. The voice profile (0009, point 2) asks the agent for short,
   speakable answers.
   A turn that takes longer than the person's patience can be cancelled by voice or Esc.
3. **Permission requests are asked aloud in conversation mode.** This amends 0009, point 8. Only a
   closed answer counts: "ja" grants the request **once**, "nein" denies it, anything else asks
   again. "Always allow" stays a click. A profile or a host policy can turn spoken answers off.
4. **Every building block has a candidate list, best first.** Recognition, voice and the turn
   detector each list engines with the device they run on:
   - recognition: `large-v3-turbo` on the GPU, parakeet on the CPU, the streaming zipformer on the
     CPU, then the cloud (Voxtral, as in sprechstunde);
   - voice: as in 0009 (Spiel voices; the device is the speech provider's business, not Lotsman's);
   - VAD and turn detection are small and run on the CPU everywhere.
   Hands-free may combine two: the streaming engine for partial text and the turn decision, a more
   accurate one to re-read the finished turn.
5. **The machine picks the candidate, as Stamped does.** The GPU is tried only when Vulkan is
   present, the guard has not pinned the CPU and enough video memory is free. A short probe with
   bundled sentences, run when the mode starts (a GPU free at install time can be busy later),
   takes the first candidate under the budget: **500 ms from the end of speech to text**. The probe
   does not run on battery, and a choice the person made is never overridden. If no local
   candidate reaches the budget, hands-free is not offered and push to talk remains.
6. **The cloud is the last candidate, never a silent fallback.** It is used only when the profile
   allows `any`, a key is stored (0009, point 6) and the person has agreed once that speech leaves
   the machine. While a cloud engine listens, the surface says so. A person may move the cloud
   ahead of a slow local engine; that is a setting, not the default.
7. **The building blocks belong to gjsify.** Next to `speechSynthesis` (0009, point 12), gjsify gets
   the W3C `SpeechRecognition` with local engines and voice activity detection, decided in its own
   ADR. The machine-fit parts that are not Lotsman's (Vulkan hint, GPU guard, battery check, trying
   candidates in order) move there from Stamped, which becomes their second user. The candidate
   tables and the budget stay in Lotsman. This replaces "whisper.cpp later" in 0009, points 3 and 7
   of its order of work.
8. **Lotsman does not take over sprechstunde's stack.** LiveKit is a server; Lotsman has no HTTP port.
   It ports the ideas (VAD threshold, turn detection, spoken numbers), not the code (0009,
   point 10).
9. **The person's own words are taught, not hoped for.** A term list (project names, tools) goes
   to the engines that accept hints and is shown to the agent with the transcript, which it may
   correct. The list is a device setting, like the engines.

## Consequences

- With a free GPU or the measured CPU engines, the recogniser adds 30–400 ms; the end of a turn
  (VAD silence plus turn detection) adds about 300 ms more. The 2.5 s to first sound from 0009
  stays reachable for answers without tools.
- A busy GPU is a normal case, not an error: the probe at start moves recognition to the CPU.
- Parakeet needs 1.1 GB RAM and 640 MB on disk, `large-v3-turbo` 550 MB. Models are downloaded on
  first use of a stage, not shipped; a device that never enables the mode pays nothing.
- Spoken permission answers trade safety for flow. Limiting them to "once" and to a closed answer
  keeps a misheard word from granting anything lasting.
- The extraction from Stamped touches a second repository and a CORRECTIV project; it waits until
  stage 2 needs it.
- The WER was measured on synthetic speech. Ten recordings of a real voice confirm or move the
  candidate order before stage 2 ships.

## Order of work

This replaces steps 5–7 of 0009's order of work.

1. **Stage 1 in the widget**, against a fake `speechSynthesis`: the toggle, sentence-by-sentence
   speaking, stop on Esc or a new prompt, German strings. The app follows after the gjsify release. *Status: the widget and the app side are wired* — persisted
   toggle, first-use download dialog with cancelable progress, insensitive toggle with a reason, lazy
   `@gjsify/speech-synthesis`, path/URL/inline-code filtering.
2. **Re-measure** the latencies on an idle machine, with `--audio-ctx` for whisper.cpp on the CPU,
   plus ten real recordings.
3. **gjsify**: ADR and packages for `SpeechRecognition` with the measured engines, VAD, and the
   machine-fit parts extracted from Stamped.
4. **Stage 2**: push to talk, the probe and the candidate choice, the term list. *Status: the app
   adapter is wired* (`app/src/frontends/gui/dictation-engine.ts`): `Transcriber` over gjsify
   `transcribe()` with the offline Parakeet model (fetched through the install path, ~640 MB),
   `Recorder` over a 16 kHz mono F32 `openPcmSource`. The engine ignores `phrases` for now and a
   running decode cannot be aborted. Hold **F9** or the microphone button; the text goes into the
   entry, never sent. **GStreamer (with `gst-plugins-base`, the `Gst` and `GstApp` typelibs) is a hard
   runtime dependency of the GUI**: the bundle imports it at start-up, so a host without it does not
   run the app at all. "Unavailable" covers the missing sherpa backend or model, not GStreamer. The
   deb and rpm declare it (`gjsify.ship.typelibPackages`, `depends`); the Flatpak gets it from the
   GNOME runtime.
5. **Stage 3**: hands-free with VAD and turn detection, the acknowledgement, spoken permission
   answers. *Status: the loop is built* (`packages/core/src/hands-free.ts`): a tap on the
   microphone (a hold still dictates) enters the mode, the recogniser's endpoint ends the turn, the
   text is sent, and after the answer Lotsman listens again until a bounded silence closes the
   microphone. The streaming zipformer-de (the `zipformer-de-kroko` model) is the engine. The
   acknowledgement is built: at the endpoint (the VAD's end of turn, not a timer), before `onSend`,
   `HandsFree` calls `acknowledge` once, and the widget fills the wait with short phrases
   ([ADR 0061](0061-the-main-session-as-voice-assistant.md), point 1.3) through `ReadAloud.fillSilence`. It is fire and forget, never spoken for an empty or cancelled turn, and
   skipped when the message is queued behind a running turn; it follows read-aloud's own gate and
   engine, so tests (which pass none) make no sound. Spoken permission answers are still open. Read-aloud plugs in through
   `whenQuiet`, so the microphone stays closed while Lotsman speaks.
   *Measurement on the OnePlus 6T (sdm845, 8 cores, 7.5 GB), German speech from files:*

   | Engine | End of audio to text, median / p90 | RTF | RAM peak | WER, 12 synthetic sentences |
   |---|---|---|---|---|
   | Parakeet offline int8, 4 threads | 5.7 s / 6.7 s (10–20 s utterances); 1.1 s (3–6 s) | 0.30–0.34 | 1.2–1.5 GB | 12.5 % |
   | Streaming zipformer-de, 2 threads | 120 ms / 235 ms | 0.10 | 0.27 GB | 17.9 % |

   An offline engine decodes after the utterance, so its latency grows with its length and misses
   the 500 ms budget on this phone; the streaming engine decodes while the person speaks and meets
   it. The price is accuracy, mostly on technical words. The streaming engine needs about 1.5 s of
   trailing silence fed to flush the last words (gjsify#2783). Parakeet remains the stage 2
   dictation engine, where there is no hurry after the release.
   *What gjsify lacks for this:* a streaming `SpeechRecognition` that reports the endpoint as an
   event (the app reads `RecognizerEngine.accept().endpoint` itself), a PCM chunk reader that
   yields `Float32Array`s (the app joins the bytes), and a typed pipeline of VAD plus streaming
   recogniser to choose between "the recogniser's endpoint" and "Silero's end of speech".
   *Why there is no wake word:* a wake word means a microphone that is always open and a CPU that
   always decodes. A device without a usable audio DSP, such as this phone, then cannot deep-sleep.
   So the microphone is open only inside an active conversation: after an answer Lotsman listens for
   a bounded time, and silence for that time ends the mode and closes the microphone. No code path
   keeps a PCM source open while idle (a core test asserts it). The start is the GAction `app.listen`
   on the application, shared by the in-app tap, the F8 shortcut and a later hardware key over
   `org.gtk.Actions`; none is wired yet. A DSP-backed wake word may come later as a separate engine
   behind the same action.
6. **Stage 4**: barge-in with echo cancellation.
7. Cloud recognition (`mistral`) as the last candidate, any time after stage 2.

## Speaking in a conversation

Like the ship's computer: the person talks, the answer comes back as a short spoken reply, and the
details stay on screen.

1. **What is spoken.** Only the agent's reply text (`agent_message_chunk` with text content). Never
   thinking, tool calls and their output, plans, permission prompts, diffs or terminal output. Inside
   the reply, fenced code, inline code, file paths, tables and raw URLs are dropped; a dropped block
   leaves nothing behind. The filter is `spoken-reply.ts` in `@lotsman/core` (a pure function from
   updates to sentences) on top of `speakable.ts` and the sentence chunker.
2. **The screen stays complete.** Commands and tool calls remain in the transcript. Thinking is shown
   as a row that is collapsed by default (`expanded: false`); nothing was added.
3. **The agent is asked to talk like an assistant.** While a conversation is on, `AgentSession`
   puts a short instruction in front of each prompt (`turnContext`, `voice-context.ts`): short spoken
   sentences, no markdown or code, and one sentence saying what it is about to do before longer work.
   It is sent per turn, never recorded as the person's words, and never touches the agent's own mode
   option (ADR 0013).
4. **Answers are spoken whatever the read-aloud toggle says**; the toggle stays the choice for typed
   chats. The microphone stays closed while speaking and reopens only after the last sentence
   finished (`ReadAloud.whenQuiet`, two quiet polls in a row). The microphone is closed *only* while
   speaking (see "The queue"); a tap or a single Esc during speech silences the voice and the
   conversation goes on.
5. **A missing voice is asked for once** when a conversation starts (the same download dialog as the
   toggle, `VoiceGate.ensure`, which leaves the toggle alone). Declined or unavailable, the
   conversation runs in text and says so.

## The queue, Esc and cancel

Typing and speaking behave like opencode: a message sent while a turn runs is not refused.

1. **A queue in core** (`send-queue.ts`, pure, no `gi://`). While a turn runs (`thinking`,
   `waiting-for-you`) Enter in the entry and a finished spoken utterance both queue. One message is
   one turn, first in first out; merging was rejected because it would have to decide how two
   sentences join. The queue is drawn above the entry as removable rows, with a "Clear the queue"
   button from two messages on. Drain is edge-triggered on the end of a turn, deferred to idle in the
   widget because it moves the state inside the snapshot callback.
2. **Cancel skips ahead, it does not stop everything.** A turn that ends as `stopped` drains the queue
   exactly like `idle`; only `gone` keeps it. Emptying the queue is its own action (remove, clear).
   An empty queue: cancel just ends the turn.

   **Amended 2026-12-18 (what waits is one message):** a message submitted while one already waits
   is appended to it after a blank line, its images too, and the whole goes out as ONE turn; no
   limit on what waits. The same holds for `lotsman_session_send`. Once a waiting message mixes
   senders, each of the person's parts gets `[From the person]`; an agent's part keeps its origin
   line. Typed and dictated text stay separate messages, because the speech note covers a whole
   message. "Send now" (`interrupt: true` on `lotsman_session_send`) sends it at once. Point 1's
   "one message, one turn" no longer holds.
3. **The microphone stays open while the agent works.** A finished utterance (the recogniser's
   endpoint) goes into the same queue and the recogniser is reset for the next one. The microphone
   closes only while Lotsman speaks (`speaking`, half duplex) and reopens when the speech ends or at
   once on a tap. The silence timeout counts only while the agent is idle and nothing is queued
   (`busy`). A spoken utterance never touches the typed draft.
4. **Esc has one decision point** (`escape.ts`, `EscapeArbiter`, injected clock):
   - while speaking: one Esc stops the speech only; turn and conversation continue;
   - while a turn runs: the first Esc arms the cancel and shows "Press Esc again to cancel" for
     1.5 s; a second Esc inside the window cancels the turn and the queue continues; after the
     window it only re-arms;
   - agent idle, conversation on: one Esc ends the conversation;
   - otherwise nothing, so Esc still closes dialogs. A turn waiting for a permission answer belongs
     to the dialog, not to the arbiter.
   F8, a tap on the microphone and the stop control keep their meanings. This replaces "Esc stops a
   running turn at once" and "a tap or Esc during speech ends the conversation".

## The microphone button

1. **Measured lag (OnePlus 6T, headless script, synthetic PCM, no microphone).** The tap path waited
   for the 350 ms `TAP_MAX_MS` decision and showed nothing until then. Behind it, opening the
   streaming recogniser (`createSherpaEngine(...).open()`, `zipformer-de-kroko`) **blocks the main
   loop for about 6.4 s** (6.1 s on a second open); one `accept` of a 100 ms chunk costs 7.5 ms on
   average (worst 128 ms, the first). The engine is opened synchronously on the main thread, so the
   window freezes for those seconds at the first tap. Two things follow, and the first is done: the
   recogniser is opened **once per conversation** and reset for each utterance (`reset`, 0 ms)
   instead of being reopened per utterance; the first open still stalls and is the open item,
   to be moved off the main thread (worker or helper process, as the TTS helper already is).
2. **Pressed feedback at `begin`.** *Superseded by point 5 (2026-12-09): the separate microphone
   button and its `lotsman-mic-pressed` ring are gone; the one action button shows the hold.* The
   gesture's `pressed` adds the CSS class `lotsman-mic-pressed`
   and nothing else: no sensitivity change, no widget swap (#144). A ring fills toward the 350 ms
   threshold with a CSS animation (error colour), which GTK skips when `gtk-enable-animations` is
   off; the states are then static. Past the threshold the button is the hold colour
   (`destructive-action`, `@error_color`): dictation. A release before it is a tap and the button
   takes the conversation colour (`@accent_color`). Transcribing, speaking and preparing are neutral.
3. **Colour is never the only signal.** `micView` (core) gives each mode its own icon (microphone,
   record, speaker) and its own accessible label, German in the catalogue.
4. **The conversation view replaces the entry row** (`conversationView`, core): a `Gtk.Stack`
   crossfade between the entry and a card with the mic level (RMS of each PCM chunk, applied once
   per frame from a tick callback, not per chunk), a state line (listening / thinking / speaking)
   and a stop control. While Lotsman speaks it shows "Speaking…" and no level. When the conversation
   ends the entry returns with focus. Swaps are deferred to idle, like every gesture-driven change.
   Tested with fakes (`mic-view.test.ts`) and a headless probe (`app/tests/probes/mic-widget.ts`).
5. **One action button, Telegram's as the model** (owner spec, 2026-12-09). The composer has a
   single button at the end of the bar and the voice controls are it. No text: the voice button of
   the selected mode (microphone for push to talk, headset for hands-free). Text: Send, nothing
   else. A running turn: Stop. The icon crossfades in place. **A tap selects the other mode and
   starts nothing; a hold acts** — push to talk records while held and transcribes into the entry
   on release, hands-free starts the conversation. The selected mode is persisted (`voiceMode` in
   `settings.json`). Read aloud left the bar: it is a switch in the options sheet.
   **The lag fix survives**: push to talk starts recording in the press call itself and nothing
   waits on `TAP_MAX_MS` to begin; the release classifies the press, and a tap throws the recording
   away. Hands-free has no recording to throw away, so it starts once the press has outlasted
   `TAP_MAX_MS` while still held; its pre-warm lives in `HandsFree.start()` and is untouched.
   The widget contract is Priel's `ComposerBar:action-hold` with `action-pressed`,
   `action-released (held_ms)` and `action-cancelled`; the gjsify fallback bar gets the same from a
   capture-phase gesture (`message-bar.ts`), and a libpriel without it is not used for the bar.
   Two things a real pointer showed that emitted signals did not (2026-12-09): `Gtk.Button`'s own
   click gesture claims the press too and so cancels the hold, hence both bars switch it off while
   the action holds; and the host greys the button out while a speech model loads, from a promise
   continuation that still runs inside the press dispatch, which cancelled every tap — a press
   under way now keeps the button sensitive and every repaint waits for the main loop to be idle. 
   The keyboard cannot hold: activating the button selects hands-free from push to talk and
   starts the conversation from hands-free; the way back is a "Hands-free conversation" switch in
   the options sheet, which is also the mode's discoverable form for a pointer.
6. **The recording never waits for the engine** (2026-12-09, owner report: a hold gave no text, or
   reacted so late that what was said meanwhile was lost). Measured on the OnePlus 6T with
   `app/tests/probes/push-to-talk-timing.ts` (the real engine, a spoken sentence played into a
   null sink and captured from its monitor, no sound): release to text took 7.7 s and 6.9 s for
   4.4 s of speech and 5.6 s for 1.5 s, of which about 5 s were the offline model **loading again
   on every dictation** (`transcribe()` in gjsify opens and closes it per call); a second press
   during those seconds was ignored without a word. The press itself held the main loop for 0.3 to
   0.5 s (0.75 s on the first press with the real microphone) while PipeWire connected the capture,
   so the pressed state painted late and the first word was cut.
   Decided: the microphone opens in the press, and **the model loads beside the recording**
   (`Transcriber.prepare`) once the press has outlasted a tap, so a tap that only switches the mode
   loads nothing; a release before the model is ready stays "Transcribing…" and then decodes the
   whole recording. The model stays loaded for `KEEP_WARM_MS` (60 s) after its last use and is
   then given back, and at once when hands-free takes over: Parakeet holds 1.2 to 1.5 GB and the
   phone has 1 to 2 GB free, so it is not kept for the life of the app and not loaded when the
   composer appears. After: release to text 4.5 s on the first dictation (the rest of the load),
   **1.6 to 2.1 s** on the next ones for 3 to 4 s of speech, 0.65 to 0.9 s for 1.5 s.
   One frame is painted before the capture opens, the line under the entry carries the running
   time, and **the haptic tick (`feedbackd`) comes when the microphone is live, not at the press**:
   the capture needs 0.3 to 0.7 s to start and a tick at the press invites the first syllable into
   that gap; from the tick on, the probe's sentence arrives with its first word.
   Hands-free had the same hole (the microphone started only after the 6 s model load): its source
   now runs during the load and what it delivered is decoded first (`EARLY_AUDIO_SECONDS`).
   Not done, each needs gjsify: a capture that is connected but paused between presses (the
   start-up gap itself; an open idle microphone was rejected for the privacy indicator), a decode
   off the main loop (the window still stands for the 1 to 2 s of the decode), and a transcriber
   session in `@gjsify/speech-recognition` (the adapter builds it from `createSherpaOfflineEngine`
   until then). Sliding away to cancel is not cheap either: Priel reports the release wherever the
   pointer is; a tap, Esc and `action-cancelled` remain the ways out. The text goes into the entry
   for review and is never sent, as before (reversed by point 9).
7. **A tap converses, a hold dictates** (2026-12-10, owner report from a day of use; replaces the
   two selectable modes of point 5). Two things were wrong. Hands-free needed a hold too, which
   read as push to talk a second time. And push to talk reacted so fast that the tap meant to
   switch the mode flashed the recording look, its clock and the tick.
   Decided: the button at rest is always the microphone. **A hold** is push to talk, as before.
   **A tap starts the conversation**: the card replaces the entry and its button is the headset in
   the accent colour; a tap on that ends it and the microphone is back. There is no mode left to
   select, so nothing is persisted: `voiceMode` is neither read nor written (an old
   `settings.json` that has it is still accepted), and **a restart always comes up with the
   microphone and never listens by itself**. A hold on the headset is a tap that ends on release:
   a second meaning there would have to be learned and nothing is missing without it. Typing
   during a conversation cannot happen, because the card stands where the entry was; a draft
   stays in the entry underneath and is back when the conversation ends. The "Hands-free
   conversation" switch in the options sheet starts and ends the same conversation and follows
   the button, both ways. The keyboard cannot hold: activating the button is a tap.
   **Loading is a state of its own** (`HandsFree` `starting`, set in the `start()` call itself):
   the streaming model takes about 6 s on the phone, and the card says "Starting… you can already
   speak." at once, which is true since point 6 (the source runs during the load and what it
   delivered is decoded first). A tap during the load cancels it and nothing listens afterwards.
   **A tap shows no recording.** Capture still starts in the press (point 6), but
   `PushToTalk`'s state is `recording` with `held: false` until the press has outlasted
   `TAP_MAX_MS`, and the views render that as the button at rest: no recording look, no clock, no
   status line. `TAP_MAX_MS` went from 350 to 250 ms, since the wait is now visible as "nothing
   happens yet". The "speak now" tick is given only when the microphone is live **and** the press
   is a hold, whichever comes last, so it still means what it says. A tap drops its capture
   without a word and loads no dictation model. The decisions are one pure state machine,
   `VoiceButton` in `@lotsman/core` (`voice-button.test.ts`), and both bars feed it.
   **What a real pointer showed** (`app/tests/probes/mic-widget.ts` and `dictation-button.ts` with
   `LOTSMAN_PROBE_INPUT`, a click and a hold injected through the private compositor, both bars):
   both bars time a press from handler to handler, and opening the microphone holds the main loop
   for 0.3 to 0.5 s right after the press (point 6). The release of a 60 ms tap was therefore
   *handled* 400 ms late, measured as a hold, and the tap recorded and transcribed instead of
   starting the conversation. `message-bar.ts` now reads the press and release times off the
   events themselves, with a passive capture-phase controller on either bar, and takes the shorter
   of the two measurements. Priel's `action-released` should report event time itself; until it
   does this is the consumer-side stand-in.
8. **Holding moves nothing** (2026-12-10, owner report: the button shifted under the finger when
   "Recording 0:03" appeared as a line under the entry, and the line looked bolted on). The bar
   grows upwards, so one more line slides the button away from the finger that holds it.
   Decided: the voice state stands **where the placeholder stood**. The voice button exists only
   while the entry is empty, so the placeholder is on screen whenever a finger can be on that
   button, and swapping its text changes no size. "Recording 0:03 · release", "Transcribing…" and
   the install notices all use that slot; the line under the entry remains for the one case with
   text in the entry (the hold key), where nobody holds a button. The recording line was
   shortened to fit a 360 px phone without an ellipsis. A floating pill over the transcript was
   the alternative; it needs an overlay above the composer and a second look for the same state.
   The probe holds the button with a real pointer and compares the bounds of button and bar every
   16 ms from before the press until the text is in the entry: identical, on both bars.
9. **A dictation sends itself** (2026-12-10, owner report; **reverses "the text goes into the entry
   for review and is never sent"** of stage 2 and point 7). After the release nothing happened for
   the 1 to 2 s of the decode, then the text sat in the entry and needed one more tap. Speaking is
   meant to be the fast way in; a pause that looks like a hang followed by a mandatory tap made it
   the slow one. The reason for the old rule still holds — recognition garbles names and loanwords,
   and a wrong prompt to a coding agent costs — so the review is kept and made optional in time
   instead of mandatory in taps.
   Decided: on release the dictation **takes its place in the send queue at once**, as a row
   "Transcribing…" above the entry. The words fill that row in, and it waits a **grace period of
   4 s** with a quiet "Sends in 3 s". Then it is an ordinary queued message: sent at once when the
   agent is free, after the running turn otherwise, in the order of the queue (nothing typed
   overtakes a dictation that is still on its way). **A tap on the row takes the message into the
   entry**, where it is corrected and sent by hand; its remove button discards it and stops a
   running decode. A decode with no words gives the place up and says "Nothing heard." for 3 s.
   Speaking while the entry already holds text (the hold key in mid-sentence) inserts there as
   before: that text is being written, not sent.
   **One queue, not two**: `SendQueue` gained a place without text (`reserve`/`fill`), a held
   place (`release`) and `take`; `SpokenMessages` (core) only knows which places are spoken ones
   and when their grace ends. Every queued message is editable by a tap now, typed ones too.
   **A row in the queue, not a bubble in the transcript**: the transcript is the record of what
   was sent, and a message that can still be changed or dropped is not that yet.
   "Send dictation automatically" in the bar's sheet (`dictationAutoSend`, default on) restores
   the old behaviour when off. The pointer probe holds the real button on both bars and checks
   the pending row within 150 ms of the release, the fill, the countdown, the send, the tap to
   edit and the discard, with the geometry watch of point 8 running until the message is sent.

10. **A conversation keeps the bar** (2026-12-11, owner report: in a conversation the composer was a
    taller, squarer card across the whole width, without the options button; **supersedes point 4's
    conversation view and point 7's "typing during a conversation cannot happen"**). There is no
    conversation view any more. The message bar is the same widget in every voice state, on both
    bars, and only two things change: the words where the placeholder stands and the icon of the
    action button.
    - **The state is in the placeholder slot**, the one point 8 gave push to talk: starting,
      downloading, listening, the words being heard, thinking, the ending warning, speaking. One
      line, dimmed, ellipsised. Every fixed line fits a 360 px entry, so "Starting… you can already
      speak." became "Starting… just speak." and "Thinking… you can keep talking." became
      "Thinking… keep talking."
    - **The level bar and the draining countdown bar are gone.** They were what made the card
      taller. The ending warning is the line "Stops listening soon…"; the spoken cue of "Silence,
      the warning and the end of a turn" is unchanged.
    - **The headset is the action button**, also while the agent works: an empty entry in a
      conversation never shows Stop, because ending the conversation is the tap the person came
      for. Esc still cancels the turn ("The queue, Esc and cancel").
    - **The entry stays an entry.** A tap puts the cursor there and brings the keyboard. Typed text
      turns the button into Send. While the agent works that Send queues the message like any
      other instead of being a Stop. The empty entry has the headset again.
    - **The microphone keeps listening while the person types.** Closing it for a keystroke would
      end a conversation nobody ended, and reopening it costs the model's start. A spoken utterance
      goes to the send queue as before and never into the draft, so the two cannot mix. A keystroke
      or a tap on the bar counts as a sign of life for the silence timer.
    - **Nothing is added under the entry during a conversation**: the turn's "Working…" line is
      left out there, the placeholder slot already says "Thinking… keep talking."
    - The probe (`app/tests/probes/mic-widget.ts`) asserts the bounds of bar, options button and
      action button to the pixel across idle, one typed line, a held recording, and every
      conversation state, with a real pointer, on Priel's bar and on the fallback.
11. **A hold never ends without a word** (2026-12-12, owner report on the 6T: "I just used push to
    talk but it does not seem to have arrived", again after a restart). **The report was not
    reproduced.** The app's recorder, run from a second process on the phone with a Bluetooth
    headset as the default output, delivered frames on every one of three captures; the pointer
    hold records and queues on both bars in the probe. What cannot be injected is a touch (the
    headless seat has none), and the headset's link dropped and reconnected three times in the
    minutes around the report. So the cause is one of the roads below, and the finding that counts
    is that **each of them was silent**: `PushToTalk` went back to `idle`, or refused the press,
    without a state the surface could show. A recording that vanishes reads as a message that was
    sent and lost.
    - **Every hold that brings no text says why**, once, in the line under the bar
      (`PushToTalkMiss`, `missSentence`): "The microphone delivered no sound." (the capture was
      open and gave next to nothing), "Nothing heard." (audio, no words; before, only when the
      dictation had a place in the queue), "Still transcribing the last recording.", "Dictation is
      not available: …" with the engine's reason, "Recording interrupted, nothing was sent." (the
      surface took the press away after it was shown as a recording). A tap still says nothing:
      the miss is reported at the release of a hold, never at the press.
    - **The microphone has 5 s to open and 5 s to hand over its buffer** (`MICROPHONE_TIMEOUT_MS`).
      A capture that hangs ended in `recording` or `transcribing` for good, and every later press
      was refused without a word until the app was restarted. It now ends as "Dictation failed:
      The microphone did not start." and the next press records. Push to talk has always recorded
      from the plain default source; the echo canceller and its own bounded wait (4 s, then the
      default source) belong to hands-free only.
    - **An engine that is not available keeps its button pressable** (`DictationView.explains`).
      Greyed out, its reason was a tooltip, which a phone never shows, and the tap that starts a
      conversation was lost with it. A press on it asks the engine again, so an "unavailable"
      from the first check (a download under way, a slow start) no longer stands until a restart.
12. **"Send now" interrupts the turn for the queue** (2026-12-12, owner request: "there should also
    be the possibility to force them to be sent. So the current process would then be interrupted
    and the new texts in the queue would be sent directly"). Until now the only way was Stop, which
    does skip ahead ("The queue, Esc and cancel", point 2) but does not say so, and does nothing
    for a countdown or a transcription.
    - **It adds no second sender** (`send-now.ts`, core, pure). "Send now" ends every dictation
      countdown, waits for a head of the line that has no words yet, calls the surface's own Stop
      (`session/cancel`, an open permission question answered as cancelled, the partial answer
      kept and the turn ended as `stopped`), and lets the queue's existing edge send. Nothing is
      taken out of the queue by it, so nothing can be sent twice or lost.
    - **Where.** ~~A line of actions under the queued rows~~ — superseded 2026-12-15 (person's
      request): "Send now" is the bar's own button. Idle it is Send; a turn running with nothing
      queued it is Stop (red); a turn running with a message queued it is Send now
      (`composerView`'s `send-now`, pure in core). One button, three faces, no second control that
      does the same thing. With no turn running a held countdown is skipped by Ctrl+Shift+Enter only.
      While a press is on its way the button is insensitive. "Clear the queue" stays under the rows.
    - **Key: Ctrl+Shift+Enter.** Enter sends, Ctrl+Enter and Shift+Enter break the line, so the
      remaining chord is the one that reads "send, harder". A typed draft is queued first and goes
      out with the rest, in its place at the end. (A draft whose pasted picture is still
      being read is not waited for; it queues when the picture is there.)
    - **Several messages: the order of the queue, one turn each.** The first goes out at once, the
      next after the turn of the first: what the natural end of the turn would have done, only
      now. Pictures stay with their message. Merging them into one prompt was not built: the queue
      has never merged, and a second rule for how messages reach the agent is a second thing to
      get wrong.
    - **No per-message "send this one now".** It would be a third control on a 360 px row (text,
      remove), and it would let a message overtake the ones before it, which the queue promises
      never happens. Removing the rows above it does the same in two taps.
    - **A dictation that is still being transcribed is waited for, a countdown is not.** The head
      of the line gets 10 s (`SEND_NOW_TRANSCRIBE_MS`) and the turn is **not** interrupted before
      its words are there: an empty dictation must not have cost the running turn. After 10 s:
      "Still transcribing, nothing was interrupted." A dictation further back keeps its place and
      is waited for when its turn comes, as always. A dictation that arrives after the press gets
      its countdown again.
    - **Races.**
      - *The turn ends by itself while the cancel is on its way:* the queue drains through the
        same edge, once. A second press while the first is on its way is answered with the phase,
        not with a second cancel, so the turn of the first message is not cut. The same holds
        for 0.8 s after the forced turn has ended (`SEND_NOW_GUARD_MS`) and for a held key, which
        counts once until it is let go: the tail of one gesture must not cancel the turn it
        started.
      - *The agent does not stop:* after 10 s (`SEND_NOW_CANCEL_MS`) one sentence under the bar,
        "Not stopped yet, your messages stay queued." The queue is untouched and still goes out
        when the turn does end.
      - *Chunks after the cancel:* a turn ends when `session/prompt` answers, and the next prompt
        is only written after that. What the agent still streams in between belongs to the
        interrupted turn by construction.
      - *A tool call mid-execution:* the same as Stop. The agent decides what a cancel does to its
        tool; lotsman answers an open permission question as cancelled and adds nothing of its
        own.
      - *A main session with children:* the cancel is one `session/cancel` to that session's
        agent. Children are sessions of their own and keep running; their notices arrive as
        messages to the main session, at the back of the same queue.
      - *Hands-free:* the read-aloud stops with the turn (`interruptSpeech`), the conversation
        stays on and listens again, as after Stop.
    - **`lotsman_session_send` takes `interrupt: true`** (ADR 0021). A parent could already stop a
      child and send to it; the flag is those two calls with the same reach rule and without the
      window in which the child sits idle. The message goes to the end of the child's queue and the whole queue goes out, so
      what the person queued there keeps its place before it. The answer is `interrupting` when a turn had to go.
      It never reaches the person's own session, as `send` does not.
    - **Verified.** `send-now.test.ts` (order and one turn each, a double press, the natural end,
      a cancel that is not answered, countdowns, transcriptions that arrive, stay empty or take
      too long), `session-tools.test.ts` for the flag, and the probe `queue-send-now.ts`: the real
      chat, the stand-in agent with a slow turn, both bars, 360×740. Pressed one sentence into a
      four-sentence answer, the first queued message was out about 0.6 s later and the second
      followed its turn.

    **Amended 2026-12-22 ([ADR 0037](0037-steer-a-running-turn.md)):** an agent that offers steering is
    given the message inside the running turn; the interruption above is for every other agent.

12. **A sent message is in view** (2026-12-12, owner follow-up to point 11: "You do seem to have
    received my voice messages. Then the problem could be that I do not see them in the history.").
    **Reproduced**, and it is a second cause beside the silent roads of point 11: the message was
    recorded, recognised and sent, and its bubble was appended below the visible part of the
    transcript. A dictation puts its row above the entry ("Transcribing…", then the grace row),
    which shrinks the transcript; until the scroll for that had landed, the view was not at the
    end, and the append took that position for a reader who had scrolled up. Following was
    switched off there and stayed off, so every answer after it was out of view as well. Measured
    in the `dictation-chat` probe at 360×740, a chat of three turns: with 120 ms of recognition
    the bubble sat 50 px below the pane, with 600 ms 350 px, on both bars; a recognition under
    30 ms did not show it, which is why the earlier probes were green.
    - **Following is an intent, not a position** (`followOnAppend`, `core/scroll.ts`). An append
      follows when the view was following or stands at the end. Following ends where the position
      moves away from the end by anything but Lotsman's own scroll, as before; the append no
      longer ends it.
    - **The person's own send brings the view to the end** (`TranscriptView.followEnd`), at the
      entry's Send and at a dictation's text, also for a reader who had scrolled up: sending is a
      request to see what was sent. A prompt a host or a task sends (`LotsmanChat.send`,
      `prompt`), a message heard in a conversation and one that leaves the queue later move no
      reader.
    - **The regression test** is `app/tests/probes/dictation-chat.ts`: a hold on the voice button
      of both bars, with fast and slow recognition, in a short and a long chat and after scrolling
      up, and the assertion that the bubble lies inside the transcript's viewport, at once and
      after the answer; a message a host sends leaves a reader who scrolled up where they are.
    - Not verified on the phone's live app, which needs a restart to load the fix.

13. **A dictation says that it is one** (2026-12-13, owner request: "the agent should know that the
    message was dictated, as it does in a conversation"). A push-to-talk dictation reached the
    agent like typed text, and the agent took a misheard word at its word: recognition swaps
    similar-sounding words and stumbles where a sentence mixes two languages. A conversation
    already says "This message was spoken aloud …" in front of every turn ("Speaking in a
    conversation", point 3); a dictation said nothing.
    - **One sentence in front of the message** (`DICTATED_TURN_CONTEXT`, `core/dictation-context.ts`):
      the message was dictated, it may contain recognition errors, and the agent asks when a word
      does not fit instead of guessing. It carries **none of the conversation's instructions**
      about the reply: a dictation's answer is read on screen, with its markdown and its code.
    - **It belongs to one message, not to the session.** `AgentSession.prompt` takes a `note`
      beside the text; it is sent after the `turnContext` and in front of the words, never in
      front of a slash command, and like the context it is **not recorded and not shown**: the
      bubble and the session record hold what the person said.
    - **The mark travels with the message** (`QueuedMessage.dictated`): through the grace period,
      behind a running turn and through "Send now". In a conversation the marker of the
      conversation stands alone; one marker is enough.
    - **Edited by hand: kept while at least half of the sent words are the recogniser's**
      (`stillDictated`). A dictation taken into the entry (a tap on its row, auto-send off, or
      the hold key in mid-sentence) and corrected in one place has been read only there; the
      rest is still what the recogniser heard, so the agent is still told. A message the person
      rewrote, or a typed one with a few dictated words in it, is theirs and goes unmarked.
      Words are compared without case and punctuation, and each dictated word counts once. The
      cost of a wrong call is small in both directions: a marker too many makes the agent ask
      once more, one too few is the behaviour before this point.
    - **Where the mark is lost, on purpose** (found in review): a draft or a queue carried as
      plain text (a restart, a chat put aside and taken up again, a message handed back because
      its pictures were refused) comes back as typed, and so does an entry the person emptied by
      hand and filled again without dictating. A dictation corrected, queued and tapped out again
      counts with its corrections as the dictation. Each is a marker too few or too many, not a
      wrong message. An utterance heard in a conversation carries the mark as well, so one that
      leaves the queue after the conversation ended is still announced.
    - Unit tests: the note's place in `session/prompt` and its absence from the record
      (`agent-session.test.ts`), the mark's way through the queue and the edit rule
      (`spoken-messages.test.ts`).
14. **A download says how far it is** (2026-12-13, owner report on the 6T right after a restart: the
    entry said "Das Sprachmodell wird geladen …" and push to talk did not work). **It was a
    download, not a load**: the phone had been set up anew, the model cache was empty, and the
    first press fetched the offline model (670 MB), which took 21 minutes on that link behind
    one unchanging line. The German line read as "is loading", which is what the report took it
    for. Nothing stuck: the download ended and dictation worked.
    - **The line carries the percent** (`downloadingLine`, `core/model-download.ts`): the ports'
      `install` takes an `onProgress` with the part that has arrived, `PushToTalk` and `HandsFree`
      keep it as `installing.percent`, one state per whole percent. The German catalogue says
      "heruntergeladen".
    - **A hold made during the download says that nothing was recorded** (`PushToTalkMiss`
      `installing`). It records nothing on purpose: a recording cannot wait out a download of
      minutes. The on-screen button stays pressable for it (`explains`), and a press that started
      or met a download is never a tap (`VoiceButtonTalk.downloading`): it neither cancels the
      download nor switches to the conversation, whose own model would be a second download. A
      download that fails ends as "Dictation failed: …" and the next press starts it again; it
      says why by what the download itself showed (`model-install.ts`: host unreachable, an
      HTTP status, a file that changed at the source, a full disk), and the technical detail
      goes to the log. `@gjsify/speech-recognition` fetches the files, from pinned commits since
      gjsify/gjsify#2853; lotsman only watches the requests, because a reason read from an
      error's wording would break with the next wording.
    - **It says that it happens once**: the button's tooltip before the download and the sentence
      of a hold made during it ("the one-time model download is still running").
    - **A restart does not start it over.** The download is not resumed by itself, but the next
      press continues it: gjsify's downloader keeps the `.part`, asks for the rest with a `Range`
      request, hashes what was already there and reports progress from that offset, so the percent
      goes on where it stopped. Read in `@gjsify/model-store` 0.64.72, not measured on the phone.
    - **On a metered connection it asks first** (`DownloadConsent`, `downloadAllowed`). Nothing
      asked before: the press was the consent, on mobile data too. Now `PushToTalk.install` and
      `HandsFree.start` ask when `Gio.NetworkMonitor` calls the connection metered, with the
      size and "downloaded once"; "Not now" leaves the button as it was and ends a conversation
      that was starting; a start that ends under the open question takes it away
      (`DownloadConsent.dismiss`). Off a metered connection nothing changed. It rests on the system marking
      the modem's connection as metered, which is not verified on the 6T.
    - **Loading, measured again** (6T, own process, model cached, nothing else heavy running):
      5.3 s for the first load and 4.4 s for the second, 1.2 to 1.3 GB resident while loaded.
      This wait is the one point 6 already makes honest: the hold records from the press, the
      model loads beside it, and a release before it is ready stays "Transcribing…".
    - **Still not warmed at start or on focus.** It would save at most those 5 s on the first
      short dictation and hold 1.2 GB for it; point 6 stands. The streaming model of a
      conversation is a second download with the same line.

## Which model hears what (measured 2026-12-10)

Owner report from the 6T: German said in a conversation comes back half English, while push to talk
hears the same person well. Measured on the phone with files only (2 threads, no sound played):
`app/tests/probes/recognition-models.ts` for one model at a time, `hands-free-quality.ts` for the
conversation path. The audio: 8 recordings of MInDS-14 de-DE (people on a phone line), 6 of MLS
German (read aloud), and synthetic sentences full of the English terms a developer says ("hard", a
TTS voice). Each is heard clean ("file") and as a phone on a table hears it ("far"). Word error in
percent, file / far:

| Model | MInDS | MLS | hard | terms heard | decode per 1 s | load | resident |
|---|---|---|---|---|---|---|---|
| `zipformer-de-kroko` (streaming, the conversation) | 7.7 / 12.7 | 17.2 / 27.3 | 17.9 / 22.3 | 10 of 24 | 95 ms | 6.3 s | 332 MB |
| `parakeet-tdt-0.6b-v3-int8` (offline, push to talk) | 11.3 / 23.2 | 15.6 / 39.8 | 20.7 / 32.1 | 11 of 24 | 510 ms | 7.4 s | 1622 MB |
| NeMo FastConformer hybrid large, German (candidate) | 12.7 / 26.1 | 10.9 / 18.0 | 26.1 / 32.1 | 6 of 24 | 113 ms | 2.1 s | 604 MB |
| NeMo FastConformer en-de-es-fr (candidate) | 19.7 / 38.7 | 11.7 / 25.0 | 22.3 / 35.3 | 7 of 24 | 118 ms | 2.1 s | 612 MB |

Fourteen recordings are a rough measure: a few points either way are noise, a factor of two is not.

1. **The report is not reproduced, and the model is not the cause the numbers show.** No model put
   English function words into German speech. What every one of them gets wrong is the English
   loanword and the proper name: "Lotsman" becomes "Botsman", "Commit" "Comit", "Pull Request" and
   "Push-to-talk" come out as noise; the best model hears 11 of 24 such terms. The streaming model
   is not the weaker one: it is as good as the offline model or better on two of the three sets,
   and clearly better far from the microphone. Still unmeasured is the one thing only a
   conversation has, **the echo-cancelled capture**: loading the canceller against a null sink
   stopped PipeWire answering on 2026-12-09, so it was left out again.
   **Measured since (2026-12-11, `app/tests/probes/echo-cancel-heard.ts`, the canceller loaded the
   way the app loads it, no null sink):** a sentence from the speaker with the canceller's reference
   elsewhere, so a voice in the room, comes out at a little over half the level and with the same
   text, no word wrong on either path. The report of that day, a conversation that only ever showed
   "Listening…", was not the canceller's signal but its **node name**: one name per process, and
   from the second conversation of a running Lotsman on the capture got one chunk and then none,
   while `pw-record` read the voice from the same node. Each load now names its own node
   (`echo-cancel.ts`); the probe's `--talk` runs three conversations in one process and prints what
   each hears. Lotsman's own voice is cancelled unevenly on the 6T: sometimes all of it, sometimes
   only the first two seconds, once none.
   **Corrected 2026-12-12 (owner report again: "Listening", and no reaction to speech;
   `app/tests/probes/echo-cancel-repeat.ts`):** the node name was not the cause. A capture that
   opens in the first moments of the canceller's source is deaf for good, whatever the node is
   called: one chunk, then none in 8 s, with PipeWire showing the link. The canceller counted as
   ready when its source's port showed (about 220 ms after the load); the session manager links
   the microphone into it at about 450 ms, and a capture opened 100 ms after the port already
   heard. The first capture of a process is slow to open, so the first conversation after a start
   escaped, and so did the 2026-12-11 check, which ran with a fresh process each time. After any
   push-to-talk dictation every conversation was deaf: four of four loads in the probe, none of
   four since. Two changes: the canceller is ready when the microphone's link into it shows
   (`echo-cancel.ts`), and core no longer trusts an open capture: `DEAF_MS` (1.5 s) without a
   chunk takes "Listening" off the bar and opens the microphone once more, and a second silence
   ends the conversation with "The microphone delivers no sound" (`hands-free.ts`). The link is a
   measured signal, not a documented one; the watchdog is what holds if it stops being enough.
   The watchdog gives a read 50 ms on top (a main loop that stood still makes it and the read due
   at once), and a capture that fell silent while the model loaded is opened again before the bar
   says "Listening" at all. What stays: a capture that goes deaf under an open "Listening…" shows
   that line for those 1.5 s, and waiting for the link opens the microphone about 230 ms later
   than before (up to the canceller's 4 s where the link never shows).
   No test could have seen it: the dictation hook had no conversation engine and no probe built
   the real chat, so a conversation was unreachable in every headless run.
   `app/tests/probes/hands-free-chat.ts` now drives one through `LotsmanChat` on both bars, from
   the tap to listening again, with a scripted microphone — including one that delivers nothing.
   It found the second half of the bug at once: the bar draws `conversationView`, so the new line
   in `handsFreeView` alone never reached the screen.
2. **Hearing each utterance a second time was tried and withdrawn.** The streaming model ended the
   turn and the offline model re-heard the utterance for the text that is sent. Through core's
   `HandsFree` at real-time pace on the far audio: word error 17.6 % and 28.1 % on the two recorded
   sets with the streaming text, 22.5 % and 36.7 % with the second hearing; the text left 1.4 to
   2.0 s after the last word without it and 6.0 to 8.5 s with it, and both models together held
   1144 MB. Worse text, four to six seconds more per turn and a gigabyte: not built.
   *Correction 2026-12-25:* the app did it from 2026-12-11 (`2cb1e458`) until
   [ADR 0061](0061-the-main-session-as-voice-assistant.md), slice 1. Core keeps the port
   (`UtteranceRefiner`) for a host with a better model.
3. **No model is switched.** Neither candidate beats what is installed on the speech that matters
   here. The German FastConformer is the one worth a larger test **for push to talk**: it loads in
   2 s instead of 7, holds 0.6 GB instead of 1.6, decodes four times faster and reads clean German
   best, but it loses the most developer terms and is no better on phone-line speech. A switch is
   a new entry in gjsify's model manifest, not an app change.
4. **What would help next, in the order of what it costs:** hotwords for the term list on a model
   that takes them (the transducers do with `modified_beam_search`; Parakeet's manifest entry says
   no), measured with the same probe; then the echo-cancelled path measured without touching the
   session's PipeWire (a private instance); then a recording set of the owner's own voice, kept
   outside the repository.

## Silence, the warning and the end of a turn

Owner feedback from the OnePlus 6T: the conversation sometimes ended while the person was thinking.

1. **The idle timeout is 30 s, not 10, and a setting.** `conversationIdleSeconds` in `settings.json`
   (`0` = never end by silence; tap, Esc and F8 still end it). It counts audio time only while the agent
   is idle and nothing is queued, and **any** recognised speech, even below a full utterance, starts it
   over.
2. **The end is visible first.** In the last 5 s (`ENDING_WARNING_SECONDS`) the state carries `endsIn`;
   the bar says "Stops listening soon…" where the placeholder stands. Speech, a keystroke or a tap
   on the bar (`keepAlive`) cancels it. No sound cue. (Until 2026-12-11 a draining bar in the
   conversation view; see point 10 of "The microphone button".)
3. **A pause for thought is not a turn.** An endpoint of the recogniser only counts once the text has
   been unchanged for `conversationEndOfTurnMs` (default and floor 1200 ms; a lower value is raised).
   Since gjsify's `openStreamingPipeline({ endOfTurnMs })` the setting is also handed to the
   recogniser: a voice-activity detector ends the turn after exactly that silence (the model's
   own rules are set to it as the fallback), and the pipeline pads the last decode step itself.
4. **Measured (OnePlus 6T, `zipformer-de-kroko`, synthetic Piper speech, files only, no microphone).** One
   sentence cut in the middle by a 0.8 s and by a 1.5 s pause stayed **one** endpoint each, with the
   text complete (the 1.5 s pause only added a full stop). The endpoint came about 2.9 s after the
   speech ended (no pause), 3.2 s (1.5 s pause), with the text unchanged for 1.3 s before it. The
   1200 ms gate therefore adds **no latency** on this model: the recogniser already waits longer.
   With the detector the end of turn is expected at about 1.2 s plus one decode of the tail (the
   120-235 ms measured above), instead of 2.9-3.2 s. *Not yet measured on the phone*: the figure
   is derived from the model measurements here; re-measure after the phone integration.
   The 500 ms budget counts from the end-of-turn decision, i.e. text latency after it, as before; the
   end-of-turn wait itself is a different, larger number and is the trade for not cutting people off.
5. **Still too early, 2026-12-09.** Renewed owner feedback on the 6T: a turn still gets sent while
   the person is mid-pause, thinking. `conversationEndOfTurnMs`'s default and floor moved from 1200
   to 1800 ms (`hands-free.ts`). This is a second guess in the same direction, not a new measurement
   of real speech on the phone — point 4's numbers were synthetic Piper audio, off-device. The real
   fix is likely proper endpointing (the model's own confidence, not a fixed silence) or a
   per-person tunable exposed in the settings sheet rather than only `settings.json`; neither is
   built yet.
6. **The text decides how long the wait is, and a wait is one message** (2026-12-12, owner report:
   "Der Freihandmodus ist … an" went out as two messages). The recogniser's endpoint no longer sends.
   The utterance is *held* and a grace runs in audio time (`turn-end.ts`, pure):
    - **The ending sets the grace.** A closed answer ("ja", "stop") goes at the endpoint. A fragment
      that could stand alone waits a short grace. One that ends on a word no sentence ends on (an
      article, a preposition, an auxiliary, "und"), or on a comma, colon or dash, waits the long one.
      A final full stop is not evidence: the streaming model closes every fragment with one. It is
      a word list, not a model; wrong both ways costs at most a late send or the short grace.
    - **Speech during the grace joins and starts the countdown over.** The halves go out as one
      message; the bar says "Waiting… <text>" meanwhile, so the wait does not look like a hang.
    - **A setting with three steps**, short / normal / long, in the preferences and
      `settings.json`. From the last word to the send (answer / finished / unfinished): short
      1.2 / 1.5 / 3.0 s, normal 1.5 / 2.5 / 5.0 s, long 1.8 / 4.0 / 8.0 s. **Default: normal**,
      the patient side of the flat 1.8 s it replaces. The owner asked for the wait, and a late send
      costs less than a split one. The key is `conversationPatience`; a `conversationEndOfTurnMs`
      that is set (points 3 and 5) still sets the recogniser's silence, the grace comes on top.
    - **Push to talk is untouched**: a hold ends when the finger lifts.
    - *Not measured on real speech on the phone*: the times are chosen, the word lists are written
      from the reported sentences. Covered by unit tests and the `hands-free-chat` probe.
7. **Send while listening** (2026-12-12, owner spec: the wait of point 6 needs a way to skip it).
   While recognised speech is pending (a partial text, or a held fragment in its grace) the action
   button is **Send** instead of the headset, and Enter in the empty entry does the same:
    - A tap takes what was heard (`HandsFree.takePending()`): the held fragment plus the
      recogniser's tail, flushed with `finish()`. **No audio is cut**; what the microphone delivers
      from then on is the next utterance. The message is sent at once and the conversation goes on.
    - With nothing pending the button is the headset and ends the conversation, as before. So the
      way out is at most one tap later.
    - **Typed text and pending speech are one message**, typed first, then the heard words: the
      person typed before they spoke to the end, and two messages seconds apart read as two requests.
    - **An utterance already on its way out is not taken again** (review, 2026-12-12): between its
      end and its send the recogniser still holds the text, and a tap then would have sent it twice.
    - Same button, same place (`setAction` swaps the icon as it does for Send and Stop): nothing
      moves under the finger (point 8 of "The microphone button").

## Lotsman's own voice

Owner report 2026-12-12, phone speaker, no headset: four times in a row the end of the answer that
was read aloud came back as a message of the person's ("…ohne auf die Pause zu warten." as "ohne auf
die Post zu warten.", "…als deine Eingabe versteht." as "abe verstehen."), and "not only the end".

1. **The microphone logic asked the wrong clock** (2026-12-12). `speaking()` was asked when a chunk
   was *decoded*, not when it was *recorded*. The listening loop runs behind the microphone: capture
   buffers while the recogniser loads, and decoding competes with the synthesiser for the phone's
   cores. Audio recorded while the voice sounded was therefore processed when the voice had already
   stopped; only the fixed 300 ms after the voice were dropped, and the rest went to the recogniser
   as the person's speech. **Fix: every chunk carries its capture time** (arrival minus what was
   read since, exact whenever the read had to wait), the loop keeps until when the voice may have
   sounded (`#voiceUntil`, sampled, so the later bound), and a chunk recorded before that counts as
   voice whenever it is decoded. *Found by reading the code, with a unit test that reproduces the
   lag; not measured on the phone.* The reports fit it (the tail of the last sentence, on a loaded
   phone), but a second cause is not excluded. Hence point 2.
2. **A net that compares the words** (`echo-net.ts`, pure). An utterance that ends within 5 s of the
   voice (`ECHO_NET_MS`) is compared with the last 12 sentences read aloud. If it repeats them it is
   dropped, never sent; the bar says "Ignored my own voice: “…”" for three seconds, nothing more. A
   fragment that waits (point 6 of "Silence…") keeps waiting. The rule, from the reported pairs:
    - a run of the spoken words in order, single words misheard (a few letters off in a long word)
      and the first one clipped;
    - **the shorter, the stricter**, because a person answers in words of the question: three words
      or more may match anywhere in what was spoken (one word in five may be wrong), two only at the
      end of a sentence, one only when it is a whole spoken sentence ("Echo.");
    - so "Ja, den Kopfhörer." and "Den Kopfhörer." after "…hilft ein Kopfhörer." are the person.
   The five reported pairs are fixtures, with the counter-examples
   (`app/tests/unit/core/echo-net.test.ts`). **Known price**: a person who repeats three or more
   words of the answer verbatim within 5 s is ignored once, and sees it.
3. **Residue is not a barge-in** (2026-12-12). With the echo canceller the microphone stays open
   while the voice runs, and talking interrupts it. Words the recogniser makes of the microphone
   then that repeat what is being spoken are the canceller's residue: they no longer stop the voice.
   A single word is compared whole, so "Halt" is not taken for the end of "Inhalt". A fragment that
   waits keeps only its own audio: an echo dropped during the wait does not reach a second hearing.
4. **The recogniser does not hear the residue at all** (2026-12-25, `residue-gate.ts`). It was mixed
   into short words said over the voice: "Stopp." came out as "angestaubt". While the voice runs the
   recogniser now gets only what is loud enough to be a person, and silence otherwise. Residue louder
   than that level is still caught by point 3.
