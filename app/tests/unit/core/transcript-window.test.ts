import { describe, expect, it } from '@gjsify/unit';

import {
  anchoredValue,
  earlierWindowStart,
  openWindowStart,
  trimmedWindowStart,
  wantsEarlier,
  TRANSCRIPT_PAGE_SIZE,
  TRANSCRIPT_TRIM_SLACK,
  TRANSCRIPT_WINDOW_SIZE,
} from '@lotsman/core';

export default async () => {
  await describe('transcript window — which items have widgets', async () => {
    await it('builds every item of a short conversation', async () => {
      expect(openWindowStart(0)).toBe(0);
      expect(openWindowStart(TRANSCRIPT_WINDOW_SIZE)).toBe(0);
    });

    await it('builds only the newest window of a long one', async () => {
      expect(openWindowStart(5000)).toBe(5000 - TRANSCRIPT_WINDOW_SIZE);
      expect(openWindowStart(10, 4)).toBe(6);
    });

    await it('steps back one page at a time and stops at the first item', async () => {
      expect(earlierWindowStart(1000)).toBe(1000 - TRANSCRIPT_PAGE_SIZE);
      expect(earlierWindowStart(30, 100)).toBe(0);
      expect(earlierWindowStart(0)).toBe(0);
    });

    await it('trims a following view back to the window once it outgrows the slack', async () => {
      const size = 10;
      const slack = 5;
      // 15 built: inside the slack, nothing goes.
      expect(trimmedWindowStart(0, 15, true, size, slack)).toBe(0);
      // 16 built: back to exactly `size`.
      expect(trimmedWindowStart(0, 16, true, size, slack)).toBe(6);
      expect(trimmedWindowStart(100, 100 + TRANSCRIPT_WINDOW_SIZE + TRANSCRIPT_TRIM_SLACK + 1, true)).toBe(
        100 + TRANSCRIPT_TRIM_SLACK + 1,
      );
    });

    await it('never trims under a reader who scrolled up', async () => {
      // The rows above them would slide away under the text they are reading.
      expect(trimmedWindowStart(0, 10_000, false, 10, 5)).toBe(0);
    });

    await it('never moves the window backwards when trimming', async () => {
      expect(trimmedWindowStart(50, 60, true, 5, 1)).toBe(55);
      expect(trimmedWindowStart(50, 52, true, 1, 0)).toBe(51);
    });

    await it('asks for the older page within one pane height of the top', async () => {
      expect(wantsEarlier(100, 0, 600)).toBe(true);
      expect(wantsEarlier(100, 599, 600)).toBe(true);
      expect(wantsEarlier(100, 600, 600)).toBe(false);
    });

    await it('does not ask when nothing is older, or before the pane is measured', async () => {
      expect(wantsEarlier(0, 0, 600)).toBe(false);
      // A fresh open sits at 0 before its scroll to the end lands; that is not a reader at the top.
      expect(wantsEarlier(100, 0, 0)).toBe(false);
    });

    await it('keeps the same text on screen after rows were put above it', async () => {
      expect(anchoredValue(40, 2000, 5000, 600)).toBe(2040);
    });

    await it('clamps the anchored position to what the pane can scroll to', async () => {
      expect(anchoredValue(40, 2000, 1500, 600)).toBe(900);
      expect(anchoredValue(10, -50, 5000, 600)).toBe(0);
      expect(anchoredValue(10, 100, 300, 600)).toBe(0);
    });
  });
};
