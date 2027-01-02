# Where a voice conversation stands

Measured on 2026-12-25 for [ADR 0061](../adr/0061-the-main-session-as-voice-assistant.md): what a conversation with the
main session needs, what is built, and how long each step takes.

**How.** The app's own engines and `HandsFree`, `ReadAloud` and `LotsmanChat`, driven by two probes
(`app/tests/probes/voice-turn-timing.ts`, `voice-gaps.ts`). The speech is synthetic (Piper, Thorsten medium) and is fed
in at real-time pace as if it came from a microphone; what Lotsman says goes to a silent stand-in player. No microphone
and no speaker was used. The agent is a stand-in that answers at once.

**Where.** i9-10900K, busy with other work (load 14 to 36 on 20 threads), so the times are upper values for this
computer. Three to four sentences per case: enough to see seconds, not tenths.

**Not measured:** a real agent, a real room, a real headset, the phone. Phone numbers below are older ones from
[ADR 0010](../adr/0010-conversation-mode.md) and marked.

## What is there

| A conversation needs | State | Seen in the run |
|---|---|---|
| Start by tap, hold or key | built | Works. The key and `app.listen` start the chat that is **on screen**, not the main session (read in the code; since slice 4 the main session) |
| Hearing | built | Local, 68 MB model, German. Listens 3.7 s after the first tap |
| Hearing each sentence a second time with a larger model | built, though ADR 0010 says it was withdrawn | 0.6 to 1 s slower per turn, about 900 MB more, text no better here |
| End of turn | built | A finished sentence leaves after 2.6 s, a pause of 2.5 s inside a sentence does not split it. "Stopp." needs 4.5 s |
| Interrupting | wired, does not hold | Long sentences stop the voice after 0.8 to 1.9 s. **"Stopp." and "Warte mal." do not stop it and are lost** |
| Not hearing itself | wired, unproven in a room | With a simulated echo 26 dB down it did not interrupt itself. An interruption then starts with Lotsman's own words |
| First sound | built | "Mmh…" 0.1 s after the message is sent. The first one in a conversation takes 2 s more, the voice starts cold |
| Speaking while tools run | half | What the agent writes in between is spoken. If it writes nothing, 8 s of work were 8 s of silence |
| "Stopp" while it works | missing | The word waits in the queue as a message; the turn goes on |
| Spoken questions and answers | missing (built in slice 2) | The question is not spoken. "Ja" leaves it open and waits as a message |
| Going on after a pause | built | Ends after 30 s of silence, with a warning; a tap goes on in the same chat |
| Listening again after an answer | built, slow | 2.4 s: the recogniser is closed and loaded again after every answer. What is said meanwhile is kept |
| Being told that a child is done, in a conversation | half | Spoken, but only after a full turn of the agent |
| The same after the conversation | missing | Nothing is said, the notice is only on screen |
| Night, locked screen, company | missing | Nothing in the voice code asks for them |
| Reminders | missing | Nothing in Lotsman starts at a time |
| Speaking on the phone to the main session of the PC | possible, never tried | Another device's chat gets the same voice parts as a local one (read in the code). Reaching the PC away from home needs a VPN or [ADR 0059](../adr/0059-devices-over-the-internet.md) |

## How long it takes

Times in seconds, median and range.

| Step | This computer | Note |
|---|---|---|
| Tap to listening | 3.7 | 2.0 when only the model is loaded; 6.1 with the second hearing. Phone: model alone about 6 (ADR 0010) |
| End of speech to end of turn | 1.7 | the waiting time of the setting *Normal* |
| End of speech to message sent | 2.63 (2.61 to 2.64) | 3.40 (3.20 to 3.60) with the second hearing |
| … "Ja." and "Nein." | 1.7 | short answers are known |
| … "Stopp." | 4.5 | taken for an unfinished sentence |
| … *Short* patience instead | 1.61 (1.61 to 1.65) | but it split the sentence with the 2.5 s pause |
| Message sent to "Mmh…" | 0.08 | |
| Message sent to first answer sentence | 0.86 | agent at 0 s, 28 words a second |
| **Last word to first answer sentence** | **3.45** | **no agent time in it.** ADR 0009 allows 2.5 for everything |
| Voice, per sentence | 0.06 to 0.5 | cold start 1.8 to 2.5 |
| End of answer to listening again | 2.42 (2.37 to 2.69) | about 6 on the phone, estimated from the model's load time there |

