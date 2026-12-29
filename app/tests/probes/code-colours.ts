/**
 * Tool rows and code on the real `TranscriptView`: what a closed row says, what a tap opens, the colours in a light
 * and a dark window, and what they cost.
 *
 * - `LOTSMAN_PROBE_WIDTH` (820): the window, which must never get wider than that.
 * - `LOTSMAN_PROBE_SHOT`: write `<this>-light.png` and `<this>-dark.png`.
 *
 * Every label is also read back: GTK draws an empty label for markup it refuses, so its text must be the code itself.
 * Exits 1 when a case fails.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/code-colours.ts --app gjs --outfile /tmp/code.gjs.mjs
 * <werkstatt>/scripts/headless-run -- gjs -m /tmp/code.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { highlightMarkup } from '../../../packages/core/src/index.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
installWidgetCss();
const loop = new GLib.MainLoop(null, false);
const WIDTH = Number(GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '820');
const SHOT = GLib.getenv('LOTSMAN_PROBE_SHOT');
const AT = '2026-12-29T10:00:00.000Z';

const SCRIPT = [
  'cd ~/.cache/work && mkdir -p zip out; for v in 1 2; do z=$(ls zip/*$v*); python3 -I - "$z" out-$v <<\'E\'',
  'import sys, zipfile',
  'z = zipfile.ZipFile(sys.argv[1])',
  'for i in z.infolist():',
  '    print(i.filename, i.file_size)  # <name> & size',
  'E',
  'done; echo "== done"; ls -la out | tail -1',
].join('\n');
const CODE = [
  '/** Adds <T> & more. */',
  'export async function add<T extends number>(a: T, b = 2): Promise<string> {',
  '  if (a < b && b !== 0) return `sum: ${a + b}`; // a comment',
  "  throw new Error('no');",
  '}',
].join('\n');
const DIFF = '--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-const old = 1;\n+const fresh = 2;';

const view = new TranscriptView({});
const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 1000, content: view.widget });
window.present();

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
function* descendants(root: Gtk.Widget): Generator<Gtk.Widget> {
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    yield child;
    yield* descendants(child);
  }
}
const labels = (): Gtk.Label[] => [...descendants(view.widget)].filter((each) => each instanceof Gtk.Label);
const codes = (): Gtk.Label[] => labels().filter((each) => each.has_css_class('lotsman-md-code'));

let failed = 0;
function check(name: string, ok: boolean): void {
  if (!ok) failed++;
  print(`RESULT ${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

function shot(name: string): void {
  if (SHOT === null) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_native()?.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${SHOT}-${name}.png`);
}

const tool = (id: string, kind: string, title: string, rawInput: unknown) => ({
  kind: 'tool' as const,
  text: `${title} — completed`,
  at: AT,
  toolCallId: id,
  tool: { kind, title, status: 'completed', rawInput },
});

async function main(): Promise<void> {
  view.setEntries([
    { kind: 'user', text: 'Please check the files.', at: AT, prompt: true },
    tool('1', 'execute', SCRIPT, { command: SCRIPT, description: 'Check that both archives are complete' }),
    tool('2', 'execute', SCRIPT, { command: SCRIPT }),
    tool('3', 'read', 'Read a.md', { path: 'a.md', limit: 20 }),
    tool('4', 'execute', 'ls -la', { command: 'ls -la' }),
    {
      kind: 'agent',
      text: `Both are fine.\n\n\`\`\`ts\n${CODE}\n\`\`\`\n\n\`\`\`diff\n${DIFF}\n\`\`\`\n\nThat is all.`,
      at: AT,
    },
  ]);
  await pause(600);

  const buttons = [...descendants(view.widget)].filter((each) =>
    each.has_css_class('lotsman-tool-row-opens'),
  );
  const titles = labels()
    .filter((each) => each.has_css_class('lotsman-tool-title'))
    .map((each) => each.label);
  check('a call is named by its description', titles[0] === 'Check that both archives are complete');
  check(
    'no closed row holds a line break',
    titles.length === 4 && titles.every((each) => !each.includes('\n')),
  );
  check('a call whose line says it all does not open', buttons.length === 3);
  check('nothing is built behind a closed row', codes().length === 2);
  check('the code of an answer is whole', codes()[0]?.get_text() === CODE && codes()[1]?.get_text() === DIFF);

  for (const button of buttons) (button as Gtk.Button).emit('clicked');
  await pause(500);
  check('an opened row shows the whole command', codes()[0]?.get_text() === SCRIPT);
  check('and any other input as JSON', codes()[2]?.get_text() === '{\n  "path": "a.md",\n  "limit": 20\n}');
  check('the window keeps its width', window.get_width() <= WIDTH);

  const style = Adw.StyleManager.get_default();
  style.colorScheme = Adw.ColorScheme.FORCE_LIGHT;
  await pause(400);
  const drawn = codes();
  const light = drawn.map((each) => each.label);
  shot('light');
  style.colorScheme = Adw.ColorScheme.FORCE_DARK;
  await pause(400);
  shot('dark');
  const dark = drawn.map((each) => each.label);
  check(
    'the colours follow the window',
    light.every((each, i) => each !== dark[i]),
  );
  check('and the text stays', drawn[0]?.get_text() === SCRIPT);

  // A long block that grows: its end is plain until the agent pauses, and nothing is missing meanwhile.
  const lines = `${CODE}\n`.repeat(20);
  const open = '\n\n```ts\n';
  view.setStreaming(true);
  view.appendEntries([{ kind: 'agent', text: open + lines.slice(0, 3000), at: AT }]);
  await pause(600);
  view.appendEntries([{ kind: 'agent', text: lines.slice(3000), at: AT }]);
  await pause(200);
  const grown = codes().at(-1)!;
  const colours = (): number => grown.label.split('<span foreground').length;
  const early = colours();
  check('code that grows is whole at once', grown.get_text().trimEnd() === lines.trimEnd());
  await pause(600);
  check(
    'and has its colours after a pause',
    colours() > early && grown.get_text().trimEnd() === lines.trimEnd(),
  );
  view.setStreaming(false);

  window.set_content(null);
  await pause(100);
  style.colorScheme = Adw.ColorScheme.FORCE_LIGHT;
  await pause(100);
  check(
    'a chat that is not shown does no work',
    drawn.every((each, i) => each.label === dark[i]),
  );

  for (const [name, text, language] of [
    ['a command', SCRIPT, 'bash'],
    ['12 kB of TypeScript', CODE.repeat(80).slice(0, 12_000), 'ts'],
  ] as const) {
    const times: number[] = [];
    for (let i = 0; i < 12; i++) {
      const before = GLib.get_monotonic_time();
      highlightMarkup(text, language, false);
      times.push((GLib.get_monotonic_time() - before) / 1000);
    }
    const sorted = times.slice(1).sort((a, b) => a - b);
    print(`RESULT cost of ${name}: first ${times[0]!.toFixed(1)} ms, then ${sorted[5]!.toFixed(1)} ms`);
  }
}

main()
  .catch((error: unknown) => {
    failed++;
    print(`RESULT FAIL ${String(error)}`);
  })
  .finally(() => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 0, () => (loop.quit(), GLib.SOURCE_REMOVE));
  });
loop.run();
if (failed > 0) throw new Error(`${failed} failed`);
