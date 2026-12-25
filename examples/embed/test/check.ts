/**
 * Drives the app against Lotsman's stand-in agent: one message, both tools, close. The one tool runs without a
 * question, the other only after a yes. Exits 1 on a failure. Run by `scripts/check-embed-host`.
 *
 * `STAND_IN`: the stand-in's script. `DATA`: an empty folder.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { addNote, readNotes } from '../src/notes.ts';
import { NotesWindow } from '../src/window.ts';

const FIRST = 'An invented note about apples';
const NEW = 'An invented note about pears';

const data = GLib.getenv('DATA')!;
const file = join(data, 'notes.txt');
let failed = false;
function check(what: string, ok: boolean): void {
  if (!ok) failed = true;
  print(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
}

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
async function until(what: string, ready: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !ready(); i += 1) await pause(failed ? 5 : 50);
  check(what, ready());
}

function shown<T extends Gtk.Widget>(root: Gtk.Widget, is: (one: Gtk.Widget) => one is T): T[] {
  const found: T[] = is(root) && root.get_mapped() ? [root] : [];
  for (let one = root.get_first_child(); one; one = one.get_next_sibling()) found.push(...shown(one, is));
  return found;
}
const labels = (root: Gtk.Widget) =>
  shown(root, (one): one is Gtk.Label => one instanceof Gtk.Label).map(({ label }) => label);
const says = (root: Gtk.Widget, text: string) => labels(root).some((label) => label.includes(text));
const button = (root: Gtk.Widget, text: string) =>
  shown(root, (one): one is Gtk.Button => one instanceof Gtk.Button).find(({ label }) => label === text);

async function drive(): Promise<void> {
  addNote(file, FIRST);
  const asked: string[] = [];
  const notes = new NotesWindow({
    data,
    server: fileURLToPath(new URL('notes-server.gjs.mjs', import.meta.url)),
    chat: {
      pinned: {
        id: 'stand-in',
        title: 'Stand-in',
        program: 'node',
        args: [GLib.getenv('STAND_IN')!],
        env: {
          LOTSMAN_STANDIN_CALLS: JSON.stringify([
            ['notes', 'read_notes'],
            ['notes', 'add_note', { text: NEW }],
          ]),
        },
      },
      gate: ({ view }) => {
        asked.push(view.tool);
        return 'ask';
      },
    },
  });
  const { window, chat } = notes;
  window.present();
  await chat.ready;
  await until('the notes are there', () => says(window, FIRST));
  check('and the chat beside them', chat.chat?.get_mapped() === true);

  check(
    'nothing there switches the tools of the app off',
    shown(window, (one): one is Adw.SwitchRow => one instanceof Adw.SwitchRow).length === 0 &&
      !says(window, 'gjs'),
  );

  chat.chat?.send('Read my notes and write one about pears.');
  await until('the reading tool answers without a question', () => says(window, `read_notes: ${FIRST}`));
  await until('the writing one is asked about', () => button(window, 'Allow') !== undefined);
  check('the gate of the app heard of both', asked.join() === 'notes.read_notes,notes.add_note');
  // The row and the question.
  check(
    'both have the words of the app',
    labels(window).filter((label) => label === 'Write a note').length === 2,
  );
  check('the question says what is really called', labels(window).includes('notes.add_note'));
  check(
    'and with what',
    labels(window).some((label) => label.includes(`"text": "${NEW}"`)),
  );
  await pause(500);
  check('and it does not run before the yes', !readNotes(file).includes(NEW));

  button(window, 'Allow')?.emit('clicked');
  await until('it runs after it', () => readNotes(file).includes(NEW));
  await until('its answer reaches the agent', () => says(window, 'add_note: Written down.'));
  await until('the window shows the new note', () => says(window, NEW));
  await until('the turn ends', () => chat.chat?.turnRunning === false);
  check('one conversation is stored', chat.sessions.heads().length === 1);

  window.close();
  check('the window waits for the agent', window.visible);
  await until('and closes when it is gone', () => !window.visible);
}

Adw.init();
const loop = new GLib.MainLoop(null, false);
void drive()
  .catch((error: unknown) => check(error instanceof Error ? String(error.stack) : String(error), false))
  .finally(() => {
    // What was on screen tells more than the name of a check.
    for (const one of failed ? Gtk.Window.list_toplevels() : [])
      print(`     ${one.get_width()}x${one.get_height()}: ${labels(one).join(' | ')}`);
    loop.quit();
  });
// Not `run()`: the top level of a bundle is a promise job, and a loop nested in one runs no other.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
