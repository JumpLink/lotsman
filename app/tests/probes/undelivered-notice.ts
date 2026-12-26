/**
 * A session writes to one it started, whose agent never comes up (ADR 0045): what the sender is told. The real
 * `MainWindow` on a session host behind the real link, as with `lotsman listen`, the stand-in agent, records in
 * memory. Exits 1 on a failure. Run like `spoken-children.ts`.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  callHost,
  connectLink,
  conversationRecord,
  folderGone,
  LinkCaller,
  listenLink,
  parseLiveEntries,
  remoteBackends,
  serveHostLink,
  SessionService,
  standInCommand,
  type AgentCommand,
  type AgentSessionOptions,
} from '@lotsman/core';
import { appendTurns, type SessionRecord } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { controlInbox, type ControlResponse } from '../../src/core/control-inbox.ts';
import { readHooks } from '../../src/frontends/gui/hooks.ts';
import { MainWindow } from '../../src/frontends/gui/window.ts';
import type { SelfControlHost } from '../../src/frontends/gui/self-control-host.ts';
import { sourceOf } from '../support/session-source.ts';

const sleep = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
let failed = false;
function check(what: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failed = true;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
}
async function until(holds: () => boolean, ms = 8000): Promise<boolean> {
  for (let waited = 0; waited < ms && !holds(); waited += 20) await sleep(20);
  return holds();
}
function widgets<T extends Gtk.Widget>(root: Gtk.Widget, type: abstract new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    if (child instanceof type) found.push(child);
    found.push(...widgets(child, type));
  }
  return found;
}

const cwd = join(tmpdir(), 'greeting-app');
mkdirSync(cwd);
const stand = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
const launcher = (id: string, env: Record<string, string> = {}): AgentCommand => ({
  ...stand,
  id,
  env: { LOTSMAN_STANDIN_SESSION_ID: `ses_${id}`, ...env },
});
const launchers: Record<string, AgentCommand> = {
  // Its turn is still running when the message is lost.
  boss: launcher('boss', { LOTSMAN_STANDIN_DELAY_MS: '700' }),
  gone: launcher('gone'),
  broken: { ...launcher('broken'), program: '/synthetic/no-such-agent' },
};
const stored = (id: string, title: string, agent: string, folder: string): SessionRecord =>
  conversationRecord({
    id,
    agent,
    agentSource: 'host',
    cwd: folder,
    prompt: title,
    at: new Date().toISOString(),
    supportsLoadSession: true,
    supportsResumeSession: false,
  });
const records = new Map<string, SessionRecord>([
  ['ses_boss', stored('ses_boss', 'Release', 'boss', cwd)],
  ['ses_gone', { ...stored('ses_gone', 'Tests', 'gone', join(tmpdir(), 'removed')), parent: 'ses_boss' }],
  ['ses_broken', { ...stored('ses_broken', 'Docs', 'broken', cwd), parent: 'ses_boss' }],
]);
const keep = (id: string, change: (record: SessionRecord) => SessionRecord): void =>
  void records.set(id, change(records.get(id)!));
const resolveAgent: AgentSessionOptions['resolveAgent'] = async (id, source) => ({
  agent: { command: launchers[id]!, source: source ?? 'host', version: null, isolation: null },
});

const stateDir = join(homedir(), 'lotsman');
mkdirSync(stateDir, { recursive: true });
const inbox = controlInbox(stateDir);
const service = new SessionService();
const server = await listenLink((link) =>
  serveHostLink(link, {
    service,
    optionsFor: (spec) => ({
      ...spec,
      resolveAgent: resolveAgent!,
      folderGone,
      append: (id, entries) => keep(id, (record) => appendTurns(record, entries)),
    }),
  }),
);
/** As far away as another busy process: the window has time to put a chat at rest away before the host answers. */
const LINK_MS = 40;
const link = await connectLink(server.address);
const host = new LinkCaller({
  get closed() {
    return link.closed;
  },
  onFrame: (handler) => link.onFrame(handler),
  onClose: (handler) => link.onClose(handler),
  send: (frame) => void sleep(LINK_MS).then(() => link.send(frame)),
  close: () => link.close(),
});

