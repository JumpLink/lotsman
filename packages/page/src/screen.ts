/** Which screens are too small for a window beside others. Pure. */

/** In the pixels an app counts in, not those of the panel. */
export interface Screen {
  readonly width: number;
  readonly height: number;
}

/** Between the largest phones (about 480) and the smallest tablets (about 700). */
export const SMALL_SCREEN_PX = 600;

/** The shorter side decides, so that a phone stays one when it is turned. What kind of device it is does not matter. */
export const isSmallScreen = ({ width, height }: Screen): boolean =>
  Math.min(width, height) < SMALL_SCREEN_PX;
