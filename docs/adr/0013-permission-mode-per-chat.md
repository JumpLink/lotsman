# 13. A permission mode per chat

- Status: **Accepted**
- Date: 2026-12-04
- Deciders: Pascal Garber
- Related: [guardrails](../guardrails.md) (1 and 2 are touched here), `packages/core/src/permission-mode.ts`

## Context

On a phone, an agent's `Read File` calls stayed "Ausstehend" and one ended "Fehlgeschlagen". Two causes,
both in the code:

1. **Questions waited out of sight.** `AcpClient` handed `session/request_permission` to the gate one at
   a time, and the GTK gate was a modal dialog. An agent reading three files sends three requests;
   the second and third had nothing on screen, so their tool lines sat at "pending" until the turn
   ended. At 360 px the modal also covered the transcript, so the person saw one question and no reason
   for the other rows.
2. **A read outside the working directory is not a permission question.** The agent
   read `~/.claude/projects/…/MEMORY.md`. Where it asked `fs/read_text_file` instead, guardrail 3 answers
   a refusal, and the tool reports "failed". That stays: file access through that channel is a decision,
   not a default.

(`LOTSMAN_STANDIN_READS=1` in `scripts/stand-in-agent.mjs` reproduces both.)

## Decision

- **Every question is a card in the transcript**, where the agent asked it ("Erlauben", "Immer in diesem
  Chat", "Ablehnen"). `PermissionDesk` has a `stack` mode and `AcpClient` a `concurrentPermissions`
  option; the Adwaita chat uses both, and each question is answered by its own id. Nothing is queued
  behind another, none is invisible, and Escape/Stop/close still answer `cancelled` for all of them.
  Surfaces that do not draw inline (CLI, `listen`) keep the serial queue.
- **A permission mode per chat: Manual or Auto.** One button on the composer. It lives in memory per chat;
  only the *default for a new chat* is stored, in the app's `settings.json` (`permissionMode`). It is never
  part of a session record, so guardrail 1 stands (`assertScopeIsNotAuthority` still forbids it).
- **Auto answers only `allow_once`, only for read, search, fetch, think, edit and move**, after the
  host's own rules (`host-tools.ts` confirmations still ask). `execute`, `delete`, `other` and unknown
  kinds are always asked; `*_always` is never chosen on anyone's behalf. Every auto answer is a transcript
  line: "allowed automatically (auto mode): …".
- **"Immer in diesem Chat" is lotsman's own memory** for this chat (`alwaysAllow: 'session'`, in memory,
  gone with the chat), not a stored grant.

## Amendment: a read outside the working folder is a question (guardrail 3)

`claude-agent-acp` reads its own memory under `~/.claude/projects/…` with `fs/read_text_file`, outside the
working folder, although Lotsman announces no such capability. Refusing it silently showed "Fehlgeschlagen"
with nothing to do about it. Now:

- A `fs/read_text_file` for an existing regular file **outside** the folder (real paths, so symlinks and `..`
  count as outside; at most 2 MiB) becomes a permission card, "Read outside the working folder: ~/…".
  It is **always asked**: not in Auto, not from a host rule, not from a stored grant.
- "Immer in diesem Chat" covers that file's directory, in memory, for this chat only.
- Everything else is refused as before: no surface to ask, a decline, a path inside the folder, a missing or
  too large file. **`fs/write_text_file` stays refused**, whatever was allowed. The capability announcement
  stays `false`.
- Mechanism: optional `ClientGate.readTextFile`; absent means refuse. Code: `packages/core/src/outside-read.ts`.

## Relation to the agent's own mode

The agent's `mode` option (Claude: default / acceptEdits / plan / bypassPermissions) decides what the
*agent* asks about; Lotsman's mode decides what Lotsman does with a question that reached it. They are
different questions, but a person thinks "mode" once. So there is **one mode button**: its sheet leads
with Lotsman's choice and carries the agent's `mode` option as a row underneath ("Agent-Modus"). The
agent's option is hidden from "Weitere Optionen". Lotsman never sets it for the person, and never maps
Auto onto `bypassPermissions` — a bypass stays a choice made in the agent's own list.

## Consequences

- Guardrail 2's "never auto-allow because the agent asked" is amended: Auto allows because the *person*
  chose Auto for this chat, within the list above, visibly.
- The modal `PermissionDialog` is no longer used by the chat; its focus rules moved to the card (no
  button takes the focus, none is the default).
