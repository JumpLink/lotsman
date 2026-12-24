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
   name a *room*. The relay joins two connections of a room and copies bytes. On the joined stream
   the devices run the same mutual TLS with pinned certificates and the same frames as on the LAN;
   the lower device id takes the TLS client side. The relay holds no device key and no device list.
2. **No byte is lost at the switch.** After the relay says `joined`, the higher id sends `ready` and
   hands the socket to TLS in the same tick. The lower id sends its ClientHello only after `ready`.
   The relay sends nothing after `joined`. `@gjsify/tls` cannot replay bytes it has already read, so
   a test delivers `joined` and what follows in one read.
3. **The person runs it.** `lotsman relay` on a machine with a public address. There is no default
   or hosted relay, and it is off until the person enters its address.
4. **Rooms.** Two paired devices share a random 32-byte secret, made by the lower id and sent over
   their authenticated channel the next time they meet directly. Existing pairings get one without
   pairing again. The room is `HMAC-SHA256(secret, UTC date)`, so it changes daily and carries no
   device id. A device waits in today's room and dials today's, then yesterday's and tomorrow's.
5. **One access key per device.** The relay generates each key (32 random bytes, shown as text and
   QR; a chosen password is not accepted) and can revoke it alone. It sends a nonce, the device
   answers with `HMAC-SHA256(key, nonce ‖ room ‖ side ‖ mode)`, so the key never crosses the wire.
   `side` is lower or higher id, `mode` is wait or dial. The relay joins only opposite sides, a new
   waiting connection replaces the older one of the same side, and a device waits anew after each
   join. Waiting connections are limited per key, per address and in total; one that does not finish
   this in 10 s is dropped.
6. **Configuration.** Address and key are entered on each device (`lotsman devices relay`,
   *Preferences → Devices*). A pairing code carries neither: a screenshot of it must not keep
   working. Keys and room secrets are `0600` files in `devices/`: a headless server has no keyring.
7. **Revoking is per device** (ADR 0030): a lost phone must be revoked on **every** device it was
   paired with, and its key on the relay. Until then it reaches the others through the relay. The
   revoke dialog says so and names the other devices. Revoking deletes the room secret.
8. **The last path.** The relay is dialled when all direct candidates have failed or after 3 s,
   whichever is first; direct attempts go on. Every attempt, TLS over the relay included, has a
   10 s limit (today an attempt has none).
9. **Direct beats relayed.** A relayed channel is replaced as soon as a direct one is possible (a
   fresh beacon, a network change). The path type is compared before the dialler id; the lower-id
   tie-break applies only between paths of one type. The old channel takes no new request and closes
   when its requests and transfers have finished. `@gjsify/peer` keeps a healthy channel today and
   breaks ties by dialler id alone; both change.
10. **Pairing stays direct.** The relay admits no pairing: a new device is added on the LAN or a VPN.
11. **Rights do not change** (ADR 0030). The window shows that a device is connected through the
    relay.

The transport and the relay server go into `@gjsify/peer`; Lotsman adds the command, the settings
and the display.

## Consequences

- Works behind any NAT that allows an outgoing TCP connection, on the headless server too, with no
  new system dependency.
- The relay sees both IP addresses, when and how much the devices talk, and can cut them off. It
  cannot read or change what they say.
- A passive observer on the network sees the same and the room of the day. An **active** one, or the
  relay itself, can answer the TLS handshake and learn the permanent device id from the certificate
  (`CN`), because the pin is checked after the handshake. Content stays closed; the daily room hides
  the id only from passive observers. TLS to the relay with a pinned relay certificate would stop
  the network attacker, not the relay; it is left out until TLS inside TLS is shown to work.
- A new pairing has every right (ADR 0030), so with a relay a lost, unlocked phone can start
  sessions on the other devices from anywhere until it is revoked everywhere.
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
