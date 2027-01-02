# @lotsman/page

One HTML page somebody else wrote, an agent for example, in a window and a process of its own. It cannot read the
person's files, reach the network, take all the memory or hold up your app.
[ADR 0066](../../docs/adr/0066-a-page-in-a-process-of-its-own.md) has the reasons and the measurements.

It knows nothing of a chat and has no `gi://` in its main entry.

Licence: **LGPL-3.0-or-later** (`LICENSE`, `COPYING` in this directory). Not on npm yet.

## What is in it

| File | What |
|---|---|
| `protocol.ts` | The JSON lines between an app and a viewer. Both ends check each one |
| `box.ts` | The command line that shuts a viewer in |
| `flatpak.ts` | The same when your app is a Flatpak, and the helper on the host that sets the limit |
| `walls.ts` | Which of the two there is here, and what is missing |
| `html.ts` | The second wall inside: the policy, the frame, where a page may go |
| `limits.ts`, `lines.ts` | 2 MB for a page, 640 MB to 1 GB of memory (an eighth of the device's), 64 KB for a message, and how many |
| `screen.ts` | Which screens are too small for a window beside others |
| `page-process.ts` | `openPage`: start a viewer, hand it the page, hear it, know why it ended |
| `window/` | `openPageOver`: a page over a GTK window of yours, with our question before a link is opened. No WebKit |
| `link-turns.ts` | How often a page may bring up that question |
| `foreign.ts` | Windows of two programs that belong together |
| `viewer/` | The program with GTK 4, libadwaita and WebKitGTK |
| `outcome.ts` | Why there is no page or why it is gone, in the person's words |

## The two walls

- **Around the viewer**: a systemd scope with the memory limit, and in it bubblewrap. No network, no home folder, no
  session bus, an empty environment, `/usr` to read, and one socket: the Wayland display.
- **Around the page**: a policy that loads nothing from outside, and the page in `<iframe sandbox="allow-scripts">`.

**Is your app a Flatpak**, then the box is Flatpak's own (`flatpak-spawn --sandbox --no-network`), and WebKit has no sandbox of its own in
there. Your manifest needs `--socket=wayland`, a runtime with WebKitGTK 6.0 (GNOME's has it) and
`--talk-name=org.freedesktop.Flatpak` for the limit. That last one lets your app run anything on the host: do not add it for pages
alone. The viewer has to be in `/app`. `slice` is not used there.

**There is no weaker form.** If bubblewrap, the scope, Wayland or WebKitGTK is missing, there is no page. The app gets a
`PageProblem`, and `pageProblemText` has a sentence for it. No option changes that.

## What a page may say

`parent.postMessage(…)`, any JSON up to 64 KB. Two messages are wishes, with the names of MCP Apps: `ui/open-link` with
`params.url`, and `ui/message` with `params.content`. A link the person presses is the first of them. **A wish is only told to the app.** Nothing is opened or sent: the
app shows it to the person, and they decide.

## Opening a page from a GTK app

```ts
import { madeByText, missingHere, pageEndText } from '@lotsman/page';
import { openPageOver } from '@lotsman/page/window';

if (missingHere(viewer) === null) {
  const page = openPageOver(window, {
    viewer,
    page: { html, title, madeBy: madeByText('Claude Code'), appId: 'org.example.App' },
    onSay: (text) => {}, // offer it to the person
    mayAsk: () => true, // whether a question about a link fits now; without it links do nothing
  });
  const why = pageEndText(await page.ended);
}
```

- The page's window belongs to yours and follows light and dark.
- A link comes up as a question in a window over the page, with the whole address. After a yes it opens in the person's
  browser, or where `openAddress` says. After three noes in a row the page may not ask for a minute.
- On a small screen (`isSmallScreen(screenOf(window))`) it fills the screen and has a back button instead of the window
  buttons. The question fits 360 px, also with large text and on a phone on its side. Whether a second page may be
  open there is your decision.
- `missingHere` starts nothing. It cannot see whether user namespaces and WebKitGTK work: only `ended` says that.

## Opening a page without a window

```ts
import { madeByText, openPage, pageEndText } from '@lotsman/page';

const page = openPage({
  viewer: '/usr/share/my-app/lotsman-page-viewer.gjs.mjs',
  page: { html, title, madeBy: madeByText('Claude Code'), theme: 'dark', appId: 'org.example.App', parent },
  slice: 'app-my-app.slice',
  onReport: (report) => {
    // `shown`, `loaded`, `refused`, `data`, and the two wishes: `link` and `say`.
  },
});
const end = await page.ended; // never rejects
const why = pageEndText(end); // a sentence for the person, or null when the page was closed on purpose
```

- **The viewer is a program you build and ship beside yours**, one per page:
  `gjsify build node_modules/@lotsman/page/src/viewer/main.ts --app gjs --outfile dist/lotsman-page-viewer.gjs.mjs`.
  It needs GJS, GTK 4 and libadwaita under `/usr`, and WebKitGTK 6.0, which is optional: without it `end` says so.
- `back`, the word for a back button, makes the page fill the screen, for a phone. `memoryMax` can only lower the limit.
- `parent` is your window as `xdg-foreign` names it (`GdkWayland.WaylandToplevel.export_handle`).
- The header bar is the viewer's, with your `madeBy` in it, and it is always there. `title` is the agent's.
- `page.send(json)`, `page.setTheme(…)`, `page.answers('page', ms)`, `page.close()`. None of them waits for the page.
- When your program ends, however it ends, the page ends with it.

## Tests

The pure half is tested with the app (`app/tests/unit/page`), on Node and GJS. The box itself:

```sh
<headless compositor> gjsify workspace @lotsman/page test:box     # needs $WAYLAND_DISPLAY, about 25 s per runtime
```

`tests/pages/hostile.html` tries every way out it knows, `tests/programs/hostile-program.js` does the same as a program.
A server on this computer and a file with a made-up secret are the witnesses. Control runs without the box show that the
witnesses notice. **These tests cannot be skipped**: where a part of the box is missing, they fail and name it.

In a Flatpak, with the same tests in a small app that has the rights of Lotsman's manifest. It is installed into a throwaway place, and
checks at the end that nothing is left:

```sh
<headless compositor> gjsify workspace @lotsman/page test:flatpak # needs flatpak, jq and the runtime, about 50 s
```

## Can this device open a page?

A check for a phone, or anywhere. It takes about 30 s, needs no agent, no login and no network, and starts nothing that
stays. It prints numbers and yes or no, never a path, a name or the text of an error.

```sh
gjsify workspace @lotsman/page build && gjsify workspace @lotsman/page build:check
# copy both files into one folder of the device, then there:
gjs -m lotsman-page-check.gjs.mjs         # what is there, how fast a page opens, how much memory it takes
gjs -m lotsman-page-check.gjs.mjs hand    # a page to try with the finger and the on-screen keyboard, for at most 90 s
```

Both files are in `packages/page/dist/`. Over ssh it finds the Wayland screen itself. In `hand`, scroll with the finger, type into the field at the end and go back with the button.

## What is left

- **No page on an Ubuntu as it comes.** Its AppArmor profile for bubblewrap forbids a box inside the box, and WebKit makes
  one of its own. The end is `no-page` with `box`. CI tests that too, and then unloads the profile for the rest.
- A page can draw anything below the header bar, also something that looks like your app. The bar is how a person tells.
- A page has no accessibility bus: a screen reader finds nothing in it. Say what matters outside.
- The viewer speaks to the person's compositor. A bug in WebKit that a page can use gets it that far, and no further than
  what a Wayland window may do.
