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
  Wayland socket. **In a Flatpak** Flatpak's own box, `flatpak-spawn --sandbox --no-network`, which holds the same and
  shows a little more ([below](#inside-a-flatpak)).
- HTML has a second wall inside: a network session in memory only, a policy that loads nothing from outside, and the
  page in `<iframe sandbox="allow-scripts">`.
- A **native page is a program**, and the box is its only wall. No box, no native page: no setting changes that.
- **Wayland only.** Under X11 every program sees every window and every key, so a box with an X11 socket is none.
- **The limit on memory** is a scope of its own (ADR 0047), without the way around it that an agent's scope has: an
  eighth of the memory, at least 640 MB and at most 1 GB. The viewer gets the page only after the limit has been read back
  from the kernel. What a small device needs is measured [below](#on-a-device-with-little-memory). When memory
  runs low, pages are closed before any agent is ended: on the second look at very little memory in a row, 2 s apart,
  where the watchdog of ADR 0050 waits for ten seconds. So the order holds without an agreement, also when `lotsman
  listen` has the agents.
- **WebKit's own sandbox stays on inside ours.** Ubuntu 26.04 forbids that as it comes (measured 2026-12-30): its AppArmor
  profile for bubblewrap (`bwrap-userns-restrict`) allows a box and none inside it. So there is no page there, and the
  reason says it is the system. WebKit can be told to do without, and we do not tell it.
  **In a Flatpak it does without by itself**, since a box in the box is not to be had there. We open pages all the same:
  see [what is weaker there](#what-is-weaker-there).
- Where the box cannot be made, the card says so and offers to save the page as a file. It is never opened with less.

### 3. A window that belongs to ours

- **On a computer** it is a window of its own with ours as its parent. **On a small screen** it is maximized and has a back
  button of 44 px instead of the window buttons, so that it feels like a page of the app. Small is a monitor whose shorter
  side is below 600 px, as the compositor says: no name of a device, and a phone on its side stays one. The app decides
  that and hands the word for "Back" over, since the viewer has no catalogue in its box.
- **On a small screen one page is open at a time.** Two windows that fill the screen lie on top of each other, and each costs memory.
  The next one takes the place of the one before it.
- **The field the person writes in stays in sight** over the on-screen keyboard. A shell makes the window shorter for it,
  and WebKit leaves the page as it was: a field at the lower edge was below it (measured). A script of ours, in a world of
  its own, brings the focused field back when it was in sight before; one the person scrolled away from stays where it is.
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
person asks for it there, over the same link, and shows it in its own box ([below](#7-on-a-paired-device)).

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

### 7. On a paired device

The card of another device's session has the same two buttons. A press fetches the page from the device that keeps it, and
it opens in the box of the device the person holds. Its words go into the entry there, and its link asks there.

- **Never ahead.** Nothing of a page is sent before somebody presses "Open Page" or "Save as File…", and saving fetches it
  again. The pressed button says "Loading…" until it is there.
- **`s.page {id, page, at}` → `{size, at, data}`** on the device channel, beside `s.read` (ADR 0034) and with the same right,
  `view`, looked at for every piece. It names a session and a page of one of its lines; a name is 32 hex digits and never
  a path. A page of another session, or one whose line is gone, is not there.
- **In pieces of 128 KB.** A message on the channel holds 1 MB, and a chat shares the channel: over a slow relay its events wait
  for one piece and not for a page.
- **Checked on arrival**: the size with the first piece, 2 MB at most, and the whole against the SHA-256 it is named after. What
  does not match is not opened and not saved.
- **In memory only.** The one copy is the open page. No file is written on that device but the one the person saves. So the page is
  closed there when its session is deleted, when the other device takes `view` away or is not paired any more. One that is
  only away keeps its page open.
- **Through `listen`** where that holds the link: `devices.page` passes single pieces on and keeps none.
- **When it does not come, the card says why** and can be pressed again: the connection broke, the other device does not let this
  one look, the page is gone, or Lotsman there, or the background service here, is older than this. An older Lotsman that looks
  at a newer one has its old card without buttons. There is no going on in the middle after a break. Only when both
  devices had dialled, and one of the two channels was closed, the lost piece is asked for again on the other.
- **Who went to another chat meanwhile gets no window over it**, and no dialog for saving.

### 8. HTML first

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

## On a device with little memory

Measured 2026-12-30 on a computer, on a screen of 1080 × 2220 at 2.5, with the limit set as named. MB of the page's scope:

| Page | MB | at 1024 | at 704 | at 512 |
|---|---|---|---|---|
| A form | 152 | opens | opens | opens |
| A table of 1 MB | 343 | opens | opens | opens |
| A table of 2 MB, the largest page | 532 | opens | opens | **ends** |
| 12 drawings | 244 | opens | opens | opens |

So 640 MB is enough for each of them, and more is only room for a page that runs away. A real one that does, on a made-up
device whose free memory is a number less what the page holds (`app/tests/probes/page-memory.ts`):

| Device, free before | The page takes | It ends by | after | Free at least |
|---|---|---|---|---|
| 6 GB, 900 MB | all at once | its limit, 768 MB | 0.6 s | 135 MB |
| 6 GB, 900 MB | 100 MB a second | our look at the memory | 2.9 s | 397 MB |
| 6 GB, 900 MB | 30 MB a second | our look at the memory | 2.6 s | 576 MB |
| 8 GB, 1200 MB | all at once | its limit, 1 GB | 0.5 s | 176 MB |
| 8 GB, 1200 MB | 100 MB a second | our look at the memory | 3.5 s | 349 MB |

"After" counts from very little memory (ADR 0050). In none of them the watchdog would have ended an agent. With 1 GB on
6 GB the first page would have taken all 900 MB before anybody looked. While there is very little memory no page is opened,
and its card says so.

## Inside a Flatpak

A Flatpak may not make namespaces, so bubblewrap does not work in one. Its portal makes a second, empty instance of the
app on request, which needs no permission. Measured 2026-12-30 with Flatpak 1.18.6, systemd 262 and the GNOME 51 runtime, in
an installed app with the rights of our manifest (`packages/page/scripts/test-flatpak.sh`). CI does the same with Flatpak 1.16.6 on an
Ubuntu as it comes:

- **WebKitGTK 6.0 is in the runtime.** The Flatpak grows by the viewer, 0.8 MB before it is packed.
- **It holds.** The hostile page and the hostile program get to no server, file, bus or user manager, and not to the host,
  which the app itself does reach. What can be seen in there and not in bubblewrap: the name of the computer, its fonts and
  icons, and the empty folders above the home folder, with the person's user name in them.
- **The portal hands on its own environment**, and that is the person's session with the keys in it. `env -i` inside clears
  it. `--clear-env` does not on 1.18, and on 1.16 it clears what Flatpak needs to find the app.
- **The limit** is set on the scope Flatpak makes for the instance. The viewer says which instance it is, before there is a page in it. A helper on
  the host sets 640 MB to 1 GB, no swap and 256 processes, and tells what the kernel has. Only then the viewer gets the
  page. It takes 30 ms and goes through `org.freedesktop.Flatpak`, which the manifest has for the agents: **no new permission**.
  An app without it has no pages; the card names the limit.
- **How it ended.** systemd forgets such a scope as soon as it ends, and with it that the memory ran out. The helper has a
  scope that wants the page's, which keeps the reason until it is read.
- **Nothing is left** when the page hangs and is closed, and when the app is killed or crashes meanwhile: the helper's input
  ends then, and it kills the page.
- A page has loaded after about a second, like outside.

### What is weaker there

WebKit has no sandbox of its own around a page in there. It asks for Flatpak's, and that needs the bus, which the box does not
have. With a bus (`--sandbox-flag=allow-dbus`) a box in the box gets a scope of its own, outside our limit, and the page's box could
ask the portals, also the one that opens addresses (measured). In our setup WebKit crashed with it as well.

So whoever breaks out of WebKit is in the viewer, and still in the box: no network, no file, no bus, one Wayland socket
and the lines to us, which are checked. That is what a native page would have from the start (point 2), and the box was
tried with a hostile program and not only with a page. On Ubuntu as it comes the same would be a wall we take away
ourselves; there it stays as it was.

## Not decided here

Publishing a page to a server of the person's (#76). It needs an account and a decision for each page, and nothing
above depends on it.

## Order

1. The viewer and the box for HTML, as a package of its own without the chat, with the hostile pages of the
   experiment as tests: [`@lotsman/page`](../../packages/page/README.md).
2. The tool and the card with **Open**, on the computer. Done, see
   [guardrails](../guardrails.md#a-page-an-agent-made) for what holds and `scripts/probes/open-page.mjs` for the whole way in
   the real window.
3. The phone: maximized, back button, the on-screen keyboard, one page at a time and the limit above. Done on a computer with
   a small screen. **To be tried on a real one**, with touch, its keyboard and the app switcher:
   [a check for the phone](../../packages/page/README.md#can-this-device-open-a-page).
4. Flatpak: the limit set from inside. Done, [measured in an installed one](#inside-a-flatpak).
5. On paired devices, open and save. Done before 4, since a phone mostly shows the chats of a computer.
6. Native pages.
