/**
 * Drives the app against Lotsman's stand-in agent: one message, all three tools, a tap on an answer, close. What only
 * reads or shows runs without a question, the other only after a yes. Exits 1 on a failure. Run by `scripts/check-embed-host`.
 *
 * `STAND_IN`: the stand-in's script. `DATA`: an empty folder. With a German `LANG` only the language is checked.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { ConversationEngine } from '@lotsman/core';

import { addNote, readNotes } from '../src/notes.ts';
import { NotesWindow } from '../src/window.ts';

const FIRST = 'An invented note about apples';
const NEW = 'An invented note about pears';
const CARD = {
  title: 'The invented harvest',
  summary: 'More apples than pears.',
  blocks: [
    { kind: 'figures', items: [{ label: 'Apples', value: '12 kg' }] },
    { kind: 'buttons', items: ['Write it down', 'Not now'] },
  ],
};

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
  shown(root, (one): one is Gtk.Button => one instanceof Gtk.Button).find(
    (one) => one.label === text || labels(one).includes(text),
  );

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
            ['notes', 'show', CARD],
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
  check('with one face, its text', chat.chat?.face === null && button(window, 'Large view') === undefined);

  check(
    'nothing there switches the tools of the app off',
    shown(window, (one): one is Adw.SwitchRow => one instanceof Adw.SwitchRow).length === 0 &&
      !says(window, 'gjs'),
  );

  chat.chat?.send('Read my notes and write one about pears.');
  await until('the reading tool answers without a question', () => says(window, `read_notes: ${FIRST}`));
  await until(
    'and so does the one that shows a card',
    () => says(window, CARD.title) && says(window, '12 kg'),
  );
  await until('the writing one is asked about', () => button(window, 'Allow') !== undefined);
  check('the gate of the app heard of all', asked.join() === 'notes.read_notes,notes.show,notes.add_note');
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

  button(window, 'Not now')?.emit('clicked');
  await until('a tap on the card is a message of the person', () => says(window, `"${CARD.title}": Not now`));
  await until('and that turn ends too', () => chat.chat?.turnRunning === false);
  check('a card is answered once', button(window, 'Write it down')?.is_sensitive() !== true);
  check('one conversation is stored', chat.sessions.heads().length === 1);

  window.close();
  check('the window waits for the agent', window.visible);
  await until('and closes when it is gone', () => !window.visible);
}

/** An app that switches the talk view on. Its engine here hears nothing, so nothing is opened. */
async function talks(): Promise<void> {
  const engine: ConversationEngine = {
    engine: 'none',
    sampleRate: 16000,
    availability: async () => ({ kind: 'unavailable', reason: 'No microphone was found.' }),
    openSource: () => {
      throw new Error('opened');
    },
    openRecognizer: () => Promise.reject(new Error('opened')),
  };
  const own = new Gtk.Label({ label: 'The app says this' });
  const { window, chat } = new NotesWindow({
    data: join(data, 'talks'),
    server: fileURLToPath(new URL('notes-server.gjs.mjs', import.meta.url)),
    chat: {
      pinned: { id: 'stand-in', title: 'Stand-in', program: 'node', args: [GLib.getenv('STAND_IN')!] },
      conversation: { engine },
      talkView: { greeting: 'Ask me about your notes.', below: own },
    },
  });
  window.present();
  await chat.ready;
  await until('an app can have the talk view', () => chat.chat?.face === 'talk');
  await until('with its words', () => says(window, 'Ask me about your notes.') && own.get_mapped());
  await until('and it says why nobody listens', () => says(window, 'No microphone was found.'));
  chat.chat?.showFace('text');
  await until('one button leads to the text and back', () => labels(window).includes('Large view'));
  window.close();
  await until('and it closes', () => !window.visible);
}

/** For a person whose computer speaks German, with the catalogues the build made. */
async function german(): Promise<void> {
  const { window, chat } = new NotesWindow({
    data: join(data, 'german'),
    server: fileURLToPath(new URL('notes-server.gjs.mjs', import.meta.url)),
    chat: {
      pinned: { id: 'stand-in', title: 'Stand-in', program: 'node', args: [GLib.getenv('STAND_IN')!] },
    },
  });
  window.present();
  await chat.ready;
  await until('a text of a template is German', () => says(window, 'Neuer Chat'));
  await until('and one of the code', () => says(window, 'Modell und Aufwand'));
  window.close();
  await until('and it closes', () => !window.visible);
}

Adw.init();
const loop = new GLib.MainLoop(null, false);
const checks = GLib.getenv('LANG')?.startsWith('de') ? german() : drive().then(talks);
void checks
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
