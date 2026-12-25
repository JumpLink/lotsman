/**
 * *Own Working Folder* on a paired device, and a folder that somebody removed (ADR 0060, points 20 and 24). The app's own
 * `main.ts` runs here; `scripts/probes/own-folder-devices.mjs` starts it beside two paired `listen`s in throwaway homes
 * and says how to build it. `PROBE_FAR` is the home of the other device. Exits 1 on a failure.
 */
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createSessionStore } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { ownFoldersRoot, sessionsFile } from '../../src/core/paths.ts';

const env = (name: string): string => GLib.getenv(name) ?? '';
const sleep = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
let failed = false;
function check(what: string, got: unknown, want: unknown = true): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed = true;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`}`,
  );
}
async function until(what: string, holds: () => boolean, withinMs = 20_000): Promise<void> {
  for (const end = Date.now() + withinMs; Date.now() < end; await sleep(20)) if (holds()) return;
  throw new Error(`never: ${what}`);
}
function all<T extends Gtk.Widget>(root: Gtk.Widget, type: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(...(child instanceof type && child.get_mapped() ? [child] : []), ...all(child, type));
  return found;
}
const shows = (root: Gtk.Widget, text: string): boolean =>
  all(root, Gtk.Label).some((label) => label.label.includes(text));

async function shoot(window: Gtk.Window, name: string, wait = 700): Promise<void> {
  await sleep(wait);
  const prefix = env('PROBE_SHOT');
  const renderer = window.get_renderer();
  if (prefix === '' || !renderer) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const bounds = new Graphene.Rect().init(0, 0, window.get_width(), window.get_height());
  if (node) renderer.render_texture(node, bounds).save_to_png(`${prefix}-${name}.png`);
}

