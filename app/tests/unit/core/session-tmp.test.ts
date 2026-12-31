/**
 * A temporary folder per session (ADR 0057 point 18): who has which, what an agent is given, and what the cleaner
 * removes by itself. Every folder and repository here is made by the test, below a root of its own; the clock is
 * handed in, because the time the kernel notes for a change cannot be set back.
 */

import { describe, expect, it } from '@gjsify/unit';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DENY_EVERYTHING } from '@lotsman/acp/gate';
import {
  callHost,
  FOLDER_PATH_MOST,
  folderEndedAt,
  folderKeptBecause,
  folderLookFrom,
  hasOwnTmp,
  inUseFrom,
  isGoodRoot,
  openAgent,
  OPENCODE_COMMAND,
  repositoryFrom,
  SessionService,
  setSessionTmp,
  shellRunArgv,
  withSessionTmp,
  type FolderKept,
} from '@lotsman/core';
import { newSession, type SessionHead } from '@lotsman/session';

import { proofOf } from '../../../src/core/control-inbox.ts';
import { deskHost, type DeskWindow } from '../../../src/core/desk-host.ts';
import { endOnHost } from '../../../src/core/end-agent.ts';
import { sessionTmpRoot } from '../../../src/core/paths.ts';
import { DEFAULT_MAX_CHILDREN, SessionDesk } from '../../../src/core/session-desk.ts';
import { SessionTmpCleaner } from '../../../src/core/session-tmp-cleaner.ts';
import { SessionFolders } from '../../../src/core/session-tmp.ts';
import { sourceOf } from '../../support/session-source.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface Place {
  readonly dir: string;
  readonly root: string;
  readonly folders: SessionFolders;
  readonly log: string[];
  /** Moves the clock everybody here reads. */
  readonly later: (ms: number) => void;
  readonly now: () => number;
  /** The sessions there are, and since when each is archived. */
  readonly heads: SessionHead[];
  readonly session: (id: string, more?: Partial<SessionHead>) => void;
  /** A folder of `session`'s with a file in it. */
  readonly folder: (session: string | null) => string;
  readonly pass: () => Promise<{ removed: readonly string[]; kept: Record<string, readonly FolderKept[]> }>;
}

async function withPlace(run: (place: Place) => void | Promise<void>): Promise<void> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lt-')));
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  const log: string[] = [];
  const heads: SessionHead[] = [];
  const folders = new SessionFolders({
    root: join(dir, 'r'),
    longest: 4096,
    stateDir: join(dir, 'state'),
    log: (line) => void log.push(line),
    now,
  });
  const place: Place = {
    dir,
    root: join(dir, 'r'),
    folders,
    log,
    now,
    heads,
    later: (ms) => void (ahead += ms),
    session: (id, more = {}) => void heads.push({ id, ...more } as SessionHead),
    folder: (session) => {
      const made = folders.folderFor(null, null)!;
      if (session !== null) made.keepFor(session);
      writeFileSync(join(made.path, 'file'), 'bytes');
      return made.path;
    },
    pass: async () => {
      const cleaner = new SessionTmpCleaner({
        folders,
        stateDir: join(dir, 'state'),
        heads: () => heads,
        log: (line) => void log.push(line),
        now,
      });
      const { removed, kept } = await cleaner.pass();
      return { removed, kept: Object.fromEntries(kept) };
    },
  };
  try {
    await run(place);
  } finally {
    spawnSync('chmod', ['-R', 'u+rwx', dir]);
    rmSync(dir, { recursive: true, force: true });
  }
}

const TOKEN = 'synthetic-token';

/**
 * The desk of a window, for a session that holds the sessions of `place`. They run in the window's own service or in
 * that of `listen`, which the window reaches over the link and which has its own view of the notes.
 */
