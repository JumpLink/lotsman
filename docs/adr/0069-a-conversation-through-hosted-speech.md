# 69. A conversation through hosted speech

- Status: **Proposed**
- Date: 2027-01-02
- Amended: 2027-01-02, slice 1 (the voice) built; points 4 and 5 say how
- Amended: 2027-01-02, hearing and voice are two choices, and hearing has three services, a European one first (points 1 and 10)
- Amended: 2027-01-02, slice 2 (hearing) built; points 2, 3, 5, 6, 7 and 10 say how
- Amended: 2027-01-02, dictating goes through the same service (slice 3, without the phone); point 8 says how
- Amended: 2027-01-02, the fast model is offered, the agent starts with the conversation; point 9 says how
- Deciders: Pascal Garber
- Related: [ADR 0061](0061-the-main-session-as-voice-assistant.md) (point 5 and its order of work are narrowed here),
  [ADR 0022](0022-speaking-through-a-server.md) (the hosted voice, its key, the local floor),
  [ADR 0010](0010-conversation-mode.md) and [0009](0009-voice-as-a-surface.md) (conversation, privacy),
  [where we stand](../voice/assistant-baseline.md)

## Context

The person wants to talk with Lotsman on a OnePlus 6T as fluently as with Sprechstunde, and with hosted models, because the
phone is too slow for the local ones. The voice shall be one of ElevenLabs.

Where the time goes today:

| Step | Now | Sprechstunde (16 October 2026, small sample) |
|---|---|---|
| Last word to end of turn | 1.9 s (*Short*), 2.9 s (*Normal*) | 0.76 to 0.89 s |
| Agent to its first word | about 2 s (Claude, warm, few samples) | 0.50 s |
| Text to first sound | 0.1 to 0.5 s, 2 s when cold; more on the phone | 0.54 s |
| Ready after the tap, on the phone | about 6 s (model load, older number) | none |

The long wait at the end is there because silence alone cannot tell a pause from an end, and the local model's full stops
mean nothing. Hosted recognisers now predict the end of a turn themselves: elbic Kugel Ear 1 (`kugelturn`, [6]), Mistral Voxtral
realtime (`turn_detection`, [2]) and ElevenLabs Scribe v3 Live (`commit_strategy=turn_prediction`, [1]).

The person prefers services from Europe where there are good ones, and wants a choice of several for hearing.

## Decision

1. **Hearing and voice are two choices, each on this device by default.** Hearing: this device, elbic (recommended), Mistral, ElevenLabs,
   in this order. Voice: as in ADR 0022, with ElevenLabs (`eleven_v4_turbo`) added, picked by name from the account's own list and
   listened to, not typed as an id. So the microphone can go to a European service while the voice is one of ElevenLabs.
   **A conversation goes only to the service the person chose.** When it fails, this device takes over, never another service.
   Each service has one plain line in the preferences: where it is, what it costs, what it keeps. This replaces "one switch for
   the conversation" of the first version of this ADR.
   Built so: `hearing.provider` in the settings, beside `speech`; a file without it keeps the microphone here.
2. **The service decides when a turn ends.** A new endpoint source `turn` is sent at once, without the grace of `turn-end.ts`.
   Command words, closed answers, the echo net and joining what is said in a pause stay as they are. *Patience* sets the
   service's thresholds instead of a silence.
   Built so, as first guesses to be measured with people (*Short*, *Normal*, *Long*):

   | | Setting | Ends in any case after |
   |---|---|---|
   | elbic | `responsive`, `responsive`, `conservative`: it has two levels only | 3.5, 3.5, 3 s |
   | Mistral | shortest pause 0.3, 0.5, 1 s; the vendor's "aggressive", its default, and a more careful one | 2.5, 3, 4 s |
   | ElevenLabs | sure to 0.8, 0.9, 0.95, or half as sure after 0.5, 1, 2 s | 1.2, 2, 3 s |

   **Mistral's text lags**: the last words of a turn come after its end ([2]). So Lotsman asks for them (`flush_now`) and sends the message when
   they are there (`flush_done`), or 0.8 s later when no answer comes: the docs describe both, but not together.
3. **An early guess sends nothing.** The services announce a likely end before they are sure. Lotsman may prepare things
   it can throw away (connection, voice). It does not send the message: a turn that is taken back would stay in the agent's
   history and may have called a tool.
   Built so: the port knows the guess (`eager-end`, `resumed`), and nothing is done with it yet. ElevenLabs is not asked for it.
