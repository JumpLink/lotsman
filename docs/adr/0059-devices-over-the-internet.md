# 59. Devices over the internet go through the person's own relay

- Status: **Proposed**
- Date: 2026-12-24
- Deciders: Pascal Garber
- Related: [ADR 0030](0030-devices.md) (devices and rights), [plan](../plans/devices.md) Phase 5, #324,
  gjsify ADR 0156 (`@gjsify/peer`, §7 "Internet, later")

## Context

Paired devices reach each other on the local network, or on an address the person typed (a VPN).
The person has no VPN between the devices, so a phone on mobile data reaches nothing.

gjsify ADR 0156 §7 names a WebRTC DataChannel with STUN and an optional TURN server. That path
needs a rendezvous to exchange offers, a TURN server for the networks STUN cannot cross (mobile
carriers often are such), and GStreamer with libnice on every device, which the
[headless server](../server.md) does not install. So a server of the person's own is needed
anyway, and it can carry the traffic itself.

## Decision

1. **A relay that forwards bytes.** Both devices open an outgoing TCP connection to the relay and
   name a *room*. The relay joins the two connections of a room and copies bytes. On the joined
   stream the devices run the same mutual TLS with pinned certificates and the same frames as on
   the LAN; the lower device id takes the TLS client side. The relay holds no key and no device
   list, and stores nothing.
2. **The person runs it.** `lotsman relay` on a machine with a public address. There is no default
   or hosted relay, and it is off until the person enters its address.
3. **Rooms.** Two paired devices share a random 32-byte secret, made by the lower id and sent over
   their authenticated channel the next time they meet directly. Existing pairings get one without
   pairing again. The room is `HMAC-SHA256(secret, UTC date)`, so it changes daily and carries no
   device id. A device waits in today's room and dials today's, then yesterday's and tomorrow's.
4. **Access.** The relay has one access key. It sends a nonce, the device answers with
   `HMAC-SHA256(key, nonce ‖ room)`, so the key never crosses the wire. The relay limits waiting
   connections per address and in total, and drops a connection that does not finish this in 10 s.
5. **Configuration.** Address and key are entered per device (`lotsman devices relay`,
   *Preferences → Devices*); a new pairing code carries them. Key and room secrets live in
   `devices/` as `0600` files: a headless server has no keyring. Revoking a device deletes its
   secret.
6. **The last path.** The relay is dialled only when no direct candidate connects. A relayed
   channel is replaced as soon as a direct one is possible (a fresh beacon, a network change).
   Today `@gjsify/peer` keeps a healthy channel; this is a change there.
7. **Pairing stays direct.** The relay admits no pairing: a new device is added on the LAN or a VPN.
8. **Rights do not change** (ADR 0030). The window shows that a device is connected through the
   relay.

The transport and the relay server go into `@gjsify/peer`; Lotsman adds the command, the settings
and the display.

## Consequences

- Works behind any NAT that allows an outgoing TCP connection, on the headless server too, with no
  new system dependency.
- The relay sees both IP addresses, when and how much the devices talk, and can cut them off. It
  cannot read or change what they say. Someone on the network path sees the same and the room of
  the day.
- A new pairing has every right (ADR 0030), so with a relay a lost, unlocked phone can start
  sessions on the other devices from anywhere until the person revokes it.
- All traffic crosses the relay while no direct path exists; files (ADR 0036) use its bandwidth.
- A waiting connection needs a keepalive, which costs the phone battery. The interval is measured
  on the phone before the default is set.
- The person has one more service to run and update.

## Alternatives

- **WebRTC first** (ADR 0156 §7): direct traffic where STUN succeeds, at the cost above. It stays
  possible later as one more candidate, signalled over a relayed channel. gjsify ADR 0156 gets an
  amendment with the implementation.
- **VPN** (WireGuard, Tailscale): works today with a typed address, no code. It is for the person
  to set up on every device, and they have none.
- **A mailbox** holding messages for offline devices: rejected in the plan, content would be stored
  on another machine.
