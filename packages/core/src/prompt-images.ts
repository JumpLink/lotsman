/**
 * Images in a prompt: what the person attached, what goes on the wire, what the transcript keeps
 * ([ADR 0028](../../../docs/adr/0028-images-in-a-prompt.md)).
 *
 * **Three sizes of one picture, and each has one job.** The clipboard's original never leaves the
 * surface. What is sent is at most `IMAGE_MAX_EDGE` on its long side: a phone screenshot is 1080 ×
 * 2340, a model reads nothing more from the full size, and every copy of it lives in the memory of a
 * phone. What the transcript keeps is a preview of at most `PREVIEW_MAX_EDGE`: a few kilobytes in
 * the session store, enough to see which picture a message was about. The sent bytes are not stored.
 *
 * **The capability is checked, never assumed** (`AGENTS.md`, trap 2): an agent that does not
 * advertise `promptCapabilities.image` is never sent an image block.
 *
 * Pure: the pixels are scaled and encoded by the surface, this file only says to what.
 */
import type { AgentCapabilities, ContentBlock, ImageContent } from '@lotsman/acp';
import type { EntryImage } from '@lotsman/session';

/** The long side of an image as it is sent, in pixels. */
export const IMAGE_MAX_EDGE = 1568;
/**
 * A picture with more pixels than this is refused with a sentence instead of decoded: at four bytes
 * a pixel it is 160 MB before anything is scaled, on a phone. A 16 MP camera photo is well below.
 */
export const IMAGE_MAX_PIXELS = 40_000_000;
/** The long side of the preview the transcript keeps. */
export const PREVIEW_MAX_EDGE = 256;
/** How many images one message carries. A fifth is refused with a sentence, not dropped silently. */
export const IMAGE_MAX_COUNT = 4;
/** A PNG larger than this is sent as JPEG instead: a screenshot of a photo is megabytes as PNG. */
export const PNG_MAX_BYTES = 1024 * 1024;

/**
 * How many bytes of pictures may wait unsent at once: the queued messages' and the draft's together.
 * Every queued message keeps its pictures in memory until its turn starts, on a phone that shares
 * 3–4 GB with the speech models. Sixteen screenshots at the PNG limit fit; a seventeenth is refused
 * with a sentence, and sending or removing one makes room again.
 */
export const IMAGES_HELD_MAX_BYTES = 16 * 1024 * 1024;

/** A picture small enough to keep: base64, with the size it has. What a transcript entry stores. */
export type ImagePreview = Readonly<EntryImage>;

/** One attached image, ready to send. */
export interface PromptImage {
  readonly mimeType: string;
  /** Base64 of the bytes that are sent, already scaled to `IMAGE_MAX_EDGE`. */
  readonly data: string;
  readonly width: number;
  readonly height: number;
  /** What the composer's chip and the transcript show. */
  readonly preview: ImagePreview;
}

/** The size `width` × `height` has once its long side is at most `maxEdge`. Never scales up. */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number; scaled: boolean } {
  const long = Math.max(width, height);
  if (!(long > maxEdge) || !(width > 0) || !(height > 0)) return { width, height, scaled: false };
  const factor = maxEdge / long;
  return {
    width: Math.max(1, Math.round(width * factor)),
    height: Math.max(1, Math.round(height * factor)),
    scaled: true,
  };
}

/** Whether the agent said it takes image blocks in a prompt. Anything but `true` is a no. */
export function acceptsImages(capabilities: AgentCapabilities | null | undefined): boolean {
  return capabilities?.promptCapabilities?.image === true;
}

/** The image block of one attached image. */
export function imageBlock(image: PromptImage): ImageContent {
  return { type: 'image', mimeType: image.mimeType, data: image.data };
}

/**
 * The content of one prompt: the images first, then the text. An image-only message has no text
 * block, because an empty one is a sentence nobody wrote.
 */
export function promptBlocks(text: string, images: readonly PromptImage[] = []): ContentBlock[] {
  const blocks: ContentBlock[] = images.map(imageBlock);
  if (text.trim() !== '') blocks.push({ type: 'text', text });
  return blocks;
}

/** The previews of a message's images, as the transcript entry keeps them. */
export function previewsOf(images: readonly PromptImage[]): EntryImage[] {
  return images.map((image) => ({ ...image.preview }));
}

/** Whether one more image fits into a message that already has `count`. */
export function hasRoomForImage(count: number): boolean {
  return count < IMAGE_MAX_COUNT;
}

/** The bytes one attached image holds in memory while it waits: what is sent, and its preview. */
export function imageBytes(image: PromptImage): number {
  // Base64: four characters carry three bytes.
  return Math.floor((image.data.length * 3) / 4) + Math.floor((image.preview.data.length * 3) / 4);
}

/** The bytes of every picture that waits unsent: in the queue, and in the message being written. */
export function heldImageBytes(
  queued: readonly { readonly images?: readonly PromptImage[] }[],
  draft: readonly PromptImage[] = [],
): number {
  let bytes = 0;
  for (const message of queued) for (const image of message.images ?? []) bytes += imageBytes(image);
  for (const image of draft) bytes += imageBytes(image);
  return bytes;
}

/**
 * Whether `incoming` more bytes fit beside the `held` ones. Asked with `0` before a picture is
 * decoded (a full line refuses without the work) and with its size once that is known.
 */
export function hasRoomForImageBytes(held: number, incoming = 0): boolean {
  return incoming === 0 ? held < IMAGES_HELD_MAX_BYTES : held + incoming <= IMAGES_HELD_MAX_BYTES;
}

/** How many pictures wait unsent: the queued messages' and the draft's. */
export function unsentImageCount(
  queued: readonly { readonly images?: readonly PromptImage[] }[],
  draft: readonly PromptImage[] = [],
): number {
  return queued.reduce((sum, item) => sum + (item.images?.length ?? 0), draft.length);
}

/**
 * The log line for pictures that go away with a draft or a queue that is closed, `null` when there
 * are none. Only the text of an unsent message is kept (ADR 0028, "A draft's pictures"), so the
 * pictures are dropped on purpose, and never without a word.
 */
export function unsentImagesLine(count: number): string | null {
  if (!(count > 0)) return null;
  return `lotsman: ${count} unsent image${count === 1 ? '' : 's'} dropped, only the text of a draft is kept`;
}

/** The system line of a message whose images the agent would not take. Nothing was sent. */
export const IMAGES_REFUSED_PREFIX = 'not sent: the agent does not accept images';

/**
 * What an agent's echo of an image block reads as in the transcript (`chunkToText`). A prompt that
 * carried images drops it: the prompt's own line already shows the picture.
 */
export const IMAGE_ECHO = '[image]';

/** Thrown before anything is sent when a prompt has images and the agent does not take them. */
export class ImagesNotAcceptedError extends Error {
  constructor() {
    super(IMAGES_REFUSED_PREFIX);
    this.name = 'ImagesNotAcceptedError';
  }
}
