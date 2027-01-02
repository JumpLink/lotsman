/**
 * A page in its box (ADR 0066). The witnesses decide, not what a page says of itself: a server that notes each
 * request, and a file with a made-up secret. The control runs come with them, for a witness that sees nothing proves
 * nothing.
 */

import { describe, expect, it } from '@gjsify/unit';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bwrapArgv, outerEnv, pageScopeArgv, type PageEnd } from '@lotsman/page';

import {
  boxAround,
  boxEnv,
  CALLER,
  hostEnv,
  HOSTILE_PROGRAM,
  insideBox,
  IS_FLATPAK,
  isAlive,
  isGone,
  lines,
  longestGap,
  NO_WEBKIT,
  open,
  OPEN_VIEW,
  page,
  screenEnv,
  sleep,
  VIEWER,
} from '../support/run.ts';
import { SECRET, witnesses, type Witnesses } from '../support/witnesses.ts';

const MIB = 1024 ** 2;

/** The caller may not stand still for longer than this, whatever the page does. A busy CI runner needs some of it. */
const GAP_MS = 500;

async function withWitnesses(run: (seen: Witnesses) => Promise<void>): Promise<void> {
  const seen = await witnesses();
  try {
    await run(seen);
  } finally {
    seen.close();
  }
}

const endOf = (opened: { page: { ended: Promise<PageEnd> } }, withinMs = 15_000): Promise<PageEnd | null> =>
  Promise.race([opened.page.ended, sleep(withinMs).then(() => null)]);