4. **The voice is streamed.** One HTTP request per sentence with the sentence before as context, raw PCM into one player that runs
   for the whole answer, sound from the first piece on. The next sentence is fetched while one plays. No sound after 1.5 s sends a
   second request and the first to answer wins, as in Sprechstunde.
   Built so: `eleven_v4_turbo` is asked at `/v1/text-to-dialogue/stream` with one voice, as the LiveKit plugin does, not at
   `/v1/text-to-speech`; older models such as `eleven_flash_v2_5` are asked there. **The sentence before goes along only with the
   older models**: the vendor says of the dialogue address "not supported by every model" and not by which. To be tried with a key,
   like the model itself: the docs name v4 Turbo only for the WebSocket. A request that failed is repeated at once, one that was
   refused is not. The player is `pw-cat`, else `paplay` or `aplay`. The key follows no redirect.
5. **Nothing falls silent.** A service that is offline, refuses, or hears nothing within 2.5 s after the end of speech hands over to
   the local engine where that is installed; the last 15 s of audio are kept for it. Otherwise Lotsman says on screen what is wrong.
   One notice per failure, and another try a minute later.
   Built so for the voice: the local voice takes over 4 s after a sentence that brought no sound, or after a hole of 2 s in one.
   What had been said before still ends first, and the sentence that failed is said again whole. The notices of ADR 0022 were
   only logged; now they stand in the line under the entry.
   Built so for hearing: a silent service is told from a silent person. ElevenLabs gives a sign of life every second; none for 2.5 s after a
   voice is a failure. elbic and Mistral give none: there it is a voice in the middle of a sentence and no word for 2.5 s, or 5 s of
   voice and nothing written at all, which noise can look like, so that one only opens a new connection. Then two things start at
   once, a new connection and the model of this device, and the first that is ready goes on with the audio kept. elbic does not
   greet, so a new connection to it counts only with its first word. **So a silent service costs about 5 s**, more where the
   model loads slowly. A connection that was cut is opened again once and hears the sentence again; a ping every 5 s finds one
   that is gone without a word. Of a sentence longer than 15 s the text so far stands, and only the rest is heard again. Where this
   device cannot hear, the conversation ends with the reason, and the words heard so far stand in the entry.
6. **The microphone reaches the service only while a conversation listens.** Not before the tap, not while Lotsman speaks without
   echo cancelling, not after the end. A mark shows which service hears. Switched off or changed during a
   conversation, it gets nothing more and this device goes on. `local-only` profiles never use one, and hearing and voice
   are refused separately. Audio and text are never logged.
   Built so: **ElevenLabs closes a connection that sends nothing for 15 s**, and its own keepalive needs audio. The others document no such
   limit. So while the microphone is closed Lotsman sends each of them 0.1 s of silence every 5 s, made here and not recorded. The mark: the entry and the talk view say "elbic
   listens…", and a cloud stands before every other line as long as it does. Not while the
   person types: then the entry shows their text and, as before, nothing is added under it.
   The socket is Soup's, not gjsify's `WebSocket`: that one follows a redirect and hands the key on to the next server.
7. **Talking over Lotsman** needs 0.8 s of voice and two words with a hosted recogniser, Sprechstunde's numbers from real calls.
   "Stopp" and "Warte" keep their own shorter rule. Built so; the recogniser brings its rule along, so that of this device keeps its own.
8. **Push to talk uses the same hearing**, with the release as the end of the turn.
   Built so (`hosted-dictation.ts`): the recording goes out **whole, in one request, when the button is let go**, not as a stream while
   it is held. So a tap and Esc send nothing, and the whole recording is still here when the service fails. All three take a form with a file:
   elbic `kugel-ear-1` at the same price, ElevenLabs `scribe_v3`, Mistral `voxtral-mini-transcribe-3` at €0.003 a minute ([16]), less than its
   realtime model. An answer may take 8 s, and half a second more per second of recording.
   **Asked once per service, at the first hold**: a dialog says that the service gets the recording on release, and that hold records nothing.
   Not in the preferences, where somebody chose a listener for a conversation and may not expect it here. The yes is
   `hearing.dictation` in the settings, and another service is asked about again. A tap asks nothing.
   **The mark**: the cloud stands before the recording's clock, then "elbic writes it down…".
   **The model of this device is not loaded and not downloaded while a service hears.** When the service fails and the model is here, it writes the
   same recording, says why, and goes on for a minute before the service is asked again. When it is **not here**, no download begins
   by itself: a dialog gives the reason and keeps the recording for "Try Again" or "Discard".
   `local-only` and a service switched off while the button is held: nothing goes out.
