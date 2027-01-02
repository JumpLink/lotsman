/** The pages of `check.ts`. What they tell are numbers. */

export interface Told {
  readonly width?: number;
  readonly height?: number;
  readonly ratio?: number;
  readonly frames?: number;
  readonly touches?: number;
  readonly scrolled?: number;
  readonly tallest?: number;
  readonly lowest?: number;
  readonly letters?: number;
  readonly inSight?: boolean;
}

const STYLE = `<!doctype html><meta charset="utf-8"><style>
  body { font: 16px/1.5 system-ui; margin: 1rem; color-scheme: light dark }
  input, textarea, button { font: inherit; box-sizing: border-box; width: 100%; min-height: 44px; margin: .5rem 0 }
  td { padding: .25rem .5rem; border-bottom: 1px solid #8888 }
</style>`;

const TELL = `const tell = (data) => parent.postMessage(data, '*');`;

/** Its size at once, and how often it is drawn while it scrolls for a second. */
const MEASURE = `<script>${TELL}
  tell({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio });
  addEventListener('load', () => setTimeout(() => {
    let frames = 0;
    const began = performance.now();
    const step = (now) => {
      frames += 1;
      scrollBy(0, 12);
      if (now - began < 1000) requestAnimationFrame(step);
      else tell({ frames, width: innerWidth, height: innerHeight, ratio: devicePixelRatio });
    };
    requestAnimationFrame(step);
  }, 300));
</script>`;

const LINES = Array.from(
  { length: 60 },
  (_, i) => `<p>Line ${i + 1} of a page that is longer than the screen.</p>`,
);

export const FORM = `${STYLE}<h1>A form</h1><label>Name <input></label><label>More <textarea></textarea></label>
<button>Send</button>${LINES.join('')}${MEASURE}`;

/** As large as a page may be. */
export function table(bytes = 2 * 1024 ** 2 - 4096): string {
  const row = (i: number): string =>
    `<tr><td>${i}<td>Row number ${i} of a long table<td>${(i * 7919) % 1000}\n`;
  let html = `${STYLE}<h1>A table</h1><table>`;
  for (let i = 1; html.length < bytes; i++) html += row(i);
  return html + MEASURE;
}

/** For a finger: scroll, type into the field at the end, go back. */
export const HAND = `${STYLE}<h1>With the hand</h1>
<ol><li>Scroll down with a finger.<li>Tap the field at the end and type.<li>Go back.</ol>
${LINES.join('')}<label>Type here <input id="field" autocomplete="off"></label>
<script>${TELL}
  const field = document.getElementById('field');
  let touches = 0, scrolled = 0, last = scrollY, tallest = innerHeight, lowest = innerHeight, letters = 0, inSight = null;
  addEventListener('touchstart', () => (touches += 1), { passive: true });
  addEventListener('pointerdown', (event) => { if (event.pointerType === 'touch' && !('ontouchstart' in window)) touches += 1; });
  addEventListener('scroll', () => { scrolled += Math.abs(scrollY - last); last = scrollY; });
  addEventListener('resize', () => { tallest = Math.max(tallest, innerHeight); lowest = Math.min(lowest, innerHeight); });
  field.addEventListener('input', () => {
    letters = field.value.length;
    const { top, bottom } = field.getBoundingClientRect();
    inSight = inSight !== false && top >= 0 && bottom <= innerHeight;
  });
  setInterval(() => tell({ touches, scrolled: Math.round(scrolled), tallest, lowest, letters, ...(inSight === null ? {} : { inSight }) }), 500);
</script>`;