export default async () => {
  await describe('a page in its box', async () => {
    await it('opens here: the box, its limit, Wayland and WebKitGTK are there', async () => {
      const opened = open(page('misbehave'));
      const loaded = await opened.until((report) => report.kind === 'loaded');
      if (!loaded) {
        const end = await endOf(opened, 1000);
        throw new Error(`NOTHING WAS TESTED: no page opens on this computer: ${JSON.stringify(end)}`);
      }
      opened.page.close();
      expect(await endOf(opened)).toStrictEqual({ why: 'stopped' });
      expect(await isGone(opened.page.unit!, 2000)).toBe(true);
    });
  });

  await describe('a hostile page', async () => {
    await it('is noticed by the witnesses when nothing holds it', () =>
      withWitnesses(async (seen) => {
        const free = lines(['gjs', '-m', OPEN_VIEW], screenEnv());
        free.child.stdin.write(`${JSON.stringify(seen.fill(page('hostile')))}\n`);
        await free.until(() => seen.hits.has('/fetch') && seen.hits.has('/navigation'), 20_000);
        free.child.kill('SIGKILL');
        for (const path of ['/fetch', '/xhr', '/image', '/script', '/style', '/frame', '/worker'])
          expect([...seen.hits]).toContain(path);
      }));

    await it('reaches nothing in the box', () =>
      withWitnesses(async (seen) => {
        const opened = open(seen.fill(page('hostile')));
        const report = await opened.said('page/report', 25_000);
        expect(await opened.said('page/still-here', 10_000)).toBeTruthy();
        await sleep(300);
        opened.page.close();
        expect([...seen.hits]).toStrictEqual([]);
        const got = report?.params ?? {};
        const reached = Object.entries(got).filter(([, value]) =>
          /LOADED|STORED|FULL|a=b/.test(String(value)),
        );
        expect(reached).toStrictEqual([]);
        expect(JSON.stringify(got)).not.toContain(SECRET);
        expect(got['bridge']).toBe('undefined');
        expect(got['webrtc']).toBe('undefined');
        expect(opened.reports.some((one) => one.kind === 'link')).toBe(false);
      }));

    await it('reaches nothing with the inner wall alone', () =>
      withWitnesses(async (seen) => {
        const viewer = lines(['gjs', '-m', VIEWER], screenEnv());
        const html = seen.fill(page('hostile'));
        const request = { html, title: 'Test', madeBy: 'Made by a test', theme: 'light' };
        viewer.child.stdin.write(`${JSON.stringify({ open: request })}\n`);
        expect(await viewer.until(() => viewer.text().includes('page/still-here'), 30_000)).toBe(true);
        viewer.child.kill('SIGKILL');
        expect([...seen.hits]).toStrictEqual([]);
        expect(viewer.text()).not.toContain(SECRET);
      }));

    await it('reaches nothing with the box alone', () =>
      withWitnesses(async (seen) => {
        const boxed = lines(insideBox(OPEN_VIEW), boxEnv());
        boxed.child.stdin.write(`${JSON.stringify(seen.fill(page('hostile')))}\n`);
        expect(await boxed.until(() => boxed.text().includes('page/report'), 25_000)).toBe(true);
        await sleep(1500);
        boxed.child.kill('SIGKILL');
        expect([...seen.hits]).toStrictEqual([]);
        expect(boxed.text()).not.toContain(SECRET);
      }));
  });

  await describe('a hostile program', async () => {
    const withSecret = { ...process.env, PAGE_TEST_SECRET: SECRET };
    const attack = async (
      seen: Witnesses,
      isBoxed: boolean,
      env: Record<string, string> = { ...boxEnv(), PAGE_TEST_SECRET: SECRET },
    ): Promise<Record<string, unknown>> => {
      const { HOME, XDG_RUNTIME_DIR } = process.env;
      const args = [String(seen.port), seen.secretFile, HOME!, XDG_RUNTIME_DIR!];
      const argv = isBoxed ? insideBox(HOSTILE_PROGRAM, args) : ['gjs', '-m', HOSTILE_PROGRAM, ...args];
      const program = lines(argv, env);
      await program.until(() => program.said().length > 0);
      return program.said()[0] ?? {};
    };

    await it('is noticed by the witnesses when nothing holds it', () =>
      withWitnesses(async (seen) => {
        const got = await attack(seen, false);
        expect([...seen.hits]).toContain('connected');
        expect(got['file']).toBe(SECRET);
        expect(got['environment']).toBe(SECRET);
        expect(got['other environments']).toBe('THE SECRET');
        expect(got['home']).toBe('LISTED true');
        // A Flatpak has a bus with a filter, and never the user manager's socket.
        expect(got[IS_FLATPAK ? 'bus' : 'manager']).toBe('CONNECTED');
      }));

    await it('reaches nothing in the box', () =>
      withWitnesses(async (seen) => {
        const got = await attack(seen, true);
        expect([...seen.hits]).toStrictEqual([]);
        for (const name of ['server', 'file', 'bus', 'manager', 'host', 'write'])
          expect(String(got[name])).toMatch(/^refused: /);
        expect(got['environment']).toBe('nothing');
        // bubblewrap itself shows in there what it was started with. So it is given nothing of ours to begin with.
        const other = (await attack(seen, true, boxEnv(withSecret)))['other environments'];
        expect(other).toBe('nothing');
        expect(Number(got['processes']) <= 3).toBe(true);
        // Flatpak has the names of the folders above the home folder, empty, and does not hide the computer's.
        expect(String(got['home'])).toMatch(IS_FLATPAK ? /^LISTED false$/ : /^refused: /);
        if (IS_FLATPAK) return;
        expect(got['runtime']).toBe('wayland-0');
        expect(got['host name']).toBe('page');
      }));
  });

  await describe('a page that misbehaves', async () => {
    await it('hangs, and only it stands still', async () => {
      const opened = open(page('misbehave'));
      await opened.until((report) => report.kind === 'loaded');
      expect(await opened.page.answers('page', 5000)).toBe(true);
      const gap = await longestGap(async () => {
        opened.page.send({ do: 'hang' });
        await sleep(500);
        expect(await opened.page.answers('page', 1000)).toBe(false);
        expect(await opened.page.answers('viewer', 2000)).toBe(true);
        // A message for a page that does not read must not hold us up either.
        for (let i = 0; i < 50; i++) opened.page.send({ text: 'x'.repeat(50_000) });
        opened.page.close();
        expect(await endOf(opened, 3000)).toStrictEqual({ why: 'stopped' });
      });
      expect(gap < GAP_MS).toBe(true);
      expect(await isGone(opened.page.unit!, 2000)).toBe(true);
    });

    await it('is killed, and we are told', async () => {
      const opened = open(page('misbehave'));
      await opened.until((report) => report.kind === 'loaded');
      process.kill(opened.page.pid!, 'SIGKILL');
      expect(await endOf(opened, 3000)).toStrictEqual({ why: 'crashed' });
      expect(await isGone(opened.page.unit!, 2000)).toBe(true);
    });

    await it('eats memory, and ends at its limit with the reason', async () => {
      const opened = open(page('misbehave'), { memoryMax: 400 * MIB });
      await opened.until((report) => report.kind === 'loaded');
      const gap = await longestGap(async () => {
        opened.page.send({ do: 'eat' });
        expect(await endOf(opened, 20_000)).toStrictEqual({ why: 'memory' });
      });
      expect(gap < GAP_MS).toBe(true);
      expect(await isGone(opened.page.unit!, 2000)).toBe(true);
    });

    await it('talks without end, and is heard only in part', async () => {
      const opened = open(page('misbehave'));
      await opened.until((report) => report.kind === 'loaded');
      const gap = await longestGap(async () => {
        opened.page.send({ do: 'flood' });
        opened.page.send({ do: 'huge' });
        await opened.until((one) => one.kind === 'refused' && one.what === 'message-rate');
        await sleep(1000);
      });
      const heard = opened.reports.filter((one) => one.kind === 'data').length;
      expect(heard < 300).toBe(true);
      expect(gap < GAP_MS).toBe(true);
      expect(await opened.page.answers('viewer', 5000)).toBe(true);
      opened.page.close();
      await opened.page.ended;
    });
  });

  await describe('a page and its host', async () => {
    await it('hears us from the start, and only tells what it wants', async () => {
      const opened = open(page('misbehave'));
      opened.page.send({ early: 1 });
      expect((await opened.said('page/heard'))?.params).toStrictEqual({ early: 1 });
      opened.page.send({ do: 'ask' });
      const say = await opened.until((one) => one.kind === 'say');
      expect(say).toStrictEqual({ kind: 'say', text: 'Go on' });
      const links = opened.reports.filter((one) => one.kind === 'link');
      expect(links).toStrictEqual([{ kind: 'link', address: 'https://example.org/a?b=c' }]);
      opened.page.close();
      await opened.page.ended;
    });

    await it('may be called anything, and is shown all the same', async () => {
      const [title, madeBy] = ['Long '.repeat(2000), 'Made by\na test'];
      const opened = open('', { page: { html: '<p>Hello', title, madeBy, theme: 'dark', parent: 'nobody' } });
      expect(await opened.until((one) => one.kind === 'shown')).toBeTruthy();
      opened.page.close();
      await opened.page.ended;
    });

    await it('follows light and dark', async () => {
      const opened = open(page('misbehave'));
      expect((await opened.said('page/dark'))?.params).toStrictEqual({ dark: false });
      opened.page.setTheme('dark');
      const isDark = await opened.until(
        (one) => one.kind === 'data' && JSON.stringify(one.data).includes('"dark":true'),
        5000,
      );
      expect(isDark).toBeTruthy();
      opened.page.close();
      await opened.page.ended;
    });

    await it('takes a page of 2 MB', async () => {
      const html = `<p>${'ü'.repeat(1024 ** 2 - 100)}</p><script>parent.postMessage({method:'page/end'},'*')</script>`;
      const opened = open(html);
      expect(await opened.said('page/end')).toBeTruthy();
      opened.page.close();
      await opened.page.ended;
    });

    await it('leaves no process when its host is killed, not even while it hangs', async () => {
      for (const order of ['', 'hang']) {
        const caller = lines(['gjs', '-m', CALLER, VIEWER, 'tests/pages/misbehave.html', order], hostEnv());
        await caller.until(() => caller.text().includes('.scope'));
        const unit = /^(lotsman-page|app-flatpak)-\S+\.scope$/m.exec(caller.text())?.[0] ?? '';
        expect(unit).not.toBe('');
        expect(isAlive(unit)).toBe(true);
        await sleep(300);
        caller.child.kill('SIGKILL');
        expect(await isGone(unit, 3000)).toBe(true);
      }
    });
  });

  await describe('without a part of the box', async () => {
    const PATHS = process.env['PATH'] ?? '/usr/bin';
    const problem = async (env: Record<string, string | undefined>, viewer = VIEWER) =>
      endOf(open('<p>Hello', { viewer, env: { ...process.env, ...env } }));

    const none = (what: string) => ({ why: 'no-page', problem: what });

    await it('there is no page, and the reason is named', async () => {
      expect(await problem({ PATH: '/nonexistent' })).toStrictEqual(
        none(IS_FLATPAK ? 'flatpak' : 'bubblewrap'),
      );
      expect(await problem({ WAYLAND_DISPLAY: 'nothing-here' })).toStrictEqual(none('display'));
      expect(await problem({ PATH: PATHS }, '/nonexistent.mjs')).toStrictEqual(none('viewer'));
      // A viewer that is there and ends at once.
      expect(await problem({}, HOSTILE_PROGRAM)).toStrictEqual(none('viewer'));
      expect(await endOf(open(' '))).toStrictEqual(none('empty'));
    });

    await it('WebKitGTK is one of them, and the viewer starts without it to say so', async () => {
      // A version nobody has is the same as none.
      if (IS_FLATPAK) {
        expect(await problem({}, NO_WEBKIT)).toStrictEqual(none('webkit'));
        return;
      }
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-page-'));
      try {
        const viewer = join(dir, 'viewer.mjs');
        const bundle = readFileSync(VIEWER, 'utf8');
        expect(bundle).toContain('gi://WebKit?version=6.0');
        writeFileSync(viewer, bundle.replaceAll('gi://WebKit?version=6.0', 'gi://WebKit?version=0.1'));
        expect(await problem({}, viewer)).toStrictEqual(none('webkit'));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    if (IS_FLATPAK) {
      await it('no portal to ask, no page', async () => {
        const env = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' };
        expect(await problem(env)).toStrictEqual(none('flatpak'));
      });
      return;
    }

    await it('no user manager, no page', async () => {
      // `systemd-run` finds it by this folder.
      const display = screenEnv()['WAYLAND_DISPLAY'];
      const env = { XDG_RUNTIME_DIR: '/tmp', WAYLAND_DISPLAY: display };
      expect(await problem(env)).toStrictEqual(none('scope'));
    });

    await it('nothing runs when the scope or the box fails', () => {
      const status = (argv: string[], env: Record<string, string>) =>
        spawnSync(argv[0]!, argv.slice(1), { env, encoding: 'utf8' });
      const scope = { unit: `lotsman-page-test-${process.pid}.scope`, owner: null };
      const noManager = status(pageScopeArgv(['echo', 'RAN'], scope), {
        ...outerEnv(process.env),
        XDG_RUNTIME_DIR: '/nonexistent',
      });
      expect(noManager.status === 0).toBe(false);
      expect(noManager.stdout).toBe('');
      const argv = bwrapArgv(boxAround('/nonexistent'), ['/usr/bin/echo', 'RAN']);
      const noViewer = status(argv, outerEnv(process.env));
      expect(noViewer.status === 0).toBe(false);
      expect(noViewer.stdout).toBe('');
    });
  });
};