9. **The one who talks is a fast model.** Lotsman proposes one for the main session when the conversation is set up and changes
   nothing without a yes (ADR 0061, point 1.2). Its instruction while talking asks for one or two short sentences, the answer first.
   Long work goes to sessions of their own.
   Built so (`talk-model.ts`, `packages/widget/src/talk-model.ts`):
   - **Where.** In the main session, and in any other chat of this device as long as nothing was said in it. A chat deep in its work keeps
     its model and is not asked. Nor is anybody asked on a locked screen, in a session of another device, or when a conversation
     goes on in a chat that was started over.
   - **Not with a long history.** Above 60,000 tokens in use no chat is asked, nor when the quick model says that it takes less than there
     is. Another model has read none of it: its first word waits for all of it, it counts against the allowance again, and a smaller window
     may soon force a compaction. The number is a choice, not a measurement: room for a long talk beside instructions and tools, and less than a third of
     a window of 200,000. Where the use is not known, as in a main session after a restart of Lotsman's host until its next answer, it does not
     ask either. Who wants to talk fast there starts the main session over (the "new day" of ADR 0061), or picks the model in the menu.
   - **How.** One dialog at the tap, before anything listens: the reason, "Use Haiku 5.5", "Keep Opus 5.5". Keeping is remembered for
     every chat ("Offer a faster model" in Preferences asks again). Esc is "not now": the conversation starts as it is, and that chat is not asked
     again until Lotsman starts anew. After any answer the conversation begins by itself.
   - **What is fast** is read from the agent's own offer, not from a list of ours: the words makers use for their quick models (haiku, flash,
     mini, small, luna, instant) or "fastest" in the description; of several the newest. Only from the same provider and the same maker as
     the model in use, because what is said goes there. Never a free one, and never the smallest ones (nano, lite), which are too weak for
     the tools. No question when the chat is on a quick one already, when nobody knows its model, or when the agent offers nothing of the kind.
   - **With low effort**, where the agent has that.
   - **The way back.** When the conversation is over and the chat still runs on it, a line above the entry offers "Back to Opus 5.5", with the old effort. A
     line in the chat names both, so after a restart of Lotsman the old model is still known; then it is the model menu. A new chat does not
     start on the model of a conversation.
   - **What it is told** while it talks: begin with the answer, one or two short sentences. On a quick model also: hand what needs careful
     thought, code or more steps to a session on a stronger model, say so, go on talking. A session it starts without naming a model gets
     the agent's default, not the quick one.

   Measured with Claude Haiku 5.5 at low effort in a session with the main session's instructions and Lotsman's tools, on the PC, one short run: first word after
   2.2 s for the first message, then 1.0, 0.6 and 0.7 s ([numbers](../voice/assistant-baseline.md#what-lotsman-adds-around-the-agent)).
   So no second provider is needed for this.
   **The agent starts at the tap, not with the first words.** Starting it and opening the session took about 2 s, which the first answer waited for. Nothing is sent to
   a model by that. And a finished sentence is said after 0.2 s without more text, so "Ich prüfe das kurz." comes before the work and not after it.
10. **One port, one file per vendor.** A vendor is an object of plain functions (`HearingProtocol`): where to connect, the first messages, an
    audio message, and what a message means in Lotsman's words (partial, early guess, resumed, last words on their way, turn with text,
    failed for good or for now). What has to be remembered between messages belongs to one connection (`HearingTalk`). So another
    vendor, Gladia or Speechmatics, would be one more file.
    **An engine gets the headers of a request, never a key** (`speechAccess`): a key the person typed today, later a sign-in through the browser
    whose token is refreshed. The source is asked before every connection and every sentence, and can say "not connected" or "sign in
    again". One credential per vendor serves hearing and voice. It may name a project, which elbic takes as `project_id`; the docs say
    of it only that its dictionaries apply, not that the cost is booked there ([6]). A key belongs to one project anyway.
    **Getting a key** (`speech-key.ts`): a row opens the vendor's key page and names the permissions needed for what is chosen. After
    storing, one free request asks whether the vendor knows the key: elbic `GET /v1/voices?limit=1` (its list of models is public and
    proves nothing), Mistral `GET /v1/models`, ElevenLabs `GET /v1/voices`. A key made for hearing alone is refused the voices, and that
    refusal says that it is known. So "accepts the key" is all that is said: whether it may also hear shows the first conversation.
    Where the vendors differ:

    | | elbic | Mistral | ElevenLabs |
    |---|---|---|---|
    | Speaks first | no | yes, and takes settings only then | yes |
    | Text | the whole turn, replaced | only additions | the whole turn, replaced |
    | Lotsman ends a turn (*Send*, "Stopp") | not possible, the message for it ends the connection too | `flush_now` | `commit` |

    Where a turn cannot be ended, what was sent is taken off the service's next words, and what is to be forgotten is left
    behind with its connection.
11. **A voice that acts on expression tags gets them** (`voice-tags.ts`). Looked up on 2027-01-02:

    | Voice | Tags | In German | Lotsman allows |
    |---|---|---|---|
    | ElevenLabs Eleven v3, v4, v4 Turbo ([17], [18]) | any words in square brackets; stable ones are listed, sounds, accents and singing are "experimental"; "not perfect yet" ([19]) | not said | `[laughs]` `[chuckles]` `[sighs]` `[whispers]` `[curious]` `[excited]` `[surprised]` `[thoughtful]` |
    | Mistral Voxtral TTS 3 ([20]) | 29 emotions and 5 paces as `[emotion=happy]`, pauses, sounds such as `[laugh]` | "untested but expected to work" | `[chuckle]` `[laugh]` `[sigh]` and the emotions happy, excited, surprised, curious, apologetic |
    | elbic ([21]) | none, only breaks, spelling and speed; Lotsman has no voice of it | | |
    | Older models of both, Pocket, this device | none | | |

    Neither vendor says whether a tag costs time.
    - **The agent is told of the tags in its turn's context, and only while the voice that speaks knows them**: a short closed list per model, at most
      one per reply, most replies without. It is read anew for each message, so a voice chosen in the middle of a conversation counts from the next one,
      and while the local voice stands in for a failed service nothing is said of tags.
    - **The record has the words without them.** They are taken out where an answer is written down, so the chat, copies, notifications, titles,
      the search and other agents never see one; `TranscriptEntry.spoken` keeps what was written, and only a voice reads that. A tag the stream
      cuts is held back, a few characters. From the first time an agent was told, this holds for the whole chat, for it repeats what is in its history.
      In every other chat `[laughs]` is ordinary text. Links, citations, `[x]` and code stay as they are.
    - **Each voice gets its own tags only**, also when it changes in the middle of an answer: the local voice none. A voice that acts on tags takes every bracket
      for one, so others lose theirs on the way to it ("[1]" is read "1"). Voxtral gets a tag only with a sentence of up to 80 characters:
      "a tag before a long sentence can end the audio early", says the vendor. The 80 are Lotsman's choice, not the vendor's number.
    - **Lotsman's own sentences have none**, for the title or the command in them is a model's text.
    - **With a chat of a paired device the voice is where the person is.** That device says which voice context holds, and the computer with the agent
      uses it only when it is word for word one of its own, so nothing else gets in front of a message that way. Before, the agent was
      not told at all that such a message was spoken.
    - Not tried with a real voice. To be listened to with a key: German, a tag alone in a short sentence, and whether Voxtral cuts.

**Target:** the first sound of the answer at most 2 s after the last word, at the median, on the phone over WLAN.

## Cost and privacy

Vendors' statements, looked up on 2027-01-02. The preferences say them before a service is chosen.

| Hearing | Where | Per hour of audio | Keeps |
|---|---|---|---|
| elbic (KugelAudio GmbH, Berlin) | EU server, hearing in Italy and Finland ([8], [9]) | €0.48 plus VAT ([10]) | nothing after the request ([9]) |
| Mistral (Paris) | the global server, no place is promised ([11]) | $0.008 or €0.0068 per minute, so €0.41 ([12]) | 30 days to look for abuse ([13]) |
| ElevenLabs (US) | US by default ([14]) | $0.22 ([3]) | may store; nothing kept only for enterprise customers ([5]) |

- elbic's `api.elbic.com` may answer from outside the EU ([8]), so Lotsman uses `api.eu.elbic.com`. Its page on data handling covers
  the text-to-speech API only; that hearing keeps nothing is from its trust pages.
- Mistral has a server for the EU, but whether it hears in real time is not documented. "Zero data retention" does not cover
  models in public preview, and this one is ([12], [15]).
- The voice of ElevenLabs costs $0.04 per 1,000 characters ([4]).
- Ten minutes of talk with 4,000 characters of answers are about $0.25 with any of them.

## Order of work

1. **The voice**: ElevenLabs in `HostedSpeech`, the streamed player, the voice list, the key row. **Built 2027-01-02**, tried
   against a stand-in only ([numbers](../voice/assistant-baseline.md#the-hosted-voice)). A voice is listened to with a sentence in
   the person's own language, said by the service, and not with the vendor's samples, which are mostly English.
2. **Hearing**: the port for a remote recogniser, elbic, Mistral, ElevenLabs, the end of turn, the fallback, the choice. **Built 2027-01-02**,
   tried against stand-ins only ([numbers](../voice/assistant-baseline.md#the-hosted-conversation)). To be tried with a key: audio faster than it
   was spoken (after a lost connection) with all three; whether Mistral answers a flush beside its turn detection, and ElevenLabs a
   commit beside its own; how long elbic and Mistral keep a quiet connection.
3. **Push to talk** through the service. **Built 2027-01-02**, tried against stand-ins only. Then **on the phone**: measured there with the
   probe and a real room. The fast model and its proposal: **built 2027-01-02**, tried with a stand-in agent.
4. **A comparison** of the three with the same German sentences.
5. **Signing in through the browser** instead of a key, where a vendor offers it, over the flow of `mcp-oauth.ts`; then the choice of a project.

Each slice is useful alone.

## Alternatives

- **One switch for hearing and voice together**, with one account. Simpler to explain, but it ties the microphone to the vendor of the voice, and the
  person wants a European service to hear them.
- **Another service when the chosen one fails.** Faster than this device, but the person's voice would go to somebody they did not choose.
- **A speech-to-speech model.** Still no (ADR 0061, point 5.5): a second agent beside ACP, with tools and a gate of its own.
- **One WebSocket for the whole answer's voice.** Saves a request per sentence, but sentences are already whole when they are
  spoken, and cancelling, context and timeouts become Lotsman's to manage. To be looked at again if sentences do not join well.
- **LiveKit as in Sprechstunde.** It needs a server between phone and service; the phone talks to the service directly.
- **Audio from the phone to the PC.** As in ADR 0061: every gap in the network would become a gap in hearing.

## Sources

[1]: https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime
[2]: https://docs.mistral.ai/studio/audio/speech-to-text/turn-detection
[3]: https://elevenlabs.io/realtime-speech-to-text-api
[4]: https://elevenlabs.io/pricing/api
[5]: https://elevenlabs.io/docs/api-reference/text-to-speech/stream
[6]: https://docs.elbic.com/api-reference/endpoints/speech-to-text
[7]: https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-in-realtime
[8]: https://docs.elbic.com/guides/regions
[9]: https://elbic.com/trust/faq
[10]: https://elbic.com/pricing
[11]: https://docs.mistral.ai/inference/regional-inference
[12]: https://docs.mistral.ai/models/voxtral-mini-transcribe-realtime-3-0
[13]: https://legal.mistral.ai/terms/privacy-policy
[14]: https://elevenlabs.io/docs/overview/administration/data-residency
[15]: https://docs.mistral.ai/admin/monitor-comply/zero-data-retention
[16]: https://docs.mistral.ai/models/voxtral-mini-transcribe-3-0
[17]: https://elevenlabs.io/docs/help-center/product/core-capabilities/text-to-speech/how-do-audio-tags-work-with-eleven-v3-and-v4
[18]: https://elevenlabs.io/docs/overview/capabilities/text-to-speech/eleven-v4
[19]: https://elevenlabs.io/docs/overview/capabilities/text-to-speech/best-practices
[20]: https://docs.mistral.ai/studio/audio/text-to-speech/emotion-tags
[21]: https://docs.elbic.com/prompting/overview

[1] ElevenLabs, realtime hearing · [2] Mistral, turn detection · [3] ElevenLabs, price of hearing · [4] ElevenLabs, prices ·
[5] ElevenLabs, streamed voice · [6] elbic, realtime hearing · [7] Mistral, realtime hearing · [8] elbic, servers · [9] elbic, trust
questions · [10] elbic, prices · [11] Mistral, servers · [12] Mistral, the model and its price · [13] Mistral, privacy policy · [14]
ElevenLabs, where data is · [15] Mistral, zero data retention · [16] Mistral, the
model for recordings and its price · [17] ElevenLabs, audio tags · [18] ElevenLabs, Eleven v4 · [19] ElevenLabs, advice for prompts ·
[20] Mistral, emotion tags · [21] elbic, markup
