/**
 * Scanning a pairing code (ADR 0033): the camera through the xdg-desktop-portal Camera portal and
 * GStreamer, or a picture file through the file chooser (a portal inside a Flatpak).
 *
 * **What a code says is decided elsewhere.** This file turns a camera or a file into a text; the
 * Devices page hands the text to `classifyScannedCode` (`@lotsman/core`), which alone decides whether
 * it may be offered for pairing. Nothing here pairs.
 *
 * **Decoder.** The camera pipeline puts GStreamer's `zbar` element in when the registry has it (native,
 * fast on a phone) and reads its `barcode` messages; without it, every third frame goes to `decodeQr`
 * (`@lotsman/core`, pure TS). A file always goes to `decodeQr`. The appsink and the bus are polled from
 * the main loop, never from `new-sample`: that signal fires on a streaming thread where GJS refuses to
 * run JS (the same rule `@gjsify/media-capture` follows).
 *
 * **Camera.** With the portal: `AccessCamera`, then `OpenPipeWireRemote` hands an fd to `pipewiresrc`.
 * Outside a Flatpak with no portal running: `pipewiresrc`, else `v4l2src`, directly. Inside a Flatpak
 * without the portal there is no camera.
 */

import { existsSync } from 'node:fs';

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GdkPixbuf from '@girs/gdkpixbuf-2.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gst from '@girs/gst-1.0';
import Gtk from '@girs/gtk-4.0';

import { decodeQr } from '@lotsman/core';

import { _ } from '../../i18n.ts';

/** One camera frame as RGBA, tightly packed. */
export interface Frame {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** What one poll of a running camera brought: the newest frame, a decoded text, or an end. */
export interface FramePoll {
  readonly frame?: Frame;
  readonly text?: string;
  readonly error?: string;
}

/** A started camera. `poll` is called from the main loop; `stop` is idempotent. */
export interface FrameSource {
  /** Whether frames still need decoding here (no native decoder in the pipeline). */
  readonly decodesHere: boolean;
  poll(): FramePoll;
  stop(): void;
}

/** What the Devices page needs; the probe passes a fake. */
export interface QrScanner {
  /** `null` when the camera can be used, else a hint for the person. */
  cameraProblem(): Promise<string | null>;
  openCamera(): Promise<FrameSource>;
  /** The text of the first code in a picture file the person picks; `null` if dismissed or none found. */
  scanFile(parent: Gtk.Widget): Promise<{ text: string | null; dismissed: boolean }>;
}

const PORTAL = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const CAMERA = 'org.freedesktop.portal.Camera';
/** Frames are scaled to this width before preview and decoding: enough for a code a hand holds up. */
const FRAME_WIDTH = 640;
const POLL_MS = 100;
/** Without `zbar`, decode one frame in this many polls, so the preview stays smooth on a phone. */
const DECODE_EVERY = 3;
/** A big screenshot is scaled down first: a code in it is still many pixels per module. */
const MAX_FILE_EDGE = 2000;

const inFlatpak = () => existsSync('/.flatpak-info');

let gstReady = false;
function gst(): boolean {
  if (!gstReady) {
    try {
      Gst.init([]);
      gstReady = true;
    } catch {
      return false;
    }
  }
  return true;
}

const hasElement = (name: string) => gst() && Gst.ElementFactory.find(name) !== null;

function call(method: string, iface: string, params: GLib.Variant | null): Promise<GLib.Variant> {
  return new Promise((resolve, reject) => {
    Gio.DBus.session.call(
      PORTAL,
      PORTAL_PATH,
      iface,
      method,
      params,
      null,
      Gio.DBusCallFlags.NONE,
      5000,
      null,
      (bus, result) => {
        try {
          resolve(bus!.call_finish(result));
        } catch (error) {
          reject(error);
        }
      },
    );
  });
}

/** `true`/`false` from the portal, `null` when there is no camera portal to ask. */
async function portalCameraPresent(): Promise<boolean | null> {
  try {
    const reply = await call(
      'Get',
      'org.freedesktop.DBus.Properties',
      new GLib.Variant('(ss)', [CAMERA, 'IsCameraPresent']),
    );
    const [value] = reply.deepUnpack() as [GLib.Variant];
    return value.unpack() === true;
  } catch {
    return null;
  }
}

/** Ask the portal for the camera (it may ask the person) and return the PipeWire fd. */
async function portalCameraFd(): Promise<number> {
  const bus = Gio.DBus.session;
  // No `<<` inside a template literal: xgettext's JavaScript scanner loses the rest of the file.
  const token = 'lotsman_' + String(GLib.random_int_range(0, 0x40000000));
  // ":1.42" → "1_42"
  const sender = (bus.get_unique_name() ?? '').slice(1).split('.').join('_');
  const requestPath = [PORTAL_PATH, 'request', sender, token].join('/');
  const answer = new Promise<number>((resolve) => {
    const id = bus.signal_subscribe(
      PORTAL,
      'org.freedesktop.portal.Request',
      'Response',
      requestPath,
      null,
      Gio.DBusSignalFlags.NO_MATCH_RULE,
      (_c, _s, _p, _i, _n, params) => {
        bus.signal_unsubscribe(id);
        resolve((params.deepUnpack() as [number, unknown])[0]);
      },
    );
  });
  await call(
    'AccessCamera',
    CAMERA,
    new GLib.Variant('(a{sv})', [{ handle_token: new GLib.Variant('s', token) }]),
  );
  if ((await answer) !== 0) throw new Error(_('Camera access was not granted'));
  return new Promise((resolve, reject) => {
    bus.call_with_unix_fd_list(
      PORTAL,
      PORTAL_PATH,
      CAMERA,
      'OpenPipeWireRemote',
      new GLib.Variant('(a{sv})', [{}]),
      null,
      Gio.DBusCallFlags.NONE,
      5000,
      null,
      null,
      (_bus, result) => {
        try {
          const [reply, fds] = bus.call_with_unix_fd_list_finish(result);
          const [index] = reply.deepUnpack() as [number];
          resolve(fds!.get(index));
        } catch (error) {
          reject(error);
        }
      },
    );
  });
}

class GstFrames implements FrameSource {
  readonly decodesHere: boolean;
  readonly #pipeline: Gst.Pipeline;
  readonly #sink: Gst.Element;
  readonly #bus: Gst.Bus;
  #stopped = false;

