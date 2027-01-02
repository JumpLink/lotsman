# 69. A conversation through hosted speech

- Status: **Proposed**
- Date: 2027-01-02
- Amended: 2027-01-02, slice 1 (the voice) built; points 4 and 5 say how
- Amended: 2027-01-02, slice 2 (hearing and the switch) built; points 1, 2, 3, 5, 6 and 7 say how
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
mean nothing. Hosted recognisers now predict the end of a turn themselves: ElevenLabs Scribe v3 Live
(`commit_strategy=turn_prediction`, [1]) and Mistral Voxtral realtime (`turn_detection`, [2]).

## Decision

1. **One switch for the conversation: on this device, or through a service.** Local stays the default. With ElevenLabs one
   account and one key serve hearing (`scribe_v3_live`) and voice (`eleven_v4_turbo`); the key stays in the keyring (ADR 0022).
   The voice is picked by name from the account's own list and can be listened to, not typed as an id.
   Mistral is the second service for hearing, behind the same port; it is built after ElevenLabs works.
   Built so: choosing ElevenLabs takes both, and a switch under it takes the hearing back. In the settings that is a field of its own
   (`speech.hears`): a file without it, one from slice 1 too, keeps the microphone here. Pocket and Mistral stay as voices of a
   conversation on this device.
2. **The service decides when a turn ends.** A new endpoint source `turn` is sent at once, without the grace of `turn-end.ts`.
   Command words, closed answers, the echo net and joining what is said in a pause stay as they are. *Patience* sets the
   service's thresholds instead of a silence.
   Built so: how sure it must be (*Short* 0.8, *Normal* 0.9, *Long* 0.95), the silence after which half as sure is enough (0.5, 1, 2 s), and
   the silence that ends the turn in any case (1.2, 2, 3 s). First guesses, to be measured with people. The preferences say that it goes
   by the words, and the longest wait.
3. **An early guess sends nothing.** Both services announce a likely end before they are sure. Lotsman may prepare things
   it can throw away (connection, voice). It does not send the message: a turn that is taken back would stay in the agent's
   history and may have called a tool.
   Built so: the guess is not even asked for, because nothing would be done with it yet.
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
   Built so for hearing: a silent service is told from a silent person by a sign of life it sends about every second. None for 2.5 s after
   a voice (3.5 s on a new connection) starts two things at once, a new connection and the model of this device, and the first that is ready
   goes on with the audio kept. **So a silent service costs about 5 s**, more where the model loads slowly. A connection that was cut is
   opened again once and hears the sentence again. Of a sentence longer than 15 s the text so far stands, and only the rest is heard
   again. Where this device cannot hear, the conversation ends with the reason, and the words heard so far stand in the entry.
6. **The microphone reaches the service only while a conversation listens.** Not before the tap, not while Lotsman speaks without
   echo cancelling, not after the end. A mark shows that a service hears. Switched off during a
   conversation, it gets nothing more and this device goes on. `local-only` profiles never use one, and hearing and voice
   are refused separately. Audio and text are never logged.
   Built so: **the service closes a connection that sends nothing for 15 s**, and its own keepalive needs audio. So while the microphone is
   closed Lotsman sends 0.1 s of silence every 5 s, made here and not recorded. The mark: the entry and the talk view say "ElevenLabs
   listens…", and a cloud stands before every other line as long as it does. Not while the
   person types: then the entry shows their text and, as before, nothing is added under it.
   The socket is Soup's, not gjsify's `WebSocket`: that one follows a redirect and hands the key on to the next server.
7. **Talking over Lotsman** needs 0.8 s of voice and two words with a hosted recogniser, Sprechstunde's numbers from real calls.
   "Stopp" and "Warte" keep their own shorter rule. Built so; the recogniser brings its rule along, so that of this device keeps its own.
8. **Push to talk uses the same hearing**, with the release as the end of the turn.
9. **The one who talks is a fast model.** Lotsman proposes one for the main session when the conversation is set up and changes
   nothing without a yes (ADR 0061, point 1.2). Its instruction while talking asks for one or two short sentences, the answer first.
   Long work goes to sessions of their own.
   A first look on the PC: Claude Haiku at low effort, without tools, gave its first word after 1.2 s, and after 0.6 s with the
   next message (one sample each). So no second provider is needed for this; the real main session with its tools is to be measured.

**Target:** the first sound of the answer at most 2 s after the last word, at the median, on the phone over WLAN.

## Cost and privacy

Vendor's statements, looked up on 2027-01-02: hearing $0.22 per hour of audio sent ([3]), voice $0.04 per 1,000 characters
([4]). Ten minutes of talk with 4,000 characters of answers are about $0.20. ElevenLabs hears every word and reads every answer.
Keeping nothing (`enable_logging=false`) and storage in the EU are offered to enterprise customers only ([5]). The preferences
say so before the switch is turned.

## Order of work

1. **The voice**: ElevenLabs in `HostedSpeech`, the streamed player, the voice list, the key row. **Built 2027-01-02**, tried
   against a stand-in only ([numbers](../voice/assistant-baseline.md#the-hosted-voice)). A voice is listened to with a sentence in
   the person's own language, said by the service, and not with the vendor's samples, which are mostly English.
2. **Hearing**: the port for a remote recogniser, ElevenLabs, the end of turn, the fallback, the one switch. **Built 2027-01-02**, tried
   against stand-ins only ([numbers](../voice/assistant-baseline.md#the-hosted-conversation)). To be tried with a key: whether the service
   takes a commit of ours beside its own end of turn (*Send* and "Stopp" use one; without an answer Lotsman connects anew), and audio
   faster than it was spoken (after a lost connection).
3. **On the phone**: measured there with the probe and a real room; push to talk; the fast model and its proposal.
4. **Mistral** for hearing, then a comparison with the same German sentences.

Each slice is useful alone.

## Alternatives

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

[1] ElevenLabs, realtime hearing · [2] Mistral, turn detection · [3] ElevenLabs, price of hearing · [4] ElevenLabs, prices ·
[5] ElevenLabs, streamed voice
