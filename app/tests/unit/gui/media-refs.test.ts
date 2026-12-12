/** `@lotsman/widget`'s `media-refs.ts` and `media-zoom.ts` — which media a row names, and the viewer's zoom. */
import { describe, expect, it } from '@gjsify/unit';

// Past the barrel, like `tool-line.test.ts`: both modules import nothing, so this runs on Node too.
import {
  MEDIA_PER_ROW_MAX,
  mediaKindOf,
  mediaRefsInText,
  mediaRefsOfInput,
  resolveLocalPath,
} from '@lotsman/widget/media-refs';
import { clampZoom, fitScale, focusedScroll, ZOOM_MAX } from '@lotsman/widget/media-zoom';

const HOME = '/home/ann';
const paths = (refs: readonly { path: string }[]) => refs.map((ref) => ref.path);

export default async () => {
  await describe('mediaKindOf', async () => {
    await it('knows pictures, videos, recordings and PDFs by extension, any case', async () => {
      expect(mediaKindOf('/tmp/a.PNG')).toBe('image');
      expect(mediaKindOf('/tmp/a.jpeg')).toBe('image');
      expect(mediaKindOf('/tmp/a.webm')).toBe('video');
      expect(mediaKindOf('/tmp/a.opus')).toBe('audio');
      expect(mediaKindOf('/tmp/a.pdf')).toBe('pdf');
    });

    await it('previews nothing else: no SVG, no extension, a dot file', async () => {
      expect(mediaKindOf('/tmp/a.svg')).toBeNull();
      expect(mediaKindOf('/tmp/png')).toBeNull();
      expect(mediaKindOf('/tmp/.png')).toBeNull();
      expect(mediaKindOf('/tmp/a.png.txt')).toBeNull();
    });
  });

  await describe('resolveLocalPath', async () => {
    await it('takes an absolute path, ~ and a local file URI', async () => {
      expect(resolveLocalPath('/tmp/a.png', HOME)).toBe('/tmp/a.png');
      expect(resolveLocalPath('~/b.png', HOME)).toBe('/home/ann/b.png');
      expect(resolveLocalPath('file:///tmp/a%20b.png', HOME)).toBe('/tmp/a b.png');
      expect(resolveLocalPath('file://localhost/tmp/a.png', HOME)).toBe('/tmp/a.png');
    });

    await it('refuses a relative path, another host, ~ without a home', async () => {
      expect(resolveLocalPath('shots/a.png', HOME)).toBeNull();
      expect(resolveLocalPath('file://server/tmp/a.png', HOME)).toBeNull();
      expect(resolveLocalPath('~/b.png', null)).toBeNull();
    });

    await it('normalises . and .. segments', async () => {
      expect(resolveLocalPath('/tmp/./x/../a.png', HOME)).toBe('/tmp/a.png');
    });
  });

  await describe('mediaRefsInText', async () => {
    await it('finds paths in prose, code spans and links, in order, once each', async () => {
      const text =
        'Saved `/tmp/swipe-sheet.png`. Compare with ~/shots/before.jpg, and see [the clip](/tmp/run.webm). ' +
        'Again: /tmp/swipe-sheet.png.';
      const refs = mediaRefsInText(text, HOME);
      expect(paths(refs).join(' ')).toBe('/tmp/swipe-sheet.png /home/ann/shots/before.jpg /tmp/run.webm');
      expect(refs[0]?.name).toBe('swipe-sheet.png');
      expect(refs[2]?.kind).toBe('video');
    });

    await it('ignores relative paths, URLs and paths inside other words', async () => {
      expect(
        mediaRefsInText('see shots/a.png and https://example.org/b.png and x/tmp/c.png', HOME).length,
      ).toBe(0);
    });

    await it('stops at the cap', async () => {
      const many = Array.from({ length: MEDIA_PER_ROW_MAX + 3 }, (_, i) => `/tmp/${i}.png`).join(' ');
      expect(mediaRefsInText(many, HOME).length).toBe(MEDIA_PER_ROW_MAX);
    });
  });

  await describe('mediaRefsOfInput', async () => {
    await it('reads a Read call path, spaces included', async () => {
      expect(paths(mediaRefsOfInput({ file_path: '/tmp/a b.png' }, HOME)).join()).toBe('/tmp/a b.png');
    });

    await it('scans a command for the files it names', async () => {
      const refs = mediaRefsOfInput({ command: 'grim /tmp/shot.png && cp /tmp/shot.png ~/x.webp' }, HOME);
      expect(paths(refs).join(' ')).toBe('/tmp/shot.png /home/ann/x.webp');
    });

    await it('walks nested input, and finds nothing in input that names no media', async () => {
      expect(paths(mediaRefsOfInput({ edits: [{ path: '/tmp/doc.pdf' }] }, HOME)).join()).toBe(
        '/tmp/doc.pdf',
      );
      expect(mediaRefsOfInput({ file_path: '/tmp/a.ts', limit: 3 }, HOME).length).toBe(0);
      expect(mediaRefsOfInput(null, HOME).length).toBe(0);
    });
  });

  await describe('media zoom', async () => {
    await it('clamps and snaps the zoom', async () => {
      expect(clampZoom(0.5)).toBe(1);
      expect(clampZoom(1.03)).toBe(1);
      expect(clampZoom(2)).toBe(2);
      expect(clampZoom(100)).toBe(ZOOM_MAX);
      expect(clampZoom(Number.NaN)).toBe(1);
    });

    await it('fits a picture into a box, ratio kept', async () => {
      expect(fitScale(1080, 2340, 360, 600)).toBe(600 / 2340);
      expect(fitScale(200, 100, 400, 400)).toBe(2);
      expect(fitScale(0, 100, 400, 400)).toBe(1);
    });

    await it('keeps the point under the focus where it was', async () => {
      // 400 px view, picture 400 → 800 wide, focus at 100: the point 100 px in sits at 200 after, 100 on screen.
      expect(focusedScroll(0, 100, 400, 400, 800)).toBe(100);
      // A picture no larger than the view does not scroll.
      expect(focusedScroll(50, 100, 400, 800, 300)).toBe(0);
      // Nothing drawn before: centred.
      expect(focusedScroll(0, 0, 400, 0, 800)).toBe(200);
      // Never past either end.
      expect(focusedScroll(400, 400, 400, 800, 1600)).toBe(1200);
    });
  });
};
