/**
 * "Agents and updates" (ADR 0054) over made-up programs: the page, the question, an update whose new
 * version does not answer, the way back, and the group on the new chat card. No process is started and
 * nothing is asked of a registry. `LOTSMAN_PROBE_SHOT=<prefix>` saves one picture per step;
 * `LOTSMAN_PROBE_WIDTH` is the window's width (360).
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/updates-page.ts --app gjs --outfile /tmp/updates.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 1600x1100 -- ./node_modules/.bin/gjsify run /tmp/updates.gjs.mjs
 * ```
 * German: build to `app/dist/` after `i18n:compile` and run with `LANGUAGE=de`.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  KNOWN_PROGRAMS,
  programUpdater,
  updateModeView,
  type AgentUpdateMode,
  type ProgramState,
  type UpdateRecord,
} from '@lotsman/core';

import { NewChatCardView } from '../../../packages/widget/src/new-chat-card.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { ProgramUpdates } from '../../src/frontends/gui/program-updates.ts';
import { UpdatesPage } from '../../src/frontends/gui/updates-page.ts';

const WIDTH = Number(GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '360');
const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

const failures: string[] = [];
const expect = (what: string, ok: boolean): void => {
  print(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  await pause(500);
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  expect(`${name}: the window is ${WIDTH} px wide (${window.get_width()})`, window.get_width() === WIDTH);
  if (!prefix) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

function find<T extends Gtk.Widget>(widget: Gtk.Widget, match: (it: Gtk.Widget) => it is T): T | null {
  if (match(widget)) return widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
    const hit = find(child, match);
    if (hit) return hit;
  }
  return null;
}
const button = (widget: Gtk.Widget, label: string): Gtk.Button | null =>
  find(widget, (it): it is Gtk.Button => it instanceof Gtk.Button && it.label === label && it.get_mapped());

const state = (key: string, more: Partial<ProgramState>): ProgramState => ({
  known: KNOWN_PROGRAMS.find((it) => it.key === key)!,
  path: `/synthetic/bin/${key}`,
  version: '1.0.0',
  install: { owner: 'npm', manager: null, prefix: '/synthetic' },
  latest: '1.0.0',
  carries: null,
  updatesItself: false,
  plan: null,
  ...more,
});
const own = { owner: 'own', manager: null, prefix: null } as const;
let opencode = '2.6.1';
const programs = (): ProgramState[] => [
  state('opencode', {
    version: opencode,
    latest: '2.6.7',
    install: own,
    plan: {
      from: opencode,
      to: '2.6.7',
      command: { argv: ['up'], display: 'opencode upgrade 2.6.7' },
      back: { argv: ['down'], display: 'opencode upgrade 2.6.1' },
    },
  }),
  state('claude', { version: '2.1.300', latest: '2.1.300', install: own, updatesItself: true }),
  state('claude:adapter', {
    version: '0.118.1',
    latest: '0.119.2',
    carries: '2.1.299',
    plan: {
      from: '0.118.1',
      to: '0.119.2',
      command: {
        argv: ['npm'],
        display:
          'npm install --global --prefix ~/.nvm/versions/node/v24.0.0 @agentclientprotocol/claude-agent-acp@0.119.2',
      },
      back: null,
    },
  }),
  state('pi', { latest: null, install: { owner: 'system', manager: null, prefix: null } }),
  state('pi:adapter', { version: '0.0.36', latest: '0.0.36' }),
];

initI18n();
Adw.init();
const loop = new GLib.MainLoop(null, false);
const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 740, widthRequest: 360 });
window.present();
void (async () => {
  const records: Record<string, UpdateRecord> = {
    'pi:adapter': { at: '2026-01-02T12:00:00.000Z', outcome: 'updated', from: '0.0.35', to: '0.0.36' },
  };
  const ran: string[] = [];
  let mode: AgentUpdateMode = 'tell';
  const updates = new ProgramUpdates({
    gather: async () => programs(),
    updater: programUpdater({
      cwd: '/nowhere',
      runner: {
        run: async (argv) => {
          ran.push(argv[0]!);
          await pause(1500);
          opencode = argv[0] === 'up' ? '2.6.7' : '2.6.1';
          return 0;
        },
      },
      version: async () => opencode,
      check: async () => {
        if (opencode === '2.6.7') throw new Error('no answer within 45 s');
      },
    }),
    records: () => records,
    saveRecord: (key, record) => void (records[key] = record),
    checkedAt: () => Date.UTC(2026, 0, 2, 12, 0),
    mode: () => mode,
    saveMode: (next) => {
      if (next === 'off') throw new Error('the disk is full');
      mode = next;
    },
    tries: () => ({}),
    markTold: () => {},
  });
  await updates.refresh();

  const card = new NewChatCardView({
    onAgent: () => {},
    onUpdate: (it: ProgramState) => updates.ask(window, it),
  } as unknown as ConstructorParameters<typeof NewChatCardView>[0]);
  card.setUpdates(updates.offers);
  window.set_content(new Gtk.ScrolledWindow({ child: card.widget }));
  await shoot(window, 'card');

  // As tall as the real dialog, whose Agent page is long.
  const dialog = new Adw.PreferencesDialog({ contentHeight: 640 });
  const page = new Adw.PreferencesPage({ title: 'Agent', iconName: 'system-run-symbolic' });
  const group = new Adw.PreferencesGroup();
  const view = new UpdatesPage(updates, (sub) => dialog.push_subpage(sub));
  group.add(view.row);
  page.add(group);
  dialog.add(page);
  dialog.present(window);
  await shoot(window, 'row');
  view.row.emit('activated');
  await shoot(window, 'page');
  const scroller = find(view.page, (it): it is Gtk.ScrolledWindow => it instanceof Gtk.ScrolledWindow);
  const down = scroller!.vadjustment;
  down.value = down.upper;
  await shoot(window, 'page-end');
  down.value = 0;
  const choice = (title: string): Gtk.CheckButton => {
    const row = find(
      view.page,
      (it): it is Adw.ActionRow => it instanceof Adw.ActionRow && it.title === title,
    );
    return row!.activatableWidget as Gtk.CheckButton;
  };
  const [never, tell, alone] = [updateModeView('off'), updateModeView('tell'), updateModeView('auto')].map(
    ({ title }) => choice(title),
  );
  expect('"Tell me" is chosen', tell!.active);
  alone!.active = true;
  await shoot(window, 'by-itself');
  expect('"By itself" is saved', (mode as AgentUpdateMode) === 'auto');
  never!.active = true;
  await shoot(window, 'not-saved');
  expect('a choice that cannot be saved jumps back', alone!.active && !never!.active);

  const row = find(
    view.page,
    (it): it is Adw.ActionRow => it instanceof Adw.ActionRow && it.title === 'OpenCode',
  );
  row!.activate();
  await shoot(window, 'question');
  expect('nothing runs before the yes', ran.length === 0);
  const alert = (): Adw.AlertDialog =>
    find(window, (it): it is Adw.AlertDialog => it instanceof Adw.AlertDialog && it.get_mapped())!;
  expect('Cancel is the default', alert().defaultResponse === 'cancel');
  const press = (label: string): void => {
    const hit = button(alert(), label);
    expect(`"${label}" is there`, hit !== null);
    hit?.emit('clicked');
  };
  press(alert().get_response_label('install'));
  await shoot(window, 'waiting');
  await pause(1500);
  await shoot(window, 'broken');
  expect('the update was noted as broken', records['opencode']?.outcome === 'broken');
  press(alert().get_response_label('act'));
  await pause(2500);
  await shoot(window, 'back');
  expect(
    'the way back ran and was noted',
    ran.join() === 'up,down' && records['opencode']?.outcome === 'reverted',
  );
  alert().force_close();
  await shoot(window, 'after');
  print(failures.length === 0 ? 'PROBE OK' : `PROBE FAILED: ${failures.join('; ')}`);
  loop.quit();
})().catch((error: unknown) => {
  print(`PROBE FAILED ${error instanceof Error ? `${error.message}\n${error.stack}` : String(error)}`);
  loop.quit();
});
// Not `run()`: this module is itself a promise job, and a loop nested in one lets no other promise go on.
await loop.runAsync();
