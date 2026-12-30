# 66. A page in a process of its own

- Status: **Accepted** (the way; the phone is to be tried on a real one before its slice is called done)
- Date: 2026-12-30
- Deciders: Pascal Garber
- Related: [ADR 0065](0065-native-fragments-in-the-chat.md) (stage 1, fragments), [ADR
  0047](0047-a-memory-limit-per-session.md) (limits and scopes), [ADR 0014](0014-agent-control-of-lotsman.md) (no
  self-approval), [ADR 0042](0042-one-file-per-session.md) (where a session's text lives), #75, #76

## Context

A fragment (ADR 0065) shows data in the chat with our own widgets. Some things do not fit into it: a report with its
own layout, a small tool, a drawing that moves. For those an agent writes a page, in HTML or as a small GTK program.

Such a page is code somebody else wrote. The agent may have copied it, or have been told by a web site what to put in
it. It must not read the person's files, reach the network, take all the memory or hold up the chat.

This record is about stage 2 of ADR 0065. Stage 3, MCP Apps, builds on it and gets its own record.

## What was measured

An experiment on 2026-12-30: branch `spike/page-process`, `app/tests/probes/page-process/README.md`, with all numbers
and with what was not tried. In short:

| | HTML | native |
|---|---|---|
| First paint, shut in | 0.8 s | 0.28 s |
| Memory of its own | 78 MB | 19 MB |
| Reached the network or a file without a box | network yes, file no | **both, and the session bus** |
| The same in bubblewrap, or in Flatpak's own sandbox | nothing | nothing |
| It hangs, is killed or eats memory | our window goes on | our window goes on |

Embedding the page in our window with Casilda works with a mouse and a keyboard. Casilda has no touch and no
on-screen keyboard, so it is of no use on a phone, and it puts a compositor in C into our process.

## Decision

### 1. A viewer program shows one page and ends with it

Lotsman starts a small program of its own for each page, hands the page over on stdin and talks to it in JSON lines. A
viewer is never used for a second page. There is no way from the page to Lotsman's process but these lines, and each
one is checked like a message from a paired device.

### 2. It is shut in, or there is no page

- **On Linux** bubblewrap: no network, no home folder, no session bus, an empty environment, `/usr` to read, one
  Wayland socket. **In a Flatpak** `flatpak-spawn --sandbox --no-network` does the same.
- HTML has a second wall inside: a network session in memory only, a policy that loads nothing from outside, and the
  page in `<iframe sandbox="allow-scripts">`.
- A **native page is a program**, and the box is its only wall. No box, no native page: no setting changes that.
- **Wayland only.** Under X11 every program sees every window and every key, so a box with an X11 socket is none.
- **The limit on memory** is a scope of its own (ADR 0047), at first 1 GB, without the way around it that an agent's
  scope has. The viewer gets the page only after the limit has been read back from the kernel. When memory
  runs low, pages are closed before any agent is ended: on the second look at very little memory in a row, 2 s apart,
  where the watchdog of ADR 0050 waits for ten seconds. So the order holds without an agreement, also when `lotsman
  listen` has the agents.
- **WebKit's own sandbox stays on inside ours.** Ubuntu 26.04 forbids that as it comes (measured 2026-12-30): its AppArmor
  profile for bubblewrap (`bwrap-userns-restrict`) allows a box and none inside it. So there is no page there, and the
  reason says it is the system. WebKit can be told to do without; whether our box alone is enough for HTML would be a
  decision of its own.
- Where the box cannot be made, the card says so and offers to save the page as a file. It is never opened with less.

### 3. A window that belongs to ours

- **On a computer** it is a window of its own with ours as its parent. **On a phone** it is maximized and has a back
  button, so that it feels like a page of the app.
- **The header bar is ours**, always there, and says which agent made the page. The page can draw what it likes below
  it, so it can also draw something that looks like us; the bar is how the person tells.
- It is not embedded in the chat. Casilda is worth another look when it has touch and text input.

### 4. It opens when the person asks

The agent gives a title, a summary and the page. In the chat stands a card like that of a fragment, with **Open**.
Nothing opens by itself, takes the focus or starts a process before that. The summary is what is read aloud, what a
screen reader finds, and what a device without a box shows.

**The page is one more block of `lotsman_show`**, `{"kind":"page"}`, and no tool of its own. A second tool would say title,
summary and the rules of ADR 0065 again in every session; the block costs about 70 characters there, and its format comes
with `help`. It also lets figures or buttons stand on the same card. A host that opens no pages does not offer the kind.

**Open pages belong to the window, not to a chat** (`PageDesk` in `@lotsman/core`). A chat nobody looks at is ended after a
while (ADR 0015), and a page somebody reads must not go with it. A page is closed with the window, with its session, and
when a rewind takes its line. One card opens one page; while it is open the button says so.
`@lotsman/widget` does not know `@lotsman/page`: the host gives the desk its way to open one.

### 5. A page has no rights

It answers no permission request and no question, like a fragment (ADR 0065, point 4). What it wants to say to the
agent becomes a message **the person sees and sends**: it goes into the entry, never out by itself. A link opens in
the person's browser after they pressed on our own question with the whole address.

That question is a window of ours **over the page's window**. In the chat it would lie hidden behind the page. The viewer
tells us what the compositor calls its window, and only then may its page ask. "Cancel" has the focus, and "Open" wakes
up 0.6 s later, so that a click meant for the page does not land on it. A page can ask without a press: so there is one
question at a time, and after three noes in a row none for a minute.

Both only while the chat is in sight. In the entry the words of a page stand behind the person's own, which are never
changed; said again, they take the place of what the page said before, as long as nobody touched that. At most 8,000
characters, since nobody reads more than that before they send it.

The page asks with the names of MCP Apps, `ui/open-link` and `ui/message`, so that stage 3 brings no second way. An
ordinary link is told to us by a script of ours that sees the press, in a world of its own: the policy stops the page from
leaving before WebKit asks us. A link to a place in the page (`#…`) is followed in there by the same script, since in
such a frame it would mean another document.

### 6. Where it is kept

With the session, as a file beside the transcript, `0600`, at most 2 MB, and gone when the session is deleted (ADR
0055). The transcript has the title, the summary and the name of the file. A paired device gets the page when the
person opens it there, over the same link, and shows it in its own box.

- **From the call or from a file.** Up to 64 KB can stand in the call itself; an agent tells each call several times with all
  of its input. A larger page is a file the call names. Measured with all three agents: both arrive whole
  (`scripts/probes/acp-show.mjs`).
- **The file is read once, by the process that has the session, when the call has ended.** It is an ordinary `.html` file of at
  most 2 MB in the session's working folder or its temporary folder; links are followed first, and what they lead to has
  to lie there too. The agent can read more than that, but what it names here is copied and kept. The tool looks at the
  file as well, without reading it, so the agent hears of a mistake while it can correct it. The answer never says what
  is in the file.
- **The name is the start of the page's SHA-256** (`<session>.page.<name>.html`), so a call that is told twice keeps one file, and
  a name from another device cannot lead to another file. The page is written before its line. If it cannot be read or
  kept, the line has no name and the card says so.
- **It goes** with the session, with the session of a subagent, and with a rewind that cuts the last line that has it. Archiving is a
  mark on the record and moves nothing.

### 7. HTML first

It covers more, agents write it well, and it has two walls. Native pages come after it, on Linux only. macOS and
Windows have no box yet; until they do, a page can be saved there and not opened.

## Consequences

- WebKitGTK becomes an optional dependency of the viewer, never of the app. Without it the card offers saving. The deb and
  the rpm do not recommend it, nor bubblewrap: `gjsify ship` cannot name a package that no bundle it looks at imports
  ([gjsify#2979](https://github.com/gjsify/gjsify/issues/2979)).
- The viewer is a third bundle, `lotsman-page-viewer.gjs.mjs`, built with the CLI and shipped beside the app.
- Lotsman's window gains nothing that can hang or grow: the page is somebody else's process.
- Opening takes most of a second for HTML. A viewer that waits in advance would halve it and cost 17 MB all the time;
  not worth it.
- A page in the box has no accessibility bus and is silent for a screen reader. The summary has to do until there is
  a way. That is a real gap, and it is said to agents in the format of the tool: what matters goes into the summary.

## Not decided here

Publishing a page to a server of the person's (#76). It needs an account and a decision for each page, and nothing
above depends on it.

## Order

1. The viewer and the box for HTML, as a package of its own without the chat, with the hostile pages of the
   experiment as tests: [`@lotsman/page`](../../packages/page/README.md).
2. The tool and the card with **Open**, on the computer. Done, see
   [guardrails](../guardrails.md#a-page-an-agent-made) for what holds and `scripts/probes/open-page.mjs` for the whole way in
   the real window.
3. The phone: maximized, back button; tried on a real one with the on-screen keyboard and the app switcher.
4. Flatpak: the limit set from inside, tried whole. Until then the card there says that pages cannot be opened, and saves.
5. On paired devices. Until then the card there has title, summary and the reason. Saving needs the page's bytes too, so it
   comes with this.
6. Native pages.