Memory: the streaming model 162 MB, with the second hearing 1,065 MB.

**The agent's own time comes on top and is not known.** As a hint only: the phone assistant Sprechstunde measured 0.5 s
to the first word with a small hosted model and a short prompt. A coding agent with its tools will need longer.

## After slice 1

Measured on 2026-12-25 with the same probe on the same busy computer (load 25 to 39 on 20 threads), four turns or one
to three words per case. Built: no second hearing, one recogniser for the whole conversation, the voice loaded with the
microphone, "Mmh…" only after a second without an answer, command words.

| Step, seconds | Before | Now |
|---|---|---|
| Last word to first answer sentence, *Normal* | 3.45 | 2.91 (2.88 to 3.03), of it 2.5 waiting time of the setting |
| … *Short* | not measured | **1.94** (1.87 to 1.94) |
| … first turn of a conversation | 2 more | the same as the others |
| End of answer to listening again | 2.42 | **0.22 to 0.26** (0.16 to 0.28) |
| "Stopp." over the voice to silence | not heard | 0.6 |
| "Warte mal." over the voice to silence | not heard | 0.9 to 1.0 |
| "Stopp.", "Halt." while it works | 4.5, then waited as a message | 0.5 to 1.9, ends the turn |
| "Warte mal.", "Einen Moment bitte." while it works | waited as a message | 0.7 to 1.4, nothing is said until the person goes on |

The recogniser writes in steps of about 1.3 s: that is the spread. "Stopp den Testlauf bitte." and "Warte nicht auf die
Tests." stay messages. **"Ruhe!" is not reliable**: the model wrote "Buhl!" or "Cool". Then the voice goes on, or it
stops and the wrong word goes out as a message.

**Lotsman saying "Stopp" itself** (`echo`). Its own voice says "… laut sagen Stopp" and "… warte einen Moment", and the
microphone hears it 26 dB down, 10 dB down (a canceller that hardly works), and 10 dB down with 0.4 s delay (as over
Bluetooth). No command and no message in any of the six cases. At 10 dB it sometimes took its own voice for a person and
stopped reading; that costs the rest of the answer, nothing else.

**What only a real room shows:** how much the canceller of a real speaker leaves, above all on the OnePlus 6T; whether
people say "Stopp" loud enough over the voice (the level is 0.015); noise and other people, where a word may need the
long pause again; and real voices, since everything here was one synthetic one.

### Memory

| MB | This computer |
|---|---|
| Lotsman's process in a conversation | +170 (the recogniser), the same after four answers |
| Voice process | 142 to 184, **ended with the conversation** |
| The offline model of the second hearing | no longer loaded, about 900 less |
| Lotsman's process after the conversation | **still +140 to 155** |

The last line is not what it should be. The recogniser is closed with the conversation, however it ends, and its memory
is free, but the C library keeps it for the process. Four times opened and closed in a row: 62 MB became 203, 307, 419
and 427. With a `malloc_trim` after closing it was back at about 93 to 121 every time. So it is no leak and it is used
again, but the system does not get it back. The call belongs into `close()` of `@gjsify/sherpa-native`; Lotsman cannot
make it from JavaScript. The old loop loaded the model again after every answer, so it must have paid this per answer (not
measured in the app); now it is once per conversation.

**On a phone with 6 GB** nothing was measured. From older numbers (ADR 0010): the recogniser takes 332 MB there, and the
second hearing, which is gone, took about 1.0 GB.

### Repeated on a quieter computer

2026-12-25, load 17 to 20: the load made no difference. *Short* 1.88 (1.83 to 1.89), *Normal* 2.86 (2.80 to 2.87),
listening again after 0.20 to 0.28, "Stopp." over the voice 0.6, "Warte mal." 1.0. "Ruhe!" worked this time.

## After slice 2

Questions said aloud, measured with the part `question` on the same day: eight scenes per run, the voice synthetic and
the same for Lotsman and the person.

| Lotsman's own voice in the microphone | Runs | Wrong yes or no | Real answers not taken |
|---|---|---|---|
| 26 dB down, echo cancelled | 3 | 0 | 0 |
| 10 dB down, a canceller that hardly works | 3 | 0 | 2 to 4 of 5 |
| 10 dB down and 0.4 s late | 8 | 0 | 1 to 5 of 5 |
| no canceller, microphone closed while it speaks | 3 | 0 | 1 or 2 of 5 |
| the same, echo 0.4 s late | 1 | 0 | 2 of 5 |
| the same, echo 0.8 s late | 3 | 0 | 4 or 5 of 5 |

