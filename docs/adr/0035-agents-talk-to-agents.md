# 35. Agents talk to agents, on this device and on others

- Status: **Accepted** (2026-12-15, the person took the proposed answers)
- Date: 2026-12-15
- Deciders: Pascal Garber
- Related: [ADR 0014](0014-agent-control-of-lotsman.md) (no self-approval),
  [ADR 0016](0016-agent-tasks-and-air-extensions.md) (requests from other sessions are labelled),
  [ADR 0021](0021-the-main-session.md), [ADR 0023](0023-session-tools-in-every-session.md) (session
  tools, the tree, limits), [ADR 0030](0030-devices.md) (devices, rights),
  [ADR 0032](0032-asking-the-person.md) (`lotsman_ask_person`),
  [ADR 0034](0034-questions-are-answered-on-their-card.md) (`s.list`/`s.read`, frames),
  [session-host.md](../plans/session-host.md) (host calls, principals), [plan](../plans/devices.md) 4.9

## Context

Goal 4 of the devices plan: an agent may send a prompt to another session, read it and ask it a
question, also on another device. Today `lotsman_session_send`/`read` exist (ADR 0023), but only
within the caller's own subtree, only on this device, and the receiving transcript does not say who
wrote. Phase 3 gave every caller one call table with a principal (`packages/core/src/host/host-calls.ts`:
`person`, `device`, `session`); `mayCall` already refuses every card answer to a `session`.

Two things must not happen: an agent becoming a second person (answering what was meant for the
person), and two agents prompting each other without end.

## Decision

### 1. The tools

Session tools in `lotsman mcp`, extended rather than added where one exists:

| Tool | Args | Host call | Returns |
|---|---|---|---|
| `lotsman_session_send` | `session`, `text`, `device?` | `h.prompt` | queued/started, never the answer |
| `lotsman_session_read` | `session`, `after?`, `device?` | `h.read` (ADR 0034 `s.read` shape) | entries after `after`, capped (`READ_CAP_BYTES` per answer) |
| `lotsman_session_ask` | `session`, `question`, `device?`, `id?` | `h.prompt` + wait for the turn's end | the answer text of that turn, or "Still open" with an id (ADR 0032 amendment: 30 s per call, resumed by `id`) |
| `lotsman_sessions_list` | `device?` | `h.list` / `s.list` | as today, plus device |

`ask` is `send` plus a wait on *that* turn: it returns the target's reply text of the turn it caused,
nothing else. A target busy with another turn queues the prompt as a person's send would.

### 2. Every call is labelled, and the label is shown

- A call carries an **origin**: `{device, session, label}` of the asking session. Lotsman sets it from
  the token (local) or from the channel plus the remote origin's claim (remote); the agent cannot
  write it.
- On the target the prompt goes to the agent prefixed by one line Lotsman writes
  (`[From session "<label>" on <device>]`), and the transcript entry is a **prompt by an agent**, drawn
  like a person's message but marked with the sender (name, device, a link to it when visible).
  `sessions.json` records it with an `from` field (display only, like `parent`; guardrail 1: never a
  key that grants).
- The asking session's own transcript shows the tool call as today.

### 3. Rights: same as a person's, per call

Every call reaches `callHost` with a principal and is checked when it arrives:

- **Local**, principal `session {id}`: the desk decides reach. New default: reach is the caller's
  subtree (ADR 0023) **plus** sessions the person marked *open to agents* (a per-session switch,
  in memory only, off by default; the main session keeps its wider reach). A session outside reach is
  answered "not reachable", never "does not exist" vs "forbidden" distinctly.
- **Remote**, a new principal `agent {device, session}`: the target device checks the rights it gave
  the asking *device* (ADR 0030), exactly as for a person there: `view` for `read`/`list`, `start` for
  `send`/`ask` (the 4.8 "drive" right). The target's own reach rule then applies too: only sessions
  marked open to agents, or started by that remote session (4.6). Both checks, every call.
- A device right never grows because an agent uses it; an agent on device A has at most what device
  A has on device B, never more.

