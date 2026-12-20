# 8. The messenger channel as an MCP contract

- Status: **Removed** by [ADR 0041](0041-messenger-removed.md) (2026-12-20); kept as history
- Date: 2026-10-26
- Deciders: Pascal Garber
- Related: [vision](../vision.md),
  [ADR 0003](0003-serve-tasks-questions-channel.md) (the channel seam),
  [ADR 0007](0007-profiles-tasks-triggers.md),
  [gjsify#2389](https://github.com/gjsify/gjsify/issues/2389) (MCP SDK v2 on GJS)

## Context

ADR 0003 put a channel seam into `lotsman serve` and filled it with Curlew. In practice Lotsman also
carries protocol knowledge that belongs to the messaging side: XEP-0393 styling, Curlew's length
limit and wait timeout as constants, and quote stripping for replies.

Measurement on 2026-10-26 (M3): `curlew mcp` speaks MCP protocol 2025-06-18 and offers only the
`tools` capability, no resources and no subscriptions. The messaging tools are
`send_message[account, to, text, image_url]`, `xmpp_wait_reply[account, peer, after, timeout_s,
include_bodies, reply_to]`, `conversations_list` and `conversations_get`. `xmpp_wait_reply` is a
long-poll and the only way to receive.

Three processes keep a message flowing:

1. `curlew-daemon.service` holds the XMPP connection of accounts with the `xmpp.send` grant and
   writes incoming messages into Curlew's local index.
2. `curlew mcp`, started by `lotsman serve` as a child, serves that index. `xmpp_wait_reply` polls
   it every 500 ms for up to 120 s. Without the daemon it only times out.
3. `lotsman serve` waits for new messages, starts a session on `/ask` and answers with
   `send_message`.

Without `lotsman serve`, messages pile up in the index and nobody answers.

## Decision

1. **The messenger stays part of Lotsman, but Lotsman speaks no messaging protocol.** It speaks MCP
   against a documented contract. The contract was in `docs/messenger-contract.md` (removed with the messenger, ADR 0041).
2. **Curlew is an example, not a default** (amended 2026-12-13, see the note below). Lotsman has no
   package dependency on it. Any MCP server that meets the contract can be configured.
3. **Curlew never calls Lotsman.** There is no AI in Curlew. The daemon receives, `curlew mcp`
   serves, `lotsman serve` reacts and answers. Lotsman keeps one long-running process, for receiving
   only.
4. **What moves to Curlew:** accepting Markdown on send and formatting it per protocol (XEP-0393
   for XMPP), length limits, splitting, images, and stripping quotes from replies. A tool or
   resource describes the capabilities of an account. The change is backward compatible and ships
   with its own Curlew commit and version.
5. **What stays in Lotsman:** deciding whether a message is for the assistant (`/ask`, commands),
   the session, the gate, the question store and the result routing.
6. **Receiving sits behind one seam in the code.** Today the implementation behind it is the
   `xmpp_wait_reply` long-poll on MCP SDK v1. The target is `subscriptions/listen` from MCP
   2026-07-28. That needs MCP SDK v2 running on GJS, tracked in gjsify#2389. Switching replaces
   one implementation and touches no caller.
7. **Order across repos:** Curlew first, released. Then Lotsman raises its pointer and deletes
   `xmpp-style.ts`, the Curlew constants (8000 characters, 120 s) and its quote stripping.

## Amendment 2026-12-13: no default command

The person decided that Lotsman must not assume Curlew. The messenger channel is a generic MCP channel:

- `channel.messenger` has no default command, args or tool names. The messenger exists only when the
  person configured a command and its send and wait tools.
- An active `messenger` channel without a command is reported at start as a configuration problem;
  `listen` carries on with the other channels and does not crash.
- Preferences do not imply a built-in messenger. Curlew stays as an example in the docs.
- Multi-device questions ([ADR 0030](0030-devices.md)) cover the main use case, so the messenger is
  an optional extra.

## Consequences

- Lotsman shrinks. It loses its XMPP styling and its knowledge of Curlew's limits.
- A second messenger (another MCP server, another protocol) needs only the contract, not a change
  in Lotsman.
- The long-poll stays a workaround. It costs a held tool call per wait and cannot report several
  conversations at once. `subscriptions/listen` removes that.
- Curlew's daemon unit description names Signal and WhatsApp only. The code also follows XMPP. A
  small Curlew commit fixes the text.
- `lotsman serve` keeps its name and process until a later phase trims it to receiving.
