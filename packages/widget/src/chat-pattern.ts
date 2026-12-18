/**
 * The quiet pattern behind the transcript (#323): small robot heads, our own line drawings, one
 * colour at a few percent opacity — the messenger look, without anyone else's artwork.
 */

/** Logical size of one tile; it repeats in both directions. */
export const PATTERN_TILE = 240;

/** Centre and rotation of each head; every one stays 20 px off the edge. */
export const ROBOT_SLOTS: readonly (readonly [number, number, number])[] = [
  [44, 40, -10],
  [132, 52, 8],
  [204, 36, 14],
  [80, 124, 6],
  [176, 128, -12],
  [36, 200, 10],
  [124, 206, -6],
  [206, 198, 4],
];

// Three faces, alternated: antenna and square eyes, round eyes and a grille, a visor.
const HEADS = [
  '<rect x="-13" y="-10" width="26" height="22" rx="5"/><path d="M0 -10 V-16"/><circle cy="-18" r="2"/><rect x="-7" y="-3" width="4" height="4"/><rect x="3" y="-3" width="4" height="4"/><path d="M-5 6 H5 M-13 0 H-17 M13 0 H17"/>',
  '<rect x="-12" y="-11" width="24" height="22" rx="8"/><circle cx="-5" cy="-2" r="3"/><circle cx="5" cy="-2" r="3"/><path d="M-5 6 V8 M0 6 V8 M5 6 V8 M-6 -11 L-9 -16 M6 -11 L9 -16"/>',
  '<rect x="-13" y="-10" width="26" height="20" rx="4"/><rect x="-9" y="-5" width="18" height="6" rx="3"/><path d="M-4 5 H4 M0 -10 V-14 M-4 -14 H4"/>',
];

/** The tile as SVG source with `color` (any CSS colour) as its one colour, at `opacity`. */
export function patternTileSvg(color: string, opacity: number): string {
  const size = PATTERN_TILE;
  const body = ROBOT_SLOTS.map(
    ([x, y, r], i) => `<g transform="translate(${x} ${y}) rotate(${r})">${HEADS[i % HEADS.length]}</g>`,
  ).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size * 2}" height="${size * 2}" viewBox="0 0 ${size} ${size}"><g fill="none" stroke="${color}" stroke-opacity="${opacity}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`;
}
