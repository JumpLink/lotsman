/**
 * *Own Working Folder* where `lotsman listen` holds the sessions and the window only views them (ADR 0060). The
 * app's own `main.ts` runs here; `scripts/probes/own-folder-listen.mjs` starts it beside a real `listen` in a
 * throwaway home, says how to build it, and looks at what the service did. With `PROBE_CHILD=1` agents ask for one
 * for a session below them; with `PROBE_SETUP=1` the person's setup command runs in it; with `PROBE_SAVE=1` it is saved,
 * removed and brought back. Exits 1 on a failure.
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
import { ownFoldersRoot, sessionsFile, settingsFile } from '../../src/core/paths.ts';

const env = (name: string): string => GLib.getenv(name) ?? '';
const repository = env('LOTSMAN_APP_CWD');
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

const notesDir = `${ownFoldersRoot()}.d`;
const notes = (): { path: string; branch: string; state: string; sessions: string[] }[] =>
  existsSync(notesDir)
    ? readdirSync(notesDir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => JSON.parse(readFileSync(join(notesDir, file), 'utf8')))
    : [];
const heads = () => createSessionStore(sessionsFile()).heads();

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 30_000);
  const window = app()!.get_active_window()! as unknown as Adw.ApplicationWindow & {
    _chatHost: Adw.Bin;
    _archivedBanner: Adw.Banner;
  };
  const chat = (): LotsmanChat => all(window._chatHost, LotsmanChat)[0]!;
  const toggle = () =>
    all(window._chatHost, Adw.SwitchRow).find((row) => row.subtitle?.includes('Git')) ?? null;
  const name = () => all(window._chatHost, Adw.EntryRow)[0] ?? null;
  const setup = () => all(window._chatHost, Adw.EntryRow)[1] ?? null;
  const newChat = async (): Promise<void> => {
    window.activate_action('new-chat', null);
    await until('the new chat', () => all(window._chatHost, Adw.PreferencesGroup).length > 0);
  };
  const send = (text: string): void => check(`"${text}" is sent`, chat().send(text), 'sent');

  await sleep(1500);
  if (env('PROBE_CHILD') === '1') {
    /** A new chat whose agent asks for a session with `worktree`; what it was told, once that is there. */
    const parent = async (text: string, worktree: object, cwd = repository): Promise<() => string> => {
      const settings = { agent: 'opencode', mode: 'manual', cwd, worktree };
      const known = new Set(heads().map(({ id }) => id));
      writeFileSync(
        env('PROBE_TOOL'),
        `lotsman_session_start ${JSON.stringify({ settings, prompt: `Kind von ${text}` })}`,
      );
      await newChat();
      send(text);
      await until('its session', () => heads().some(({ id, parent }) => !known.has(id) && !parent));
      const { id } = heads().find((one) => !known.has(one.id) && !one.parent)!;
      return () => JSON.stringify(createSessionStore(sessionsFile()).get(id) ?? null);
    };
    const childOn = (branch: string) => {
      const note = notes().find((one) => one.branch === branch);
      const head = heads().find(({ id }) => id === note?.sessions[0]);
      return note && head?.parent ? { note, head } : null;
    };
    const first = await parent('eins', { branch: 'feat/child', from: 'taken' });
    await until('the agent has its answer', () => first().includes('Its worktree is'), 30_000);
    const { note, head } = childOn('feat/child')!;
    check('the session below runs in its worktree', head.cwd, note.path);
    check('with the files', existsSync(join(note.path, 'one')));
    check('and the setup command ran before', readFileSync(join(note.path, 'built'), 'utf8'), 'done\n');
    check('the answer names path and branch', first().includes(`${note.path}, on branch feat/child`));

    const second = await parent('zwei', { branch: 'taken' });
    await until('the refusal', () => second().includes('already is a branch'), 30_000);
    check('a name that is taken starts nothing', [notes().length, heads().length], [1, 3]);

    // From now on the person is asked.
    const file = settingsFile();
    const settings = JSON.parse(readFileSync(file, 'utf8')) as { mainSession: { default: object } };
    Object.assign(settings.mainSession.default, { askBeforeStart: true });
    writeFileSync(file, JSON.stringify(settings));
    const third = await parent('drei', { branch: 'feat/asked', from: 'HEAD' });
    await until('the card', () => name()?.text === 'feat/asked', 30_000);
    check('with the switch on', toggle()!.active);
    check(
      'its folder is the repository, and nothing more is said',
      toggle()!.subtitle!.includes('.git'),
      false,
    );
    check('and nothing made yet', [notes().length, heads().length], [1, 4]);
    await shoot(window, '5-asked');
    send(chat().unsent);
    await until('its session after the yes', () => childOn('feat/asked') !== null, 30_000);
    check('it runs there', childOn('feat/asked')!.head.cwd, childOn('feat/asked')!.note.path);
    check('the agent was told where to look', third().includes('lotsman_sessions_list then names'));

    await parent('vier', { branch: 'feat/out' }, join(repository, 'planted'));
    await until('the card', () => name()?.text === 'feat/out', 30_000);
    check('a repository elsewhere is named on it', toggle()!.subtitle!.includes('other.git'));
    check('and nothing is made of it', notes().length, 2);
    await shoot(window, '6-elsewhere');
    return;
  }
  if (env('PROBE_SAVE') === '1' || env('PROBE_ARCHIVE') === '1') {
    const git = (cwd: string, ...args: string[]): string => {
      const [, out, , code] = GLib.spawn_sync(
        cwd,
        ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
        null,
        GLib.SpawnFlags.SEARCH_PATH,
        null,
      );
      if (code !== 0) throw new Error(`git ${args.join(' ')}: ${code}`);
      return new TextDecoder().decode(out ?? new Uint8Array()).trim();
    };
    const button = (label: RegExp) =>
      all(window, Gtk.Button).find((one) => label.test(one.label ?? '') && one.get_mapped()) ?? null;
    const alert = () =>
      window.visibleDialog instanceof Adw.AlertDialog ? (window.visibleDialog as Adw.AlertDialog) : null;
    const dialog = async (): Promise<Adw.AlertDialog> => {
      await until('the question', () => alert() !== null, 30_000);
      return alert()!;
    };
    const answer = async (response: string): Promise<void> => {
      const ask = await dialog();
      ask.emit('response', response);
      ask.force_close();
      await sleep(400);
    };
    const row = (title: string) => all(window, Adw.ExpanderRow).find((one) => one.title === title) ?? null;
    /** Scrolls until it is near the top. */
    const reveal = (one: Gtk.Widget): void => {
      const page = all(window, Gtk.ScrolledWindow).find((scroller) => one.is_ancestor(scroller))!;
      const [, bounds] = one.compute_bounds(page.get_child()!);
      page.vadjustment.value += Math.max(0, bounds.origin.y - 60);
    };
    /** *Disk Use* on the row of the chat `title`, opened. */
    const openDisk = async (title: string): Promise<Adw.ExpanderRow> => {
      window.visibleDialog?.force_close();
      // The one that closes is still on the screen for a moment, with the same rows.
      await until('no dialog', () => all(window, Adw.ExpanderRow).length === 0);
      window.activate_action('disk', null);
      await until(`the folder of “${title}”`, () => row(title) !== null, 60_000);
      row(title)!.expanded = true;
      await sleep(500);
      const one = row(title)!;
      reveal(one);
      return one;
    };
    const remove = () => button(/^Jetzt entfernen/);
    /** What keeps it can be another program on this computer that is there for a moment, so it looks more than once. */
    const openRemovable = async (title: string): Promise<void> => {
      for (let time = 0; time < 10; time++) {
        const { subtitle } = await openDisk(title);
        if (remove() !== null) return;
        console.log(`     not yet: ${subtitle}`);
        await sleep(2000);
      }
      throw new Error('never: Remove Now');
    };
    const chatIn = async (text: string, branch: string): Promise<string> => {
      const known = new Set(heads().map(({ id }) => id));
      await newChat();
      await until('the switch', () => toggle() !== null);
      toggle()!.active = true;
      await until('the name', () => name() !== null);
      name()!.text = branch;
      send(text);
      await until(
        'its session',
        () => heads().some(({ id }) => !known.has(id)) && !chat().turnRunning,
        30_000,
      );
      return heads().find(({ id }) => !known.has(id))!.id;
    };
    const agents = () => readFileSync(env('PROBE_AGENTS'), 'utf8').trim().split('\n');
    const cwdOf = (id: string) => heads().find((one) => one.id === id)!.cwd;
    const titleOf = (id: string) => heads().find((one) => one.id === id)!.label;
    const noteOf = (cwd: string) => notes().find(({ path }) => path === cwd)!;
    const said = (id: string) => JSON.stringify(createSessionStore(sessionsFile()).get(id));
    const press = async (label: RegExp): Promise<void> => {
      await until(`the button ${label}`, () => button(label)?.sensitive === true);
      button(label)!.emit('clicked');
    };

    if (env('PROBE_ARCHIVE') === '1') {
      const line = (text: string) => shows(window, text);
      const isSaved = (cwd: string) => noteOf(cwd)?.state === 'saved' && !existsSync(cwd);
      const openChat = async (id: string): Promise<void> => {
        const title = titleOf(id);
        const open = all(await openDisk(title), Adw.ActionRow).filter((one) => one.title === title);
        open.at(-1)!.emit('activated');
        await until(
          'the archived chat',
          () => window._archivedBanner.revealed && chat().openSessionId === id,
        );
      };
      const archive = async (id: string): Promise<void> => {
        // The window hears within two seconds that a message brought it back.
        await until('it is in the list', () => !window._archivedBanner.revealed);
        const isAway = () => heads().find((one) => one.id === id)?.archivedAt !== undefined;
        // Refused while it works, and what the window knows of that can be two seconds old as well.
        for (let time = 0; time < 10 && !isAway(); time++) {
          window.activate_action('archive', null);
          await sleep(700);
        }
        await until('it is archived', isAway);
      };
      const bytes = (cwd: string) => {
        const [, out] = GLib.spawn_command_line_sync(
          `sh -c "cd '${cwd}' && find . -path ./.git -prune -o ! -type d -printf '%p %m %l\\n' -exec sha256sum {} + 2>&1 | sort; git ls-files -s; git status --porcelain=v1; git rev-parse HEAD; git branch --show-current"`,
        );
        return new TextDecoder().decode(out!);
      };

      await newChat();
      await until('the switch', () => toggle() !== null);
      toggle()!.active = true;
      await until('the name', () => name() !== null);
      check('the switch says that it goes with the archive', toggle()!.subtitle!.includes('archiviert'));
      reveal(toggle()!);
      await sleep(300);
      await shoot(window, '20-switch');

      // Its parent ends it over the real `lotsman mcp`; its day is 48 seconds, and the rest happens meanwhile.
      const settings = {
        agent: 'opencode',
        mode: 'manual',
        cwd: repository,
        worktree: { branch: 'feat/below' },
      };
      const known = new Set(heads().map(({ id }) => id));
      writeFileSync(
        env('PROBE_TOOL'),
        `lotsman_session_start ${JSON.stringify({ settings, prompt: 'Kind' })}`,
      );
      await newChat();
      send('Eltern');
      await until('the session below', () => heads().some(({ parent }) => parent !== undefined), 30_000);
      const below = heads().find(({ parent }) => parent !== undefined)!;
      const parent = heads().find((one) => !known.has(one.id) && one.id !== below.id)!;
      await until(
        'both are quiet',
        () => !chat().turnRunning && existsSync(join(below.cwd, 'built')),
        30_000,
      );
      await sleep(1000);
      GLib.unlink(join(below.cwd, 'built'));
      GLib.spawn_command_line_sync(`sh -c "kill ${agents()[0]} 2>/dev/null || :"`);
      await sleep(1500);
      writeFileSync(env('PROBE_TOOL'), `lotsman_session_stop ${JSON.stringify({ id: below.id, end: true })}`);
      send('beende es');
      const endOf = () => (noteOf(below.cwd) as { ended?: Record<string, number> }).ended?.[below.id];
      await until('the end is written down', () => endOf() !== undefined, 30_000);
      const endedAt = Date.now();
      check('it belongs to its parent', below.parent, parent.id);

      const id = await chatIn('eins', 'feat/a');
      const cwd = cwdOf(id);
      GLib.unlink(join(cwd, 'built'));
      writeFileSync(join(cwd, 'own'), 'committed\n');
      git(cwd, 'add', 'own');
      git(cwd, 'commit', '-qm', 'own work');
      writeFileSync(join(cwd, 'one'), 'staged\n');
      git(cwd, 'add', 'one');
      writeFileSync(join(cwd, 'one'), 'changed\r\n');
      writeFileSync(join(cwd, 'untracked'), new Uint8Array([0, 255, 13, 10, 200]));
      GLib.spawn_command_line_sync(`sh -c "cd '${cwd}' && ln -s nowhere link && chmod +x own && rm a.big"`);
      const before = bytes(cwd);
      await archive(id);
      await until('it is saved and gone', () => isSaved(cwd), 40_000);
      check('git knows nothing of it any more', git(repository, 'worktree', 'list').includes(cwd), false);
      await openChat(id);
      await until('the line under the banner', () => line('Ordner gespeichert und entfernt'));
      check('opening it changes nothing', [existsSync(cwd), chat().turnRunning], [false, false]);
      await shoot(window, '21-archived');
      send('weiter');
      await until(
        'it is back',
        () => existsSync(join(cwd, 'untracked')) && noteOf(cwd).state === 'made',
        30_000,
      );
      await until('the answer', () => !chat().turnRunning && existsSync(join(cwd, 'built')), 30_000);
      GLib.unlink(join(cwd, 'built'));
      check('the same, byte for byte', bytes(cwd), before);
      check('and out of the archive', heads().find((one) => one.id === id)!.archivedAt ?? null, null);
      check('the agent heard of it', said(id).includes('echo done'));
      await until('the line is gone', () => !line('Ordner gespeichert und entfernt'));
      await shoot(window, '22-back');

      // The question under the banner.
      writeFileSync(join(cwd, '.env'), 'SECRET=changed\n');
      await archive(id);
      await sleep(5000);
      await openChat(id);
      await until('the question', () => line('Der Ordner bleibt, weil er Dateien'), 30_000);
      check('it names the file', line('.env'));
      check('and nothing went', existsSync(join(cwd, '.env')));
      await shoot(window, '23-asks');
      await press(/^Ordner behalten$/);
      await until('kept', () => line('weil du ihn'));
      await shoot(window, '24-kept');
      await sleep(5000);
      check('and not asked again', [line('weil du ihn'), existsSync(cwd)], [true, true]);
      writeFileSync(join(cwd, 'built'), 'by hand\n');
      await until('another file is another question', () => line('built'), 20_000);
      await press(/^Trotzdem entfernen$/);
      await until('then it goes', () => isSaved(cwd), 30_000);
      await until('and says so', () => line('Ordner gespeichert und entfernt'));

      // A message while it cannot come back.
      GLib.rename(repository, `${repository}-moved`);
      send('kommt nicht an');
      await until(
        'the card says why',
        () => button(/Repository wählen/) !== null && !chat().turnRunning,
        30_000,
      );
      check('the message is still there', shows(window._chatHost, 'kommt nicht an'));
      await shoot(window, '25-stuck');
      GLib.rename(`${repository}-moved`, repository);
      await press(/Erneut versuchen/);
      await until(
        'and goes out once it is back',
        () => existsSync(join(cwd, 'built')) && !chat().turnRunning,
        30_000,
      );
      check('the message was sent once', said(id).split('"kommt nicht an"').length, 2);

      // Deleting it with its saved state.
      GLib.unlink(join(cwd, 'built'));
      await archive(id);
      await until('it is gone again', () => isSaved(cwd), 40_000);
      await openChat(id);
      window.activate_action('delete', null);
      const gone = await dialog();
      await until(
        'what goes with it',
        () => shows(gone, 'gespeicherter Arbeitsordner wird mitgelöscht'),
        30_000,
      );
      await shoot(window, '26-delete');
      await answer('delete');
      await until('nothing of it is left', () => noteOf(cwd) === undefined, 20_000);
      check(
        'nor its bundle',
        readdirSync(notesDir).filter((file) => file.endsWith('.bundle')),
        [],
      );

      // And one whose folder is there.
      const other = await chatIn('zwei', 'feat/b');
      const there = cwdOf(other);
      GLib.unlink(join(there, 'built'));
      writeFileSync(join(there, 'only-here'), 'x\n');
      window.activate_action('delete', null);
      const both = await dialog();
      await until('what is only there', () => shows(both, 'Nur dort gibt es: 1 geänderte Datei'), 30_000);
      await shoot(window, '27-delete-changes');
      await answer('delete');
      await until('it goes by the rules', () => !existsSync(there) && noteOf(there) === undefined, 40_000);

      await until('the session that was ended loses its folder', () => isSaved(below.cwd), 90_000);
      console.log(`     ${Math.round((Date.now() - endedAt) / 1000)} s after its end`);
      check('not before its day was over', Date.now() - endedAt > 47_000);
      window.visibleDialog?.force_close();
      await sleep(500);
      window.application!.activate_action('preferences', null);
      const row = () =>
        all(window, Adw.SwitchRow).find((one) => one.title === 'Arbeitsordner archivierter Chats entfernen');
      await until('the setting', () => row() !== undefined);
      check('it is on unless the person turns it off', row()!.active);
      reveal(row()!);
      await sleep(500);
      await shoot(window, '28-preferences');
      return;
    }
    const id = await chatIn('eins', 'feat/a');
    const cwd = cwdOf(id);
    writeFileSync(join(cwd, 'own'), 'committed\n');
    git(cwd, 'add', 'own');
    git(cwd, 'commit', '-qm', 'own work');
    writeFileSync(join(cwd, 'one'), 'staged\n');
    git(cwd, 'add', 'one');
    writeFileSync(join(cwd, 'one'), 'changed\n');
    writeFileSync(join(cwd, 'untracked'), 'new\n');
    const state = () => [
      git(cwd, 'status', '--porcelain=v1'),
      git(cwd, 'show', ':one'),
      ...['one', 'own', 'untracked', 'newest'].map((file) => readFileSync(join(cwd, file), 'utf8')),
      git(cwd, 'log', '-1', '--format=%H'),
    ];
    const before = state();

    const working = await openDisk(titleOf(id));
    check('its agent runs, so it stays', [remove(), working.subtitle.includes('Sitzung')], [null, true]);
    await shoot(window, '12-stays');
    window.visibleDialog?.force_close();
    window.activate_action('new-chat', null);
    const endAgents = async (): Promise<void> => {
      // What Lotsman does by itself after a while without work.
      for (const pid of agents()) GLib.spawn_command_line_sync(`sh -c "kill ${pid} 2>/dev/null || :"`);
      await until('no agent runs', () => agents().every((pid) => !existsSync(`/proc/${pid}`)));
      await sleep(1500);
    };
    await endAgents();

    // The one it got from `.worktreeinclude` is as it came; one that was changed is asked about.
    writeFileSync(join(cwd, '.env'), 'SECRET=changed\n');
    await openRemovable(titleOf(id));
    await shoot(window, '13-remove-now');
    remove()!.emit('clicked');
    check('the question names the ignored file', (await dialog()).body.includes('\n.env\n'));
    await shoot(window, '14-ignored');
    await answer('keep');
    check('no answer keeps it', [existsSync(join(cwd, '.env')), noteOf(cwd).state], [true, 'made']);
    writeFileSync(join(cwd, '.env'), 'SECRET=synthetic\n');
    // What the setup command made here has no name every build uses, so it is asked about like any other.
    GLib.unlink(join(cwd, 'built'));
    await openRemovable(titleOf(id));
    remove()!.emit('clicked');
    check('unchanged, it is no question', (await dialog()).body.includes('.env'), false);
    await shoot(window, '15-question');
    await answer('remove');
    await until('it is saved and gone', () => noteOf(cwd).state === 'saved' && !existsSync(cwd), 30_000);
    check('git knows nothing of it any more', git(repository, 'worktree', 'list').includes(cwd), false);
    await openDisk(titleOf(id));
    await shoot(window, '16-saved');
    window.visibleDialog?.force_close();

    // The branch moves on meanwhile, and the repository goes somewhere else.
    git(repository, 'branch', '-f', 'feat/a', 'main');
    // The head of the group that opens has the same title.
    const open = all(await openDisk(titleOf(id)), Adw.ActionRow)
      .filter((one) => one.title === titleOf(id))
      .at(-1)!;
    open.emit('activated');
    await until('the card', () => shows(window._chatHost, 'gespeichert und entfernt'));
    await shoot(window, '17-card');
    GLib.rename(repository, `${repository}-moved`);
    await press(/zurückholen/);
    await until('it says why not', () => button(/Repository wählen/) !== null, 30_000);
    check('and offers to go on without', button(/Ohne die Dateien/) !== null);
    await shoot(window, '18-stuck');
    // Gone on without, in an empty folder, what was saved is still there, and comes when that folder has moved.
    await press(/Ohne die Dateien/);
    await until(
      'an empty folder',
      () => existsSync(cwd) && !shows(window._chatHost, 'gespeichert und entfernt'),
    );
    const replaced = await openDisk(titleOf(id));
    check('the list says what is at its place', replaced.subtitle.includes('ein anderer Ordner'));
    check('and what was saved is still there', noteOf(cwd).state, 'saved');
    await shoot(window, '18b-without');
    window.visibleDialog?.force_close();
    GLib.rename(cwd, `${repository}-aside`);
    await press(/zurückholen/);
    await until('it says why not again', () => button(/Repository wählen/) !== null, 30_000);
    GLib.rename(`${repository}-moved`, repository);
    await press(/Erneut versuchen/);
    await until(
      'it is back',
      () => existsSync(join(cwd, 'untracked')) && noteOf(cwd).state === 'made',
      30_000,
    );
    const [status, ...rest] = state();
    check('as it was', [status, ...rest], before);
    check('beside the branch that moved on', git(cwd, 'branch', '--show-current'), 'feat/a-restored');
    await until('the card goes', () => !shows(window._chatHost, 'gespeichert und entfernt'));
    check('nothing went out by itself', chat().turnRunning, false);
    send('weiter');
    await until('the answer', () => !chat().turnRunning && existsSync(join(cwd, 'built')), 30_000);
    check('the setup command ran again', said(id).includes('echo done'));
    check('and the ignored file came along', readFileSync(join(cwd, '.env'), 'utf8'), 'SECRET=synthetic\n');
    await shoot(window, '19-back');

    const large = await chatIn('groß', 'feat/large');
    const there = cwdOf(large);
    for (let at = 0; at < 3000; at += 1) writeFileSync(join(there, `f${at}`), `${at}\n`.repeat(400));
    window.activate_action('new-chat', null);
    await endAgents();
    await openRemovable(titleOf(large));
    remove()!.emit('clicked');
    await dialog();
    console.log(`SAVING ${there.split('/').at(-2)}`);
    await answer('remove');
    await sleep(30_000);
    return;
  }
  if (env('PROBE_SETUP') === '1') {
    const pids = () => readFileSync(env('PROBE_SETUPS'), 'utf8').trim().split('\n');
    const count = () => (existsSync(env('PROBE_SETUPS')) ? pids().length : 0);
    const slow = `echo $$ >> '${env('PROBE_SETUPS')}'; echo building; sleep 4; echo done | tee built`;
    const waits = () => shows(window._chatHost, 'echo building');
    const stored = () =>
      (existsSync(settingsFile()) ? JSON.parse(readFileSync(settingsFile(), 'utf8')) : {}) as {
        folderSetup?: object;
      };
    await newChat();
    await until('the switch', () => toggle() !== null);
    toggle()!.active = true;
    await until('the setup command', () => setup() !== null);
    check('there is none at first', setup()!.text, '');
    setup()!.text = slow;
    check('typing alone stores nothing', stored().folderSetup ?? null, null);
    await shoot(window, '7-card');
    send('eins');
    await until('it runs', () => waits() && count() === 1);
    check('the settings have it, by repository', stored().folderSetup, { [join(repository, '.git')]: slow });
    check('no agent runs yet', [chat().snapshot.agentProcess, heads().length], [null, 0]);
    await shoot(window, '8-waiting', 300);
    chat().stop();
    await until('Stop gives the message back', () => !chat().turnRunning && chat().unsent === 'eins');
    check('and nothing of the setup runs', existsSync(`/proc/${pids()[0]}`), false);

    chat().clearDraft();
    send('zwei');
    await until('it runs again', () => waits() && count() === 2);
    const start = all(window._chatHost, Gtk.Button).find((button) => button.label === env('PROBE_START'))!;
    start.emit('clicked');
    await until('its session', () => heads().length === 1 && !chat().turnRunning);
    const { cwd, id } = heads()[0]!;
    check('Start Now does not wait', [existsSync(join(cwd, 'built')), waits()], [false, false]);
    check('it is there with the newest', existsSync(join(cwd, 'newest')));
    check('and the ignored file', readFileSync(join(cwd, '.env'), 'utf8'), 'SECRET=synthetic\n');
    const said = () => JSON.stringify(createSessionStore(sessionsFile()).get(id));
    await until('the setup is over', () => existsSync(join(cwd, 'built')) && said().includes('$ echo $$'));
    check('no content of it is said', said().includes('SECRET'), false);
    await shoot(window, '9-ready');

    await newChat();
    await until('the setup command', () => setup() !== null);
    check('the next one has it filled in', setup()!.text, slow);
    setup()!.text = `echo $$ >> '${env('PROBE_SETUPS')}'; echo 'no such package' >&2; exit 3`;
    send('drei');
    await until('its session', () => heads().length === 2 && !chat().turnRunning, 30_000);
    check('a failed one does not keep the message', shows(window._chatHost, '3'));
    await shoot(window, '10-failed');

    const page = await (async () => {
      app()!.activate_action('preferences', null);
      const row = () =>
        all(window, Adw.EntryRow).find((one) => one.title.endsWith('work/example') && one.get_mapped());
      await until('the command in Preferences', () => row() !== undefined);
      return row()!;
    })();
    page.grab_focus();
    await shoot(window, '11-preferences', 900);
    page.text = 'true';
    page.emit('apply');
    check('Preferences change it', stored().folderSetup, { [join(repository, '.git')]: 'true' });
    return;
  }
  await newChat();
  if (env('PROBE_OLDER') !== '') {
    await sleep(4000);
    check('an older host: no switch', toggle(), null);
    await shoot(window, 'older');
    send('eins');
    await until('its session', () => heads().length === 1 && !chat().turnRunning);
    check('and it runs in the folder itself', heads()[0]!.cwd, repository);
    return;
  }
  await until('the switch', () => toggle() !== null);
  check('the switch is there, and off', toggle()!.active, false);
  toggle()!.active = true;
  await until('the name', () => name() !== null);
  name()!.text = 'taken';
  await shoot(window, '1-on');
  send('zwei');
  await until('the message is back', () => chat().unsent === 'zwei');
  await until('the card is back', () => name() !== null);
  check('with the name', name()!.text, 'taken');
  check('and the reason', shows(window._chatHost, 'taken'));
  check('nothing is left of it', [notes().length, heads().length], [0, 0]);
  await shoot(window, '2-refused');

  // The checkout takes some seconds here.
  chat().clearDraft();
  name()!.text = 'feat/slow';
  send('drei');
  await until('the service begins', () => notes()[0]?.state === 'making');
  await until('and the window says so', () => shows(window._chatHost, env('PROBE_MAKING')));
  await shoot(window, '3-making', 300);
  const stopping = Date.now();
  chat().stop();
  await until('Stop gives the message back', () => !chat().turnRunning && chat().unsent === 'drei');
  console.log(`     stopped after ${Date.now() - stopping} ms`);
  await until('and nothing is left', () => notes().length === 0);
  check('no session came about', heads().length, 0);

  await until('the card is back', () => name() !== null);
  chat().clearDraft();
  send('vier');
  await until('its session', () => heads().length === 1 && !chat().turnRunning);
  const { cwd, id } = heads()[0]!;
  check('it runs in a worktree of its own', cwd.startsWith(`${ownFoldersRoot()}/`));
  check('written down as its', [notes()[0]!.path, notes()[0]!.sessions], [cwd, [id]]);
  check('with the files', existsSync(join(cwd, 'one')));
  await shoot(window, '4-started');
  window.activate_action('open-folder', null);
  await until('the file manager', () => existsSync(env('PROBE_OPENED')));
  check('Open Folder shows it', readFileSync(env('PROBE_OPENED'), 'utf8').trim(), cwd);

  await newChat();
  await until('the switch', () => toggle() !== null);
  check('the next one has it switched on again', toggle()!.active);
  check('from the repository, without the name', name()?.text, '');
  toggle()!.active = false;
  send('fünf');
  await until('its session', () => heads().length === 2 && !chat().turnRunning);
  check('off is the folder itself', heads().find((one) => one.id !== id)!.cwd, repository);
  await newChat();
  await until('the switch', () => toggle() !== null);
  check('and that is remembered too', toggle()!.active, false);

  // The rest is the crash of the service, which `own-folder-listen.mjs` sees to.
  toggle()!.active = true;
  send('sechs');
  await until('the service begins', () => notes().some(({ state }) => state === 'making'));
  console.log('MAKING');
  await sleep(1500);
}

if (!env('XDG_DATA_HOME').startsWith(GLib.get_tmp_dir())) {
  console.log('FAIL: XDG_DATA_HOME is not a temporary directory');
  imports.system.exit(1);
}
drive()
  .catch(async (error: unknown) => {
    failed = true;
    console.log(`FAIL ${String(error)}`);
    // Only the stand-in's words are in this home.
    for (const { id } of heads())
      console.log(`     ${JSON.stringify(createSessionStore(sessionsFile()).get(id)).slice(-900)}`);
    const window = (Gio.Application.get_default() as Adw.Application | null)?.get_active_window();
    if (window) {
      for (const one of all(window, Adw.ExpanderRow)) console.log(`     row: ${one.title} · ${one.subtitle}`);
      await shoot(window, 'failed');
    }
  })
  .finally(() => {
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