- **Its own voice never answered**, with "ja oder nein" in the question or without.
- An answer that is not taken costs a second one: Lotsman asks again, after that the question is left to the screen.
- **An answer that starts within about 0.3 s after the question is lost where there is no canceller**: that stretch is
  not listened to, for the echo. Nothing is said then; say it again.
- End of "Ja" to the answer being given: 1.3 to 1.7 with *Short* (once 4.0), 1.9 with *Normal*. It is the waiting time of the
  setting.
- **Not good at 10 dB**: once in about 90 scenes Lotsman's sentence "Die Frage bleibt auf dem Bildschirm" came back so
  misheard that it went out as a message. It allows nothing, but the agent reads it.
- Found on the way: the local voice sometimes fails on a sentence right after it was silenced, without a sound and
  without a word. A question is now said again then. An ordinary sentence of an answer is still lost.

Only a room shows how strong the echo on a real speaker is, whether other people's "ja" is taken for the person's (it
is: nothing here tells voices apart), and how short a "ja" may be on the phone's microphone.

## After slice 3

No new delays were measured; two probes play scenes with a silent voice and a scripted ear, so they show order and
rights, not sound. `spoken-children.ts` drives the real window with a main session and a child (10 runs, all as below),
`voice-gaps.ts` a single chat.

- The child asks to change a file: its title and the question are said, "ja" allows that one call in the child's chat.
- The child is done: "Tests ist fertig" comes after the person's sentence and after an open question, never into them.
- *Text only*: nothing is said, a question stays open, and "ja" goes to the agent as a message.
- After the conversation: a promised notice is said once, or is a notification.
- Found on the way: a session that ended in the instant before its hidden chat was put away never told the main session
  that it was done. Fixed.

Only a room shows whether six words of a title are understood by ear, and whether "Einen Moment" after 4 s calms or
annoys. Do Not Disturb and the lock were tried as values, not on a desktop that has them on.

## The hosted voice

**Against a stand-in, not against ElevenLabs.** Measured on 2027-01-02 with the part `voice` of the probe (load about 16 on
20 threads), for slice 1 of [ADR 0069](../adr/0069-a-conversation-through-hosted-speech.md). The stand-in on this computer begins
its answer after a fixed time and sends audio five times as fast as it sounds. So these numbers show what Lotsman adds, and how
it behaves when something goes wrong. How fast the service is, and the phone, are not measured. Four answers of three sentences.

| Step, seconds | Service begins after 0.30 | after 0.55 |
|---|---|---|
| First sentence written to its first sound | 0.32 (0.31 to 0.32) | 0.57 (0.56 to 0.57) |
| Holes between sentences | none | none |
| "Stopp" or a tap to silence | 0.001 | 0.001 |
| The first request is never answered: first sound | 1.8 | 2.1 |
| No request is answered: the local voice begins | 4.0 | 4.0 |
| Credit used up: the local voice begins | 0.01 | 0.01 |
| Connection lost in the first sentence: the local voice begins | 2.4 | 2.6 |

- 0.55 is what Sprechstunde measured with another service. Lotsman adds about 0.02.
- The sound itself begins a little later than here: the player needs up to 0.1 to start. Tried with `pw-cat` of PipeWire 1.6.12 on
  an audio server of its own without a device: 2.0 of audio are over after 2.1, a hole of 1.0 in the input does no harm, it takes
  about 1.4 ahead, and after being killed it is gone in 0.002.
- Not tried: whether `eleven_v4_turbo` answers at this address, its byte order, how sentences join, and the phone's audio server
  under load.

## The hosted conversation

**Against stand-ins, not against the services.** Measured on 2027-01-02 with the part `talk` of the probe (load 8 to 15 on
20 threads), for slice 2 of ADR 0069: hearing and the voice of ElevenLabs over real sockets on this computer, microphone closed
while Lotsman speaks, patience *Normal*, four questions each. **Assumed, and not known:** a word is written down 0.15 after it
was said; a turn ends after 0.40 (elbic), 0.60 (Mistral) or 0.65 (ElevenLabs) of silence, from what their docs say about the
shortest pause; the voice begins after 0.55. The agent takes 0.6 to its first word and writes 28 words a second. The recogniser
of this device is a stand-in too, which loads for 2.0. So the columns compare the assumptions, not the vendors.

