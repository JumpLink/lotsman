# The main session's page

A staged layout for [ADR 0061](../adr/0061-the-main-session-as-voice-assistant.md): real Adwaita widgets, invented
content, wired to nothing. `app/tests/probes/assistant-layout.ts` shows it, checks it and takes the pictures.

## Two directions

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

## In another app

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
a wait moves it once a second; at rest it stands still. It stops when nobody can see the window and with
animations switched off; the staged window knows only a covered one, the product adds the screen lock.

| State | Frames a second | Processor, share of one core |
|---|---|---|
| At rest | 0 | 0 to 0.7 % |
| Listening, speaking | 8 | 0.7 to 2.5 % |
| Waiting | 1 | 0.2 to 1.7 % |
| Not seen, or animations off | 0 | 0 % |

Measured on a busy desktop computer with GTK's software renderer, 1.0 to 1.8 ms a frame. The phone is not measured. The
frames are cheap because the page has few widgets; the same motion over a long chat would cost several times as much there
([surface rules](../surface-rules.md#motion-costs-a-whole-frame)).

## Checked

Per direction, state and colour scheme: it fits 360 px, the control stays where it is, every target has 44 px and a
name, no "Ja" has the focus. Also: text at 150 % fits the phone, and typing fits above an on-screen keyboard (384 px
needed for *calm*).

**Not checked:** a real screen reader, a real phone in one hand, and whether people like it.