### 4. An agent never answers what is meant for the person

- `h.answer` on any card (permission or `lotsman_ask_person`) from an `agent` or `session` principal
  is refused (already in `mayCall`; the `agent` row copies it).
- A target that, during a turn an agent caused, raises a permission request or asks the person: the
  card goes to the **person**, on the target, labelled "while answering <session> on <device>", and is
  mirrored like every window question (ADR 0030, 0034). The asking agent sees only that the target is
  waiting (`activity: waiting`), never the card's content or a way to settle it.
- The prompt prefix tells the target that the text comes from an agent; it is not the person's word
  and confers nothing. Auto mode (ADR 0013) of the target still applies only to what the person chose
  for that chat.

### 5. Loop and runaway limits

- **Hop depth.** A prompt carries `hops` (1 for a direct call). A send made by a session during a turn
  caused by an agent prompt inherits `hops + 1`. Over `maxHops` (default 3) the call is refused with a
  sentence naming the limit. The chain is carried by Lotsman on the turn, not by the agent.
- **No cycles.** A turn's chain of session ids is carried with it; a send to a session already in the
  chain is refused.
- **Rate.** Per asking session: at most `maxAgentSends` (default 6) sends/asks per minute and one open
  `ask` per target. Per target: at most 3 agent prompts queued; more is refused, not dropped silently.
- **Size.** `MAX_MESSAGE_LENGTH` (64 KiB) per text, as today.
- All four in `settings.json` `agentCalls`, and each refusal is a line in both transcripts.

### 6. Mapping onto the host calls and the wire

