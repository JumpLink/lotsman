/**
 * A subagent's own page in the real window (ADR 0051), with the stand-in agent: its row under its parent, its
 * transcript as it grows, its question, a message to one that has ended and to one that works, the way back,
 * and Stop. With `LOTSMAN_STANDIN_NO_RESUME=1` the agent takes no message: then the way to the chat it belongs to.
 *
 * The app's own `main.ts` runs here, so the store, the session host and the sidebar are the real ones. With
 * `lotsman listen` of the same profile running beside it, the same steps go over the host's link: both have to
 * pass. Every XDG directory must point at an empty one; the probe refuses to run on a person's.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/subagent-page.ts --app gjs --profile development --outfile /tmp/subagent-page.gjs.mjs
 * d=$(mktemp -d); export XDG_DATA_HOME=$d/data XDG_CONFIG_HOME=$d/config XDG_STATE_HOME=$d/state XDG_CACHE_HOME=$d/cache
 * PROBE_WIDTH=360 PROBE_PNG=/tmp/subagent-page LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_NEW_CHAT=1 \
 *   LOTSMAN_APP_CWD=$d LOTSMAN_STANDIN_SUBAGENTS=5000 LOTSMAN_STANDIN_DELAY_MS=60 \
 *   <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/subagent-page.gjs.mjs
 * ```
 */
import type Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';

