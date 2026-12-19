# 39. Naming a session when its agent does not

- Status: **Accepted** (the idea and the setting, 2026-12-19); the default in point 4 is proposed
- Date: 2026-12-19
- Deciders: Pascal Garber
- Related: [ADR 0019](0019-session-rename-is-local.md) (the person's name wins),
  [ADR 0004](0004-headless-job-api.md) (`runJob`), [ADR 0022](0022-speaking-through-a-server.md) (a
  provider chosen in Preferences), #323 (session avatars), [guardrails](../guardrails.md)

## Context

A row in the sidebar shows the person's name for the session, else the agent's title, else the first
line of the first prompt (`labelOf`). Claude Code and OpenCode send a real title
(`session_info_update`). pi-acp does not. It sends the first 80 characters of the prompt as the title
(`maybeAutoTitle`), and Pi itself names nothing. On this machine 61 of 62 Pi sessions show their first
sentence. The avatar (#323) is a colour and a symbolic icon hashed from the id, so it says nothing
about the work.

The person asked for a naming agent of their own, chosen in Settings the way the speech engine is
chosen. When a session's agent gives no real title, it names the session and picks the avatar's
symbol.

## Decision

1. **When.** A session is named once, after its first turn ends, if it has no `userTitle` and no real
   agent title. An agent title is "not real" when it is the prompt's own start: after both are trimmed,
   the prompt starts with it (`isPromptTitle`). A real agent title that arrives later still wins
   (point 3). A failed or refused naming leaves the session as it was, and it is not retried.
2. **How.** A headless job (`runJob`, ADR 0004) on the chosen agent and model:
   - no MCP servers and a temporary empty folder, so the job has no tools and nothing to read;
   - the input is the first prompt and the first answer, each cut to 2,000 characters;
   - the answer is JSON, `{ "title": string (at most 6 words), "icon": one of AVATAR_GLYPHS }`;
   - an icon that is not on the list is dropped, and a title is trimmed and cut at 60 characters;
   - like every job, it writes no session record, no transcript and no log of the text.
3. **Where it is kept.** Two display-only fields on the record:
   - `namedTitle?: string`. `labelOf` becomes: `userTitle`, then a real `agentTitle`, then
     `namedTitle`, then `title`, then the opening answer;
   - `avatarIcon?: string`, one of `AVATAR_GLYPHS`. The colour stays hashed from the id. A record
     without the field keeps its hashed icon.

   Both travel with the record to paired devices (`s.list`), so a session looks the same on every
   device (#380). Guardrail 1: neither field grants anything.
4. **The setting.** `naming` in `settings.json`, and in Preferences → Sessions, a "Name sessions with"
   row:
   - `{ "agent": "session" }`: the session's own agent and model. *Proposed default.* The text goes
     nowhere it has not already gone.
   - `{ "agent": "<launcher id>", "model": "<id>" }`: one of the person's agents with a model it
     offers, from the same lists the New chat card shows. Examples: `opencode` with the local
     `ollama-local/qwen4-local`, or `pi` with a small Claude model.
   - `{ "agent": "off" }`: no naming. The first line stays the title.
5. **Privacy.** A naming job sends a session's text to a model. So the rules of the main model apply
   (`isFreeModel`, the data tier):
   - a free model never names a private session;
   - a model the session's text was not already sent to is named in the Preferences row's subtitle,
     so the choice is made knowingly;
   - no switch overrides this. A refused job leaves the session unnamed.
6. **Cost.** One short prompt per session, once. On a metered model it is listed with the session's
   usage like any other turn. The `pi` agent with its default model costs on the order of a cent.

## Consequences

- Pi sessions get titles and fitting icons, and Claude Code and OpenCode sessions keep their own.
- One more agent process starts briefly per new session, unless naming is off. It runs after the
  first turn, so it never delays an answer.
- The sidebar label gets a fourth source. `labelOf` stays the only place that decides.

## Amendment 2026-12-19: what the first build does

- **Once per run, not once ever.** The window tries a session once while it runs. A failure is not
  stored, so after a restart the next turn the window sees end tries again. A missing agent or a
  model that comes back later then still names the session.
- **Older sessions too.** A session from before this change, still showing its first line, is named
  after the next turn that ends in a window. Opening it alone sends nothing.
- **Free hosted models never name a session**, private or not. That is stricter than point 5 and
  needs no data tier.
- **A late title wins whole.** If a rename or a real agent title arrives while the job runs, the
  answer is dropped, icon included.
- **Paired devices** get the title in the label `s.list` already sends, and the symbol in an
  optional `icon` field (one of `AVATAR_GLYPHS`; one off the list is dropped).
- **Not yet:** the naming turn in the session's usage (point 6).

## Not decided here

- Naming again after a start-over (ADR 0029). For now the fresh session is named like a new one.
- A "Rename with the naming agent" row action.
