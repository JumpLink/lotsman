# 19. Renaming a session is local, and the person's name wins

- Status: **Proposed** (implemented; not yet checked in a running window)
- Date: 2026-12-07
- Deciders: Pascal Garber
- Related: [ADR 0015](0015-parallel-conversations.md) (the session list),
  `packages/session/src/model.ts` (`labelOf`, `withUserTitle`), `app/src/frontends/gui/rename-dialog.ts`

## Context

A session's label in the sidebar, the chat header and `lotsman sessions` came from `labelOf`: the
first line of the first prompt (`title`), else the agent's opening answer, else the id. The agent's
own title, sent as a `session_info_update` (claude-agent-acp generates one a few seconds into the
first turn), was recorded only as a `title: …` transcript line and never reached the label. A
person had no way to name a session themselves.

ACP has a client-to-agent call for this, `session/set_title`, gated by the
`sessionCapabilities.title` capability. It is **unstable**: absent from the v1 schema
(`refs/acp/schema.v1.json`, which `scripts/check-schema.mjs` holds the code to), present in the
SDK's `unstable` schema (`SetSessionTitleRequest`, 2.12.0). claude-agent-acp 0.114.0 advertises it;
not every agent does (trap 2: check the capability, do not assume it).

## Decision

1. **The record holds three titles, and `labelOf` picks the first that is set:**
   `userTitle` (the person's) > `agentTitle` (the last `session_info_update`) > `title` (the
   prompt's) > the opening answer > the id. `userTitle` and `agentTitle` are optional keys, absent
   until set, so a record older lotsman wrote reads back unchanged.
2. **An agent title never overwrites the person's.** A `session_info_update` updates `agentTitle`
   through the same `appendTurns` write that records its transcript line; it does not touch
   `userTitle`. The agent's newer title is kept, so clearing the name shows it.
3. **An empty name means "give it back".** `withUserTitle` trims; an empty result removes
   `userTitle`, and the dialog says which name that brings back (`defaultLabelOf`).
4. **A rename does not change `updatedAt`.** The list is ordered and grouped by it; a renamed row
   moving to "Today" would misstate when the person last talked to that agent.
5. **Nothing is sent to the agent, for now.** The name lives in lotsman's own store. `session/set_title`
   is unstable and outside the schema this repo checks against, it can only reach an agent that is
   running, and a session in the list is usually not. Forwarding the name when the agent advertises
   `sessionCapabilities.title` is a follow-up that needs the schema question answered first; with
   point 2 in place it changes nothing about what the person sees.

## Consequences

- The agent's title is now the label of every session it titled, in the GUI and in
  `lotsman sessions`, where the prompt's first line used to be.
- The `title: …` line stays in the record but is not drawn in the chat: the header shows the title.
- The name stays on this machine: another ACP client opening the same agent session sees the
  agent's title, not the person's.
- A malformed `userTitle` or `agentTitle` in a hand-edited file is dropped on read, never fatal
  (the store's degrade-never-reject rule).