const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.Probe' });
const loop = new GLib.MainLoop(null, false);

/** A tool call of the agent in `ses_boss`. */
async function call(
  kind: 'session_send' | 'session_read',
  args: Record<string, unknown>,
): Promise<ControlResponse> {
  const answer = await inbox.wait(inbox.submit(kind, { args, token: 'synthetic-token' }), {
    pollMs: 20,
    maxPolls: 400,
    sleep,
  });
  if (!answer) throw new Error(`${kind} was not answered`);
  console.log(`     ${kind}: ${answer.text}`);
  return answer;
}
const line = (id: string): string | undefined => records.get(id)!.turns.find((one) => one.delivery)?.text;
const told = (what: string): boolean =>
  records.get('ses_boss')!.turns.some((one) => one.kind === 'user' && one.text.includes(what));

async function probe(window: MainWindow): Promise<void> {
  const row = widgets(window, Gtk.ListBoxRow).find((one) =>
    widgets(one, Gtk.Label).some(({ label }) => label === 'Release'),
  );
  if (!row) throw new Error('the sender is not in the list');
  (row.get_parent() as Gtk.ListBox).emit('row-activated', row);
  const boss = () => widgets(window, LotsmanChat).find((one) => one.openSessionId === 'ses_boss');
  if (!(await until(() => boss()?.get_mapped() === true))) throw new Error('the sender does not open');
  boss()!.send('Bitte mach das Release.');
  check('the sender works', await until(() => boss()!.turnRunning));

  const gone = await call('session_send', { id: 'ses_gone', message: 'Run the tests.' });
  check('a missing folder is said at once', !gone.ok && gone.text.includes('folder'), gone);
  check('and nothing went into its chat', records.get('ses_gone')!.turns.length === 0);

  const sent = await call('session_send', { id: 'ses_broken', message: 'Write the docs.' });
  check('the other one is sent', sent.data?.['status'] === 'sent', sent);
  check('and never arrives', await until(() => line('ses_broken') !== undefined));
  const read = await call('session_read', { id: 'ses_broken' });
  check('reading it says so', read.text.includes('not delivered'), read);
  check('the sender still works', boss()!.turnRunning);
  check('it is told after its turn', await until(() => told('Session Docs:'), 30_000));
}

app.connect('activate', () => {
  installWidgetCss();
  const window = new MainWindow(app, {
    hooks: readHooks({}),
    loadSessions: () => [...records.values()],
    listed: sourceOf(() => [...records.values()]),
    loadSession: (id) => records.get(id),
    agent: launchers['boss']!,
    newChat: { cwd: () => cwd, home: homedir() },
    resolveAgent: resolveAgent!,
    history: { read: (id) => records.get(id)?.turns ?? [], cut: () => {} },
    // Its own, with nothing in it: what `listen` runs is known here only by asking.
    sessionService: new SessionService(),
    remoteBackend: remoteBackends(host),
    hostLive: async () => {
      const result = await callHost(service, { kind: 'person' }, 'list', {});
      return result.ok ? parseLiveEntries(result.value) : [];
    },
    hostVouch: async () => ({ id: 'ses_boss', scope: 'session' as const, model: 'synthetic/paid' }),
    selfControl: {
      inbox,
      stateDir,
      takeInterruption: () => null,
      takeAgain: () => {
        throw new Error('not in this probe');
      },
      journal: { sync: () => {} } as unknown as SelfControlHost['journal'],
      noteOpen: () => {},
      lastOpen: () => null,
    },
  });
  window.set_default_size(900, 700);
  window.present();
  void sleep(500)
    .then(() => probe(window))
    .catch((error: unknown) => {
      failed = true;
      console.log(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    })
    .finally(() => loop.quit());
});
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
  failed = true;
  console.log('FAIL it took more than 60 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
app.register(null);
app.activate();
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
