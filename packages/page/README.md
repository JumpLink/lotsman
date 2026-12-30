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
| `html.ts` | The second wall inside: the policy, the frame, where a page may go |
| `limits.ts`, `lines.ts` | 2 MB for a page, 1 GB of memory, 64 KB for a message, and how many |
| `outcome.ts` | Why there is no page or why it is gone, in the person's words |

## The two walls

- **Around the viewer**: a systemd scope with the memory limit, and in it bubblewrap. No network, no home folder, no
  session bus, an empty environment, `/usr` to read, and one socket: the Wayland display.
- **Around the page**: a policy that loads nothing from outside, and the page in `<iframe sandbox="allow-scripts">`.

**There is no weaker form.** If bubblewrap, the scope, Wayland or WebKitGTK is missing, there is no page. The app gets a
`PageProblem`, and `pageProblemText` has a sentence for it. No option changes that.

## What a page may say

`parent.postMessage(…)`, any JSON up to 64 KB. Two messages are wishes, with the names of MCP Apps: `ui/open-link` with
`params.url`, and `ui/message` with `params.content`. **A wish is only told to the app.** Nothing is opened or sent: the
app shows it to the person, and they decide.
