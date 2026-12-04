# Logging in to a provider from lotsman

Status: **the core, `lotsman login` and the window's dialog exist.** The window offers **Log in…** on the
auth dialog (`LOTSMAN_APP_LOGIN=1` opens it for a screenshot) and restarts the agent after a login. Measured on
opencode 2.0.22, 2026-10-04.

## Why this is not the old "no in-window login"

`@lotsman/core`'s `failure.ts` used to say a window cannot log in, because that would store a credential lotsman has no
safe place for. That was right for the only path then available (`opencode auth login` in a terminal) and
it stays right for an **API key**. It is not true for an **OAuth flow run by opencode**: opencode starts it,
talks to the provider and keeps the result in its own store. lotsman shows a URL and a code and asks whether
it is finished. Nothing is stored here, so the privacy rule holds unchanged: there is still no `secret` tier.

## How it works

opencode v2 has an HTTP API for it (`opencode auth login` does not work without a TTY: it answers
`Cancelled` at once). lotsman starts a private `opencode serve --port 0` (`agents/server.ts` in that package), bound to
`127.0.0.1`, with a per-start Basic-auth password that exists only in memory and in the child's environment,
under the same isolation environment as the agent, and closes it when the login is over.

| Call | Meaning |
|---|---|
| `GET /api/integration` | every provider and the ways to connect it (229 on 2.0.22; 8 have OAuth) |
| `POST /api/integration/{id}/connect/oauth` `{methodID, answer?}` | begin: `{attemptID, url, instructions, mode, time}` |
| `GET …/oauth/{attempt}` | `pending` \| `complete` \| `failed{message}` \| `expired` |
| `POST …/{attempt}/complete` `{code}` | for `mode: "code"` |
| `DELETE …/{attempt}` | cancel |

`mode` is `auto` (the person approves in a browser, lotsman polls) or `code` (a code is pasted back).
`login/flow.ts` runs one attempt with no widget and no clock of its own, so the CLI, the window and the
tests share it; `login/providers.ts` reads the catalog; `login/api.ts` is the transport-agnostic
client. Everything is tested on both runtimes against a scripted API.

## What is on offer

Every provider opencode's catalog lists, minus the ones lotsman does not offer, with two kinds of way in:
a **browser login** (`oauth`: opencode runs the flow, lotsman shows a URL and a code) and an **API key**
(`key`: the person pastes it, lotsman hands it to `POST /api/integration/{id}/connect/key` and opencode
stores it; measured 204 on 2.0.22, and the key was found in opencode's own store only). 228 of 229 providers
have a key method, 10 an OAuth one. The `env` method (read a variable) is not offered.

The key is held for the length of that one call: not in the controller's `state`, not in a message, not in a
file. The CLI reads it from stdin (`echo "$KEY" | lotsman login scaleway`), never from an argument, which would
sit in the process list and the shell history.

`packages/core/data/login-providers.json` holds what lotsman owns: the providers it does not offer (`excluded`, each
with a reason; empty since 2026-10-11, when xAI's device login "SuperGrok Subscription" was let in, listed under
**Other**), the **featured** order and the **European** providers. The featured list is
opencode's own "popular" set (`opencode`, `opencode-go`, `openai`, `github-copilot`, `anthropic`, `google`,
`openrouter`, `vercel`, from its TUI and app pickers) followed by the European ones (Mistral, Scaleway,
OVHcloud, STACKIT, Berget, Infomaniak, Hetzner, Cortecs); the window shows them under **Popular**, everything
else under **Other**, with a search box over both. A provider in neither list is still shown. Methods that ask a
question (a GitHub Enterprise host, an Azure resource) work through `--answer key=value`; a field type lotsman
has no widget for leaves the method out.

## No login wall

Nothing here runs unless the agent asks for it. lotsman starts and works as before, including the free Zen
models; a login is offered when opencode answers `-32000` before a prompt, which is the existing `auth`
failure. That was the reason to build on opencode in the first place.

## Inline onboarding

A host opting in with `providerOnboarding` gets the same login from an inline page instead of a menu entry: `GET /api/integration` reports `connections` per provider (measured on 2.0.25, `scripts/probes/provider-connections.mjs`), so a chat with nothing connected offers **Connect a provider…** (this dialog) or **Use free hosted models**. Unknown state shows the ordinary chat. See [ADR 0001](adr/0001-lotsman-as-an-embeddable-widget.md).

## Custom providers

A local model or any OpenAI-compatible endpoint is not a login but an entry in opencode's config; its
key, if any, goes through the same `connect/key` call. See [custom-providers.md](custom-providers.md).

## Limits, and what is not known

- **v2 only.** v1 answers a 404 on the catalog and `lotsman login` says "use `lotsman auth`".
- **A host opencode under a Flatpak is out of reach:** it runs outside the sandbox, so its loopback port is
  not ours. `lotsman auth` is the path there. The bundled copy runs inside, so it works.
- **Not measured: does an already running `opencode acp` see a fresh login?** Needs a real account.
  `lotsman login` says an agent that is already running may need a restart.
- **GJS keeps the main loop alive after the server has gone.** Any child `startServer` launches, even a
  plain `sh` that exits by itself, leaves `lotsman login` running after its handler returns; the same child
  through a bare `spawn` does not. Not isolated (stdout/stderr listeners, encoding, timers, `unref`, closing
  on `close` instead of `exit`, destroying the streams, deferring the resolve: none of them changed it).
  The command therefore ends itself. Worth a minimal reproduction for gjsify.
- **Forms:** only `string` fields with `eq` conditions are understood.

## When the provider list does not come

- **401/403 is a classified failure.** `LoginApiError.kind` is `unauthorized` (decided by status, never by the message). The dialog shows a `denied` step with the status; `lotsman login` prints the same on stderr and exits 1. The private server is started with the per-process password under both `OPENCODE_SERVER_PASSWORD` and `OPENCODE_PASSWORD`, held in memory only; lotsman never reads a `service.json`.
- **An empty list is not silent.** Measured on opencode 2.4.1: a fresh server answers `200 {"data":[]}` for its first seconds while the catalog loads (full at about 6 s). `providersWhenReady` asks again for up to 20 s; if it stays empty the dialog says "No providers available" (with Try again) and the CLI prints that on stderr and exits 1.

