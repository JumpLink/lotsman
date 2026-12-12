/** Images in a prompt (ADR 0028): the pure half. Pixels are the surface's; these are the rules. */

import { describe, expect, it } from '@gjsify/unit';
import {
  acceptsImages,
  fitWithin,
  hasRoomForImage,
  hasRoomForImageBytes,
  heldImageBytes,
  imageBytes,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_EDGE,
  IMAGES_HELD_MAX_BYTES,
  previewsOf,
  promptBlocks,
  unsentImageCount,
  unsentImagesLine,
  type PromptImage,
} from '@lotsman/core';

/** A synthetic image: the bytes are never decoded here. */
export function syntheticImage(tag = 'a'): PromptImage {
  return {
    mimeType: 'image/png',
    data: `SENT${tag}`,
    width: 720,
    height: 1568,
    preview: { mimeType: 'image/jpeg', data: `PREVIEW${tag}`, width: 118, height: 256 },
  };
}

export default async function run(): Promise<void> {
  await describe('prompt images', async () => {
    await it('scales the long side down and keeps the proportion', async () => {
      expect(fitWithin(1080, 2340, IMAGE_MAX_EDGE)).toStrictEqual({ width: 724, height: 1568, scaled: true });
      expect(fitWithin(4000, 1000, 256)).toStrictEqual({ width: 256, height: 64, scaled: true });
    });

    await it('never scales up, and never returns a zero side', async () => {
      expect(fitWithin(200, 100, IMAGE_MAX_EDGE)).toStrictEqual({ width: 200, height: 100, scaled: false });
      expect(fitWithin(10_000, 1, 256).height).toBe(1);
    });

    await it('takes only an explicit true as "accepts images"', async () => {
      expect(acceptsImages({ promptCapabilities: { image: true } })).toBe(true);
      expect(acceptsImages({ promptCapabilities: { image: false } })).toBe(false);
      expect(acceptsImages({ promptCapabilities: {} })).toBe(false);
      expect(acceptsImages({})).toBe(false);
      expect(acceptsImages(null)).toBe(false);
    });

    await it('sends the images first, then the text', async () => {
      expect(promptBlocks('what is this?', [syntheticImage('a'), syntheticImage('b')])).toStrictEqual([
        { type: 'image', data: 'SENTa', mimeType: 'image/png' },
        { type: 'image', data: 'SENTb', mimeType: 'image/png' },
        { type: 'text', text: 'what is this?' },
      ]);
    });

    await it('sends no empty text block with a picture alone', async () => {
      expect(promptBlocks('  ', [syntheticImage()])).toStrictEqual([
        { type: 'image', data: 'SENTa', mimeType: 'image/png' },
      ]);
    });

    await it('is one text block without images, as before', async () => {
      expect(promptBlocks('hello', [])).toStrictEqual([{ type: 'text', text: 'hello' }]);
    });

    await it('keeps the preview for the transcript, never the sent bytes', async () => {
      const previews = previewsOf([syntheticImage('a')]);
      expect(previews).toStrictEqual([{ mimeType: 'image/jpeg', data: 'PREVIEWa', width: 118, height: 256 }]);
      expect(JSON.stringify(previews).includes('SENT')).toBe(false);
    });

    await it('has room up to the limit and not beyond', async () => {
      expect(hasRoomForImage(IMAGE_MAX_COUNT - 1)).toBe(true);
      expect(hasRoomForImage(IMAGE_MAX_COUNT)).toBe(false);
    });

    await it('counts the bytes a picture holds, not its base64 characters', async () => {
      const image: PromptImage = {
        ...syntheticImage(),
        data: 'A'.repeat(4000),
        preview: { mimeType: 'image/jpeg', data: 'A'.repeat(400), width: 1, height: 1 },
      };
      expect(imageBytes(image)).toBe(3300);
      expect(heldImageBytes([{ images: [image, image] }, {}, { images: [image] }], [image])).toBe(13200);
      expect(heldImageBytes([], [])).toBe(0);
    });

    await it('has room for waiting pictures up to the byte limit and not beyond', async () => {
      // Before a picture is decoded its size is unknown: a full line refuses, anything less may try.
      expect(hasRoomForImageBytes(0)).toBe(true);
      expect(hasRoomForImageBytes(IMAGES_HELD_MAX_BYTES - 1)).toBe(true);
      expect(hasRoomForImageBytes(IMAGES_HELD_MAX_BYTES)).toBe(false);
      expect(hasRoomForImageBytes(IMAGES_HELD_MAX_BYTES - 100, 100)).toBe(true);
      expect(hasRoomForImageBytes(IMAGES_HELD_MAX_BYTES - 100, 101)).toBe(false);
    });

    await it('says how many unsent pictures a closed draft drops, and nothing for none', async () => {
      const image = syntheticImage();
      expect(unsentImageCount([{ images: [image, image] }, {}], [image])).toBe(3);
      expect(unsentImagesLine(unsentImageCount([{}], []))).toBe(null);
      expect(unsentImagesLine(0)).toBe(null);
      expect(unsentImagesLine(1)).toBe('lotsman: 1 unsent image dropped, only the text of a draft is kept');
      expect(unsentImagesLine(3)).toBe('lotsman: 3 unsent images dropped, only the text of a draft is kept');
    });
  });
}
