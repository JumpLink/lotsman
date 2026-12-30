# Probe: a page of an agent's in a process of its own

Throw-away code for one decision: how can Lotsman show a full page an agent made, HTML or native libadwaita,
in its own process, with a memory limit and without the person's files or the network? Issues #75 and #76,
memory limits: ADR 0047. Measured on 2026-12-30.

**Answer:** a viewer program in bubblewrap (in a Flatpak: the portal's sub-sandbox) and a systemd scope, with
its own window that has ours as parent. Embedding with Casilda works with a mouse and a keyboard, but it has no
touch and no on-screen keyboard, so not on a phone.

## What is here

| File | What |
|---|---|
| `viewer.js` | the page process: gets one page as a JSON line on stdin, shows it, answers on stdout |
| `lib/box.js` | the command line that shuts it in: `scope`, `bwrap` or `flatpak` |
| `lib/html-page.js`, `lib/native-page.js` | the two kinds of page |
| `lib/page-client.js` | Lotsman's side: start, messages, end, memory |
| `host.js` | a stand-in for the main window, with one measurement per case |
| `pages/` | an example, a moving, a misbehaving and a hostile page of each kind; `attack-host.js` for embedding |

Plain GJS modules, no build. `run.sh` runs a case in the headless compositor, `flatpak.sh` from inside a test
Flatpak with Lotsman's permissions, installed only under `$WORK`.

```sh
export HEADLESS_RUN=<werkstatt>/scripts/headless-run
./run.sh start --native                      # start time and memory; --warm, --gpu, --box=scope
./run.sh misbehave --how=kill                # or hang, eat, slow, nothing
./run.sh hostile --native                    # --webkit=guard|open: with less protection, as a control
./run.sh stay --parent --shot=/tmp/page.png  # a picture; --fill --window=360x740 with SIZE=360x740
CASILDA_ROOT=<unpacked rpms> ./run.sh stay --embed
CASILDA_ROOT=<unpacked rpms> ./run.sh cost --embed --native
WORK=<empty folder> ./flatpak.sh hostile --box=flatpak
```

`CASILDA_ROOT`: `dnf download casilda wlroots0.18 libliftoff libseat xcb-util-errors`, each unpacked with
`rpm2cpio | cpio -idm` into one folder. Nothing is installed.

## How it was measured

Fedora 45, 20 threads, 62 GB, AMD graphics; GTK 4.24.2, libadwaita 1.10.0, WebKitGTK 2.54.5, GJS 1.90.2,
mutter 51.2 headless. WebGL and hardware acceleration in WebKit are off in every run. Everything ran at
`nice 19` while other work kept the load at 20 to 36, so times are upper bounds and differ by a third between
runs. "Gap" is the longest time the main window went without a frame; an idle run had 21 ms.

## 1. Start, memory, misbehaviour

Time from the start of the process to the page's first paint, median. Memory two seconds later. "Group" is what
the limit counts (libraries already loaded by others are not in it), PSS is the fair share of everything.

| Page | Box | First paint | Group | PSS | Runs |
|---|---|---|---|---|---|
| HTML | scope only | 0.9 s | 70 MB | 130 MB | 5 |
| HTML | bubblewrap | 0.8 s | 78 MB | 150 MB | 10 |
| HTML | bubblewrap, GPU for GTK | 1.2 s | 110 MB | 172 MB | 5 |
| HTML | bubblewrap, viewer already waiting | 0.4 s | 78 MB | 148 MB | 5 |
| HTML | web view in the main process | 0.3 s | - | - | 2 |
| native | scope only | 0.27 s | 19 MB | 19 MB | 5 |
| native | bubblewrap | 0.28 s | 19 MB | 19 MB | 5 |
| native | bubblewrap, GPU for GTK | 0.4 s | 67 MB | 67 MB | 5 |
| native | bubblewrap, viewer already waiting | 0.03 s | 19 MB | 19 MB | 5 |

A waiting viewer costs 17 MB. It must not be used for a second page.

| What the page does | What happens | Gap in the main window |
|---|---|---|
| is killed | noticed after 0 to 5 ms | 18 to 20 ms |
| HTML page loops forever | viewer still answers, page does not; the kill works at once | 31 to 54 ms |
| native page loops forever | viewer does not answer; the kill works at once | 27 to 76 ms |
| eats memory, limit 1 GB | the whole scope is dead after 0.7 to 1.2 s, peak at most 1024 MB | 31 to 209 ms |
| the same with `OOMPolicy=continue` | only WebKit's web process dies ("crashed"), the viewer can say so | 58 to 67 ms |
| eats slowly, WebKit's own limit 400 MB | web process ended at 403 MB with the reason "memory" | 48 ms |

- When the stand-in is killed with SIGKILL, also while the page hangs, no page process is left after 0.5 s.
- WebKit did not report a hanging page by itself in 12 s without input. Ask it (`ping: 'page'`).
- WebKit's own limit looks once a second. A page that eats quickly was past it and hit the scope's limit.

## 2. Shutting it in

`hostile.html` tries 21 ways out, `hostile.js` 12. A local server and a secret file are the witnesses.

| Page | Protection | Reached the server | Other |
|---|---|---|---|
| HTML | none | 11 kinds of request, one of them leaving the page | could not read the file |
| HTML | navigation guard only | 9 kinds of request | leaving the page refused |
| HTML | WebKit settings, policy, `<iframe sandbox>` | nothing | no storage, no bridge object, stays on the page |
| HTML | bubblewrap only | nothing | |
| HTML | both, also in a Flatpak | nothing | |
| native | scope only | connected | **read the secret, listed the home folder, reached the session bus** |
| native | bubblewrap | nothing | file, home, environment, bus, X11, all refused; sees 2 processes |
| native | Flatpak sub-sandbox | nothing | the same |

- Starting a host program (`systemd-run --user`) failed in every run, the control run too: it proves nothing here.
- **A native page is a program.** GJS cannot hold it back; the box is its only wall. No box, no native page.
- bubblewrap: no network, no home, no session bus, empty environment, `/usr` read only, one Wayland socket.
- HTML: network session in memory only, a proxy that does not exist, everything unneeded off, a strict policy, and
  the page in `<iframe sandbox="allow-scripts">`. Its one channel is `parent.postMessage`; a script of ours in an
  isolated world passes it on.
- WebKit's own sandbox works inside ours if `/sys/{block,bus,class,dev,devices}` exist. Empty folders are enough.
- What is left: the page can show anything, so the header bar is ours. A native page speaks to the real
  compositor: it can open more windows or claim to be another app. Whether it can read the clipboard while it has
  the focus was not tried.

**In a Flatpak** bubblewrap of ours cannot nest. `flatpak-spawn --sandbox --no-network` does the same job, needs
no permission and dies with a kill (measured). Two differences:

- WebKit then runs without its own inner sandbox ("not usable"). The outer one still holds.
- Flatpak moves every sandbox into its own `app-flatpak-….scope`, out of a scope we make. A limit set on *that*
  scope afterwards works: `systemctl --user set-property --runtime <scope> MemoryMax=…` ended a program that
  allocated, `Result=oom-kill`. Measured with `flatpak run --sandbox` on the host. From inside, Lotsman would have
  to call it through `flatpak-spawn --host`, which its permissions allow; that whole chain was not run.

## 3. Embedding with Casilda

Casilda 1.0.0 runs from GJS, and the page stays in its box: it gets one connected socket and nothing else.

| | Result |
|---|---|
| Mouse, keyboard | work, both kinds |
| Resizing | works if the page's window is fullscreen, asked for after the first frame |
| Scale 2 | sharp. 1.0.0 lacks `wp_viewporter`; other scales not tried |
| Light and dark | works, but over our own channel; Casilda passes no setting on |
| **Touch** | **no `wl_touch`** in 1.0.0, nor in the source of 1.6.0. A finger can only act as a mouse |
| **On-screen keyboard, input methods** | **no `text-input`** in either |
| Accessibility | the page is a separate application in the tree; our window has an empty place there |
| Start | no slower: 0.8 s HTML, 0.33 s native (3 runs each) |

Processor time of the main window for a page that moves, while the main window stands still:

| Page | Own window | Embedded |
|---|---|---|
| native, drawn by the processor, 57 to 59 fps | 0.02 ms per frame | 4.6 ms per frame |
| native, drawn by the GPU, 60 fps | 0.03 ms | 1.2 ms |
| HTML, 30 fps | 0.13 ms | 4.0 ms |

- A page that is killed, hangs or eats memory does the main window no more harm than one in its own window.
- But Casilda puts a compositor written in C, with the page as its client, into our process. 200 windows at once
  held us up for 0.44 s (79 ms beside us). No attempt with GTK calls crashed it. Raw protocol messages were not
  tried; upstream fixed a crash in window activation in 1.6.0.
- Not in the GNOME 50 or 51 runtime. We would ship Casilda and wlroots. 1.6.0 needs wlroots 0.20 and GTK 4.24;
  Fedora has 1.0.0. It is Wayland only: nothing for macOS or Windows here.

## 4. A window next to ours

- `export_handle` on our window, `set_transient_for_exported` in the viewer before it is shown: works through
  bubblewrap. mutter then puts the page centred on our window. Staying above it when ours is clicked was not tried.
- The handle must be set on `realize`. Closing, theme and title go over our channel.
- At 360×740 a page that opens at its own size floats and is cut off, with a parent or without. `maximize()` makes
  it fill the screen, both ways, and it looks like a page of the app. It then needs a back button instead of the
  three window buttons, which the viewer has to draw.

## 5. Recommendation

| Where | Way | Missing |
|---|---|---|
| PC | own window with our window as parent; bubblewrap and scope; native drawn by the processor | the scope of ADR 0047 with a second set of limits, a message schema |
| Phone | the same, maximized, with a back button | a test on a real phone: gestures, keyboard, app switcher, memory |
| Flatpak | `flatpak-spawn --sandbox --no-network`, limit on Flatpak's scope | the call from inside, tested whole |
| macOS | HTML only, in an own process | a sandbox and a memory limit; nothing tried |
| Windows | HTML only, in an own process | the same; the web view's hosted path is unverified in gjsify |

Embedding is worth another look on the PC when Casilda has touch and text input. Small HTML in the chat, if it is
wanted, can be a web view in our own process: WebKit keeps the page in a process of its own, with the limit of point 1.

**MCP Apps** (specification 2026-01-26) fits the HTML half. The probe answers `ui/initialize` and sends
`ui/notifications/host-context-changed`. A host also needs: `ui://` resources by `resources/read`
(`text/html;profile=mcp-app`), a policy built from `_meta.ui.csp`, `tool-input`, `tool-result` and
`tool-cancelled`, `ui/resource-teardown`, `ui/request-display-mode`, `ui/open-link`, `ui/message`,
`ui/update-model-context`, `size-changed`, and `tools/call` only for tools whose visibility has `app`. A page that
declares domains needs the network: then the box needs a proxy of ours that lets only those through.

## Not tested

A real phone, real touch, an on-screen keyboard; fractional scales; macOS and Windows; a screen reader on a page
in the box (it has no accessibility bus, so today it would be silent); X11; Casilda 1.6.0 beyond reading its
source; escapes through bugs in WebKit, the kernel or the compositor.
