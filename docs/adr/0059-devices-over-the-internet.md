# 59. Devices over the internet go through the person's own relay

- Status: **Accepted** (2026-12-28, after a phone on mobile data worked through a relay)
- Date: 2026-12-24, rewritten 2026-12-26 to what gjsify built
- Deciders: Pascal Garber
- Related: [ADR 0030](0030-devices.md) (devices and rights), [plan](../plans/devices.md) Phase 5, #324,
  gjsify ADR 0156 §7 (the relay in `@gjsify/peer`), gjsify#2886

## Context

Paired devices reach each other on the local network, or on an address the person typed (a VPN).
The person has no VPN between the devices, so a phone on mobile data reaches nothing.

gjsify ADR 0156 §7 named a WebRTC DataChannel with STUN and an optional TURN server. That path
needs a rendezvous to exchange offers, a TURN server for the networks STUN cannot cross (mobile
carriers often are such), and GStreamer with libnice on every device, which the
[headless server](../server.md) does not install. So a server of the person's own is needed
anyway, and it can carry the traffic itself.

## Decision

### The relay

1. **It passes bytes on.** Both devices open an outgoing connection to the relay and name a *room*.
   The relay joins two connections of a room and copies bytes. On the joined stream the devices run the
   same mutual TLS with pinned certificates and the same frames as on the LAN. The relay has no device
   list, opens no connection itself, and has no part in the rights.
2. **WebSocket only, behind the person's own HTTPS server.** The relay speaks WebSocket over plain HTTP
   on one port. The person's web server puts it on `wss://` and port 443, which hotel and office networks
   let through. Without a domain `ws://address:port` protects the content just as well, because the TLS
   that counts runs inside. The raw TCP relay of the first draft is gone.
3. **A program of its own.** `gjsify-relay` belongs to gjsify, knows no app, and comes as a small container
   image (76 MB, unprivileged, read-only, one volume) and as one file for Node. So there is no
   `lotsman relay`. There is no default address, no hosted relay and no account.
4. **Only public keys on the relay.** Each device makes an Ed25519 access key for this relay alone. The
   person runs `gjsify-relay add <name>` there and enters the printed line on the device. It holds a code
   that works once, for 15 minutes. The device proves the code without sending it, and the relay stores the
   public half of the key. A stolen copy of the relay's files lets nobody in. Each key can be revoked
   alone, which closes that device's connections within 2 s.
5. **Limits.** A connection that has not proved a key has 10 s for it and counts in a **pool of its own** for
   strangers. When that is full, the oldest connection goes, from the address or network that has the most.
   Refusing the newest would let a flood keep the person's devices out. Behind it there are limits per
   device and in total. They count **joined pairs as well as waiting connections**, so nobody gets around
   them by being joined. Bytes per connection and message size are limited too.
6. **Keepalive.** The relay pings every 50 s, because nginx cuts a silent WebSocket after 60 s. Both sides
   give up after 2.5 missed pings. The interval is a setting of the relay. What it costs a phone's battery
   is not measured yet (plan 5.3).

### The devices

7. **Rooms.** Two paired devices share a random 32-byte secret, made by the lower device id and sent over
   their channel whenever they meet **directly**, never over the relay. So an existing pairing needs one
   meeting on the LAN and no new pairing. The room is `HMAC-SHA256(secret, UTC date)`. A device waits in
   today's room and dials today's, yesterday's and tomorrow's.
   The secret is exchanged with every paired device, also while its internet access is off (point 14), so
   that the person can turn it on later from anywhere. While it is off the secret is not used: this device
   neither waits for the other one at the relay nor dials it there.
8. **A certificate of its own for this path.** The relay could answer the TLS handshake itself and would
   see the certificate. So a relayed channel uses a second certificate that does not contain the device id.
   The devices exchange its fingerprint together with the room secret.
9. **Three joins without a proof, then a pause.** A dishonest relay, or somebody who knows a room, can join
   a waiting device again and again. The TLS check refuses them, but each try costs a handshake. After
   three joins in a row in which no device proved itself, the waiting device pauses for 1 s each time.
10. **The last path.** The relay is dialled when all direct candidates have failed or after 3 s, whichever
    is first. Direct attempts go on. Every attempt ends after 10 s, TLS included.
