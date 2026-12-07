# 22. Speaking through a server

- Status: **Proposed**
- Date: 2026-12-07
- Deciders: Pascal Garber
- Related: [ADR 0009](0009-voice-as-a-surface.md) (points 3, 4, 6, 7, 11), [ADR 0007](0007-profiles-tasks-triggers.md)
  (profiles), [listening comparison](../voice/hoervergleich.md), [guardrails](../guardrails.md)

## Context

Since PR #168 Lotsman reads answers aloud with the local voice: the Web Speech `speechSynthesis` that
gjsify backs with Spiel (Piper). ADR 0009 point 3 also names server engines: `pocket` (Kyutai Pocket
TTS behind sprechstunde's HTTP server), `mistral` and `kugel`. A phone that cannot run a good German
voice, or a person who prefers a server's voice, needs a way to use one without losing the local voice
when the server is unreachable.

Facts the design rests on:

- Pocket's server takes `POST /tts` with `{"text", "voice"?}` and answers raw 16-bit mono PCM, the rate
  in `X-Sample-Rate` (24 kHz today); 503 means every worker is busy.
- Mistral's speech endpoint (`POST /v1/audio/speech`) takes a model, the text and a voice, and answers
  JSON with base64 `audio_data`. It needs an API key, and Mistral receives the text.
- The read-aloud pipeline already hands a `speechSynthesis`-shaped engine one sentence at a time
  (`ReadAloud`, the sentence chunker in `@lotsman/core`).
- Profiles already carry `voice: "local-only"` (ADR 0009 point 4) as their privacy mark.

## Decision

1. **Three choices in Preferences → Voice: Local voice (default), Pocket server, Mistral (hosted).**
   Pocket because ADR 0009 names its URL as the device setting and sprechstunde already runs it;
   Mistral as the one hosted API because the owner already has an account and Voxtral is the STT
   choice too, so one key serves both later. Kugel waits for the listening comparison.
2. **The setting is `speech: {provider, url?, voice?, model?}` in `settings.json`; the key is not.**
   `parseSpeech` refuses any other field, so a key pasted into the file is an error, not a stored
   secret.
3. **The Mistral key lives in the desktop keyring (libsecret, schema `eu.jumplink.Lotsman.SpeechKey`,
   attribute `provider`).** This is the secret tier ADR 0009 point 6 announced, for speech providers
   only. The key goes from a password row to the keyring and back only into a request header; it is
   never logged, never in `--json`, never in a file. Without a keyring, Preferences says so and the
   hosted provider falls back to the local voice.
4. **`HostedSpeech` is a `speechSynthesis`-shaped engine in `@lotsman/core`**, pure (no `gi://`, no
   `fetch`, no audio): the app passes `synthesize` (one HTTP round trip) and `play` (one WAV, via
   `pw-play`, `paplay` or `aplay`). Each sentence from the chunker is one request; the next one is
   requested while the current one plays, so the server's latency is paid once per answer.
5. **The local voice is the floor.** A failed request or playback (offline, 401, 503, a 10 s timeout)
   sends that sentence and everything queued behind it to the local voice, posts one notice in the
   chat ("Speaking with the local voice: …"), and skips the server for 60 s. A missing player or local
   engine leaves read-aloud exactly as it was.
6. **Privacy is enforced in the engine, per chat.** `SpeechEngine.bind({voice, onNotice})` gives every
   chat its own `HostedSpeech` with the profile's `voice` policy. `local-only` never reaches a server
   that is not on this machine (a Pocket URL on `localhost`/`127.x`/`[::1]` counts as local); it speaks
   locally instead. Choosing a server in Preferences is the opt-in; the group's one-line description
   says that a server receives the text of every answer it speaks.

## Consequences

- A profile marked `voice: "local-only"` is the only per-session privacy mark. There is no separate
  "private profile" flag; if one is added, it must imply `local-only` for speech.
- The app gains a runtime dependency on libsecret's typelib, imported lazily: a host without it starts,
  and only the Mistral key row reports the problem.
- The "no `secret` tier" rule in [guardrails](../guardrails.md) now has this one exception.
- Not done here: `kugel`, spelling out numbers for Pocket (ADR 0009 point 9), streaming audio within a
  sentence, a warning per vendor in the chat itself (the Preferences line is the opt-in), and Pocket's
  `POST /sessions` worker reservation.
