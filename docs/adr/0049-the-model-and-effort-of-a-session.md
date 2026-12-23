# 49. The model and effort a person picked belong to the session

- Status: **Proposed**
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0015](0015-parallel-conversations.md) (hidden idle chats lose their agent process),
  [ADR 0042](0042-one-file-per-session.md) (one record per session),
  [ADR 0043](0043-session-notices.md) (a model the agent moves to),
  [ADR 0044](0044-rewind-the-transcript.md) (a rewind takes a fallback back),
  [ADR 0013](0013-permission-mode-per-chat.md), [guardrails](../guardrails.md)

## Context

An agent keeps a picked model or effort in its process. Lotsman ends that process often: when a hidden chat
is idle, on a restart, on an adapter update; and it can crash. The next process answers `session/load` with
its own defaults (Claude Code: effort "medium"). Lotsman remembered the pick nowhere, on purpose: "a
preference lotsman invented" would be authority over the agent. But a pick is the person's, not lotsman's,
and it was lost without a word.

Three more ways lost a pick: the row was empty until the agent had answered, a pick during another set was
ignored, and a new chat checked its effort against the levels of the model it was about to leave.

## Decision

1. **A session's record has `wanted: { model?, effort? }`**: what the person picked in the chat, and what a
   new chat's card or a start's spec asked for. `/model` typed as a message is a pick too. A value the agent
   chose by itself is not written there. An
   old record has no such field and stays valid.
2. **Only these two.** An agent's `mode` decides what it may do unasked, so one that came back from disk
   would be a stored permission (guardrail 1). `cleanWanted` keeps the two known fields and drops the rest,
   on read, on write, on bind and on a take-over from another device. Lotsman's own permission mode stays in
   memory, as before.
3. **Every process that takes the session over is asked once, before the prompt**: the model first, then the
   effort, because the effort levels depend on the model. The effort is asked for again after the person
   picks another model. What the agent does not offer is not sent: its own value stands, the row names the
   missing one, and the wish stays on record for a process that offers it again.
4. **Picking the agent's "default" entry forgets the wish**, once the agent has it.
5. **A pick waits rather than being dropped.** One set per session is in the air at a time; later picks
   follow it. With no agent process, the row lists the models and efforts this agent last offered, with
   the wishes selected (else point 8), and a pick goes out with the next prompt. It starts nothing. If the
   connection ends before the answer, the wish waits for the next process. If the agent refuses a pick, the wish before it
   is back and the row says so.
6. **The agent's own move to another model is left alone.** After a refusal or a limit an agent may switch
   (ADR 0043). That reaches lotsman as `config_option_update` and changes the row, never the wish, and
   lotsman does not set the wish again in that process. So the two cannot take turns. The next process gets
   the wish once more: a safeguard fallback was about one conversation state, and a limit may have ended. If
   the agent moves away again, that is again its last word for that process. A person who wants to stay on
   the fallback picks it in the row, also when it is already selected; that is a pick like any other. The
   limit banner stays until the person picks another model.
7. **A rewind that takes a fallback back (ADR 0044) sets the earlier model, not the wish.** The effort wish
   is asked for again, since the levels are that model's now.
8. **A resting chat shows what it last ran on** (added 2026-12-23). The options cache holds the values a *new*
   chat starts with, so a chat without a wish showed "Sonnet" while its agent answered on Opus. The record
   therefore also has `reported: { model?, effort? }`: what the agent last named for this session, noted once
   the wishes were put to it, and written only when it differs. It is an observation. It is never sent, never
   taken for a pick (starting over and the data tier of the session tools do not read it), goes along when
   another device takes the session over, holds the same two fields through the same `cleanWanted`, and does not move the session in the list.
   A wish is shown before it, because the next message is put to the wish. Where neither is known (a record
   from before this point), the row says *Not known yet* and marks nothing in the list.
9. **"Default" is shown by what it stands for** when the agent says so: a value with the id `default` whose
   description is exactly the name of another value on the same list is shown by that name on the button and
   in the settings rows. Claude describes "Default (recommended)" as "Opus 5.6", which is on its list. Any
   other description is a sentence, and the agent's own name stays. The list itself is unchanged.
10. **A chat that comes back on something else says so** (added 2026-12-23). An agent that starts anew may load
   a session on its own default, and nobody was told. When the model, or on the same model the effort, is
   another than the one in `reported`, and no pick decides it, the conversation gets one line with what it was
   and what it is. Lotsman changes nothing: `reported` is no pick, and the row under the chat is where one is
   made. Since `reported` then holds the new value, the line does not come again. A "default" that stands for
   the model the chat ran on is no change; that the agent's default means another model by now is not seen,
   because its id is the same.

A model typed as `/model …` is a pick when the agent reports the change during that turn. Another session's
message starts with its sender line, so a `/model` in it is none. The first message of a session that an agent
starts has no such line: a `/model` there counts, as the model in the settings of that start would.

The controller (`AgentSession`) does all of this, so a hosted session and a viewer on another device get the
same: the host stores the pick. `lotsman resume` asks for the stored values before its prompt.

## Consequences

- The first prompt after a reattach waits for up to two more requests.
- Starting a session over (ADR 0029) takes the picked model and effort, also from a session without a live
  chat. Where nothing was picked it takes what the live chat shows, as before, and as a start's spec that
  becomes the fresh session's wish.
- A chat opened with an agent that never answered on this machine still has no row before its first prompt.
- Other options (an agent's mode, a switch) apply to the running process only, and are its defaults again
  after the next start. One still waiting for its turn when the process ends is dropped and named in the
  log, never given to the next process.
