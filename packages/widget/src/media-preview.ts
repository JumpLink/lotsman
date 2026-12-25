/**
 * The media a row refers to, drawn under it: a thumbnail for a picture, a tile for a video, a
 * recording or a PDF — and, on a tap, the picture large with zoom, the video or recording playing, the
 * PDF in the desktop's own viewer.
 *
 * **Curlew's shape, ported rather than shared.** Curlew draws a chat image as a thumbnail in the bubble
 * and opens it in `media-viewer.ts` (a `Gtk.Picture`, a `Gtk.Video` for a video, "Open with…"). That
 * viewer is an overlay over Curlew's own window; a widget a host embeds does not own its window, so this
 * one is an `Adw.Dialog` (`present` walks up to the root), and it adds the zoom Curlew's lacks. The
 * shared piece both want is Priel's planned `PrielMediaViewer` (P57/P58, paused); when it lands, the
 * stage below is what it replaces.
 *
 * **Lazy and bounded, for a phone with little memory.** Nothing is read until the tile is on screen
 * (`map`); a picture is decoded off the main loop and never larger than it is drawn (`THUMB_*_PX`,
 * `VIEW_MAX_PX`); decoded thumbnails are kept in a small cache, because a streamed answer rebuilds its
 * row on every chunk. A file that is gone shows no tile at all — the transcript keeps the path, the
 * surface does not promise a picture it cannot draw.
 */

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GdkPixbuf from '@girs/gdkpixbuf-2.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { _, fmt } from '@lotsman/core';

import { CSS, installWidgetCss } from './css.ts';
import type { MediaKind, MediaRef } from './media-refs.ts';
import { clampZoom, fitScale, focusedScroll, ZOOM_DOUBLE_TAP, ZOOM_MAX, ZOOM_STEP } from './media-zoom.ts';
import { releaseSoon } from './release.ts';

/** A thumbnail's box in logical pixels: the height of a few lines of text, a phone's column wide. */
const THUMB_WIDTH_PX = 240;
const THUMB_HEIGHT_PX = 160;
/** Above this a picture is not decoded for a thumbnail; the tile and the viewer still work. */
const THUMB_DECODE_MAX_BYTES = 40_000_000;
/** The longest side the viewer decodes — a phone screenshot fits whole, a camera photo is halved. */
const VIEW_MAX_PX = 2560;
/** Decoded thumbnails kept, newest last. At 2× scale one is at most 480×320×4 bytes, about 600 KB. */
const THUMB_CACHE_MAX = 16;

const thumbCache = new Map<string, Gdk.Texture>();

const ICONS: Readonly<Record<MediaKind, string>> = {
  image: 'image-x-generic-symbolic',
  video: 'video-x-generic-symbolic',
  audio: 'audio-x-generic-symbolic',
  pdf: 'x-office-document-symbolic',
};

function openLabel(ref: MediaRef): string {
  switch (ref.kind) {
    case 'image':
      return fmt(_('Open image {name}'), { name: ref.name });
    case 'video':
      return fmt(_('Play video {name}'), { name: ref.name });
    case 'audio':
      return fmt(_('Play recording {name}'), { name: ref.name });
    case 'pdf':
      return fmt(_('Open document {name}'), { name: ref.name });
  }
}

/**
 * The previews for `refs`, or `null` for none. Tiles of files that turn out to be gone hide themselves.
 *
 * One row that scrolls sideways, not a wrapping grid: `Gtk.FlowBox` gives every column the widest
 * child's width, which squeezed a file tile beside a thumbnail until its name was cut, and
 * `Adw.WrapBox` needs a libadwaita newer than some of the systems lotsman ships to.
 */
export function buildMediaStrip(refs: readonly MediaRef[]): Gtk.Widget | null {
  if (refs.length === 0) return null;
  installWidgetCss();
  const row = new Gtk.Box({ spacing: 8, valign: Gtk.Align.START });
  for (const ref of refs) row.append(buildTile(ref));
  return new Gtk.ScrolledWindow({
    child: row,
    hscrollbarPolicy: Gtk.PolicyType.AUTOMATIC,
    vscrollbarPolicy: Gtk.PolicyType.NEVER,
    propagateNaturalWidth: true,
    propagateNaturalHeight: true,
    halign: Gtk.Align.START,
    cssClasses: [CSS.mediaStrip],
  });
}