const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
let failed = false;
const fail = (message: string): void => {
  console.log(`FAIL: ${message}`);
  failed = true;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

function all<T extends Gtk.Widget>(root: Gtk.Widget, type: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(...(child instanceof type && child.get_mapped() ? [child] : []), ...all(child, type));
  return found;
}
const labels = (root: Gtk.Widget): string[] => all(root, Gtk.Label).map((label) => label.label);
const shows = (root: Gtk.Widget, text: string): boolean => labels(root).some((label) => label.includes(text));

function shoot(window: Gtk.Window, name: string): void {
  const prefix = GLib.getenv('PROBE_PNG');
  const renderer = window.get_renderer();
  if (!prefix || !renderer) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  if (!node) return;
  const bounds = new Graphene.Rect().init(0, 0, window.get_width(), window.get_height());
  renderer.render_texture(node, bounds).save_to_png(`${prefix}-${width}-${name}.png`);
}

/** Wait until it holds; a wait that runs out is a failure and ends the probe. */
async function until(what: string, holds: () => boolean, withinMs = 6000): Promise<void> {
  for (let waited = 0; waited < withinMs; waited += 50) {
    if (holds()) return;
    await sleep(50);
  }
  throw new Error(`never: ${what}`);
}

interface Parts {
  readonly _split: Adw.NavigationSplitView;
  readonly _sidebarHost: Adw.Bin;
  readonly _chatHost: Adw.Bin;
  readonly _contentTitle: Adw.WindowTitle;
  readonly _parentButton: Gtk.Button;
}

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 15_000);
  const window = app()!.get_active_window()! as Gtk.Window & Parts;
  const { _split: split, _sidebarHost: sidebar, _chatHost: chat, _contentTitle: title } = window;
  await sleep(800);
  const rows = (): Gtk.ListBoxRow[] => all(sidebar, Gtk.ListBoxRow);
  const rowOf = (text: string) => rows().find((row) => labels(row)[0] === text);
  const buttons = (text: string): Gtk.Button[] =>
    all(chat, Gtk.Button).filter((button) => labels(button).includes(text) || button.label === text);
  const open = (row: Gtk.ListBoxRow): void => {
    (row.get_parent() as Gtk.ListBox).emit('row-activated', row);
  };
  const list = async (): Promise<void> => {
    if (split.collapsed) split.showContent = false;
    await sleep(600);
  };

  window.activate_action('win.new-chat', null);
  await sleep(500);
  const text = 'Write the notes and look for the parser';
  const entry = all(chat, Gtk.TextView)[0];
  if (!entry) throw new Error('no entry');
  entry.buffer.text = text;
  await sleep(200);
  const send = all(chat, Gtk.Button).find((button) => button.tooltipText?.startsWith('Send'));
  if (!send) throw new Error('no Send');
  send.emit('clicked');

  await until('the subagents work', () => shows(chat, '2 tasks running'));
  await list();
  await until('the parent counts them', () => rows().some((row) => shows(row, '2 sub-sessions running')));
  if (rowOf('Write the notes')) fail('a subagent has a row before its parent is opened up');
  const parent = rows().find((row) => shows(row, 'sub-sessions running'))!;
  shoot(window, '1-folded');
  all(parent, Gtk.ToggleButton)[0]!.active = true;
  await until('its row', () => rowOf('Write the notes') !== undefined);
  if (!shows(rowOf('Write the notes')!, 'Subagent')) fail('the row does not say that it is a subagent');
  await sleep(1500);
  shoot(window, '2-unfolded');

  open(rowOf('Write the notes')!);
  await until('its transcript', () => shows(chat, 'I read the notes first'));
  if (!split.showContent) fail('the page did not come forward');
  if (title.title !== 'Write the notes') fail(`the page is called ${title.title}`);
  if (!title.subtitle.startsWith('Subagent of ')) fail(`the header says ${title.subtitle}`);
  if (!window._parentButton.get_mapped()) fail('no way back');
  const editable = () => all(chat, Gtk.TextView).find((view) => view.editable);
  if (shows(chat, 'Manual')) fail('it offers a permission mode');
  if (GLib.getenv('LOTSMAN_STANDIN_NO_RESUME')) {
    if (!shows(chat, 'The agent runs this subagent by itself.')) fail('the entry does not say why it is off');
    if (editable()) fail('the entry takes text');
    await sleep(300);
    shoot(window, 'r1-read-only');
    buttons('Write to its chat instead')[0]!.emit('clicked');
    await until('the parent’s entry', () => editable() !== undefined);
    await sleep(500);
    const draft = editable()!.buffer.text;
    if (draft !== 'Tell the subagent “Write the notes”: ') fail(`the entry holds ${JSON.stringify(draft)}`);
    if (window._parentButton.get_mapped()) fail('it is not the parent');
    shoot(window, 'r2-parent');
    return;
  }
  await until('the entry takes text', () => editable() !== undefined, 2000);
  if (shows(chat, 'You can only read along.')) fail('it says that nothing can be written');
  if (buttons('Write to its chat instead').length > 0) fail('it offers the chat although it takes a message');
  if (!shows(chat, 'Report what you find.')) fail('the page does not begin with the task');
  await sleep(300);
  shoot(window, '3-page');

  await until('its question', () => buttons('Allow').length > 0, 8000);
  await sleep(300);
  if (shows(chat, 'Another conversation is waiting')) fail('the banner says again what is on screen');
  shoot(window, '4-asked');
  buttons('Allow')[0]!.emit('clicked');
  await until('its end', () => shows(chat, 'The notes are written.') && shows(chat, 'Subagent finished'));
  await sleep(300);
  shoot(window, '5-ended');

  const button = (label: string) =>
    all(chat, Gtk.Button).find((one) => one.tooltipText?.startsWith(label) && one.sensitive);
  const write = async (message: string): Promise<void> => {
    editable()!.buffer.text = message;
    await sleep(200);
    button('Send')!.emit('clicked');
  };
  const times = (what: string) => labels(chat).filter((label) => label.includes(what)).length;
  await write('And the blue ones?');
  await until('it works again', () => button('Stop') !== undefined, 2000);
  await sleep(150);
  shoot(window, '5a-written');
  await until('its answer', () => shows(chat, 'You wrote: And the blue ones?'));
  await until('its second end', () => times('Subagent finished') === 2);
  if (times('You wrote: And the blue ones?') !== 1) fail('its answer stands there twice');
  if (editable()!.buffer.text !== '') fail('the entry keeps what was sent');
  await sleep(300);
  shoot(window, '5b-answered');

  window._parentButton.emit('clicked');
  await until(
    'the parent again',
    () => !window._parentButton.get_mapped() && title.title !== 'Write the notes',
  );
  await sleep(500);
  if (buttons('Allow').length > 0) fail('the question is still open in the parent');
  const strip = all(chat, Gtk.Expander).find((one) => shows(one, 'running'));
  if (!strip) throw new Error('the other one does not run');
  strip.expanded = true;
  await sleep(500);
  shoot(window, '6-parent');
  buttons('Look for the parser')[0]!.emit('clicked');
  await until('the other page', () => shows(chat, 'I look for the parser in the sources.'));
  // Over a host the lines come from the store and the state a moment later.
  const stop = () => all(chat, Gtk.Button).find((button) => button.tooltipText?.startsWith('Stop'));
  await until('Stop', () => stop()?.sensitive === true, 2000);
  // It waits behind the work like in a chat; "Send now" puts it in, without a stop.
  const page = all<Gtk.Widget>(chat, Gtk.Widget as never).find(
    (one) => 'openSessionId' in one,
  ) as unknown as {
    send(text: string): string;
  };
  if (page.send('Look in the tests too') !== 'queued') fail('it does not wait behind the work');
  await until('Send now', () => button('Send the queued') !== undefined, 2000);
  await sleep(150);
  shoot(window, '6a-waits');
  button('Send the queued')!.emit('clicked');
  await until('its answer in the work', () => shows(chat, 'You wrote: Look in the tests too'));
  if (times('You wrote: Look in the tests too') !== 1) fail('the answer in the work stands there twice');
  if (shows(chat, 'Subagent stopped')) fail('the message stopped it');
  await sleep(300);
  shoot(window, '6b-joined');
  await until('Stop again', () => stop()?.sensitive === true, 2000);
  stop()!.emit('clicked');
  await until('it stopped', () => shows(chat, 'Subagent stopped'));
  if (!editable()) fail('the entry is off after the end');
  await sleep(300);
  shoot(window, '7-stopped');
  await list();
  await until('no row works any more', () => !rows().some((row) => shows(row, 'running')));
  shoot(window, '8-quiet');
  if (window.get_width() > width) fail(`the window grew to ${window.get_width()} px`);
}

if (!GLib.getenv('XDG_DATA_HOME')?.startsWith(GLib.get_tmp_dir())) {
  console.log('FAIL: XDG_DATA_HOME is not a temporary directory');
  imports.system.exit(1);
}
drive()
  .catch((error: unknown) => {
    const window = (Gio.Application.get_default() as Adw.Application | null)?.get_active_window();
    if (window) shoot(window, 'failed');
    fail(String(error));
  })
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK: read, answered, written to, left and stopped (${width} px)`);
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
