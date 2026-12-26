# The main session's page

The page of [ADR 0061](../adr/0061-the-main-session-as-voice-assistant.md), point 7: how it was built, and the
two staged layouts before it.

## As built

*Calm*, so that it can be judged in use; the person has not chosen yet. All pictures here have invented content.

![](screenshots/assistant-page-360.png)

![](screenshots/assistant-page-wide.png)

From the left: at rest, in a conversation, a session asks, a start is proposed, speaking is not set up. Different from
the staged one: the open microphone and a question are a badge on the control, a question brings its whole card, and the
list has two sessions (five in a window 900 px high) and *All chats* only where the list is not beside it.

| State | Frames a second | Processor, share of one core |
|---|---|---|
| At rest | 0 | 0 to 0.2 % |
| Listening, speaking | 8 | 2.7 to 4.2 % |
| Listening, screen locked | 0 | 1.2 to 1.7 % |
| Waiting for the agent | 0 | 1.0 to 1.2 % |
| Waiting, animations off | 0 | 1.5 to 2.0 % |

Three runs of 4 s a state on a busy desktop computer with GTK's software renderer, 0.7 to 1.2 ms a frame. The share
includes a scripted microphone and the rest of the window, but no speech engine.

`app/tests/probes/main-page.ts` drives the real window, at 360 x 740, 720 x 1100 and 1100 x 740, in German and English:
writing, the way to the text and back, also in a conversation, questions and starts by tap and by voice, the keys, a
locked screen, no recogniser, one without its model. At 360 px, text at 150 % fits, and typing needs 400 px of height at
most, above an on-screen keyboard. **Not checked:** a real screen reader, a real phone and its keyboard, any sound.

## Staged first

Real Adwaita widgets, wired to nothing. `app/tests/probes/assistant-layout.ts` shows them, checks them and takes the
pictures.

### Two directions

**Calm** (recommended): voice first. One exchange in large type, the sessions under it, one large control at the bottom.

![](screenshots/assistant-calm-360.png)

![](screenshots/assistant-calm-wide.png)

**Chat**: a messenger. The assistant is a contact, its sessions are a row of faces, the talk button sits in the composer.

![](screenshots/assistant-chat-360.png)

![](screenshots/assistant-chat-wide.png)

| | Calm | Chat |
|---|---|---|
| Talk control on the phone | 228 x 196 px, found without looking | 64 x 64 px in the corner |
| What was said | 1.75 times the text size | 1.1 times |
| Earlier messages | one tap away | on the page |
| Typing | one tap away | always open |
| Difference from other chats | clear | small |
| Work | a new page | mostly today's chat |

**Why calm.** The page is for talking, often without looking and with one thumb. There the size and the fixed place of
the control count, and a list of old messages does not help. Whoever wants to read back or write at length opens the
chat as it is today. *Chat* is the better one if the main session is mostly typed to.

### In another app

The same view in the side panel of a host app, which switches it on ([ADR 0061](../adr/0061-the-main-session-as-voice-assistant.md),
point 8). The panel has its own title, so there is no header bar; there is one conversation, so there is no list of
sessions, and the button on the right leads to the text of the chat. Staged with an invented app.

![](screenshots/assistant-host-panel.png)

The view needs 264 px. The narrowest panel we know asks for 320, and every state fits there.

## Rules both keep

- **The control never moves** and has a name that says what a tap does: "Tippen und sprechen", "Unterbrechen",
  "Gespräch beenden".
- **An open microphone is a red mark with an icon, and words.** Colour is never the only sign.
- **"Nein" and "Ja, einmal" look the same**, neither is suggested and neither has the focus.
- The person's words wear the bubble they have in every chat; Lotsman's have none.
- Sessions keep their avatar, badge and state word from the list. Each row is one sentence for a screen reader.
- A change of state is announced to a screen reader, but nothing while a conversation is on: the open microphone would
  hear the screen reader as the person. An answer is announced when no voice reads it.

## The moving water

The boat of the app icon rides on water that follows the voice. Only listening and speaking move it, 8 times a second;
a wait moved it once a second when staged and no longer does; at rest it stands still. It stops when nobody can see the
window, on a locked screen and with animations switched off. Staged:

| State | Frames a second | Processor, share of one core |
|---|---|---|
| At rest | 0 | 0 to 0.7 % |
| Listening, speaking | 8 | 0.7 to 2.5 % |
| Waiting | 1 | 0.2 to 1.7 % |
| Not seen, or animations off | 0 | 0 % |

Measured on a busy desktop computer with GTK's software renderer, 1.0 to 1.8 ms a frame. The phone is not measured. The
frames are cheap because the page has few widgets; the same motion over a long chat would cost several times as much there
([surface rules](../surface-rules.md#motion-costs-a-whole-frame)).

## Checked when staged

Per direction, state and colour scheme: it fits 360 px, the control stays where it is, every target has 44 px and a
name, no "Ja" has the focus. Also: text at 150 % fits the phone, and typing fits above an on-screen keyboard (384 px
needed for *calm*).

**Not checked:** a real screen reader, a real phone in one hand, and whether people like it.
