/**
 * An image on its way into a prompt: read from the clipboard or a file, scaled, encoded
 * ([ADR 0027](../../../docs/adr/0027-images-in-a-prompt.md)).
 *
 * **Core says to what size, this file moves the pixels.** `IMAGE_MAX_EDGE`, `PREVIEW_MAX_EDGE` and
 * `PNG_MAX_BYTES` are `@lotsman/core`'s; GdkPixbuf does the work because it is already in every GTK
 * process and encodes both formats.
 *
 * **PNG while it is small, JPEG once it is not.** A screenshot of text is a few hundred kilobytes as
 * PNG and stays sharp; a screenshot of a photo is megabytes, and as base64 in a JSON line it is
 * copied several times on its way to the agent, in the memory of a phone. JPEG has no alpha, so the
 * picture is laid on white first: what was transparent reads as paper, not as black.
 */

import Gdk from '@girs/gdk-4.0';
import GdkPixbuf from '@girs/gdkpixbuf-2.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';

import { fitWithin, IMAGE_MAX_EDGE, PNG_MAX_BYTES, PREVIEW_MAX_EDGE, type PromptImage } from '@lotsman/core';
import type { EntryImage } from '@lotsman/session';

const WHITE = 0xffffffff;
const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/bmp', 'image/tiff', 'image/gif'];

/** Whether the clipboard holds a picture. */
export function clipboardHasImage(clipboard: Gdk.Clipboard): boolean {
  const formats = clipboard.get_formats();
  if (formats.contain_gtype(Gdk.Texture.$gtype)) return true;
  return IMAGE_MIME_TYPES.some((type) => formats.contain_mime_type(type));
}

/** Whether the clipboard holds text a paste would insert. */
export function clipboardHasText(clipboard: Gdk.Clipboard): boolean {
  return clipboard.get_formats().contain_gtype(GObject.TYPE_STRING);
}

function scaled(pixbuf: GdkPixbuf.Pixbuf, maxEdge: number): GdkPixbuf.Pixbuf {
  const fit = fitWithin(pixbuf.get_width(), pixbuf.get_height(), maxEdge);
  if (!fit.scaled) return pixbuf;
  const result = pixbuf.scale_simple(fit.width, fit.height, GdkPixbuf.InterpType.BILINEAR);
  if (!result) throw new Error('image could not be scaled');
  return result;
}

/**
 * `pixbuf` on white, without alpha: what JPEG can hold.
 *
 * **Three channels, not four with an opaque alpha.** `composite_color_simple` answers with RGBA, and
 * gdk-pixbuf 2.44 encodes an RGBA pixbuf as a *grey* JPEG — every preview was colourless until the
 * probe's pictures were looked at (2026-12-11). Composited onto a pixbuf that has no alpha channel.
 */
function flattened(pixbuf: GdkPixbuf.Pixbuf): GdkPixbuf.Pixbuf {
  if (!pixbuf.get_has_alpha()) return pixbuf;
  const width = pixbuf.get_width();
  const height = pixbuf.get_height();
  const result = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, width, height);
  if (!result) throw new Error('image could not be flattened');
  result.fill(WHITE);
  pixbuf.composite(result, 0, 0, width, height, 0, 0, 1, 1, GdkPixbuf.InterpType.NEAREST, 255);
  return result;
}

function encode(pixbuf: GdkPixbuf.Pixbuf, type: 'png' | 'jpeg', quality = 85): Uint8Array {
  const [ok, bytes] =
    type === 'png'
      ? pixbuf.save_to_bufferv('png', [], [])
      : flattened(pixbuf).save_to_bufferv('jpeg', ['quality'], [String(quality)]);
  if (!ok) throw new Error(`image could not be encoded as ${type}`);
  return bytes;
}

/** Scale and encode one decoded picture: what is sent, and the preview that is kept. */
export function promptImageOf(pixbuf: GdkPixbuf.Pixbuf): PromptImage {
  const sent = scaled(pixbuf, IMAGE_MAX_EDGE);
  let mimeType = 'image/png';
  let bytes = encode(sent, 'png');
  if (bytes.length > PNG_MAX_BYTES) {
    mimeType = 'image/jpeg';
    bytes = encode(sent, 'jpeg');
  }
  const small = scaled(sent, PREVIEW_MAX_EDGE);
  return {
    mimeType,
    data: GLib.base64_encode(bytes),
    width: sent.get_width(),
    height: sent.get_height(),
    preview: {
      mimeType: 'image/jpeg',
      data: GLib.base64_encode(encode(small, 'jpeg', 80)),
      width: small.get_width(),
      height: small.get_height(),
    },
  };
}

/**
 * The clipboard's picture, ready to send. Rejects when there is none or it cannot be decoded.
 *
 * Through PNG bytes rather than `gdk_pixbuf_get_from_texture`, which GTK has deprecated: the texture
 * serialises itself, and GdkPixbuf reads what it wrote.
 */
export function readClipboardImage(clipboard: Gdk.Clipboard): Promise<PromptImage> {
  return new Promise((resolve, reject) => {
    clipboard.read_texture_async(null, (_source, result) => {
      try {
        const texture = clipboard.read_texture_finish(result);
        if (!texture) throw new Error('the clipboard holds no image');
        const stream = Gio.MemoryInputStream.new_from_bytes(texture.save_to_png_bytes());
        resolve(promptImageOf(GdkPixbuf.Pixbuf.new_from_stream(stream, null)));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

/** A picture from a file the person picked. Throws when it is not one GdkPixbuf reads. */
export function readImageFile(path: string): PromptImage {
  return promptImageOf(GdkPixbuf.Pixbuf.new_from_file(path));
}

/** A stored preview as something a `Gtk.Picture` paints; `null` when its bytes are not a picture. */
export function previewTexture(preview: EntryImage): Gdk.Texture | null {
  try {
    return Gdk.Texture.new_from_bytes(new GLib.Bytes(GLib.base64_decode(preview.data)));
  } catch {
    return null;
  }
}
