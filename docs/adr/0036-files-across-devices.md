# 36. Files across devices

- Status: **Accepted** (2026-12-15, the person took the proposed answers)
- Date: 2026-12-15
- Deciders: Pascal Garber
- Related: [ADR 0028](0028-images-in-a-prompt.md) (image sizes, `promptBlocks`),
  [ADR 0030](0030-devices.md) (devices, rights, state directory),
  [ADR 0034](0034-questions-are-answered-on-their-card.md) (call frames on the device channel),
  [ADR 0035](0035-agents-talk-to-agents.md) (agent principal, labels, limits),
  [guardrails](../guardrails.md) (3: file access is a decision), gjsify ADR 0156 (`@gjsify/peer`,
  frames ≤ 1 MiB), [session-host.md](../plans/session-host.md), [plan](../plans/devices.md) 4.10–4.11

## Context

Goal 5: images and files travel between paired devices. A person pastes a screenshot into the composer
of a session that runs on another device; an agent hands a file to a session elsewhere; a person sends
a file to a device. The device channel carries JSON text frames of at most 1 MiB (gjsify ADR 0156 §5);
a screenshot after ADR 0028's scaling is ≤ 1 MiB as PNG, a file is anything.

A received file is untrusted data from another machine. It must not run, must not open itself, must
not land where an agent reads it unasked, and must not fill a disk.

## Decision

### 1. Transfer: chunked, capped, hashed

- A transfer is announced, then streamed, then confirmed:
  `f.offer {tid, name, size, sha256, mime?, purpose}` → `f.accept {tid}` or refusal;
  `f.chunk {tid, seq, data}` (base64, 256 KiB raw per chunk, so a frame stays far below 1 MiB);
  `f.done {tid}` → the receiver hashes and answers `{ok}` or `{error: "hash mismatch"}`.
- **Flow control**: at most 4 chunks in flight; the sender waits for `f.ack {tid, seq}`. A transfer
  idle for 60 s is dropped on both sides.
- **Caps**, checked on the offer and again on every chunk (a sender that lies about `size` is cut off):
  `fileMaxBytes` 64 MiB per file, `inboxMaxBytes` 512 MiB on disk per sending device, at most 2
  transfers in flight per device. An image for a prompt keeps ADR 0028's limits (≤ 1568 px edge,
  ≤ 1 MiB PNG / JPEG); the sender scales before it offers, the receiver refuses bigger.
- **Hash**: SHA-256 over the whole file, compared before the file is renamed into place. A partial or
  mismatched file is deleted, never kept as "almost".
- **Names** are display only: the stored name is `<tid>` plus a sanitised extension; the sender's name
  goes into a sidecar record. No path from the sender is ever used.

### 2. A right per call

A new device right **`files`** (receive files from that device), off for existing pairings, and
included in the "all rights" default of new pairings (ADR 0030 amendment 2026-12-14) only if the person
says so (open question 1). Every `f.offer` is checked when it arrives against the sending device's
rights; an offer whose `purpose` is a prompt image for a session also needs `start` (it drives that
session, like `s.prompt`). An agent principal (ADR 0035) needs the same rights its device has, plus the
target session's reach, plus the rate limits of ADR 0035 §5 (counted per file).

### 3. Where it lands

- `$XDG_STATE_HOME/lotsman/devices/inbox/<device-id>/`, directory `0700`, files `0600`, written to
  `<tid>.part` and renamed after the hash matches. Never in the repository, never in a working folder.
- **Never opened automatically**: no MIME handler, no thumbnailer call on arrival, no execute bit. The
  window lists a received file with sender, name, size and an *Open* / *Save as…* / *Delete*; *Open*
  goes through the portal (`OpenURI`) only after the person clicks.
- **Not readable by agents** unless handed over: guardrail 3 holds (fs read/write stay `false`). A
  file reaches an agent only as a prompt block (§4) or a path the person or tool puts in a prompt.
- **Retention**: a received file is deleted 7 days after arrival or when its device is revoked; *Save
  as…* moves it out of the inbox, after which Lotsman forgets it. `listen` and the window prune at start
  and hourly. Backup tier `state`; no exception to the privacy rules needed beyond the inbox.

### 4. Uses (row 4.11)

- **Paste/drop into a remote composer.** The viewer scales per ADR 0028 on its side, offers each
  image with `purpose: {prompt: sessionId}`, then sends `s.prompt {id, text, images: [tid…]}`. The
  origin turns each `tid` into an ACP image block with `promptBlocks` (after checking
  `acceptsImages`, trap 2), keeps the 256 px preview in the transcript as for a local paste, and
  deletes the bytes once the prompt is sent (they never enter `sessions.json`).