11. **A direct channel is probed before a relayed one is refused.** A phone that left the house comes back
    through the relay while the desktop still holds the dead direct channel, for up to 45 s. So the desktop
    pings the direct channel first, and refuses the relayed one only if an answer comes within 4 s.
12. **Direct beats relayed.** A beacon or a network change makes a device on a relayed channel try the direct
    way. The lower-id rule applies only between two channels of one kind. The replaced channel takes no new
    request, finishes its requests and file transfers, and closes when both sides are done.
13. **Tunnels move along** (plan 5.2). An open chat with a session on another device is a tunnel: a stream of
    frames, no request, so `@gjsify/peer` does not finish it on the old channel. Lotsman numbers the frames
    and keeps each one until the other device confirmed it. On a new channel each side says from which
    number on it needs them. This holds in both directions, so a chat also goes on when a phone leaves the
    house. Without a channel a tunnel waits 45 s, because `@gjsify/peer` may try again only after 39 s. If a
    frame cannot be sent again, the tunnel ends. It never goes on with a gap. The frames kept for one device
    take at most 12 MiB, beyond that its largest tunnel ends at the next change. A busy chat needs about
    11 MiB for 45 s. The page of a chat whose tunnel ended opens it anew once the device is there, with what
    was not sent in the entry. It tries once at once, then every 10 s, and not again after a refusal. Until the
    other device said yes the page stays as it is and says why. With an older Lotsman on the other device it ends with the channel, as before.
14. **Configuration.** The relay is entered on each device (`lotsman devices relay`, *Preferences → Devices*).
    Access over the internet is **off for every device** until the person turns it on for that device. A
    pairing code does not carry the relay: a screenshot of it must not keep working. Access key and room
    secrets are `0600` files in `devices/`, because a headless server has no keyring.
15. **Pairing stays direct.** A new device is added on the LAN or a VPN.
16. **Rights do not change** (ADR 0030). The window shows that a device is connected through the relay.
17. **Revoking is per device** (ADR 0030): a lost phone must be revoked on **every** device it was paired with,
    and on the relay. The revoke dialog says so and names the other devices. Revoking deletes the room
    secret.

## What the relay sees

This holds for whoever runs it, and for whoever breaks into it.

| It sees | It does not see |
|---|---|
| the name the person gave each device in `gjsify-relay add` | sessions, questions, files, or that it is Lotsman |
| the address of each device, and when it is connected | the device id, the name in Lotsman, the rights |
| which two connections belong together | room secrets and private keys |
| how many bytes pass, and when | |

It can stop, slow down or shut out a device. It cannot get into a device, and a single changed byte ends
the connection. Its log has counts and errors only. The web server in front of it writes a log of its
own, usually with addresses.

## Attacks that remain

- **A lost, unlocked phone.** The most serious one. A new pairing has every right (ADR 0030), so with a relay
  the phone can start sessions on the other devices from anywhere, until it is revoked on each of them.
  Revoking it on the relay alone closes this way, not the one on the LAN.
- **Traffic analysis.** Times and amounts show when the person works. Nothing hides them from the relay, the
  web server or the network. Without a domain (`ws://`) the network also sees the room of the day.
- **Cutting off.** The relay, its network or a flood from very many networks can keep the devices apart. They
  still find each other on the LAN.
- **A stolen access key** gets connections at the relay, up to the limit of one device. It meets nobody
  without a room secret, and gets no further than the TLS check with one.
- **A flaw in the relay or the web server** gives an attacker that machine and the left column of the table.

## Consequences

- Works behind any NAT that allows an outgoing connection, on the headless server too, with no new system
  dependency.
- All traffic crosses the relay while no direct path exists. Files (ADR 0036) use its bandwidth.
- The person has one more service to run and update.
- Two devices that have not met directly since the update cannot use the relay with each other yet.

## Alternatives

- **WebRTC first**: direct traffic where STUN succeeds, at the cost above. It stays possible later as one
  more candidate, signalled over a relayed channel.
- **VPN** (WireGuard, Tailscale): works today with a typed address, no code. It is for the person
  to set up on every device, and they have none.
- **A mailbox** holding messages for offline devices: rejected in the plan, content would be stored
  on another machine.
- **Raw TCP** (built first, gjsify#2870): needs a public port of its own, which many networks block.
- **A shared secret per device on the relay** (the first draft): a leaked backup would have let anybody in.
