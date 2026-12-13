# 31. Sign in through the agent's own login

- Status: **Accepted**
- Date: 2026-12-13
- Deciders: Pascal Garber
- Related: [docs/claude-code.md](../claude-code.md) rule 2, [docs/pi.md](../pi.md),
  [docs/login.md](../login.md), [docs/acp-auth-trap.md](../acp-auth-trap.md)

## Context

A person who opens Lotsman with Claude Code or Pi and is not signed in gets a sentence that says "run
`claude` in a terminal". Rule 2 of `docs/claude-code.md` ("No Claude login in Lotsman") was written to keep
Lotsman clear of Anthropic's terms, which forbid a product from offering Claude.ai login, routing requests
through subscription credentials, or collecting, storing or intermediating them. The rule drew the line
further out than the terms do: it forbids starting the login at all.

The terms allow an end user to sign in to the **unmodified** Claude Code binary, through Anthropic's own
flow. Starting that binary for the person is not a Lotsman login. The same holds for `pi` and for opencode's
own login API ([login.md](../login.md)).

## Decision

1. **Rule 2 is amended.** Lotsman may start the agent's own, unmodified login command and let the person
   finish it in their browser. It never offers, proxies, parses or stores a Claude flow: no token, no
   code, no URL it builds itself, no call to an Anthropic endpoint.
2. **The command is the agent's own.** `claude auth login` for Claude Code, `pi auth login <provider>` for
   Pi, opencode's HTTP login API as before. Lotsman passes no credential in and reads none out. Its only
   input from the run is the exit code.
3. **A terminal or a pipe, never an interception.** The CLI inherits its stdio. The window runs the
   command as a subprocess, with output it neither shows nor keeps; the agent opens the browser itself.
   The window offers Cancel, which ends the process.
4. **After a zero exit the agent is restarted**, because it reads its login once at start. A non-zero exit
   is reported as a failed sign-in, with the exit code and nothing the agent printed.
5. **Rules 1, 3 and 4 stand.** Host install only, API key as the documented alternative, the name in plain
   text. The "no provider-connect screen for Claude" part of rule 2 stands too: the window shows a Sign in
   button and a wait dialog, not a list of providers or a form.
6. **Failures are named by type** (spawn error code, exit code, a version fact, an RPC error's data), never
   by the agent's wording: not signed in, adapter not installed, Node missing or too old, wrong
   architecture, invalid API key. Each has a heading and a command to run, in the user's language.

## Consequences

- `lotsman auth --agent claude` and the window's Sign in button start `claude auth login`.
- Pi needs a provider id for `pi auth login`; without one Lotsman keeps the hint.
- The terms were last read on 2026-12-02; re-read them before changing any of this.
- The grey zone about Agent SDK use ([claude-code.md](../claude-code.md)) is unchanged by this decision.
