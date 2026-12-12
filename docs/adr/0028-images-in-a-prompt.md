# ADR 0028 — Images in a prompt

**Status:** Accepted

## Context

A screenshot on the clipboard could not be put into a message. `wl-paste -l` listed `image/png`, the
entry's menu showed Paste greyed out and Ctrl+V did nothing (owner report from a phone, 2026-12-11).
Three things were missing, not one:

- **GTK's paste is text only.** `clipboard.paste` on a `Gtk.TextView` is enabled when the clipboard
  holds a string and ignores everything else. Both bars (Priel's and the fallback) wrap a plain
  `Gtk.TextView`; Priel does not block anything, there was simply nothing to paste with.
- **A finger had no way to the menu.** A text view shows its touch bubble after a tap on the cursor
  handle. A finger held on an empty entry got nothing.
- **A prompt was a string.** `AgentSession.prompt(text)` built one `text` block, the send queue held
  strings, and a transcript entry had no place for a picture.

ACP already has the block (`{ type: 'image', mimeType, data }`) and the capability
(`promptCapabilities.image`).

## Decision

1. **Three sizes of one picture.** The clipboard's original never leaves the surface. What is sent is
   at most `IMAGE_MAX_EDGE` (1568 px) on its longer edge, PNG while that is at most `PNG_MAX_BYTES`
   (1 MiB) and JPEG (quality 85, on white) beyond. What the transcript keeps is a preview of at most
   `PREVIEW_MAX_EDGE` (256 px) as JPEG in `TranscriptEntry.images`. The sent bytes are never written to
   `sessions.json`: a conversation with ten screenshots would otherwise be read into memory whole, on
   a phone, every time it opens. A picture is scaled as early as it can be: a clipboard texture's own
   bytes are wrapped and scaled (no PNG round trip), a file is decoded at the sent size by the loader
   with its orientation tag applied, and anything above `IMAGE_MAX_PIXELS` (40 MP) is refused with a
   sentence instead of decoded.
2. **Core says to what size, the widget moves the pixels.** `packages/core/src/prompt-images.ts` has
   the limits, `fitWithin`, `promptBlocks` (images first, then the text if there is any) and
   `acceptsImages`, and no `gi://`. `packages/widget/src/image-attachment.ts` scales and encodes with
   GdkPixbuf, which every GTK process already has.
3. **The capability is checked, not assumed** (trap 2). `AgentSession.acceptsImages` is `null` before
   the handshake, then what the agent said. The composer asks before it decodes anything; a refusal
   is a sentence under the bar. A prompt that reaches the session with images for an agent that takes
   none is not sent: `ImagesNotAcceptedError`, recorded as a line starting with
   `IMAGES_REFUSED_PREFIX`, and on a new conversation before `session/new`, so no empty session is
   left behind. The pictures of that message are dropped with it; its text goes back into the entry
   (`onImagesRefused`), because the draft was cleared when it was handed over. `acceptsImages` is
   also `null` while the live process still belongs to a previous agent.
4. **At most `IMAGE_MAX_COUNT` (4) images in one message**, said in a sentence when a fifth is tried.
5. **Every way in calls the same `Composer.pasteImage`:**
   - `composer.paste-image` in the entry's `extra-menu` with a `touch-icon`: GTK builds the context
     menu and the touch bubble from that model, so the row is in both. `hidden-when` keeps it out
     while the clipboard has no picture.
   - A touch-only long press on the entry opens that menu. A mouse has its right button, and a held
     left button starts a selection.
   - Ctrl+V and Shift+Insert, when the clipboard has a picture and no text. With both, the text
     wins: that is what a paste into a text entry means.
   - "Insert image from clipboard" in the options sheet, shown while the clipboard has a picture, and
     "Attach image…" (`Gtk.FileDialog`, the portal's picker in a sandbox).
6. **Attached pictures are square chips in a strip above the bar**, each with a remove button. The
   strip is hidden while empty, so an empty bar is exactly as tall as before. In the transcript the
   person's message draws its previews above its bubble; a message that was only a picture has no
   bubble.
7. **A queued message keeps its pictures** (`QueuedMessage.images`), and taking it back into the entry
   brings them back.

## Consequences

- An agent echoing the prompt as `[image]` user chunks does not double the message: the session drops
  that echo for a turn that had images.
- Images of a message that was never sent are not kept across a restart: the `unsent` record is text.
- The extra menu is reached by walking to the bar's `Gtk.TextView`. An `extra-menu` property on
  Priel's bar would be the cleaner seam; not needed for this to work.

## Measured traps

- **gdk-pixbuf 2.44 writes an RGBA pixbuf as a grey JPEG.** `composite_color_simple` answers with four
  channels; flattening composites onto a three-channel pixbuf instead (`flattened`).
- **A `Gtk.Picture` asks for its paintable's size.** A size request is a minimum, so a portrait
  preview made a 56 px chip 256 px tall. `fixedPicture` takes the size from an empty box and lays the
  picture over it.
- **A compositor takes a selection only from the focused window.** A probe that copies before its
  window is active sees the picture for one main loop turn.

## Verification

- Unit, on GJS and Node: `prompt-images.test.ts`, and the image cases in `send-queue.test.ts`,
  `agent-session.test.ts`, `transcript-items.test.ts`.
- Headless probe on both bars at 360 × 740: `app/tests/probes/clipboard-image.ts` puts a PNG on the
  clipboard, clicks the menu row with a real pointer, removes the chip, pastes with a real Ctrl+V,
  sends, and checks the `image` block at a fixture agent, the thumbnail in the transcript, scaling,
  the JPEG fallback, the limit of four and a refusing agent.
- **Not verified headlessly: the long press itself.** The virtual seat of a headless mutter has no
  touch device. The probe opens the menu the way the gesture does; the press is checked by hand on a
  phone.
