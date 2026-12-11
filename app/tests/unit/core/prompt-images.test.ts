/** Images in a prompt (ADR 0028): the pure half. Pixels are the surface's; these are the rules. */

import { describe, expect, it } from '@gjsify/unit';
import {
  acceptsImages,
  fitWithin,
  hasRoomForImage,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_EDGE,
  previewsOf,
  promptBlocks,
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
  });
}