function buildTile(ref: MediaRef): Gtk.Widget {
  const label = openLabel(ref);
  const button = new Gtk.Button({
    tooltipText: ref.path,
    valign: Gtk.Align.START,
    cssClasses: ['flat', CSS.mediaTile],
  });
  button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
  button.set_child(fileTile(ref));
  button.connect('clicked', () => openMedia(button, ref));
  // Read nothing for a row nobody scrolled to; `map` comes once the tile is really shown.
  const mapped = button.connect('map', () => {
    button.disconnect(mapped);
    void fileFacts(ref.path).then((facts) => {
      if (facts === null) {
        button.set_visible(false);
        return;
      }
      if (ref.kind !== 'image' || facts.size > THUMB_DECODE_MAX_BYTES) return;
      const scale = button.get_scale_factor();
      void thumbnail(ref.path, facts.modified, scale)
        .then((texture) => {
          if (button.get_root() !== null) button.set_child(pictureTile(texture, scale));
        })
        .catch(() => {
          // Not a picture after all, or unreadable: the plain tile stays, and a tap still opens it.
        });
    });
  });
  return button;
}

/** Icon and name: a video, a recording, a PDF, and a picture until (or unless) its thumbnail is ready. */
function fileTile(ref: MediaRef): Gtk.Widget {
  const box = new Gtk.Box({ spacing: 8, cssClasses: ['card', CSS.mediaFile] });
  box.append(new Gtk.Image({ iconName: ICONS[ref.kind], pixelSize: 24 }));
  box.append(
    new Gtk.Label({
      label: ref.name,
      useMarkup: false,
      xalign: 0,
      maxWidthChars: 24,
      ellipsize: Pango.EllipsizeMode.MIDDLE,
    }),
  );
  return box;
}

function pictureTile(texture: Gdk.Texture, scale: number): Gtk.Widget {
  const width = texture.get_width() / scale;
  const height = texture.get_height() / scale;
  const fit = Math.min(fitScale(width, height, THUMB_WIDTH_PX, THUMB_HEIGHT_PX), 1);
  const picture = new Gtk.Picture({
    paintable: texture,
    contentFit: Gtk.ContentFit.CONTAIN,
    canShrink: true,
    overflow: Gtk.Overflow.HIDDEN,
    cssClasses: [CSS.mediaThumb],
  });
  picture.set_size_request(Math.max(1, Math.round(width * fit)), Math.max(1, Math.round(height * fit)));
  return picture;
}

async function thumbnail(path: string, modified: number, scale: number): Promise<Gdk.Texture> {
  const key = `${path}\u0000${modified}\u0000${scale}`;
  const cached = thumbCache.get(key);
  if (cached) {
    thumbCache.delete(key);
    thumbCache.set(key, cached);
    return cached;
  }
  const texture = await decodeBounded(path, THUMB_WIDTH_PX * scale, THUMB_HEIGHT_PX * scale);
  thumbCache.set(key, texture);
  while (thumbCache.size > THUMB_CACHE_MAX) {
    const oldest = thumbCache.keys().next().value;
    if (oldest === undefined) break;
    thumbCache.delete(oldest);
  }
  return texture;
}

/** Size and modification time of a regular file, or `null` when there is none at `path`. */
function fileFacts(path: string): Promise<{ size: number; modified: number } | null> {
  return new Promise((resolve) => {
    Gio.File.new_for_path(path).query_info_async(
      'standard::type,standard::size,time::modified',
      Gio.FileQueryInfoFlags.NONE,
      GLib.PRIORITY_LOW,
      null,
      (file, result) => {
        try {
          const info = (file as Gio.File).query_info_finish(result);
          if (info.get_file_type() !== Gio.FileType.REGULAR) resolve(null);
          else resolve({ size: info.get_size(), modified: info.get_attribute_uint64('time::modified') });
        } catch {
          resolve(null);
        }
      },
    );
  });
}

/**
 * Decode `path` into a texture no larger than `maxWidth`×`maxHeight` device pixels, never enlarged,
 * off the main loop. The header is read first because GdkPixbuf's scaled load also scales *up*.
 */
