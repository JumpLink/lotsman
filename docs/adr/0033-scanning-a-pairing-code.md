# 33. Scanning a pairing code: camera portal, GStreamer, a decoder in core

- Status: **Accepted**
- Date: 2026-12-14
- Deciders: Pascal Garber
- Related: [ADR 0030](0030-devices.md) (devices, pairing), [plan](../plans/devices.md) steps 2.8, 2.9

## Context

*Preferences → Devices* shows this device's pairing code as a QR code and takes another device's code
as pasted text (2.8). On a phone (OnePlus 6T, 360 px) typing or pasting a `gjsify-peer:` URI of about
200 characters is the hard part of pairing. The phone has a camera; a desktop often has none but can
take a screenshot of the other device's code.

GStreamer has a QR element, `zbar` (gst-plugins-bad, built only when libzbar is there). The GNOME 51
runtime ships `pipewiresrc`, `appsink`, `videoconvertscale`, `pngdec` and `imagefreeze`, but **no
`zbar`** (checked in the installed runtime). Fedora and postmarketOS hosts may have it.

## Decision

1. **A pure TypeScript decoder in `@lotsman/core`** (`qr-decode.ts`, no `gi://`, no dependency), the
   counterpart of the encoder in `qr.ts`. It reads versions 1–40, levels L/M/Q/H, numeric,
   alphanumeric and byte segments (ECI skipped, text as UTF-8), finds the code in a larger picture,
   rotated or mirrored, and corrects errors with Reed–Solomon. It is always there, so a file scan,
   the tests and a Flatpak without `zbar` all use the same code.
2. **`zbar` is preferred for the camera when the registry has it.** The pipeline is
   `source ! videoconvert ! videoscale ! 640 px wide ! [zbar !] videoconvert ! RGBA ! appsink`; with
   `zbar` the window reads its `barcode` bus messages, without it every third frame goes to
   `decodeQr`. Bus and appsink are polled from the main loop (`try-pull-sample`), never from a
   streaming-thread signal.
3. **The camera comes from the xdg-desktop-portal Camera portal**: `IsCameraPresent`, `AccessCamera`
   (the portal may ask the person), then `OpenPipeWireRemote` hands an fd to `pipewiresrc`. Outside a
   Flatpak with no portal running, `pipewiresrc` or `v4l2src` directly; inside a Flatpak without the
   portal there is no camera.
4. **A picture file** through `Gtk.FileDialog` (the FileChooser portal in a Flatpak), read with
   GdkPixbuf, scaled to at most 2000 px, decoded with `decodeQr`.
5. **What a scanned text may do is decided in core** (`classifyScannedCode`, `qr-scan.ts`): only a text
   `parsePairingUri` accepts is a pairing code. It fills the paste field and an "Pair with X?" dialog
   asks the person; pairing starts only on *Pair*. Anything else (a URL, a damaged code) is shown as
   rejected with a short, one-line preview and is never paired with.
6. **Fallback**: no GStreamer base plugins, no camera (`IsCameraPresent` false), no portal in a
   Flatpak, or no `pipewiresrc` behind the portal: the camera button is disabled and the row's
   subtitle says why and that a screenshot still works. There is no "no decoder" case: the TS decoder
   always exists.

### Flatpak

Nothing changes in the `gjsify.flatpak` block. Portals need no `finish-args` (`--device=all` is not
needed: the camera arrives as a PipeWire fd from the portal), the FileChooser portal is reachable by
default, and every GStreamer element the pipeline needs is in the GNOME 51 runtime. `zbar` is not
bundled: the TS decoder is enough for a code held up to a camera, and a libzbar module would be a new
native source in `gjsify-sources.json` for a speed-up only. Native packages keep their dependencies;
`gstreamer1-plugins-bad` with `zbar` is optional.

## Consequences

- A second code path for the camera (zbar vs. TS) that only a host with `zbar` exercises; the probe
  runs both over a still picture through the real pipeline.
- The portal code lives in the app (`frontends/gui/qr-scanner.ts`). `@gjsify/media-capture` has no
  portal support; if a second app needs camera access through the portal, it moves there.
- Tests are synthetic: the committed Devices screenshot and encoder round trips. No real camera was
  part of the decision; the first run on the phone is a manual step in the plan.
