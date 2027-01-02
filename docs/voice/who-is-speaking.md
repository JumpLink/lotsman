# Who is speaking

A study of 2027-01-02, no code. Can Lotsman tell in a conversation who is speaking, above all in a family, and what may
follow from it? Every web page was read on that day. "Measured" means measured here with files; no microphone, speaker,
key or chat was used. **Not checked:** real relatives, a real room with noise, the phone, hosted recognisers with a word
list, local models for children.

## Recommendation

1. **Start with a word list.** Every recogniser wired up today takes names and project terms, except the local ones, and
   Lotsman sends none. This is the smallest step and helps in every conversation, also with one person.
2. **Then recognise voices on this device**, with a small free model. After a voice sample, an adult or a child is named
   correctly in more than nine of ten utterances of 2 s, and the rest get no name rather than a wrong one (measured, but
   with strangers, not relatives). Do not use the vendors' speaker labels for names.
3. **A name is for addressing people. It never unlocks anything.** A voice may only take rights away. Rights come from a
   tap on the device.
4. **A child gets a session of its own**, started by a tap, with Lotsman's own limits
   ([ADR 0062](../adr/0062-a-hosts-limits-for-every-agent.md)). The shared main session cannot be made safe for a child.
5. **Settle first which services a child may talk to.** Anthropic, ElevenLabs and elbic say 18 or over. As I read them,
   a child may not talk through a parent's account; Anthropic can put accounts on hold for signs of it.

Words used here: a **voice print** is a row of numbers computed from speech; two prints of one person are alike. The
**threshold** is how alike they must be for a name. The **lead** is how far the best match must be ahead of the second.
**EER** (equal error rate) is the point where as many strangers are accepted as right people are refused; lower is
better.

## 1. Noticing who speaks, on this device

A print is computed from the finished utterance and compared with the prints of the family; without samples the same
numbers give "Person 1" and "Person 2". The sound is already at hand: `hands-free.ts` gives the recogniser 16 kHz
chunks.