function decodeBounded(path: string, maxWidth: number, maxHeight: number): Promise<Gdk.Texture> {
  return new Promise((resolve, reject) => {
    GdkPixbuf.Pixbuf.get_file_info_async(path, null, (_source, infoResult) => {
      let width: number;
      let height: number;
      try {
        const [format, w, h] = GdkPixbuf.Pixbuf.get_file_info_finish(infoResult);
        if (format === null || w <= 0 || h <= 0) throw new Error(`not a picture: ${path}`);
        width = w;
        height = h;
      } catch (error) {
        reject(error);
        return;
      }
      const fit = Math.min(fitScale(width, height, maxWidth, maxHeight), 1);
      Gio.File.new_for_path(path).read_async(GLib.PRIORITY_LOW, null, (file, readResult) => {
        let stream: Gio.FileInputStream;
        try {
          stream = (file as Gio.File).read_finish(readResult);
        } catch (error) {
          reject(error);
          return;
        }
        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
          stream,
          Math.max(1, Math.round(width * fit)),
          Math.max(1, Math.round(height * fit)),
          true,
          null,
          (_stream, decoded) => {
            try {
              const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(decoded);
              resolve(Gdk.Texture.new_for_pixbuf(pixbuf));
            } catch (error) {
              reject(error);
            } finally {
              try {
                stream.close(null);
              } catch {
                // A read-only stream that fails to close changed nothing.
              }
            }
          },
        );
      });
    });
  });
}

/** A PDF goes to the desktop's viewer; everything else opens here. */
export function openMedia(anchor: Gtk.Widget, ref: MediaRef): void {
  if (ref.kind === 'pdf') launchFile(anchor, ref.path);
  else presentMediaViewer(anchor, ref);
}

/** Hand `path` to the app the desktop opens it with (a portal inside Flatpak). */
function launchFile(anchor: Gtk.Widget, path: string): void {
  const launcher = new Gtk.FileLauncher({ file: Gio.File.new_for_path(path) });
  const root = anchor.get_root();
  launcher.launch(root instanceof Gtk.Window ? root : null, null, (_launcher, result) => {
    try {
      launcher.launch_finish(result);
    } catch (error) {
      console.warn(`lotsman: could not open ${path}: ${String(error)}`);
    }
  });
}

/** The large view: a picture with zoom, or a video or recording with the toolkit's own controls. */
export function presentMediaViewer(anchor: Gtk.Widget, ref: MediaRef): void {
  const dialog = new Adw.Dialog({ title: ref.name, contentWidth: 960, contentHeight: 720 });
  const toolbar = new Adw.ToolbarView();
  const header = new Adw.HeaderBar();
  const openWith = new Gtk.Button({
    iconName: 'document-open-symbolic',
    tooltipText: _('Open in Another App'),
  });
  openWith.update_property([Gtk.AccessibleProperty.LABEL], [_('Open in Another App')]);
  openWith.connect('clicked', () => launchFile(dialog, ref.path));
  header.pack_start(openWith);
  toolbar.add_top_bar(header);

  let release: () => void;
  if (ref.kind === 'image') {
    const stage = buildZoomStage(ref.path);
    toolbar.set_content(stage.widget);
    dialog.add_controller(stage.keys);
    release = stage.release;
  } else {
    const video = new Gtk.Video({ autoplay: true, hexpand: true, vexpand: true });
    video.set_filename(ref.path);
    toolbar.set_content(video);
    // A dialog's widgets outlive its close for a moment (`releaseSoon`); the sound must not.
    release = () => {
      video.get_media_stream()?.pause();
      video.set_file(null);
    };
  }
  dialog.set_child(toolbar);
  dialog.connect('closed', () => {
    release();
    releaseSoon(dialog);
  });
  dialog.present(anchor);
}

interface ZoomStage {
  widget: Gtk.Widget;
  keys: Gtk.EventController;
  release(): void;
}

/**
 * A picture that fits the view at zoom 1 and grows around a point: pinch, double tap or double click,
 * Ctrl+scroll, the two buttons, or `+`/`-`/`0`. The scroller pans what is larger than the view — a
 * finger kinetically, as every `Gtk.ScrolledWindow` does, and a mouse by dragging.
 */