function holder(place: Place, hostedBy: 'window' | 'listen' | 'broken') {
  const service = new SessionService();
  const link = async (op: 'stop', args: { readonly id: string }): Promise<unknown> => {
    if (hostedBy === 'broken') throw new Error('the link closed');
    const answer = await callHost(service, { kind: 'person' }, op, args);
    if (!answer.ok) throw new Error(answer.error);
    return answer.value;
  };
  const window: DeskWindow = {
    ...sourceOf(() => []),
    record: () => undefined,
    chat: () => null,
    cancelChat: () => null,
    agents: () => [],
    defaultCwd: () => '/synthetic',
    mcpServers: () => [],
    start: async () => null,
    send: () => 'sent',
    end: async (id) => (hostedBy === 'window' ? void (await service.end(id, 0)) : endOnHost(link, id)),
    mainModel: () => null,
    modelOf: () => null,
    offered: () => null,
    rename: () => undefined,
    reset: () => undefined,
  };
  const ofTheWindow = new SessionFolders({
    root: place.root,
    longest: 4096,
    stateDir: join(place.dir, 'state'),
    log: (line) => void place.log.push(line),
    now: place.now,
  });
  const at = '2026-12-01T10:00:00.000Z';
  const held = ['ses_ended', 'ses_stopped', 'ses_again'];
  const desk = new SessionDesk({
    host: deskHost(window, { status: (id) => service.status(id), cancel: () => false }, (id) =>
      ofTheWindow.end(id),
    ),
    startRecords: held.map((id) => ({
      ...newSession({ id, agent: 'alpha', cwd: '/synthetic', at }),
      parent: 'ses_holder',
    })),
    token: TOKEN,
    mainId: () => 'ses_holder',
    limits: { roots: [], maxChildren: DEFAULT_MAX_CHILDREN, askBeforeStart: false },
  });
  let n = 0;
  const stop = (session: string, end: boolean) => {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const args = { id: session, ...(end ? { end } : {}) };
    return desk.handle({ id, kind: 'session_stop', at: 0, args, proof: proofOf(TOKEN, id) });
  };
  return { service, desk, stop };
}

/** Shows a stored session, as a click on its row does; no agent starts. */
const open = (service: SessionService, id: string): void =>
  service
    .host({
      command: OPENCODE_COMMAND,
      events: { onSnapshot: () => undefined, onEntries: () => undefined },
    })
    .view.bind({ id, cwd: '/synthetic' });

const nameOf = (path: string): string => path.split('/').at(-1)!;
const iso = (ms: number): string => new Date(ms).toISOString();
/** Put away long enough ago. */
const archived = (place: Place): Partial<SessionHead> => ({ archivedAt: iso(place.now()) });

const GIT_ENV = {
  PATH: process.env['PATH'] ?? '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.org',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.org',
};

/** `clone` in `$1` is a clean clone of `$2/origin`, whose address reads as one elsewhere. */
const CLONE = `
set -e
if [ ! -d "$2/origin" ]; then
  git init -qb main "$2/origin"; echo a > "$2/origin/a"; echo '*.local' > "$2/origin/.gitignore"
  git -C "$2/origin" add -A; git -C "$2/origin" commit -qm one
fi
git clone -q "$2/origin" "$1/clone"
git -C "$1/clone" remote set-url origin https://example.org/origin.git
cd "$1/clone"
`;

function git(place: Place, path: string, script: string): void {
  const { status, stderr } = spawnSync('sh', ['-c', CLONE + script, 'sh', path, place.dir], {
    encoding: 'utf8',
    env: { ...GIT_ENV, HOME: place.dir },
  });
  if (status !== 0) throw new Error(`git: ${stderr}`);
}