  constructor(source: string, useZbar = true) {
    const zbar = useZbar && hasElement('zbar');
    this.decodesHere = !zbar;
    const description =
      `${source} ! videoconvert ! videoscale ! video/x-raw,width=${FRAME_WIDTH},pixel-aspect-ratio=1/1 ! ` +
      `${zbar ? 'zbar cache=true ! ' : ''}videoconvert ! video/x-raw,format=RGBA ! ` +
      'appsink name=sink max-buffers=1 drop=true sync=false';
    this.#pipeline = Gst.parse_launch(description) as Gst.Pipeline;
    this.#sink = this.#pipeline.get_by_name('sink')!;
    this.#bus = this.#pipeline.get_bus()!;
    if (this.#pipeline.set_state(Gst.State.PLAYING) === Gst.StateChangeReturn.FAILURE) {
      this.stop();
      throw new Error(_('The camera did not start'));
    }
  }

  poll(): FramePoll {
    if (this.#stopped) return {};
    let text: string | undefined;
    for (;;) {
      const message = this.#bus.pop_filtered(
        Gst.MessageType.ELEMENT | Gst.MessageType.ERROR | Gst.MessageType.EOS,
      );
      if (!message) break;
      if (message.type === Gst.MessageType.ERROR) {
        const [error] = message.parse_error();
        return { error: error?.message ?? _('The camera stopped') };
      }
      if (message.type === Gst.MessageType.EOS) return { error: _('The camera stopped') };
      const structure = message.get_structure();
      if (structure?.get_name() === 'barcode') text ??= structure.get_string('symbol') ?? undefined;
    }
    // The action signal, not `GstApp.AppSink.try_pull_sample`: no `GstApp` typelib needed.
    const sink = this.#sink as unknown as { emit(signal: string, timeout: number): Gst.Sample | null };
    const sample = sink.emit('try-pull-sample', 0);
    if (!sample) return text === undefined ? {} : { text };
    const caps = sample.get_caps()?.get_structure(0);
    const buffer = sample.get_buffer();
    const [, width] = caps?.get_int('width') ?? [false, 0];
    const [, height] = caps?.get_int('height') ?? [false, 0];
    if (!buffer || !width || !height) return text === undefined ? {} : { text };
    const data = buffer.extract_dup(0, buffer.get_size()) as unknown as Uint8Array;
    if (data.length < width * height * 4) return text === undefined ? {} : { text };
    return { frame: { width, height, data }, ...(text === undefined ? {} : { text }) };
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#pipeline.set_state(Gst.State.NULL);
  }
}

/**
 * A camera-shaped frame source over any GStreamer source description, e.g. a still picture for a
 * probe. `zbar: false` leaves decoding to `decodeQr` even where the element exists.
 */
export function gstFrameSource(source: string, options: { zbar?: boolean } = {}): FrameSource {
  if (!gst()) throw new Error(_('GStreamer is not available'));
  return new GstFrames(source, options.zbar ?? true);
}

/** The real scanner: portal camera, GStreamer, the file chooser. */
export function systemQrScanner(): QrScanner {
  return {
    async cameraProblem() {
      if (!gst() || !['videoconvert', 'videoscale', 'appsink'].every(hasElement))
        return _('Scanning with the camera needs GStreamer’s base plugins. You can still scan a screenshot.');
      const present = await portalCameraPresent();
      if (present === false) return _('No camera found. You can still scan a screenshot.');
      if (present === null && (inFlatpak() || !(hasElement('pipewiresrc') || hasElement('v4l2src'))))
        return _('No camera is available here. You can still scan a screenshot.');
      if (present === true && !hasElement('pipewiresrc'))
        return _(
          'Scanning with the camera needs GStreamer’s PipeWire plugin. You can still scan a screenshot.',
        );
      return null;
    },
    async openCamera() {
      const present = await portalCameraPresent();
      if (present !== null) return new GstFrames(`pipewiresrc fd=${await portalCameraFd()} always-copy=true`);
      return new GstFrames(hasElement('pipewiresrc') ? 'pipewiresrc always-copy=true' : 'v4l2src');
    },
    scanFile(parent) {
      const filter = new Gtk.FileFilter({ name: _('Images') });
      filter.add_pixbuf_formats();
      const filters = new Gio.ListStore({ itemType: Gtk.FileFilter.$gtype });
      filters.append(filter);
      const dialog = new Gtk.FileDialog({
        title: _('Scan a code from an image'),
        filters,
        defaultFilter: filter,
      });
      const root = parent.get_root();
      return new Promise((resolve) => {
        dialog.open(root instanceof Gtk.Window ? root : null, null, (_source, result) => {
          let file: Gio.File | null = null;
          try {
            file = dialog.open_finish(result);
          } catch {
            resolve({ text: null, dismissed: true });
            return;
          }
          resolve({ text: file ? decodeFile(file) : null, dismissed: false });
        });
      });
    },
  };
}

/** Decode the first code in a picture file; `null` when unreadable or none found. */
export function decodeFile(file: Gio.File): string | null {
  let pixbuf: GdkPixbuf.Pixbuf | null;
  try {
    const stream = file.read(null);
    pixbuf = GdkPixbuf.Pixbuf.new_from_stream(stream, null);
    stream.close(null);
    pixbuf = pixbuf?.apply_embedded_orientation() ?? pixbuf;
  } catch {
    return null;
  }
  if (!pixbuf) return null;
  const edge = Math.max(pixbuf.width, pixbuf.height);
  if (edge > MAX_FILE_EDGE) {
    const f = MAX_FILE_EDGE / edge;
    pixbuf =
      pixbuf.scale_simple(
        Math.round(pixbuf.width * f),
        Math.round(pixbuf.height * f),
        GdkPixbuf.InterpType.BILINEAR,
      ) ?? pixbuf;
  }
  const channels = pixbuf.nChannels;
  if (channels !== 3 && channels !== 4) return null;
  return decodeQr({
    width: pixbuf.width,
    height: pixbuf.height,
    data: pixbuf.read_pixel_bytes().toArray(),
    channels,
    stride: pixbuf.rowstride,
  });
}

/**
 * The camera view: a live picture and one line of status. Resolves with the first text read, or `null`
 * when the person closes it. Never pairs; the caller decides.
 */
export function scanWithCamera(parent: Gtk.Widget, open: () => Promise<FrameSource>): Promise<string | null> {
  const picture = new Gtk.Picture({
    contentFit: Gtk.ContentFit.CONTAIN,
    canShrink: true,
    vexpand: true,
    hexpand: true,
    alternativeText: _('Camera preview'),
  });
  const status = new Gtk.Label({
    label: _('Starting the camera…'),
    wrap: true,
    justify: Gtk.Justification.CENTER,
    marginStart: 12,
    marginEnd: 12,
    marginBottom: 12,
  });
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
  box.append(picture);
  box.append(status);
  const view = new Adw.ToolbarView({ content: box });
  view.add_top_bar(new Adw.HeaderBar());
  const dialog = new Adw.Dialog({
    title: _('Scan QR code'),
    child: view,
    contentWidth: 360,
    contentHeight: 480,
  });
  return new Promise((resolve) => {
    let source: FrameSource | null = null;
    let timer: number | null = null;
    let done = false;
    const finish = (text: string | null) => {
      if (done) return;
      done = true;
      if (timer !== null) GLib.source_remove(timer);
      timer = null;
      source?.stop();
      dialog.close();
      resolve(text);
    };
    dialog.connect('closed', () => finish(null));
    dialog.present(parent);
    void open().then(
      (started) => {
        if (done) {
          started.stop();
          return;
        }
        source = started;
        status.label = _('Point the camera at the code on the other device.');
        let tick = 0;
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
          const result = started.poll();
          if (result.error) {
            status.label = result.error;
            started.stop();
            timer = null;
            return GLib.SOURCE_REMOVE;
          }
          if (result.frame) {
            const { width, height, data } = result.frame;
            picture.paintable = Gdk.MemoryTexture.new(
              width,
              height,
              Gdk.MemoryFormat.R8G8B8A8,
              GLib.Bytes.new(data),
              width * 4,
            );
          }
          let text = result.text ?? null;
          if (text === null && started.decodesHere && result.frame && tick++ % DECODE_EVERY === 0)
            text = decodeQr({ ...result.frame, channels: 4 });
          if (text !== null) {
            timer = null;
            finish(text);
            return GLib.SOURCE_REMOVE;
          }
          return GLib.SOURCE_CONTINUE;
        });
      },
      (error: unknown) => {
        status.label = error instanceof Error ? error.message : String(error);
      },
    );
  });
}