- **Screenshot to a session elsewhere** is the same path from a capture instead of a paste.
- **Agent tool** `lotsman_file_send {path, session?, device}` in `lotsman mcp`: the *sending* side
  reads the file only through a permission card (it is a read the person sees, like ADR 0013's outside
  read), then offers it; with `session` it lands as an attachment notice in that session's transcript
  (labelled per ADR 0035) and the target agent gets the stored path only in the prompt line Lotsman
  writes. Without `session` it lands in the inbox for the person.
- **"Send to device…"** in the UI: a file chooser plus device picker; lands in the inbox.

### 5. The transfer belongs in `@gjsify/peer`

Chunking, flow control, hashing and the in-flight caps are transport, the same for any app on the
channel; rights, storage, retention and the meaning of `purpose` are Lotsman's. So `@gjsify/peer`
gets a small blob API (gjsify ADR to be written there; not implemented here):

```ts
interface BlobOffer { name: string; size: number; sha256: string; mime?: string; meta?: unknown }
interface Channel {
  /** Streams `source` to the peer; resolves once the peer confirmed the hash. */
  sendBlob(offer: Omit<BlobOffer, 'sha256' | 'size'>, source: AsyncIterable<Uint8Array> | Gio.File,
           opts?: { signal?: AbortSignal; onProgress?(sent: number): void }): Promise<{ tid: string }>;
  /** App decides per offer; `accept` names where `.part` is written. Unset = every offer refused. */
  onBlobOffer(handler: (offer: BlobOffer & { tid: string }) =>
    Promise<{ accept: false; why: string } | { accept: true; dir: string; maxBytes: number }>): void;
  onBlobDone(handler: (r: { tid: string; path: string } | { tid: string; error: string }) => void): void;
}
```

The package enforces `maxBytes`, the chunk size, in-flight limits, the idle timeout, `0600` and the
hash; it never chooses a directory, never opens a file and holds no rights table (no central capability
registry). Until it exists, Lotsman builds the same frames on `request` in its node behind one
interface, so the swap changes no caller.

## Consequences

- Prompts with images work on remote sessions without a second image path.
- A new right and a new on-disk directory with its own cap and expiry.
- Large files are slow over base64 JSON (~33 % overhead); a binary frame type in `@gjsify/peer` can
  replace it later without changing this ADR's rules.

## Decided by the person (2026-12-15)

1. `files` is a new right, and new pairings get it by default like the other rights (ADR 0030
   amendment of 2026-12-14).
2. Caps stay: 64 MiB per file, 512 MiB per sending device, 7 days retention.
3. `lotsman_file_send` always asks before reading the file on the sending side, also in Auto.
4. A received file may be handed to a local agent with one click (*Attach to session…*).
5. The `@gjsify/peer` blob API ADR is written in gjsify now.


## Implementation status

- **Transfer, right, inbox (2026-12-17):** `@gjsify/peer`'s blob API (§5 exists there) carries the
  bytes. The `files` right is in `DEVICE_RIGHTS`; `DeviceNode` checks the device, the right and
  `FILE_MAX_BYTES` on every offer and refuses when no `files` handler is set. `FileInbox`
  (`app/src/core/file-inbox.ts`) holds the per-device cap, the `0700`/`0600` modes, the sidecar with the
  display name (`displayName`, never a path) and the 7-day prune, run at start and hourly by
  `openDeviceNode`; a revoked device's files go on prune. `DeviceNode.sendFile` sends one.
- **Images in a remote prompt (2026-12-17):** `RemoteBackend`'s `upload` sends each image ahead with
  `meta: {prompt: <session>}` (`promptOf`); the offer then also needs `start`. The prompt frame names
  the images by `tid`; the host takes each once from the inbox (`FileInbox.take`, the file goes as it
  is read, never listed) and checks ADR 0028's limits again. A device may not send image bytes inline.
  While `listen` holds the node the window uploads through it (2026-12-21): `devices.send-file` on the
  session host's link carries the bytes as base64 to `listen`'s `DeviceNode.sendFile`, up to
  `LINK_FILE_MAX_BYTES` (one frame of the local link, about 6 MiB); a larger file is refused before
  anything is sent. Images are at most `IMAGE_MAX_EDGE` on their long side, so a prompt's pictures fit.
- **The inbox in the window (2026-12-17):** *Received Files* in the main menu
  (`app/src/frontends/gui/received-files.ts`) lists the inbox, newest first. *Open* goes through
  `Gtk.FileLauncher`, *Save as…* copies the file out and deletes it here (`FileInbox.saveAs`), *Delete*
  asks first. *Attach to Open Session* puts a picture into the visible chat's entry as a pasted one,
  and any other file as its path. It never sends.
- **Open:** `lotsman_file_send`, "Send to device…", uploads through `listen`'s node.