- `host-calls.ts`: `HOST_OPS` gains `read` and `ask` is not an op (it is `prompt` plus the
  `HostedSession` turn-end event on the caller's side). `Principal` gains
  `{ kind: 'agent'; device: string; session: string; rights: readonly DeviceRight[] }`; `mayCall` gets
  the row: like `device` for `list`/`read`/`prompt`/`cancel`, never `answer`, never `stop`.
- `h.prompt` args gain `origin {device?, session, label}` and `hops`, set by the desk or the node, not
  taken from the tool's arguments.
- On the device channel (ADR 0034 §4 frames) `s.prompt {id, text, origin, hops}` and `s.read` are the
  same calls; the node maps a frame with an `origin.session` to the `agent` principal, one without to
  `device`. Nothing else is added to the wire.
- `cancel` by an agent: only a turn it caused. `stop` and `start` stay ADR 0023/4.6 paths.

## Consequences

- Agents on different launchers and devices can split work, and the person sees in every transcript
  who wrote what.
- The person decides which sessions are open to agents; nothing is reachable by default outside a
  session's own subtree.
- A misbehaving pair of agents stops at the hop, cycle or rate limit with a visible line, not by the
  person noticing a bill.

## Decided by the person (2026-12-15)

1. One setting for all sessions, not a per-session switch. Sessions outside an agent's subtree
   are reachable when it is on.
2. A remote agent's `send`/`ask` uses the device's existing `start` right; no separate right.
3. Defaults stay: `maxHops` 3, 6 sends per minute per session, 3 queued agent prompts per target.
4. The label line is sent to the target agent too, so it knows another agent is talking.
5. An agent may `cancel` a turn it caused on another session; other turns stay the person's.


## Implementation status

- **On this device (2026-12-17):** `agentCalls` in `settings.json` (`open`, `maxHops`,
  `maxSendsPerMinute`; `core/agent-calls.ts`; `maxQueued` was dropped 2026-12-18, see ADR 0010 "The queue", and an old settings file with it still loads), the sender line in front of every agent
  message, reach beyond the subtree while `open`, and `lotsman_session_ask` (30 s per call, resumed
  with `ask`). The tools keep their existing argument names (`id`, `message`).
- **Transcript (2026-12-17):** an agent's message is drawn under a caption "From <session> on
  <device>", read from the line Lotsman wrote (`parseOrigin`, `@lotsman/core`). Amends §2: no `from`
  field in `sessions.json`; the stored text already carries the line, and a second field could
  disagree with it. Display only either way (guardrail 1).
- **Card label (2026-12-17):** a permission card in a turn another session's message started says
  "While answering <session>" (`PermissionView.answering`, read from the turn's origin line).
- **Other devices (2026-12-17):** `device` on `session_send`, `session_ask`, `session_read` and
  `sessions_list`. Send and ask go through the device tunnel as the `agent` principal (`as-agent`, then
  `resume` + `prompt`, `talkOnDevice`): that host checks its device's rights (`mayCall`: like the device,
  never `answer`, `stop`, `config` or `start`) and its own reach (`remoteAgentReach`: open to agents, or
  started by that remote session), and writes the sender line with the device name from its own list.
  An interrupt never crosses; ask waits up to 30 s and then says "still open", with no resumable id.
  Amends §3: `read` and `list` use the device's `s.read`/`s.list` with its `view` right, which shows
  that device's person nothing new; another device's text counts as private for the free-model rule.
- **Cancel (2026-12-17):** outside its subtree an agent may cancel (`session_stop`, or `send` with
  `interrupt`) only the turn its own message started; ending stays the subtree's. Before this, `open`
  had widened stop and interrupt to every session.

## Amendment (2026-12-19): open by default

The person: "every agent shall be able to talk to every other agent." `agentCalls.open` now defaults
to `true` (`DEFAULT_AGENT_CALLS`, `agentCallsOpen()` in `core/agent-calls.ts`). That applies on this
device, and to a paired device's agent on this one (`remoteAgentReach`). Amends "Consequences": a
session outside an agent's own subtree is reachable unless the person sets `"agentCalls": { "open":
false }` in `settings.json`. A file that sets it keeps its choice.

What does not change:
- The loop limits hold: `maxHops` 3, no cycles, 6 sends a minute.
- Every message carries the sender line.
- No agent answers a card meant for the person (§4).
- A device's rights still gate a remote agent (§3).
- Outside its own subtree an agent may only cancel a turn its own message started. Ending and
  starting over stay with the subtree (ADR 0023).

## Amendment (2026-12-23): the switch counts on other devices too

With `agentCalls.open: false` a session reached every session of a paired device, because only that device
checked. Now this side checks too: a session lists, reads and messages there only what it started and what is
beneath it (`parentDevice` on the wire). The main session reads all of them, as it does here. With the switch
on, nothing changes.

## Amendment (2026-12-26): a message that does not arrive

"Sent" is said before the agent of the target runs, and an agent may never come up. That happened to a session whose
folder had been removed. Its transcript said "not delivered"; the sender had heard "sent", got no notice, and
read "idle" with no answer. With the sessions in `lotsman listen`, three things went wrong:

- The chat a message opens is hidden, and a hidden chat at rest is put away (ADR 0015). It counted as at rest until
  `listen` said that a turn runs. Put away in between, the window did not see the start fail, and with a slow answer
  the message did not even leave it.
- After that the window knows of a session in `listen` only whether it runs or waits, so a failed one read "idle".
- Nobody looked at the folder before "sent".

So now:

1. **A turn runs from the moment its prompt is given to the host** (`RemoteBackend.prompt`), as it does in process.
2. **`send` and `ask` look at the folder first** and answer "Not sent", with the reason and the way on (ADR 0045). A
   worktree that was put away is no such case: the message brings it back (ADR 0060).
3. **The record says why** a message was `missed`: the kind of the failure in `delivery.why`, never its words.
4. **The desk keeps each message until its target has answered it** (`sent-messages.ts`, memory only), and looks at the
   record rather than at what a window saw. A lost one is a notice to its sender, whether or not that one holds the
   session. Like every notice it waits for the end of the sender's turn. One that has no line in the record after
   30 s, while the session does nothing, counts as lost too.
5. **`read` says** that the last message was not delivered, and why. The session counts as failed then.

Nothing is sent again by itself: the sender decides that. A message to a session on another device is not followed; that
device's record has the mark, and `read` with `device` does not name it yet.
