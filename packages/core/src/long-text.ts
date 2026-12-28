/** From here on a message is long: laying its text out is what a frame costs, not drawing it. */
const LONG_TEXT = 1_500;
/** A line this long wraps or nearly fills the column, on a phone and in a wide window. */
const FULL_LINE = 60;

/**
 * Whether a bubble takes the column's whole width instead of its text's own. Asking GTK for a wrapping
 * label's own width makes it lay the whole text out again and again to search for it: 88 to 130 ms for 5,000
 * characters and 400 ms for 20,000, against 18 and 50 ms at a given width. Every new layout of the chat pays it.
 */
export function takesFullWidth(text: string): boolean {
  return text.length > LONG_TEXT && text.split('\n').some((line) => line.length > FULL_LINE);
}