export default async () => {
  await describe('session folders — of a chat that archived itself (ADR 0067)', async () => {
    await it('stay two weeks, not a day; by hand it is a day', async () => {
      await withPlace(async (place) => {
        const at = iso(place.now());
        place.session('aged', { archivedAt: at, archivedBy: 'age' });
        place.session('hand', { archivedAt: at });
        const [aged, hand] = [place.folder('aged'), place.folder('hand')];
        place.later(2 * DAY);
        await place.pass();
        expect([existsSync(aged), existsSync(hand)]).toStrictEqual([true, false]);
        place.later(11 * DAY);
        await place.pass();
        expect(existsSync(aged)).toBe(true);
        place.later(2 * DAY);
        await place.pass();
        expect(existsSync(aged)).toBe(false);
      });
    });
  });

  await describe('session folders — who has which', async () => {
    await it('a new session gets one of its own, 0700, and the same one with every later start', async () => {
      await withPlace(({ folders, root }) => {
        const first = folders.folderFor(null, 'a.scope')!;
        const other = folders.folderFor(null, null)!;
        expect(first.path === other.path).toBe(false);
        expect(first.path.startsWith(`${root}/`)).toBe(true);
        expect(statSync(first.path).mode & 0o777).toBe(0o700);
        first.keepFor('ses_1');
        other.keepFor('ses_2');
        writeFileSync(join(first.path, 'file'), 'bytes');
        expect(folders.folderFor('ses_1', 'b.scope')!.path).toBe(first.path);
        expect(readFileSync(join(first.path, 'file'), 'utf8')).toBe('bytes');
        expect(folders.note(nameOf(first.path))!.scopes).toStrictEqual(['a.scope', 'b.scope']);
        // Another session of the same agent process, and later its own.
        first.keepFor('ses_3');
        expect(folders.folderFor('ses_3', null)!.path).toBe(first.path);
      });
    });

    await it('one that is gone is made again, empty and without an error', async () => {
      await withPlace(({ folders, folder, log }) => {
        const path = folder('ses_1');
        rmSync(path, { recursive: true });
        const again = folders.folderFor('ses_1', null)!;
        expect(readdirSync(again.path)).toStrictEqual([]);
        expect(log).toStrictEqual([]);
      });
    });

    await it('none where none can be made: said once, and the agent starts without', async () => {
      await withPlace(({ dir }) => {
        const log: string[] = [];
        const none = (root: string) =>
          new SessionFolders({ root, stateDir: join(dir, 's'), log: (line) => void log.push(line) });
        writeFileSync(join(dir, 'file'), '');
        const blocked = none(join(dir, 'file', 'tmp'));
        expect(blocked.folderFor(null, null)).toBeNull();
        expect(blocked.folderFor('ses_1', null)).toBeNull();
        expect(log.length).toBe(1);
        expect(none(join(dir, 'x'.repeat(FOLDER_PATH_MOST))).folderFor(null, null)).toBeNull();
        expect(none(join(dir, 'with space')).folderFor(null, null)).toBeNull();
      });
    });

    await it('is short enough for a socket, for the longest user name and in a Flatpak', () => {
      const home = `/home/${'u'.repeat(32)}`;
      const cache = { XDG_CACHE_HOME: `${home}/.cache` };
      const longest = sessionTmpRoot(cache, 'lotsman-devel', false);
      expect(isGoodRoot(longest)).toBe(true);
      expect(`${longest}/xxxxxx`.length).toBeLessThan(FOLDER_PATH_MOST + 1);
      const flatpak = { XDG_CACHE_HOME: `${home}/.var/app/eu.jumplink.Lotsman.Devel/cache` };
      expect(isGoodRoot(sessionTmpRoot(flatpak, 'lotsman-devel', false))).toBe(false);
      expect(sessionTmpRoot(flatpak, 'lotsman-devel', true)).not.toContain('.var');
      expect(sessionTmpRoot({ ...cache, LOTSMAN_SESSION_TMP: '/x' }, 'lotsman', false)).toBe('/x');
    });
  });

  await describe('session folders — what the agent is given', async () => {
    const agent = { id: 'claude', title: 'Agent', program: 'agent', args: [] };

    await it('TMPDIR, and Bun’s own files stay shared for opencode alone', () => {
      expect(withSessionTmp(agent, '/t/a', false, {}).env).toStrictEqual({
        TMPDIR: '/t/a',
        LOTSMAN_TMPDIR: '/t/a',
      });
      const opencode = { ...agent, id: 'opencode', env: { A: '1' } };
      expect(withSessionTmp(opencode, '/t/a', false, {}).env).toStrictEqual({
        A: '1',
        BUN_TMPDIR: '/tmp',
        TMPDIR: '/t/a',
        LOTSMAN_TMPDIR: '/t/a',
      });
      expect('BUN_TMPDIR' in withSessionTmp(opencode, '/t/a', false, { BUN_TMPDIR: '/b' }).env!).toBe(false);
      expect(withSessionTmp(agent, '/t/a', true, {}).env).toStrictEqual({ LOTSMAN_TMPDIR: '/t/a' });
    });

    await it('a TMPDIR somebody set stays; one of another Lotsman’s session is nobody’s choice', () => {
      expect(hasOwnTmp({ env: { TMPDIR: '/mine' } }, {})).toBe(true);
      expect(hasOwnTmp({}, { TMPDIR: '/mine' })).toBe(true);
      expect(hasOwnTmp({}, { TMPDIR: '/mine', LOTSMAN_TMPDIR: '/t/a' })).toBe(true);
      expect(hasOwnTmp({}, { TMPDIR: '/t/a', LOTSMAN_TMPDIR: '/t/a' })).toBe(false);
      expect(hasOwnTmp({}, { TMPDIR: '' })).toBe(false);
    });

    await it('reaches the program that is started, and the start goes on without a folder', async () => {
      await withPlace(async ({ dir, folders, root }) => {
        const out = join(dir, 'out');
        const start = async (): Promise<string> => {
          const env = { TMPDIR: '', LOTSMAN_TMPDIR: '' };
          const args = ['-c', `echo "[$TMPDIR]" > '${out}'`];
          await openAgent({
            command: { id: 'fake', title: 'Fake', program: '/bin/sh', args, env },
            gate: DENY_EVERYTHING,
          }).catch(() => undefined);
          return readFileSync(out, 'utf8').trim();
        };
        try {
          setSessionTmp(folders);
          if (!process.env['TMPDIR']) expect((await start()).startsWith(`[${root}/`)).toBe(true);
          setSessionTmp({ folderFor: () => null });
          expect(await start()).toBe('[]');
        } finally {
          setSessionTmp(null);
        }
      });
    });

    await it('on a Flatpak’s host the person’s own TMPDIR wins, and a folder that is not there is none', async () => {
      await withPlace(({ dir }) => {
        const [program, ...args] = shellRunArgv(['sh', '-c', 'echo "[$TMPDIR]"'], {
          flatpakInfoExists: false,
        });
        const said = (env: Record<string, string>): string =>
          spawnSync(program!, args, {
            encoding: 'utf8',
            env: { PATH: process.env['PATH'] ?? '', HOME: dir, SHELL: '/bin/sh', ...env },
          }).stdout.trim();
        expect(said({ LOTSMAN_TMPDIR: dir })).toBe(`[${dir}]`);
        expect(said({ LOTSMAN_TMPDIR: dir, TMPDIR: '/mine' })).toBe('[/mine]');
        expect(said({ LOTSMAN_TMPDIR: join(dir, 'gone') })).toBe('[]');
      });
    });
  });

  await describe('session folders — what goes by itself', async () => {
    await it('those of archived, deleted and never begun sessions, a day after the end', async () => {
      await withPlace(async (place) => {
        const { session, folder, folders, later, pass, root } = place;
        session('ses_open');
        session('ses_archived', archived(place));
        session('ses_child', { parent: 'ses_archived' });
        session('ses_deleted');
        const open = folder('ses_open');
        const gone = [folder('ses_archived'), folder('ses_child'), folder('ses_deleted'), folder(null)];
        // Nobody wrote these down, so nobody here made them.
        mkdirSync(join(root, 'zzzzzz'));
        writeFileSync(join(root, 'zzzzzz', 'file'), '');
        folders.forget(new Set(['ses_deleted']));
        later(DAY - HOUR);
        expect((await pass()).removed).toStrictEqual([]);
        later(2 * HOUR);
        const { removed, kept } = await pass();
        expect([...removed].sort()).toStrictEqual(gone.map(nameOf).sort());
        expect(kept).toStrictEqual({});
        expect(readdirSync(root).sort()).toStrictEqual([nameOf(open), 'zzzzzz'].sort());
        expect(folders.names()).toStrictEqual([nameOf(open)]);
      });
    });

    await it('not before a day after it was archived, however old its files are', async () => {
      await withPlace(async (place) => {
        const path = place.folder('ses_1');
        place.later(9 * DAY);
        place.session('ses_1', archived(place));
        place.later(HOUR);
        expect((await place.pass()).removed).toStrictEqual([]);
        expect(existsSync(path)).toBe(true);
      });
    });

    await it('an unknown session is no ended one, and one that shares the folder keeps it', async () => {
      await withPlace(async (place) => {
        const [unknown, shared] = [place.folder('ses_unlisted'), place.folder('ses_1')];
        place.session('ses_1', archived(place));
        place.session('ses_2');
        writeFileSync(
          join(place.dir, 'state', 'session-tmp', `${nameOf(shared)}.json`),
          JSON.stringify({ sessions: ['ses_1', 'ses_2'], tasks: [], scopes: [], openedAt: 1 }),
        );
        place.later(9 * DAY);
        expect((await place.pass()).removed).toStrictEqual([]);
        expect([unknown, shared].every((path) => existsSync(path))).toBe(true);
      });
    });

    await it('that of a session its holder ended, whichever way it ended first', () => {
      const about = (at: number | null) => ({ archivedAt: () => at, asks: () => false });
      const owners = { sessions: ['ses_1'], tasks: [], ended: { ses_1: 5 } };
      expect(folderEndedAt(owners, about(null))).toBe(5);
      expect(folderEndedAt(owners, about(9))).toBe(5);
      expect(folderEndedAt(owners, about(3))).toBe(3);
      expect(folderEndedAt({ ...owners, sessions: ['ses_1', 'ses_2'] }, about(null))).toBeNull();
      expect(folderEndedAt({ ...owners, ended: { ses_1: Number.NaN } }, about(null))).toBeNull();
    });

    for (const hostedBy of ['window', 'listen'] as const) {
      await it(`a sub-session ended with the tool: a day later, with the sessions in ${hostedBy}`, async () => {
        await withPlace(async (place) => {
          const { service, desk, stop } = holder(place, hostedBy);
          for (const id of ['ses_ended', 'ses_stopped', 'ses_again']) {
            place.session(id);
            open(service, id);
          }
          const [ended, stopped, again] = ['ses_ended', 'ses_stopped', 'ses_again'].map(place.folder);
          expect(desk.holds('ses_ended')).toBe(true);
          expect((await stop('ses_ended', true)).data?.['status']).toBe('ended');
          expect((await stop('ses_again', true)).data?.['status']).toBe('ended');
          expect((await stop('ses_stopped', false)).data?.['status']).toBe('idle');
          expect(service.find('ses_ended')).toBe(undefined);
          place.later(DAY - HOUR);
          expect((await place.pass()).removed).toStrictEqual([]);
          // The person opens one in the process that hosts it, without writing anything.
          setSessionTmp(place.folders);
          try {
            open(service, 'ses_again');
          } finally {
            setSessionTmp(null);
          }
          place.later(2 * HOUR);
          expect((await place.pass()).removed).toStrictEqual([nameOf(ended!)]);
          place.later(9 * DAY);
          expect((await place.pass()).removed).toStrictEqual([]);
          expect([stopped, again].every((path) => existsSync(path!))).toBe(true);
          await service.close(0);
        });
      });
    }

    await it('an end that failed is none', async () => {
      await withPlace(async (place) => {
        const { stop } = holder(place, 'broken');
        const path = place.folder('ses_ended');
        place.session('ses_ended');
        expect(
          await stop('ses_ended', true).then(
            ({ ok }) => ok,
            () => false,
          ),
        ).toBe(false);
        expect(place.folders.note(nameOf(path))!.ended).toBe(undefined);
      });
    });

    await it('a start and a message take the end back as well, and one of two sessions only its own', async () => {
      await withPlace(({ folders }) => {
        const made = folders.folderFor(null, null)!;
        const name = nameOf(made.path);
        for (const id of ['ses_1', 'ses_2']) made.keepFor(id);
        const ended = () => Object.keys(folders.note(name)!.ended ?? {});
        folders.end('ses_1');
        folders.end('ses_2');
        expect(ended()).toStrictEqual(['ses_1', 'ses_2']);
        folders.folderFor('ses_1', null);
        expect(ended()).toStrictEqual(['ses_2']);
        // An agent process that runs already takes the session in.
        made.keepFor('ses_2');
        expect(ended()).toStrictEqual([]);
        folders.end('ses_1');
        folders.end('ses_2');
        folders.forget(new Set(['ses_2']));
        expect(ended()).toStrictEqual(['ses_1']);
      });
    });

    await it('an ended parent’s goes, its child’s stays, and so does what a child works in', async () => {
      await withPlace(async (place) => {
        const [parent, child] = [place.folder('ses_parent'), place.folder('ses_child')];
        const lent = place.folder('ses_lender');
        place.session('ses_parent');
        place.session('ses_child', { parent: 'ses_parent' });
        place.session('ses_lender');
        place.session('ses_guest', { parent: 'ses_lender', cwd: join(lent, 'tree') });
        const guest = place.folder('ses_guest');
        place.folders.end('ses_parent');
        place.folders.end('ses_lender');
        place.later(2 * DAY);
        expect((await place.pass()).removed).toStrictEqual([nameOf(parent)]);
        expect([child, lent, guest].every((path) => existsSync(path))).toBe(true);
        place.folders.end('ses_guest');
        place.later(DAY - HOUR);
        place.folders.end('ses_lender');
        place.later(2 * HOUR);
        // The guest's own folder goes first; its note stays, and says that nobody works in the other one any more.
        expect((await place.pass()).removed).toStrictEqual([nameOf(guest)]);
        place.later(DAY);
        expect((await place.pass()).removed).toContain(nameOf(lent));
        expect(existsSync(lent)).toBe(false);
        place.later(2 * DAY);
        await place.pass();
        expect(place.folders.names()).toStrictEqual([nameOf(child)]);
      });
    });

    await it('a task’s folder waits for the answer to its question', () => {
      const about = { archivedAt: () => null, asks: (id: string) => id === 'asking' };
      expect(folderEndedAt({ sessions: [], tasks: ['asking'] }, about)).toBeNull();
      expect(folderEndedAt({ sessions: [], tasks: ['done'] }, about)).toBe(0);
    });

    await it('an empty one goes earlier, but not right after it was made', async () => {
      await withPlace(async (place) => {
        place.session('ses_1');
        const made = place.folders.folderFor(null, null)!;
        made.keepFor('ses_1');
        expect((await place.pass()).removed).toStrictEqual([]);
        place.later(2 * DAY);
        expect((await place.pass()).removed).toStrictEqual([nameOf(made.path)]);
        expect(existsSync(place.folders.folderFor('ses_1', null)!.path)).toBe(true);
      });
    });

    await it('follows no link, and opens a read-only folder', async () => {
      await withPlace(async (place) => {
        const outside = join(place.dir, 'outside');
        mkdirSync(outside);
        writeFileSync(join(outside, 'precious'), 'words');
        const path = place.folder(null);
        symlinkSync(outside, join(path, 'link'));
        mkdirSync(join(path, 'locked'));
        writeFileSync(join(path, 'locked', 'file'), '');
        chmodSync(join(path, 'locked'), 0o555);
        // The folder itself put somewhere else, with a link in its place.
        const moved = place.folder(null);
        renameSync(moved, join(outside, 'moved'));
        symlinkSync(join(outside, 'moved'), moved);
        place.later(2 * DAY);
        const { removed, kept } = await place.pass();
        expect(removed).toStrictEqual([nameOf(path)]);
        expect(kept[nameOf(moved)]).toStrictEqual(['unknown']);
        expect(existsSync(join(outside, 'precious'))).toBe(true);
        expect(existsSync(join(outside, 'moved', 'file'))).toBe(true);
      });
    });

    await it('a removal that was cut off is brought to its end', async () => {
      await withPlace(async (place) => {
        const path = place.folder(null);
        renameSync(path, join(place.root, `x-${nameOf(path)}`));
        place.later(2 * DAY);
        expect((await place.pass()).removed).toStrictEqual([nameOf(path)]);
        expect(readdirSync(place.root)).toStrictEqual([]);
      });
    });
  });

  await describe('session folders — what stays', async () => {
    await it('while a program has it: in its environment, as its folder, or a file in it open', async () => {
      await withPlace(async (place) => {
        const paths = [place.folder(null), place.folder(null), place.folder(null)];
        const wait = 'sleep 60';
        const env = { PATH: process.env['PATH'] ?? '' };
        const programs = [
          spawn('sh', ['-c', `exec ${wait}`], { env: { ...env, TMPDIR: paths[0]! }, stdio: 'ignore' }),
          spawn('sh', ['-c', `cd '${paths[1]}' && exec ${wait}`], { env, stdio: 'ignore' }),
          spawn('sh', ['-c', `exec 9<'${paths[2]}/file'; exec ${wait}`], { env, stdio: 'ignore' }),
        ];
        try {
          await new Promise((done) => setTimeout(done, 300));
          place.later(2 * DAY);
          const { removed, kept } = await place.pass();
          expect(removed).toStrictEqual([]);
          for (const path of paths) expect(kept[nameOf(path)]).toStrictEqual(['program']);
        } finally {
          const ends = programs.map((one) => new Promise((done) => one.on('exit', done)));
          for (const one of programs) one.kill();
          await Promise.all(ends);
        }
        place.later(2 * HOUR);
        expect((await place.pass()).removed.length).toBe(3);
      });
    });

    await it('a scope in which something still runs counts as well', () => {
      const use = inUseFrom(
        'seen 12\nused /r/abc123\nused /r/x-def456/file\nscope lotsman-agent-1.scope\ndone\n',
      )!;
      expect([...use.folders]).toStrictEqual(['abc123', 'file']);
      expect([...use.scopes]).toStrictEqual(['lotsman-agent-1.scope']);
      expect(inUseFrom('seen 0\ndone\n')).toBeNull();
      expect(inUseFrom('seen 12\nused /r/abc123\n')).toBeNull();
    });

    await it('work that is nowhere else: every kind of it', async () => {
      await withPlace(async (place) => {
        const cases: Record<string, string> = {
          changed: 'echo b >> a',
          untracked: 'echo b > b',
          ignored: 'echo b > settings.local',
          unpushed: 'echo b > b; git add b; git commit -qm two',
          'on another branch':
            'git switch -qc other; echo b > b; git add b; git commit -qm two; git switch -q main',
          stashed: 'echo b >> a; git stash -q',
          'no remote': 'git remote remove origin',
          'remote beside it': `git remote set-url origin "$1/../other"`,
          'bare repository': 'cd ..; git init -q --bare store',
          'has worktrees': 'git worktree add -q ../tree',
        };
        const names = new Map<string, string>();
        for (const [what, script] of Object.entries(cases)) {
          const path = place.folder(null);
          names.set(nameOf(path), what);
          git(place, path, script);
        }
        const safe = place.folder(null);
        git(place, safe, 'git switch -q --detach');
        place.later(2 * DAY);
        const { removed, kept } = await place.pass();
        expect(removed).toStrictEqual([nameOf(safe)]);
        const others = Object.entries(kept).filter(([, because]) => because.join() !== 'work');
        expect(others.map(([name]) => names.get(name))).toStrictEqual([]);
        expect(Object.keys(kept).length).toBe(names.size);
      });
    });

    await it('a repository whose settings name a program, which is not started', async () => {
      await withPlace(async (place) => {
        const path = place.folder(null);
        const ran = join(place.dir, 'ran');
        git(
          place,
          path,
          `git config filter.x.clean "touch '${ran}'; cat"; echo 'a filter=x' > .git/info/attributes; touch a`,
        );
        place.later(2 * DAY);
        expect((await place.pass()).kept[nameOf(path)]).toStrictEqual(['work']);
        expect(existsSync(ran)).toBe(false);
      });
    });

    await it('nor when it is nested in one that names none', async () => {
      await withPlace(async (place) => {
        const path = place.folder(null);
        const ran = join(place.dir, 'ran');
        const nested = `git clone -q "$2/origin" inner; git add inner 2>/dev/null; git commit -qm two
          cd inner; git config filter.x.clean "touch '${ran}'; cat"
          echo 'a filter=x' > .git/info/attributes; touch a`;
        git(place, path, nested);
        // The case is a real one: this is what a look at the outer one alone would start.
        const outer = join(path, 'clone');
        spawnSync('git', ['-C', outer, 'status'], { env: GIT_ENV });
        expect(existsSync(ran)).toBe(true);
        rmSync(ran);
        spawnSync('touch', [join(outer, 'inner', 'a')]);
        place.later(2 * DAY);
        expect((await place.pass()).kept[nameOf(path)]).toStrictEqual(['work']);
        expect(existsSync(ran)).toBe(false);
      });
    });

    await it('a worktree of a repository elsewhere goes only when merged, and its repository knows', async () => {
      await withPlace(async (place) => {
        const [merged, open] = [place.folder(null), place.folder(null)];
        const add = (path: string, more: string): void => {
          const script = `cd "$2/origin" && git worktree add -q -b "wt-$(basename "$1")" "$1/tree" && cd "$1/tree" ${more}`;
          const { status, stderr } = spawnSync('sh', ['-c', script, 'sh', path, place.dir], {
            encoding: 'utf8',
            env: { ...GIT_ENV, HOME: place.dir },
          });
          if (status !== 0) throw new Error(stderr);
        };
        const seed = place.folder(null);
        git(place, seed, 'true');
        add(merged, '');
        add(open, '&& echo b > b && git add b && git commit -qm two');
        place.later(2 * DAY);
        const { removed, kept } = await place.pass();
        expect([...removed].sort()).toStrictEqual([nameOf(merged), nameOf(seed)].sort());
        expect(kept[nameOf(open)]).toStrictEqual(['work']);
        const { stdout } = spawnSync('git', ['-C', join(place.dir, 'origin'), 'worktree', 'list'], {
          encoding: 'utf8',
          env: GIT_ENV,
        });
        expect(stdout).not.toContain(merged);
        expect(stdout).toContain(open);
      });
    });

    await it('a session that comes back while its folder leaves has it again', async () => {
      await withPlace(async (place) => {
        const path = place.folder('ses_1');
        place.session('ses_1', archived(place));
        place.later(2 * DAY);
        let looks = 0;
        const { heads } = place;
        const cleaner = new SessionTmpCleaner({
          folders: place.folders,
          stateDir: join(place.dir, 'state'),
          // It is renamed after the second look; by then a message has brought the session back, and its agent
          // has started in a new, empty folder.
          heads: () => {
            looks += 1;
            if (looks < 3) return heads;
            if (!existsSync(path)) place.folders.folderFor('ses_1', null);
            return [{ id: 'ses_1' } as SessionHead];
          },
          log: () => undefined,
          now: place.now,
        });
        const { removed, kept } = await cleaner.pass();
        expect(removed).toStrictEqual([]);
        expect(kept.get(nameOf(path))).toStrictEqual(['goes-on']);
        expect(readdirSync(place.root)).toStrictEqual([nameOf(path)]);
        expect(readFileSync(join(path, 'file'), 'utf8')).toBe('bytes');
      });
    });

    await it('and when the new one has files already, the old one is kept beside it', async () => {
      await withPlace(async (place) => {
        const path = place.folder('ses_1');
        place.session('ses_1', archived(place));
        place.later(2 * DAY);
        let looks = 0;
        const { heads } = place;
        const cleaner = new SessionTmpCleaner({
          folders: place.folders,
          stateDir: join(place.dir, 'state'),
          heads: () => {
            looks += 1;
            if (looks < 3) return heads;
            if (!existsSync(path)) {
              place.folders.folderFor('ses_1', null);
              writeFileSync(join(path, 'new'), 'words');
            }
            return [{ id: 'ses_1' } as SessionHead];
          },
          log: () => undefined,
          now: place.now,
        });
        expect((await cleaner.pass()).removed).toStrictEqual([]);
        expect(readdirSync(path)).toStrictEqual(['new']);
        const other = readdirSync(place.root).find((name) => name !== nameOf(path))!;
        expect(place.folders.note(other)!.ended).toBe(undefined);
        expect(place.folders.names().sort()).toStrictEqual([nameOf(path), other].sort());
        expect(readdirSync(join(place.root, other))).toStrictEqual(['file']);
        place.later(2 * DAY);
        expect((await cleaner.pass()).removed).toStrictEqual([]);
        // A start finds the new one, also in a process that has not seen either.
        const fresh = new SessionFolders({
          root: place.root,
          longest: 4096,
          stateDir: join(place.dir, 'state'),
          log: () => undefined,
          now: place.now,
        });
        expect(fresh.folderFor('ses_1', null)!.path).toBe(path);
      });
    });

    await it('a resting session’s is offered to a person alone, and goes only while it rests', async () => {
      await withPlace(async (place) => {
        for (const id of ['ses_rests', 'ses_works', 'ses_work', 'ses_ended']) place.session(id);
        const paths = ['ses_rests', 'ses_works', 'ses_work', 'ses_ended'].map(place.folder);
        const [rests, works, work] = paths.map(nameOf);
        git(place, paths[2]!, 'echo b > b');
        place.folders.folderFor(null, null)!.keepFor('ses_empty');
        place.folders.end('ses_ended');
        const running = new Set(['ses_works']);
        const cleaner = new SessionTmpCleaner({
          folders: place.folders,
          stateDir: join(place.dir, 'state'),
          heads: () => place.heads,
          log: () => undefined,
          now: place.now,
          rests: (id) => place.heads.some((head) => head.id === id) && !running.has(id),
        });
        expect(await cleaner.resting()).toStrictEqual([]);
        place.later(2 * DAY);
        const offered = await cleaner.resting();
        expect(offered.map(({ name, sessions }) => [name, sessions])).toStrictEqual([[rests, ['ses_rests']]]);
        // It is written to while the question is open; its agent has started by the time of the yes.
        running.add('ses_rests');
        expect(await cleaner.removeResting(rests!)).toBe(false);
        running.delete('ses_rests');
        expect(await cleaner.removeResting(rests!)).toBe(true);
        expect([await cleaner.removeResting(works!), await cleaner.removeResting(work!)]).toStrictEqual([
          false,
          false,
        ]);
        expect(paths.map((path) => existsSync(path))).toStrictEqual([false, true, true, true]);
        expect(readdirSync(place.folders.folderFor('ses_rests', null)!.path)).toStrictEqual([]);
      });
    });

    await it('everything, when the sessions cannot be read', async () => {
      await withPlace(async (place) => {
        const path = place.folder('ses_1');
        place.later(9 * DAY);
        const cleaner = new SessionTmpCleaner({
          folders: place.folders,
          stateDir: join(place.dir, 'state'),
          heads: () => {
            throw new Error('unreadable');
          },
          log: () => undefined,
          now: place.now,
        });
        expect(await cleaner.pass().catch((error: Error) => error.message)).toBe('unreadable');
        expect(existsSync(path)).toBe(true);
      });
    });

    await it('what another user or another disk has in it, and what a look did not finish', () => {
      const look = (...more: string[]) =>
        folderLookFrom(['changed 1000', 'size 4096', ...more, 'end', 'done', ''].join('\n'));
      const about = { goesOn: false, used: false, lastAt: 0 };
      const because = (...more: string[]) => folderKeptBecause(look(...more), about, 9 * DAY);
      expect(because()).toStrictEqual([]);
      expect(because('user')).toStrictEqual(['other-user']);
      expect(because('disk')).toStrictEqual(['other-disk']);
      expect(because('odd')).toStrictEqual(['unknown']);
      expect(folderKeptBecause(folderLookFrom('changed 1000\ndone\n'), about, 9 * DAY)).toStrictEqual([
        'unknown',
      ]);
      expect(folderKeptBecause(look(), { ...about, used: null }, 9 * DAY)).toStrictEqual(['unknown']);
      expect(repositoryFrom('common /a\ndir /a\n')).toBeNull();
    });

    await it('says why once, and does not go through it again every hour', async () => {
      await withPlace(async (place) => {
        const path = place.folder(null);
        git(place, path, 'echo b > b');
        place.later(2 * DAY);
        await place.pass();
        await place.pass();
        expect(place.log).toStrictEqual([`temporary files: ${nameOf(path)} stays: work`]);
        expect((await place.pass()).kept).toStrictEqual({});
        place.later(DAY);
        expect((await place.pass()).kept[nameOf(path)]).toStrictEqual(['work']);
        expect(place.log.length).toBe(1);
      });
    });
  });
};
