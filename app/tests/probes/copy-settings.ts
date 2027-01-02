/**
 * Copying settings to another device (ADR 0070) as the person sees it, with a window for each device: the Devices page of a
 * throwaway profile, what travels, the wait, the card of the device that gets it, the end, and Undo. Both ends are
 * the real ones, joined without a network; settings, keys and devices are synthetic, the keyrings are in memory.
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves the pictures, `LOTSMAN_PROBE_WIDTH` is the width (default 360).
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/copy-settings.ts --app gjs --outfile /tmp/copy-settings.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x780 -- ./node_modules/.bin/gjsify run /tmp/copy-settings.gjs.mjs
 * ```
 */
import '../support/run-folder.ts';

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { DeviceList, type Device } from '@gjsify/peer';
import { DeviceManager, allowRights, serveCopy, type CopyCall } from '@lotsman/core';

import { initI18n } from '../../src/i18n-gettext.ts';
import { devicePaths, deviceStore, writeDevices, writePresence } from '../../src/core/devices-state.ts';
import { askForCopy } from '../../src/frontends/gui/copy-dialogs.ts';
import { DevicesPage } from '../../src/frontends/gui/devices-page.ts';
import { copyDevice, key } from '../support/copy-device.ts';

const WIDTH = Number(GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? 360);
const PHONE = 'aaaa1111';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  // A covered window draws nothing, so the other device's is away meanwhile.
  for (const each of [pcWindow, phoneWindow]) each.visible = each === window;
  await pause(700);
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

function findAll(w: Gtk.Widget, match: (w: Gtk.Widget) => boolean, found: Gtk.Widget[] = []): Gtk.Widget[] {
  if (match(w)) found.push(w);
  for (let c = w.get_first_child(); c; c = c.get_next_sibling()) findAll(c, match, found);
  return found;
}

const openAlert = (window: Gtk.Window): Adw.AlertDialog =>
  findAll(window, (w) => w instanceof Adw.AlertDialog && w.get_mapped()).at(-1) as Adw.AlertDialog;

function choose(window: Gtk.Window, response: string): void {
  const dialog = openAlert(window);
  dialog.emit('response', response);
  dialog.force_close();
}

const root = mkdtempSync(join(tmpdir(), 'lotsman-copy-probe-'));
const paths = devicePaths(root);
const list = new DeviceList();
list.add({ id: PHONE, name: 'Test Phone', fingerprint: 'f1'.repeat(32), publicKey: 'pk1' });
allowRights(list, PHONE, ['view', 'start']);
writeDevices(paths, list);
writePresence(paths, [{ id: PHONE, connected: true, lastSeen: Date.now() }]);

initI18n();
Adw.init();
const loop = new GLib.MainLoop(null, false);
const openWindow = (title: string): Adw.Window => {
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 780, title });
  window.set_content(new Adw.StatusPage({ title }));
  window.present();
  return window;
};
const pcWindow = openWindow('Test PC');
const phoneWindow = openWindow('Test Phone');

const folder = (name: string): string => {
  mkdirSync(join(root, name));
  return join(root, name);
};
const wire =
  (from: string, name: string, here: string, there: () => ReturnType<typeof copyDevice>): CopyCall =>
  (_device, method, params) =>
    serveCopy(method, params, { id: from, name, rights: ['start'] } as unknown as Device, here, (request) =>
      there().host.receive(request),
    );
const remote = (url: string) => ({ name: 'tickets', url, secretHeaders: ['Authorization'] });
const pc: ReturnType<typeof copyDevice> = copyDevice(folder('pc'), 'Test PC', {
  settings: {
    hearing: { provider: 'elbic' },
    speech: { provider: 'elevenlabs', voice: 'voice-1', voiceName: 'Anna & <b>Co</b>' },
    conversationPatience: 'short',
    readAloud: true,
    speakPromised: true,
    newChat: {
      agent: { id: 'claude', source: 'host' },
      byAgent: { claude: { model: 'large', effort: 'high' }, opencode: { model: 'some/model' } },
    },
    contextLimits: { claude: 200_000 },
    autoArchiveDays: 30,
    permissionMode: 'auto',
    mcpServers: [
      { name: 'notes', command: 'notes-mcp', args: ['--folder', 'my notes'] },
      { name: 'drawings', command: '/opt/synthetic/bin/drawings-mcp', args: [] },
      remote('https://mcp.example.org/v2'),
    ],
  },
  keys: {
    elbic: key('elbic'),
    elevenlabs: key('eleven'),
    'mcp/tickets/Authorization': key('tickets'),
  },
  call: wire('pc', 'Test PC', 'Test Phone', () => phone),
});
const phone: ReturnType<typeof copyDevice> = copyDevice(folder('phone'), 'Test Phone', {
  settings: { hearing: { provider: 'mistral' }, mcpServers: [remote('https://mcp.example.net/')] },
  keys: { elevenlabs: key('mine'), 'mcp/tickets/Authorization': key('old') },
  commands: ['notes-mcp'],
  agents: { claude: ['large'] },
  call: wire(PHONE, 'Test Phone', 'Test PC', () => pc),
  answer: (card) => askForCopy(phoneWindow, { ...card, leftOut: ['somethingNew'] }, 60_000),
});