function buildZoomStage(path: string): ZoomStage {
  // At zoom 1 the picture is `CONTAIN` and shrinkable, so it fits whatever the view is without this
  // code measuring anything (a size read before the first layout is 0). Zoomed, it gets an explicit
  // size and the scroller pans it.
  const picture = new Gtk.Picture({ contentFit: Gtk.ContentFit.CONTAIN, canShrink: true });
  const scroller = new Gtk.ScrolledWindow({ child: picture, hexpand: true, vexpand: true });
  const loading = new Gtk.Spinner({
    spinning: true,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
    widthRequest: 32,
    heightRequest: 32,
  });
  const failed = new Adw.StatusPage({
    iconName: 'image-missing-symbolic',
    title: _('Could not load the picture'),
  });
  const stack = new Gtk.Stack();
  stack.add_named(loading, 'loading');
  stack.add_named(scroller, 'picture');
  stack.add_named(failed, 'error');

  const zoomOut = osdButton('zoom-out-symbolic', _('Zoom Out'));
  const zoomIn = osdButton('zoom-in-symbolic', _('Zoom In'));
  const buttons = new Gtk.Box({
    spacing: 6,
    halign: Gtk.Align.END,
    valign: Gtk.Align.END,
    marginEnd: 12,
    marginBottom: 12,
    visible: false,
  });
  buttons.append(zoomOut);
  buttons.append(zoomIn);
  const overlay = new Gtk.Overlay({ child: stack });
  overlay.add_overlay(buttons);

  let texture: Gdk.Texture | null = null;
  let zoom = 1;
  let shownWidth = 0;
  let shownHeight = 0;
  let lastView: [number, number] = [0, 0];

  /** Draw at `next`, keeping the picture's point under (`x`, `y`) of the view where it was. */
  const apply = (next: number, x?: number, y?: number): void => {
    if (texture === null) return;
    zoom = clampZoom(next);
    zoomOut.set_sensitive(zoom > 1);
    zoomIn.set_sensitive(zoom < ZOOM_MAX);
    const viewWidth = scroller.get_width();
    const viewHeight = scroller.get_height();
    if (zoom === 1 || viewWidth <= 0 || viewHeight <= 0) {
      zoom = 1;
      zoomOut.set_sensitive(false);
      shownWidth = 0;
      shownHeight = 0;
      picture.set_size_request(-1, -1);
      picture.set_can_shrink(true);
      picture.set_halign(Gtk.Align.FILL);
      picture.set_valign(Gtk.Align.FILL);
      return;
    }
    const fit = fitScale(texture.get_width(), texture.get_height(), viewWidth, viewHeight);
    // What is on screen now: the fitted picture at zoom 1, else the size the last call gave it.
    const beforeWidth = shownWidth > 0 ? shownWidth : texture.get_width() * fit;
    const beforeHeight = shownHeight > 0 ? shownHeight : texture.get_height() * fit;
    const width = Math.max(1, Math.round(texture.get_width() * fit * zoom));
    const height = Math.max(1, Math.round(texture.get_height() * fit * zoom));
    const h = scroller.get_hadjustment();
    const v = scroller.get_vadjustment();
    const left = focusedScroll(h.get_value(), x ?? viewWidth / 2, viewWidth, beforeWidth, width);
    const top = focusedScroll(v.get_value(), y ?? viewHeight / 2, viewHeight, beforeHeight, height);
    shownWidth = width;
    shownHeight = height;
    lastView = [viewWidth, viewHeight];
    picture.set_can_shrink(false);
    picture.set_halign(Gtk.Align.CENTER);
    picture.set_valign(Gtk.Align.CENTER);
    picture.set_size_request(width, height);
    // The scroller learns the new size at the next layout; telling the adjustments now is what keeps
    // the focus point where it was instead of the picture jumping to its old offset first. The page
    // size stays the scroller's to set: writing it here would make the scroller's next allocation a
    // change, and that change a call of this function, every frame.
    h.set_upper(Math.max(h.get_page_size(), width));
    v.set_upper(Math.max(v.get_page_size(), height));
    h.set_value(left);
    v.set_value(top);
  };

  zoomOut.connect('clicked', () => apply(zoom / ZOOM_STEP));
  zoomIn.connect('clicked', () => apply(zoom * ZOOM_STEP));
  // A window resize changes what "fit" is; the zoom factor stays, the picture follows.
  for (const adjustment of [scroller.get_hadjustment(), scroller.get_vadjustment()]) {
    adjustment.connect('notify::page-size', () => {
      if (zoom > 1 && (scroller.get_width() !== lastView[0] || scroller.get_height() !== lastView[1]))
        apply(zoom);
    });
  }

  const pinch = new Gtk.GestureZoom();
  let pinchFrom = 1;
  pinch.connect('begin', () => {
    pinchFrom = zoom;
  });
  pinch.connect('scale-changed', (gesture, scale) => {
    const [, x, y] = gesture.get_bounding_box_center();
    apply(pinchFrom * scale, x, y);
  });
  scroller.add_controller(pinch);

  const taps = new Gtk.GestureClick();
  taps.connect('pressed', (_gesture, presses, x, y) => {
    if (presses === 2) apply(zoom > 1 ? 1 : ZOOM_DOUBLE_TAP, x, y);
  });
  scroller.add_controller(taps);

  let pointer: [number, number] | null = null;
  const motion = new Gtk.EventControllerMotion();
  motion.connect('motion', (_controller, x, y) => {
    pointer = [x, y];
  });
  motion.connect('leave', () => {
    pointer = null;
  });
  scroller.add_controller(motion);

  const wheel = new Gtk.EventControllerScroll({
    flags: Gtk.EventControllerScrollFlags.VERTICAL,
    propagationPhase: Gtk.PropagationPhase.CAPTURE,
  });
  wheel.connect('scroll', (controller, _dx, dy) => {
    if ((controller.get_current_event_state() & Gdk.ModifierType.CONTROL_MASK) === 0 || dy === 0)
      return false;
    apply(dy < 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP, pointer?.[0], pointer?.[1]);
    return true;
  });
  scroller.add_controller(wheel);

  // A mouse drags the picture; a finger already pans through the scroller's own kinetic scrolling.
  const drag = new Gtk.GestureDrag();
  let dragFrom: [number, number] = [0, 0];
  drag.connect('drag-begin', (gesture) => {
    if (gesture.get_device()?.get_source() !== Gdk.InputSource.MOUSE || zoom <= 1) {
      gesture.set_state(Gtk.EventSequenceState.DENIED);
      return;
    }
    dragFrom = [scroller.get_hadjustment().get_value(), scroller.get_vadjustment().get_value()];
  });
  drag.connect('drag-update', (_gesture, dx, dy) => {
    scroller.get_hadjustment().set_value(dragFrom[0] - dx);
    scroller.get_vadjustment().set_value(dragFrom[1] - dy);
  });
  scroller.add_controller(drag);

  const keys = new Gtk.EventControllerKey();
  keys.connect('key-pressed', (_controller, keyval) => {
    if (keyval === Gdk.KEY_plus || keyval === Gdk.KEY_equal || keyval === Gdk.KEY_KP_Add)
      apply(zoom * ZOOM_STEP);
    else if (keyval === Gdk.KEY_minus || keyval === Gdk.KEY_KP_Subtract) apply(zoom / ZOOM_STEP);
    else if (keyval === Gdk.KEY_0 || keyval === Gdk.KEY_KP_0) apply(1);
    else return false;
    return true;
  });

  let released = false;
  void decodeBounded(path, VIEW_MAX_PX, VIEW_MAX_PX)
    .then((decoded) => {
      if (released) return;
      texture = decoded;
      picture.set_paintable(decoded);
      picture.update_property([Gtk.AccessibleProperty.LABEL], [GLib.path_get_basename(path)]);
      stack.set_visible_child_name('picture');
      buttons.set_visible(true);
      apply(1);
    })
    .catch((error: unknown) => {
      if (released) return;
      failed.set_description(String(error instanceof Error ? error.message : error));
      stack.set_visible_child_name('error');
    });

  return {
    widget: overlay,
    keys,
    release() {
      released = true;
      texture = null;
      picture.set_paintable(null);
    },
  };
}

function osdButton(iconName: string, tooltip: string): Gtk.Button {
  const button = new Gtk.Button({ iconName, tooltipText: tooltip, cssClasses: ['osd', 'circular'] });
  button.update_property([Gtk.AccessibleProperty.LABEL], [tooltip]);
  return button;
}