| Step, seconds | elbic | Mistral | ElevenLabs |
|---|---|---|---|
| Last word to message sent | 0.65 (0.55 to 0.66) | 1.00 (1.00 to 1.01) | 0.90 (0.85 to 0.96) |
| **Last word to first sound** | **1.89 (1.79 to 1.89)** | **2.24 (2.23 to 2.24)** | **2.14 (2.08 to 2.20)** |
| End of answer to listening again | 0.26 | 0.27 | 0.27 |
| Connection cut in the middle of a sentence: sent whole after | 0.64 | 0.95 | 0.85 |
| Service silent from the middle of a sentence on: this device sends it whole after | 4.7 | 5.0 | 4.7 |
| Credit used up: this device sends it whole after | 2.6 | 2.5 | 2.5 |

- Tap to listening took 0.01; what is said before the connection stands is kept.
- One connection served each conversation, no model was loaded here for it, and it took 6 to 7 MB.
- Mistral's turn has 0.3 more in it than its pause: the last words are asked for and come after it.
- With the recogniser here, the step "last word to message" takes 2.86 at *Normal*.
- The target of ADR 0069 is 2.0 to the first sound. Lotsman's own time is small; whether it is met is up to the service's patience and the agent.
- Not tried: the services, a room, the phone, how often a service ends a turn too early.

## What Lotsman adds around the agent

Measured on 2027-01-02 with `app/tests/probes/talk-path.ts` (load 29 to 42 on 20 threads), for point 9 of ADR 0069: the real chat on a
session host behind its link, hearing and voice as stand-ins. The agent is a stand-in too and takes 0.8 s to start and 1.1 s to open
a session, as Claude did (below). One run each, so read them as sizes, not as exact values.

| Milliseconds | | Before | Now |
|---|---|---|---|
| The service's end of turn to the message at the agent | first message of a new chat | 2070 | **1142** |
| | first message after the agent rested | 2039 | **30** |
| | every other one | 27 to 40 | 31 to 37 |
| End of the first sentence to the request for its sound | more text follows at once | 20 | 29 |
| | the answer is one sentence | 75 | 61 to 105 |
| | **one sentence, then 3 s of work** | 3023 | **340** |

- **Before, the agent started with the first message.** Now it starts at the tap on the conversation, and the session is loaded then. A new
  chat still opens its session with the first message, because folder, model and servers can be changed until then: that is what is left there.
  The stand-in has three seconds between the tap and the first words; somebody who speaks at once waits for the rest.
- **A last sentence used to wait for the next word or the end of the turn.** "Ich prüfe das kurz." was said after the work. Now 0.2 s without
  new text are enough. "z. B.", "3." and the like still wait.
- The rest is small and stays: a message goes out with the next piece of microphone sound (about 20), and the link and the log of the
  stand-in are in the numbers.

**Claude Haiku 5.5 at low effort**, one short run on the same day through its real adapter (load 18 to 21), with the main session's instructions, the talking
context and Lotsman's tools:

| Milliseconds | New session | After a rest |
|---|---|---|
| Start of the agent | 761 | 844 |
| Open the session | 917 | 1135 |
| Set model and effort | 123 | 104 |
| First message to first word | 2212 | 1921 |
| The next ones | 994, 618, 667 | 671 |
| Last word to the end of the turn | 32 to 47 | |

Short answers were whole after 750 to 1150. The first message of a process is the slow one. Not measured: the same with a strong model, a long
conversation, the phone.

## What follows

As of before slice 1:

1. The loop alone uses more than the whole budget. A faster model does not help before the loop is faster.
2. A person cannot stop it by voice with the words people use.
3. Everything that waits for the person is silent, which makes blind use impossible today.

## Doing it again

```sh
./node_modules/.bin/gjsify build app/tests/probes/voice-turn-timing.ts --app gjs --outfile /tmp/timing.gjs.mjs
PIPEWIRE_REMOTE=/nonexistent PULSE_SERVER=unix:/nonexistent ./node_modules/.bin/gjsify run /tmp/timing.gjs.mjs hear
```

Parts: `hear`, `answer`, `interrupt`; options in the file's head. It needs the models of a Lotsman that has spoken once.
`voice` for the hosted voice and `talk` for a whole hosted conversation, both without models. `command` and `echo` for the command words, `question` for spoken questions. `voice-gaps.ts` and `talk-path.ts` need a display (`headless-run`).