async function preferences(
  parent: Gtk.Window,
  copy: typeof pc.host.page,
): Promise<{ dialog: Adw.PreferencesDialog; page: DevicesPage }> {
  const manager = new DeviceManager({ store: deviceStore(paths), name: () => 'Test PC' });
  const page = new DevicesPage({ manager, nodeState: () => 'running', copy });
  const dialog = new Adw.PreferencesDialog();
  dialog.add(page.page);
  dialog.present(parent);
  await pause(500);
  return { dialog, page };
}

let failed = 0;
const check = (ok: boolean, what: string): void => {
  if (!ok) failed += 1;
  print(`${ok ? 'ok' : 'FAILED'}: ${what}`);
};

void (async () => {
  const { dialog, page } = await preferences(pcWindow, pc.host.page);
  await shoot(pcWindow, '1-page');
  const rows = findAll(dialog, (w) => w instanceof Adw.ActionRow && w.activatable) as Adw.ActionRow[];
  rows.find((row) => /.Test Phone/.test(row.title))?.emit('activated');
  await shoot(pcWindow, '2-what');
  const sending = findAll(openAlert(pcWindow), (w) => w instanceof Adw.SwitchRow) as Adw.SwitchRow[];
  check(
    sending.filter((row) => row.visible && !row.active).length === 1 && sending.at(-1)?.active === false,
    'everything is on but Auto',
  );
  sending.at(-1)!.active = true;
  choose(pcWindow, 'yes');
  await pause(300);
  check(phone.cards.length === 1, 'the other device shows a card');
  await shoot(pcWindow, '3-wait');
  await shoot(phoneWindow, '4-card');
  const switches = findAll(openAlert(phoneWindow), (w) => w instanceof Adw.SwitchRow) as Adw.SwitchRow[];
  check(
    switches.map(({ active }) => active).join() === 'false,true,true,false,false',
    'Auto is off; new servers are on; the server and the key it has are replaced only with a switch, off at first',
  );
  for (const row of switches) row.active = true;
  check(!phone.ring.has('elbic'), 'no key before the yes');
  choose(phoneWindow, 'yes');
  await pause(300);
  check(phone.ring.get('elbic') === key('elbic'), 'the key is there');
  check(phone.ring.get('elevenlabs') === key('eleven'), 'the other one is replaced');
  const servers = phone.settings().mcpServers ?? [];
  check(
    servers.map(({ name, enabled }) => `${name} ${enabled !== false}`).join() ===
      'tickets true,notes true,drawings false',
    'the server whose command is not there is switched off',
  );
  await shoot(pcWindow, '5-done');
  choose(pcWindow, 'no');
  page.dispose();
  dialog.force_close();
  await pause(400);

  const there = await preferences(phoneWindow, phone.host.page);
  await shoot(phoneWindow, '6-undo');
  const undo = findAll(there.dialog, (w) => w instanceof Gtk.Button && w.has_css_class('copy-undo'))[0];
  (undo as Gtk.Button | undefined)?.emit('clicked');
  await shoot(phoneWindow, '7-undone');
  check(phone.ring.get('elevenlabs') === key('mine') && phone.ring.size === 2, 'the keys are as before');
  check(
    phone.settings().hearing?.provider === 'mistral' &&
      !phone.settings().speech &&
      phone.settings().mcpServers?.length === 1,
    'so are the settings',
  );
  there.page.dispose();
  print(failed === 0 ? 'all ok' : `${failed} FAILED`);
})()
  .catch((error: unknown) => print(`FAILED ${error instanceof Error ? error.stack : String(error)}`))
  .finally(() => {
    pc.host.close();
    phone.host.close();
    rmSync(root, { recursive: true, force: true });
    loop.quit();
  });
loop.run();
