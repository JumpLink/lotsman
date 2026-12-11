/**
 * The images attached to the message being written: one small picture each, above the bar
 * ([ADR 0027](../../../docs/adr/0027-images-in-a-prompt.md)).
 *
 * **Hidden while empty**, so a message without a picture has exactly the bar it always had. Each
 * picture has its own remove button on its corner: an attachment is taken back where it is seen.
 */

import type Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';

import { _, type PromptImage } from '@lotsman/core';

import { CSS } from './css.ts';
import { previewTexture } from './image-attachment.ts';

/**
 * A chip is a square of this many logical pixels, the picture cropped to cover it. Not the picture's
 * own shape: a phone screenshot at this height is 27 px wide and sat entirely under its remove button
 * (seen in the probe's pictures, 2026-12-11). Four of them fit the 360 px phone floor.
 */
const CHIP_PX = 56;

const removeLabel = () => _('Remove this image');
const imageLabel = () => _('Attached image');

/** The size a picture of `width` × `height` is drawn at, at `maxHeight` tall and at most `maxWidth` wide. */
export function thumbSize(
  width: number,
  height: number,
  maxHeight: number,
  maxWidth: number,
): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: maxHeight, height: maxHeight };
  const scale = Math.min(maxHeight / height, maxWidth / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * A picture drawn at exactly `width` × `height`, cropped to cover it.
 *
 * **The size comes from an empty box, the picture lies over it.** A `Gtk.Picture` asks for its
 * paintable's own size as its natural size, and a size request is only a minimum: a portrait preview
 * of 125 × 256 px made a 56 px chip 256 px tall (seen in the probe's first picture, 2026-12-11). An
 * overlay is allocated what its main child gets, so the box decides.
 */
export function fixedPicture(
  texture: Gdk.Texture | null,
  width: number,
  height: number,
  options: { cssClass: string; label: string; missingIcon: string },
): Gtk.Overlay {
  const frame = new Gtk.Box({ widthRequest: width, heightRequest: height });
  const picture = texture
    ? new Gtk.Picture({
        paintable: texture,
        contentFit: Gtk.ContentFit.COVER,
        canShrink: true,
        overflow: Gtk.Overflow.HIDDEN,
        cssClasses: [options.cssClass],
        alternativeText: options.label,
      })
    : new Gtk.Image({ iconName: options.missingIcon, cssClasses: [options.cssClass, 'dim-label'] });
  const overlay = new Gtk.Overlay({ child: frame, halign: Gtk.Align.START, valign: Gtk.Align.START });
  overlay.add_overlay(picture);
  return overlay;
}

export class ImageStrip {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
    visible: false,
    marginStart: 16,
    marginEnd: 16,
    marginTop: 6,
  });
  readonly #onChange: () => void;
  #images: PromptImage[] = [];

  constructor(onChange: () => void) {
    this.#onChange = onChange;
  }

  get images(): readonly PromptImage[] {
    return this.#images;
  }

  add(image: PromptImage): void {
    this.set([...this.#images, image]);
  }

  remove(index: number): void {
    this.set(this.#images.filter((_image, at) => at !== index));
  }

  clear(): void {
    if (this.#images.length > 0) this.set([]);
  }

  set(images: readonly PromptImage[]): void {
    this.#images = [...images];
    let child = this.widget.get_first_child();
    while (child) {
      const next = child.get_next_sibling();
      this.widget.remove(child);
      child = next;
    }
    this.#images.forEach((image, index) => this.widget.append(this.#chip(image, index)));
    this.widget.visible = this.#images.length > 0;
    this.#onChange();
  }

  #chip(image: PromptImage, index: number): Gtk.Widget {
    const chip = fixedPicture(previewTexture(image.preview), CHIP_PX, CHIP_PX, {
      cssClass: CSS.imageChip,
      label: imageLabel(),
      missingIcon: 'image-x-generic-symbolic',
    });
    chip.set_valign(Gtk.Align.END);
    const remove = new Gtk.Button({
      iconName: 'window-close-symbolic',
      halign: Gtk.Align.END,
      valign: Gtk.Align.START,
      tooltipText: removeLabel(),
      cssClasses: ['circular', 'osd', CSS.imageChipRemove],
    });
    remove.update_property([Gtk.AccessibleProperty.LABEL], [removeLabel()]);
    remove.connect('clicked', () => this.remove(index));
    chip.add_overlay(remove);
    return chip;
  }
}