Candidates, all for [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models):
[CAM++](https://github.com/modelscope/3D-Speaker),
[WeSpeaker ResNet34](https://github.com/wenet-e2e/wespeaker/blob/master/docs/pretrained.md) and
[NeMo TitaNet](https://huggingface.co/nvidia/speakerverification_en_titanet_large). Their makers report 0.6 to 1.1 %
EER, but for long, clean recordings of adults. The code of all three is Apache-2.0. pyannote segmentation 3.0 (6 MB,
MIT) finds who speaks when and where voices overlap, but gives no names.

**The binding.** The [C API](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.1/sherpa-onnx/c-api/c-api.h) of sherpa-onnx
2.0.1, the version gjsify pins, has voice prints, a store for them and search. `@gjsify/sherpa-native` has **none of
it**: it is built without speaker parts, no code calls them, the shipped library has no such symbol. gjsify must change
first.

**Measured:** 60 German adults ([MLS](https://huggingface.co/datasets/facebook/multilingual_librispeech), CC BY 4.0); 64
adults and 122 children of 6 to 15 from China reading English ([speechocean762](https://www.openslr.org/101/), CC BY
4.0). Sample of 15 s, tests from other recordings of the same person, pauses cut out. EER in %, for 1 / 2 / 3 s of
speech:

| Model | Size, licence of the weights | German adults | Children 9 to 12 | Children 6 to 8 | Time for 2 s, one core of the busy PC |
|---|---|---|---|---|---|
| CAM++ English | 30 MB, Apache-2.0 | 2.2 / 0.6 / 0.4 | 8.2 / 3.3 / 1.4 | 14.0 / 7.3 / 4.8 | 60 ms |
| CAM++ Chinese and English | 28 MB, Apache-2.0 | 2.7 / 1.7 / 1.0 | 2.7 / 1.4 / 0.5 | 4.8 / 2.4 / 2.0 | 72 ms |
| WeSpeaker ResNet34 | 27 MB, CC BY 4.0 | 1.7 / 0.6 / 0.1 | 4.8 / 1.4 / 0.7 | 11.5 / 4.2 / 2.4 | 146 ms |
| TitaNet small | 40 MB, CC BY 4.0 stated for the large one (101 MB) | 1.8 / 0.5 / 0.1 | 5.5 / 3.3 / 0.8 | 10.9 / 5.4 / 2.5 | 75 ms |

Then 500 invented families of two adults and two children, ResNet34, threshold 0.60, lead 0.10:

| Speech | Adult named right | Child named right | Child gets a wrong name | Strange child gets a name | Strange child taken for a parent |
|---|---|---|---|---|---|
| 1 s | 58 % | 56 % | 0 % | 0.6 % | 0 % |
| 2 s | 95 % | 93 % | 0 % | 1.8 % | 0.1 % |
| 3 s | 100 % | 98 % | 0 % | 3.7 % | 0.1 % |

With a threshold tuned on adults only (0.50, no lead), 23 % of strange children got a name at 2 s, and 60 % when the
family was made of the most similar children. So thresholds must be tuned with children. I picked 0.60 and 0.10 after
seeing the results of these same people; with new ones expect somewhat worse. **Read these as the best case.** The
people are not related, they read aloud, and sample and test share one recording setup. ResNet34 is my first candidate;
0.15 s after the utterance is hardly noticed. The Chinese and English model is better with these children, but it knows
their accent: compare again with German children.

## 2. Speaker labels from the recognisers wired up today

| Recogniser | Label while you talk | Fits Lotsman's conversation? |
|---|---|---|
| elbic `kugel-ear-1` | [Yes](https://docs.elbic.com/api-reference/endpoints/speech-to-text): `speaker_labels: true` gives `speaker` per turn and `speaker_segments` | Probably. Only S1, S2; "Names are not carried over from one request to the next" |
| Mistral realtime | [Yes](https://docs.mistral.ai/studio/audio/speech-to-text/diarize-speakers): `diarize`, also names from up to 8 clips of 3 to 15 s | No. "Diarization is not compatible with turn detection", which [ADR 0069](../adr/0069-a-conversation-through-hosted-speech.md) needs |
| ElevenLabs `scribe_v3_live` | [Yes](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime): `diarize=true`, `speaker_id` | Technically. Its [use policy](https://elevenlabs.io/use-policy) (9 Oct 2026) forbids "Using biometric or voice data to identify or profile an individual" |
| Parakeet, zipformer (local) | No, they only write text | Needs the model of section 1 |

Lotsman asks for none of these today. A vendor's S1 lasts as long as one connection, and Lotsman opens a new one after
gaps and failures, so S1 can be somebody else a minute later. Turning S1 into a name would need the local print anyway.

## 3. Two people at once, one microphone

Taking turns is realistic, talking over each other is not. In a
[comparison of 2025](https://arxiv.org/html/2509.26177v1) the best systems still got 11 to 13 % of the time wrong, and
overlap was the hardest part. Mistral says overlap is "not supported in this version". Measured here with two mixed
voices (ResNet34, threshold 0.50): with the second voice 10 dB quieter, the louder person was recognised in 91 % and the
quieter in 1 %. With both equally loud, 48 % matched neither and the rest one of the two, although the text may hold
words of both. So a second voice in the background does little harm. For two equally loud ones Lotsman should set no
name. Noticing that case needs the segmentation model (assumed to work in a living room).

## 4. A family

| Who | Figure | Source |
|---|---|---|
| Invented households of four adults, 2 s | 3.9 % EER; 4.4 % with the most similar voices | [Amazon 2021](https://ar5iv.labs.arxiv.org/html/2109.02576) |
| Adults on the telephone, under 1 s | about 29 % EER | [2026](https://arxiv.org/html/2611.09516) |
| Identical twins, older method | 9.9 % EER; alike in the order twins, other twins, brothers, strangers | [San Segundo 2015](https://eugeniasansegundo.github.io/publication/san-segundo-automatic-2015) |
| Children up to grade 1, and in grades 8 to 10; free speech, model for adults | 37 to 41 %, and 16 to 24 % EER | [ChildAugment 2024](https://arxiv.org/html/2402.15214v1) |
| Children, sample one year old | 23 to 40 % EER, against 16 to 23 % in the same year | [2025](https://arxiv.org/html/2502.10511v1) |

**Not found:** figures for brothers and sisters with today's models, or for children of one family. That is the case
this is for, and only a test with the consenting family can answer it. I expect two siblings of similar age to be
confused or, with a careful threshold, often to get no name. How to choose the threshold:

- Threshold and lead must both hold. The lead keeps similar relatives apart. Start near 0.60 and 0.10 for ResNet34; the
  numbers belong to the model and are no setting.
- When a person is added, compare them with the family. If two samples are too alike, say "I will often not be able to
  tell you two apart" and raise the lead for that pair.
- Under about 1.5 s of speech ("ja", "stopp") no name is given. For addressing only, Lotsman may assume the last sure
  speaker. For rights it may not.
- Unsure means no name and a neutral address, without asking "Is that you, …?" each time.

## 5. From the label to the session, and rights

Today only text arrives: `HearingEvent`, `onSend(text)` and the queue carry no speaker. **Proposal:** the core adds
`speaker: { id, sure }` to the finished utterance. Lotsman writes it in front of the turn the way `turnContext` already
does: "Speaker: Kim (child, 8), recognised by voice, not proof of identity". The transcript shows it as a small name,
not as the person's words. Somebody saying "I am Dad" changes nothing.

**Profiles** live in a file of their own (`0600`), not in a session record, which may hold no rights
(`assertScopeIsNotAuthority`): name, age level, rights, voice print. Only the person edits them, in Lotsman's settings;
no agent tool reads or writes them. `users.json` and `profiles.json` are close, but the window does not use them yet.

| Who seems to speak | May do |
|---|---|
| Known adult, sure | What the chat allows today. A spoken "yes" counts as in [ADR 0061](../adr/0061-the-main-session-as-voice-assistant.md); delicate things still need a tap |
| Child, sure | Nothing in the adult's session. Lotsman offers the child's own session |
| Unsure or unknown, once profiles exist | Least rights: a "yes" answers no permission question, and the turn waits for a tap (decision 3) |
| Anybody | "Stopp" |

**What enforces this.** Permission modes are not enough: opencode does not ask at all for many things, and Claude Code
does not ask for what the person allowed before. Two things in the code do enforce. `SpokenQuestions.hear` decides on a
spoken yes before the agent learns of it, so it can refuse a voice. And `limits: host-only` (ADR 0062) leaves the agent
no shell, files, web, hooks or memory, only the MCP servers Lotsman names, with Lotsman's relay in front of each tool
call. A wish spoken by an unsure voice in the adult's session is still a prompt, and the agent may act on it with
whatever was allowed before. That gap closes only if Lotsman visibly holds such a turn back until a tap. I recommend
this as soon as a child profile exists.

**A child needs a session of its own.** ADR 0062 cannot limit a chat that began without limits, and a shared history
cannot be unread. What reaches whoever talks in the main session today: the whole conversation so far and the note
carried over at a renewal; titles, results and questions of other sessions, read out; other sessions' text through
`lotsman_session_read` (every agent may read by default); the agent's own memory and every file it may open. The child's
session therefore has an empty folder, no session tools, no notices, a model and recogniser chosen for it, and an
instruction for the age level. The instruction shapes the tone; the limits do the protecting. It is started and left by
a tap ("Talk as Kim"); the way back needs the device's unlock. If a child's voice is recognised in the adult's session,
Lotsman says "Shall I open your own session?" and passes nothing on.

## 6. An unknown voice turns up

Only the person adds somebody, on the device and with that person's consent; otherwise nothing of the voice is kept.
Lotsman does not ask aloud, guests should not have to explain themselves.

1. The chat shows "A voice I do not know" with a button **Add person**. Only the person can use it, on the unlocked
   device. They enter name, age level and rights; the least rights are preset.
2. The new person reads a text about 15 to 20 s long. This is the consent in practice: a print is never made from
   earlier talk. For a child the parents agree.
3. Without that, the print of the unknown voice lives in memory, to tell Person 1 from Person 2, and is gone when the
   conversation ends. Nothing is written, not even to a log. What the person **said** stays in the transcript, as today.

## 7. Getting better with time

**The voice.** In invented households, learning from sure utterances cut errors by
[40 to 70 %](https://ar5iv.labs.arxiv.org/html/2109.02576), in another study by
[up to 20 %](https://ar5iv.labs.arxiv.org/html/2205.00288). Rules that keep wrong ones out (the numbers are my
proposal):

- Keep the first sample unchanged, and up to about ten recent prints beside it. Take a print only from 3 s or more, one
  voice, well above the threshold and with a clear lead, a few per day at most, and never one far from the first sample.
- If the match sinks for weeks, ask for a new sample; for children plan one about every six months.
- Per person: **Forget what was learned** (back to the sample) and **Delete voice** (everything).

**The words.** What the recognisers take, and what Lotsman sends:

| Recogniser | Field | Live | Limit | Price | Sent today |
|---|---|---|---|---|---|
| [elbic](https://docs.elbic.com/api-reference/endpoints/speech-to-text) | `boosted_phrases` | yes | 5,000 of 64 characters; up to 20 work best | none stated | no |
| [Mistral](https://docs.mistral.ai/studio/audio/speech-to-text/bias-context-and-vocabulary) | `context_bias` | yes | none stated | none stated | no |
| ElevenLabs | `keyterms` | yes | 100 terms, 1,000 characters in all | [+20 %](https://elevenlabs.io/pricing/api) | no |
| Local zipformer | [hotwords](https://k2-fsa.github.io/sherpa/onnx/hotwords/index.html) | yes | needs a word-piece file the binding cannot pass; Parakeet: none as wired | free | no |

The core has the pieces: `termsToPhrases` in `transcribe.ts`, and `dictation.terms` in the chat widget.
[ADR 0010](../adr/0010-conversation-mode.md) decided that the list goes to the recogniser and to the agent. The app
never fills it in, and `HearingHow` has no field for it.

Measured with four synthetic voices and the local zipformer, outside Lotsman: of 20 sentences with "Lotsman" or "Sonnet"
the term was right in 4 without a list and in 6 with it. The model writes "Lutzmann", "Losman", "Osman". The list helps
it little, so **telling the agent** matters more there. The hosted ones would have needed keys. Replacing words by sound
is no way out: in the usual German sound code "Sonnet" equals "Sunnet", but also 101 dictionary words, among them
"Cent", "Samt" and "Schmidt".

**First slice, concretely:**

- One setting, "Words Lotsman should know": a plain list, empty by default, only edited by the person. It says that the
  words go to the chosen speech service and that ElevenLabs charges 20 % more.
- `HearingHow` and the dictation request get `phrases`. elbic, Mistral and ElevenLabs send them, each cut to its limit.
- The same list goes into `VOICE_TURN_CONTEXT` and `DICTATED_TURN_CONTEXT`: "The text comes from speech recognition.
  These names may be misspelled: …". This works with every recogniser, also the local ones.
- Left for later: elbic may fix a listed word only in a later frame (`alternatives`), which Lotsman ignores.
- Test: the frames each protocol sends, and ten sentences spoken by the person.
- **Learning from corrections** comes after that. If somebody changes "Lutzmann" to "Lotsman" in a dictation before
  sending, Lotsman offers "Remember this?". Only a tap stores the pair, and only that exact word is replaced.

## 8. Data protection and terms

**This is not legal advice.** It is what the texts say; the conclusions are mine. Biometric data "for the purpose of
uniquely identifying a natural person" is specially protected ([GDPR Art. 9](https://gdpr-info.eu/art-9-gdpr/)), and a
voice print for naming people fits that wording. The GDPR does not apply to a "purely personal or household activity"
([Art. 2(2)(c)](https://gdpr-info.eu/art-2-gdpr/)), which must be "narrowly construed"
([C-212/13](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62013CJ0212), 11 Dec 2014). A family naming
itself on its own PC probably falls under it. Work on the same PC, clients or colleagues in the room, or prints sent to
a company probably do not. The European data protection board on voice assistants
([Guidelines 02/2021](https://www.edpb.europa.eu/system/files/2021-07/edpb_guidelines_202102_on_vva_v2.0_adopted_en.pdf),
7 July 2021) wants voice models "generated, stored and matched exclusively on the local device, not in remote servers",
notes that guests' voices get compared too, and prefers recognition that the user switches on. So, whatever the
exemption covers: off by default, a fresh sample as consent, a visible sign while it runs, deleted with one tap. Prints
go to no vendor, log, repository or other device (class "stays" in
[ADR 0070](../adr/0070-copying-settings-to-another-device.md)).

| Service | What it says | Date |
|---|---|---|
| Anthropic, [consumer](https://www.anthropic.com/legal/consumer-terms) (Claude Pro, Max) | "You must be at least 18 years old to use the Services." Accounts may not be made "available to anyone else". Signs of use under 18 can put an account [on hold](https://support.claude.com/en/articles/15171100-age-assurance-on-claude) | 8 Oct 2025 |
| Anthropic, [commercial](https://www.anthropic.com/legal/commercial-terms) (API) | "not for consumer use"; products for minors need [age checks, filters and monitoring](https://support.claude.com/en/articles/9307344-responsible-use-of-anthropic-s-models-guidelines-for-organizations-serving-minors) | 17 Jun 2025 |
| ElevenLabs, [terms](https://elevenlabs.io/terms-of-use), [privacy](https://elevenlabs.io/privacy-policy) | Under 18 "you may not use our Services"; "strictly prohibited from uploading" voice data "from or about anyone under the age of 18" | 9 Oct 2026 (terms) |
| elbic, [terms](https://elbic.com/terms/) | "intended for persons aged 18 or over". Nothing found on children's voices | 23 Sep 2026 |
| Mistral, [EU consumers](https://legal.mistral.ai/terms/eu-consumers-terms-of-service) | "at least thirteen (13) years old", minors with a parent's permission. No data of children under 13 or the digital age of consent "without consent from their parent or guardian" | 8 Oct 2026 |

The digital age of consent is [16 unless a country lowers it](https://gdpr-info.eu/art-8-gdpr/). What follows:

- With ElevenLabs as recogniser, a child in the room is already a problem, whoever the session belongs to.
- Under 13, only **hearing, model and voice on this device** are clearly free of these clauses. Whether a local model is
  good enough for a child's questions was not tested. From 13, Mistral's terms allow it with a parent's permission.

## Slices

Each is useful alone and can be the last one. 8 belongs in the same release as 7: once names exist, people trust them.

| # | Slice | Useful because | Needs |
|---|---|---|---|
| 1 | Word list to recognisers and agent | "Lotsman" stops being "Lutzmann" more often | nothing |
| 2 | "Remember this?" after a corrected dictation | The list fills itself | 1 |
| 3 | A child's own session by tap, with limits, local services only | Safe for a child without any voice recognition | ADR 0062 (built), a decision on the model |
| 4 | Voice prints in `@gjsify/sherpa-native`, tested with files | Any gjsify app can use it | a gjsify release |
| 5 | Test with the consenting family: siblings, 1 to 3 s, real room | Says whether 6 to 9 are worth building | 4 |
| 6 | "Person 1" and "Person 2" in the transcript, in memory only | The agent follows a talk between two people | 4 |
| 7 | Add a person, names, addressing by name, delete | The main wish | 5, 6 |
| 8 | Least rights for unsure and children's voices | A child's "ja" approves nothing | 7 |
| 9 | Following the voice, reminder for a new sample, reset | Children's voices change | 7 |

## Decisions for the person

1. May children use Lotsman at all given the terms above, and if so with which model?
2. Voice prints only on this device, as recommended, or elbic's labels as a shortcut for "Person 1" and "Person 2"?
3. Once profiles exist: is a turn of an unsure voice held back until a tap (safer, sometimes a nuisance), or only its
   "yes"?
4. Is recognition on for every conversation once it is set up, or switched on each time?
5. May parents read a child's session, and is the child told?
6. Is the gjsify change (slice 4) worth doing now, or only after slices 1 to 3?