/** What one device wrote down. */
function deviceAt(repository: string, root: string, sessions: string) {
  const store = () => createSessionStore(sessions);
  const notes = (): { path: string; branch: string; state: string; sessions: string[] }[] =>
    existsSync(`${root}.d`)
      ? readdirSync(`${root}.d`)
          .filter((file) => file.endsWith('.json'))
          .map((file) => JSON.parse(readFileSync(join(`${root}.d`, file), 'utf8')))
      : [];
  return {
    repository,
    notes,
    heads: () => store().heads(),
    said: (id: string) => JSON.stringify(store().get(id) ?? null),
    note: (cwd: string) => notes().find(({ path }) => path === cwd),
    git: (...args: string[]): string => {
      const [, out, , code] = GLib.spawn_sync(
        repository,
        ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
        null,
        GLib.SpawnFlags.SEARCH_PATH,
        null,
      );
      if (code !== 0) throw new Error(`git ${args.join(' ')}: ${code}`);
      return new TextDecoder().decode(out ?? new Uint8Array()).trim();
    },
  };
}
const FAR_DATA = join(env('PROBE_FAR'), 'data/lotsman-devel');
const far = deviceAt(
  join(env('PROBE_FAR'), 'work/example'),
  join(FAR_DATA, 'worktrees'),
  join(FAR_DATA, 'sessions.json'),
);
const near = deviceAt(env('LOTSMAN_APP_CWD'), ownFoldersRoot(), sessionsFile());

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 30_000);
  const window = app()!.get_active_window()! as unknown as Adw.ApplicationWindow & {
    _archivedBanner: Adw.Banner;
    _split: Adw.NavigationSplitView;
    _sidebarNav: Adw.NavigationView;
  };
  const chat = (): LotsmanChat => all(window, LotsmanChat)[0]!;
  const toggle = () => all(window, Adw.SwitchRow).find((row) => row.subtitle?.includes('Git')) ?? null;
  const branch = () => all(window, Adw.EntryRow)[0] ?? null;
  const button = (label: RegExp) =>
    all(window, Gtk.Button).find((one) => label.test(one.label ?? '')) ?? null;
  const press = async (label: RegExp, withinMs = 20_000): Promise<void> => {
    await until(`the button ${label}`, () => button(label)?.sensitive === true, withinMs);
    button(label)!.emit('clicked');
  };
  const line = (text: string) => shows(window, text);
  const send = (text: string): void => check(`"${text}" is sent`, chat().send(text), 'sent');
  const folder = () => all(window, Gtk.Entry).find((one) => one.text.startsWith('/')) ?? null;
  const newChat = async (): Promise<void> => {
    window.activate_action('new-chat', null);
    await until('the new chat', () => all(window, Adw.PreferencesGroup).length > 0);
  };
  /** New Chat, the other device, and its repository. */
  const newFar = async (): Promise<void> => {
    await newChat();
    const devices = () => all(window, Adw.ComboRow).find((row) => row.title === 'Gerät');
    await until('the other device', () => devices() !== undefined, 40_000);
    devices()!.selected = 1;
    await until('the form', () => folder() !== null);
    folder()!.text = far.repository;
  };
  const alert = () =>
    window.visibleDialog instanceof Adw.AlertDialog ? (window.visibleDialog as Adw.AlertDialog) : null;
  /** The chat with this message, from the list. */
  const openListed = async (text: string): Promise<void> => {
    window._split.showContent = false;
    // From the archive's page, if that is still there.
    window._sidebarNav.pop();
    const row = () => all(window, Gtk.ListBoxRow).find((one) => one.activatable && shows(one, text));
    await until('its row in the list', () => row() !== undefined, 30_000);
    row()!.activate();
    window._split.showContent = true;
    await until('its chat', () => all(window, LotsmanChat).length > 0 && shows(chat(), text), 30_000);
  };
  /** The archived chat with this message, from the archive's page. */
  const openArchived = async (text: string): Promise<void> => {
    window.activate_action('archived', null);
    const row = () => all(window, Gtk.ListBoxRow).find((one) => one.activatable && shows(one, text));
    await until('its row in the archive', () => row() !== undefined, 30_000);
    row()!.activate();
    await until('the archived chat', () => window._archivedBanner.revealed, 30_000);
  };
  const archive = async (id: string): Promise<void> => {
    const isAway = () => far.heads().find((one) => one.id === id)?.archivedAt !== undefined;
    // Refused while it works, and what the window knows of that can be some seconds old.
    for (let time = 0; time < 20 && !isAway(); time++) {
      window.activate_action('archive', null);
      await sleep(1000);
    }
    await until('it is archived there', isAway);
  };
  const isSaved = (cwd: string) => far.note(cwd)?.state === 'saved' && !existsSync(cwd);

  await sleep(1500);
  await newFar();
  if (env('PROBE_OLDER') !== '') {
    await sleep(4000);
    check('an older Lotsman there: no switch', toggle(), null);
    await shoot(window, 'older');
    await press(/^Starten$/);
    await until('its chat', () => all(window, LotsmanChat).length > 0);
    await sleep(1000);
    send('eins');
    await until('its session', () => far.heads().length === 1, 30_000);
    check('and it runs in the folder itself', far.heads()[0]!.cwd, far.repository);
    return;
  }
  await until('the switch', () => toggle() !== null);
  check('it is there, and off', toggle()!.active, false);
  const says = toggle()!.subtitle!;
  check(
    'with what that device says: branch, fetch, setup, archive',
    ['main', 'geholt', 'Einrichtungsbefehl', 'archiviert'].map((word) => says.includes(word)),
    [true, true, true, true],
  );
  check('and not what the command is', line('sleep 3'), false);
  toggle()!.active = true;
  await until('the name', () => branch() !== null);
  check('no command to type for another device', all(window, Adw.EntryRow).length, 1);
  await shoot(window, '30-form');
  branch()!.text = 'taken';
  await press(/^Starten$/);
  await until('why not', () => line('Es gibt schon einen Branch taken'));
  check('and nothing began', [far.notes().length, all(window, LotsmanChat).length], [0, 0]);
  await shoot(window, '31-taken');
  const plain = join(env('PROBE_FAR'), 'work');
  folder()!.text = plain;
  await sleep(2000);
  check('a folder in no repository: no switch', toggle(), null);
  folder()!.text = far.repository;
  await until('the switch again', () => toggle() !== null);
  toggle()!.active = true;
  await until('the name', () => branch() !== null);

  // Somebody takes the name between Start and the first message.
  branch()!.text = 'feat/late';
  await press(/^Starten$/);
  await until('its chat', () => all(window, LotsmanChat).length > 0);
  await sleep(1000);
  far.git('branch', 'feat/late');
  send('baue das');
  await until('the message is back', () => !chat().turnRunning && chat().unsent === 'baue das', 30_000);
  check('with the reason', line('Es gibt schon einen Branch feat/late'));
  check('nothing is left there', [far.notes().length, far.heads().length], [0, 0]);
  await shoot(window, '32-late');
  await press(/^Ordner oder Branch ändern$/);
  await until('the form as it was', () => toggle()?.active === true && branch()?.text === 'feat/late');
  check('with its folder', folder()!.text, far.repository);
  branch()!.text = 'feat/far';
  await press(/^Starten$/);
  await until('its chat', () => all(window, LotsmanChat).length > 0);
  check('and the message', chat().unsent, 'baue das');
  await sleep(1000);
  chat().clearDraft();
  send('baue das');
  await until('it waits for the setup', () => line('Deine Nachricht wartet auf das Einrichten'), 30_000);
  check(
    'without the command, and without skipping it',
    [line('sleep 3'), button(/^Jetzt starten$/)],
    [false, null],
  );
  await shoot(window, '33-setup', 300);
  await until('its session', () => far.heads().length === 1 && !chat().turnRunning, 30_000);
  const { id, cwd } = far.heads()[0]!;
  check('it runs in a worktree there', [far.note(cwd)?.branch, far.note(cwd)?.sessions], ['feat/far', [id]]);
  check('set up before', readFileSync(join(cwd, 'built'), 'utf8'), 'ready\n');
  check('and none here', near.notes().length, 0);
  await shoot(window, '34-started');

  // The archive there, from here.
  writeFileSync(join(cwd, 'one'), 'staged\r\n');
  far.git('-C', cwd, 'add', 'one');
  writeFileSync(join(cwd, 'one'), 'changed later\n');
  writeFileSync(join(cwd, 'untracked'), Uint8Array.from([0, 255, 13, 10, 200]));
  const state = (): string[] => [
    far.git('-C', cwd, 'status', '--porcelain'),
    far.git('-C', cwd, 'diff', '--cached', '--binary'),
    ...['one', 'untracked'].map((file) => readFileSync(join(cwd, file)).toString('hex')),
  ];
  const before = state();
  await openListed('baue das');
  await archive(id);
  await sleep(3000);
  await openArchived('baue das');
  await until('the question about ignored files', () => line('Der Ordner bleibt, weil er Dateien'), 40_000);
  check('names the file', line('built'));
  await shoot(window, '35-asks');
  await press(/^Ordner behalten$/);
  await until('kept', () => line('weil du ihn'));
  check('and it is there', existsSync(join(cwd, 'built')));
  writeFileSync(join(cwd, '.env'), 'SECRET=synthetic\n');
  await until('another file is asked about by itself', () => line('.env'), 40_000);
  await press(/^Trotzdem entfernen$/);
  await until('it is saved and gone', () => isSaved(cwd), 30_000);
  await until('and says so', () => line('Ordner gespeichert und entfernt'), 30_000);
  await shoot(window, '36-saved');
  send('weiter');
  await until(
    'a message brings it back',
    () => existsSync(join(cwd, 'untracked')) && far.note(cwd)?.state === 'made' && !chat().turnRunning,
    40_000,
  );
  check('its agent heard of it', far.said(id).includes('gespeichert') || far.said(id).includes('echo ready'));
  check('it is on its branch', far.git('-C', cwd, 'branch', '--show-current'), 'feat/far');
  check('byte for byte, and staged what was staged', state(), before);
  await shoot(window, '37-back');

  // Somebody removes it there, while its agent rests in it.
  far.git('-C', cwd, 'reset', '-q', '--hard');
  await sleep(1500);
  GLib.spawn_command_line_sync(`rm -rf '${cwd}'`);
  await until('the chat says so', () => line('Der Ordner dieses Chats wurde entfernt'), 30_000);
  check('and that nothing was saved', line('Es wurde nichts gespeichert'));
  await shoot(window, '38-lost');
  await press(/^Ordner neu anlegen$/);
  await until('it is there again', () => existsSync(join(cwd, 'one')), 30_000);
  await until('the card goes', () => !line('Der Ordner dieses Chats wurde entfernt'));
  check(
    'with what was committed',
    [existsSync(join(cwd, 'untracked')), far.note(cwd)?.state],
    [false, 'made'],
  );
  send('noch da');
  await until(
    'the answer, after the setup',
    () => existsSync(join(cwd, 'built')) && !chat().turnRunning && far.said(id).includes('noch da'),
    40_000,
  );
  await sleep(1500);
  await shoot(window, '39-again');

  // One more there: a list with no session in it is taken for one that could not be read, and then nothing goes.
  await newFar();
  await press(/^Starten$/);
  await until('its chat', () => all(window, LotsmanChat).length > 0);
  await sleep(1000);
  send('etwas anderes');
  await until('its session', () => far.heads().length === 2 && !chat().turnRunning, 30_000);
  await openListed('baue das');

  // Deleting the first, with what is only there.
  writeFileSync(join(cwd, 'only-here'), 'x\n');
  GLib.unlink(join(cwd, 'built'));
  for (let time = 0; time < 20 && alert() === null; time++) {
    window.activate_action('delete', null);
    await sleep(1000);
  }
  await until('what goes with it', () => alert() !== null && shows(alert()!, '1 geänderte Datei'), 30_000);
  await shoot(window, '40-delete');
  alert()!.emit('response', 'delete');
  alert()!.force_close();
  await until('it goes there', () => !existsSync(cwd) && far.note(cwd) === undefined, 60_000);

  // And one of this device, in its list.
  await newChat();
  await until('the switch here', () => toggle() !== null, 30_000);
  toggle()!.active = true;
  await until('the name', () => branch() !== null);
  branch()!.text = 'feat/near';
  send('hier');
  await until('its session', () => near.heads().length === 1 && !chat().turnRunning, 30_000);
  const own = near.heads()[0]!;
  near.git('worktree', 'remove', '--force', '--force', own.cwd);
  window.activate_action('disk', null);
  const row = () => all(window, Adw.ExpanderRow).find((one) => one.title === own.label);
  await until('its row', () => row() !== undefined, 60_000);
  check('Disk Use says who did not remove it', row()!.subtitle.includes('nicht von Lotsman'));
  row()!.expanded = true;
  await sleep(500);
  const page = all(window, Gtk.ScrolledWindow).find((scroller) => row()!.is_ancestor(scroller))!;
  const [, bounds] = row()!.compute_bounds(page.get_child()!);
  page.vadjustment.value += Math.max(0, bounds.origin.y - 60);
  check('and offers no removal', button(/^Jetzt entfernen/), null);
  await shoot(window, '41-disk');
  window.visibleDialog?.force_close();
  near.git('branch', '-D', 'feat/near');
  await until('the chat says so', () => line('Der Ordner dieses Chats wurde entfernt'), 60_000);
  await press(/^Ordner neu anlegen$/);
  await until('why not', () => line('Seinen Branch gibt es nicht mehr'));
  check(
    'and offers the other ways',
    [/^Anderen Ordner/, /^Ohne die Dateien/].map((one) => button(one) !== null),
    [false, true],
  );
  // The stand-in keeps its copy of the deleted chat, and the window says so at some time.
  for (let dialog = window.visibleDialog; dialog; dialog = window.visibleDialog) {
    dialog.force_close();
    await sleep(500);
  }
  await shoot(window, '42-no-branch');
}

if (!env('XDG_DATA_HOME').startsWith(GLib.get_tmp_dir())) {
  console.log('FAIL: XDG_DATA_HOME is not a temporary directory');
  imports.system.exit(1);
}
drive()
  .catch(async (error: unknown) => {
    failed = true;
    console.log(`FAIL ${String(error)}`);
    const window = (Gio.Application.get_default() as Adw.Application | null)?.get_active_window();
    if (window) {
      console.log(
        `     labels: ${all(window, Gtk.Label)
          .map((one) => one.label)
          .join(' | ')
          .slice(-1500)
          .replaceAll('\n', ' ')}`,
      );
      await shoot(window, 'failed');
    }
  })
  .finally(() => {
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
