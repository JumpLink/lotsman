import { describe, expect, it } from '@gjsify/unit';

import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createSessionStore,
  labelOf,
  newSession,
  withArchived,
  withFavourite,
  withParent,
  withUserTitle,
  withMcp,
  withReported,
  withWanted,
  type TranscriptEntry,
} from '@lotsman/session';

import { STORE_WRITER_ENV, WRITES_PER_PROCESS } from './store-writer.ts';

const AT = '2026-09-30T10:00:00.000Z';

async function withTempDir(run: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-store-'));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default async () => {
  await describe('createSessionStore — round trip', async () => {
    await it('creates, reads back, and lists newest first', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        const older = newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: '2026-09-29T00:00:00.000Z' });
        const newer = newSession({ id: 'b', agent: 'opencode', cwd: '/tmp', at: '2026-09-30T00:00:00.000Z' });
        store.create(older);
        store.create(newer);
        expect(store.all().map((r) => r.id)).toStrictEqual(['b', 'a']);
        expect(store.get('a')?.agent).toBe('opencode');
      });
    });

    await it('keeps agentSource through a write, and reads an old record without it', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', agentSource: 'bundled', cwd: '/tmp', at: AT }));
        store.create(newSession({ id: 'b', agent: 'opencode', cwd: '/tmp', at: AT }));
        const reread = createSessionStore(file);
        expect(reread.get('a')?.agentSource).toBe('bundled');
        expect(reread.get('b')?.agentSource).toBe(undefined);
      });
    });

    await it('a missing file reads as empty, not an error', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'does-not-exist.json'));
        expect(store.all()).toStrictEqual([]);
      });
    });
  });

  await describe('createSessionStore — create / update / append / remove', async () => {
    await it('create refuses a duplicate id', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        const record = newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT });
        store.create(record);
        expect(() => store.create(record)).toThrow(/already exists/);
      });
    });

    await it('update on a missing id throws', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        expect(() => store.update('no-such-id', (r) => r)).toThrow(/no session with id/);
      });
    });

    await it('append adds turns', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        store.append('a', [{ kind: 'agent', text: 'hello', at: AT }]);
        expect(store.get('a')?.turns).toStrictEqual([{ kind: 'agent', text: 'hello', at: AT }]);
      });
    });

    await it('remove returns false for an unknown id, true when it removed one', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        expect(store.remove('no-such-id')).toStrictEqual([]);
        expect(store.remove('a')).toStrictEqual(['a']);
        expect(store.get('a')).toBe(undefined);
      });
    });
  });

  await describe('createSessionStore — file permissions and atomicity', async () => {
    await it('writes the file 0600 in a 0700 directory', async () => {
      if (process.platform === 'win32') return;
      await withTempDir(async (dir) => {
        const file = join(dir, 'nested', 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(statSync(join(dir, 'nested')).mode & 0o777).toBe(0o700);
      });
    });

    await it('leaves no temp file behind after a write', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        expect(readdirSync(dir).sort()).toStrictEqual(['sessions.d', 'sessions.json']);
        expect(readdirSync(join(dir, 'sessions.d')).sort()).toStrictEqual(['a.json', 'a.jsonl']);
      });
    });
  });

  await describe('createSessionStore — the version and authority canaries', async () => {
    await it('a truncated file throws a message naming the file', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        writeFileSync(file, '{ "version": 1, "sessions": [ ');
        const store = createSessionStore(file);
        expect(() => store.all()).toThrow(/sessions\.json is not valid JSON/);
      });
    });

    await it('a file whose version is wrong throws a message naming the version', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        writeFileSync(file, JSON.stringify({ version: 3, sessions: [] }));
        const store = createSessionStore(file);
        expect(() => store.all()).toThrow(/version 3/);
      });
    });

    await it('a file that grew an "allow" key by hand is rejected on read — the canary', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const record = { ...newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }), allow: ['*'] };
        writeFileSync(file, JSON.stringify({ version: 1, sessions: [record] }));
        const store = createSessionStore(file);
        expect(() => store.all()).toThrow(/may not carry "allow"/);
      });
    });
  });

  await describe('createSessionStore — structured tool and host records (#43)', async () => {
    await it('round-trips a host entry and a tool record unchanged', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        const turns: TranscriptEntry[] = [
          {
            kind: 'host',
            text: 'Order placed',
            at: AT,
            host: { type: 'order', data: { id: 7 }, icon: 'cart-symbolic' },
          },
          {
            kind: 'tool',
            text: 'execute — completed',
            at: AT,
            toolCallId: 'call_1',
            tool: {
              status: 'completed',
              rawInput: { code: 'tools.shop.place_order({})' },
              mcp: [{ server: 'shop', tool: 'place_order', source: 'reported', input: { sku: 'A1' } }],
            },
          },
        ];
        store.append('a', turns);
        expect(createSessionStore(file).get('a')?.turns).toStrictEqual(turns);
      });
    });

    await it('reads a file written before the records existed exactly as before', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const turns = [
          { kind: 'tool', text: 'read a.ts — completed', at: AT, toolCallId: 'call_1' },
          { kind: 'agent', text: 'done', at: AT },
        ];
        const record = { ...newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }), turns };
        writeFileSync(file, JSON.stringify({ version: 1, sessions: [record] }));
        expect(createSessionStore(file).get('a')?.turns).toStrictEqual(turns);
      });
    });

    await it('drops an unreadable record and keeps the line, rather than rejecting the file', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const turns = [
          { kind: 'tool', text: 'a — completed', at: AT, tool: 'garbage' },
          { kind: 'tool', text: 'b — completed', at: AT, tool: { mcp: [{ server: 1 }] } },
          { kind: 'tool', text: 'c — completed', at: AT, tool: { rawInputOmitted: false } },
          { kind: 'host', text: 'd', at: AT, host: { type: '' } },
          { kind: 'host', text: 'e', at: AT, host: { type: 'x', icon: 3 } },
        ];
        const record = { ...newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }), turns };
        writeFileSync(file, JSON.stringify({ version: 1, sessions: [record] }));
        expect(createSessionStore(file).get('a')?.turns).toStrictEqual([
          { kind: 'tool', text: 'a — completed', at: AT },
          { kind: 'tool', text: 'b — completed', at: AT },
          { kind: 'tool', text: 'c — completed', at: AT },
          { kind: 'host', text: 'd', at: AT },
          { kind: 'host', text: 'e', at: AT },
        ]);
      });
    });
  });

  await describe('createSessionStore — session titles', async () => {
    await it('a rename and an agent title survive a write and a fresh read', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT, title: 'prompt' }));
        store.append('a', [
          { kind: 'system', text: 'title: Agent title', at: AT, agentTitle: 'Agent title' },
        ]);
        store.update('a', (record) => withUserTitle(record, 'My name'));
        store.append('a', [{ kind: 'system', text: 'title: Later', at: AT, agentTitle: 'Later' }]);
        const reread = createSessionStore(file).get('a');
        expect(reread?.userTitle).toBe('My name');
        expect(reread?.agentTitle).toBe('Later');
        expect(reread ? labelOf(reread) : '').toBe('My name');
      });
    });

    await it('a cleared name leaves no key on disk', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        store.update('a', (record) => withUserTitle(record, 'Mine'));
        store.update('a', (record) => withUserTitle(record, ''));
        expect(readFileSync(join(dir, 'sessions.d', 'a.json'), 'utf8').includes('userTitle')).toBe(false);
      });
    });

    await it('a hand-edited name that is no text is dropped on read', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const onDisk = join(dir, 'sessions.d', 'a.json');
        createSessionStore(file).create(
          newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT, title: 'prompt' }),
        );
        const head = JSON.parse(readFileSync(onDisk, 'utf8')) as Record<string, unknown>;
        writeFileSync(onDisk, JSON.stringify({ ...head, userTitle: 7 }));
        expect(createSessionStore(file).get('a')?.userTitle).toBe(undefined);
        expect(createSessionStore(file).all()[0]?.userTitle).toBe(undefined);
      });
    });

    await it('keeps the picked model and effort, drops the field with the last one, and never reads a mode', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const onDisk = join(dir, 'sessions.d', 'a.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        const picked = store.update('a', (record) => withWanted(record, { model: 'm', effort: 'high' }));
        // A setting is not something that was said: the list does not move.
        expect(picked?.updatedAt).toBe(AT);
        expect(createSessionStore(file).get('a')?.wanted).toStrictEqual({ model: 'm', effort: 'high' });
        const raw = readFileSync(onDisk, 'utf8');
        expect(raw.includes('"effort"')).toBe(true);
        writeFileSync(onDisk, raw.replace('"effort"', '"mode"'));
        expect(createSessionStore(file).get('a')?.wanted).toStrictEqual({ model: 'm' });
        store.update('a', (record) => withWanted(record, {}));
        expect(readFileSync(onDisk, 'utf8').includes('wanted')).toBe(false);
      });
    });

    await it('keeps what the agent last reported beside the pick, without moving the session', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const onDisk = join(dir, 'sessions.d', 'a.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        expect(createSessionStore(file).get('a')?.reported).toBe(undefined);
        store.update('a', (record) => withWanted(record, { effort: 'high' }));
        const seen = store.update('a', (record) => withReported(record, { model: 'm', effort: 'low' }));
        expect(seen?.updatedAt).toBe(AT);
        const read = createSessionStore(file).get('a');
        expect(read?.reported).toStrictEqual({ model: 'm', effort: 'low' });
        expect(read?.wanted).toStrictEqual({ effort: 'high' });
        // Written by hand: a mode is dropped, and something that is no object costs only the field.
        const raw = JSON.parse(readFileSync(onDisk, 'utf8'));
        writeFileSync(onDisk, JSON.stringify({ ...raw, reported: { model: 'm', mode: 'plan' } }));
        expect(createSessionStore(file).get('a')?.reported).toStrictEqual({ model: 'm' });
        writeFileSync(onDisk, JSON.stringify({ ...raw, reported: 'm' }));
        expect(createSessionStore(file).get('a')?.reported).toBe(undefined);
      });
    });

    await it('keeps the names of the MCP servers a session has on, and nothing that is no name (ADR 0052)', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const onDisk = join(dir, 'sessions.d', 'a.json');
        const store = createSessionStore(file);
        const at = { agent: 'opencode', cwd: '/tmp', at: AT };
        store.create(newSession({ id: 'a', ...at, mcp: ['lotsman'] }));
        store.create(newSession({ id: 'old', ...at }));
        const changed = store.update('a', (record) => withMcp(record, ['lotsman', 'notes', 'notes']));
        expect(changed?.updatedAt).toBe(AT);
        expect(createSessionStore(file).get('a')?.mcp).toStrictEqual(['lotsman', 'notes']);
        // Nobody said anything about the old one, and none at all is something else.
        expect(createSessionStore(file).get('old')?.mcp).toBe(undefined);
        store.update('a', (record) => withMcp(record, []));
        expect(createSessionStore(file).get('a')?.mcp).toStrictEqual([]);
        // A hand edit cannot smuggle a command, a header or a token in.
        const raw = JSON.parse(readFileSync(onDisk, 'utf8')) as Record<string, unknown>;
        raw['mcp'] = ['notes', '/bin/sh -c x', { name: 'x', command: 'y' }, 'Authorization: k', 7];
        writeFileSync(onDisk, JSON.stringify(raw));
        expect(createSessionStore(file).get('a')?.mcp).toStrictEqual(['notes']);
      });
    });

    await it('hand-edited images that are not previews are dropped, the line stays', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const good = { mimeType: 'image/jpeg', data: 'AAAA', width: 2, height: 1 };
        const record = {
          ...newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }),
          turns: [
            { kind: 'user', text: 'kept', at: AT, images: [null] },
            { kind: 'user', text: 'whole', at: AT, images: [good] },
          ],
        };
        writeFileSync(file, JSON.stringify({ version: 1, sessions: [record] }));
        const turns = createSessionStore(file).get('a')?.turns ?? [];
        expect(turns[0]?.text).toBe('kept');
        expect(turns[0]?.images).toBe(undefined);
        expect(turns[1]?.images).toStrictEqual([good]);
      });
    });

    await it('a hand-edited title that is not a string is dropped, not fatal', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const record = {
          ...newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }),
          userTitle: 42,
          agentTitle: '',
        };
        writeFileSync(file, JSON.stringify({ version: 1, sessions: [record] }));
        const reread = createSessionStore(file).get('a');
        expect(reread?.userTitle).toBe(undefined);
        expect(reread?.agentTitle).toBe(undefined);
        expect(reread ? labelOf(reread) : '').toBe('a');
      });
    });

    await it('a hand-edited movedTo that is not whole is dropped, a whole one is kept', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const base = newSession({ id: 'a', agent: 'pi', cwd: '/tmp', at: AT });
        const whole = { device: 'dev_phone', name: 'Phone', at: AT };
        writeFileSync(
          file,
          JSON.stringify({
            version: 1,
            sessions: [
              { ...base, id: 'a', movedTo: whole },
              { ...base, id: 'b', movedTo: { device: 'dev_phone' } },
              { ...base, id: 'c', movedTo: 'phone' },
              { ...base, id: 'd', movedTo: { device: 5, name: 'x', at: AT } },
            ],
          }),
        );
        const store = createSessionStore(file);
        expect(store.get('a')?.movedTo).toStrictEqual(whole);
        for (const id of ['b', 'c', 'd']) expect(store.get(id)?.movedTo).toBe(undefined);
      });
    });
  });

  await describe('createSessionStore — one file per session (ADR 0042)', async () => {
    const v1 = (file: string, sessions: unknown[]) =>
      writeFileSync(file, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`);

    await it('writes a record file and a transcript file per session, and a marker in place of the store', async () => {
      if (process.platform === 'win32') return;
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        store.appendMany(new Map([['a', [{ kind: 'user' as const, text: 'one', at: AT }]]]));
        expect(JSON.parse(readFileSync(file, 'utf8'))).toStrictEqual({ version: 2, layout: 'sessions.d' });
        const sessions = join(dir, 'sessions.d');
        expect(readdirSync(sessions).sort()).toStrictEqual(['a.json', 'a.jsonl']);
        expect(statSync(sessions).mode & 0o777).toBe(0o700);
        expect(statSync(join(sessions, 'a.json')).mode & 0o777).toBe(0o600);
        expect(statSync(join(sessions, 'a.jsonl')).mode & 0o777).toBe(0o600);
        expect(readFileSync(join(sessions, 'a.json'), 'utf8').includes('"turns"')).toBe(false);
      });
    });

    await it('an append adds lines and leaves the earlier ones byte for byte', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        store.appendMany(new Map([['a', [{ kind: 'user' as const, text: 'one', at: AT }]]]));
        const transcript = join(dir, 'sessions.d', 'a.jsonl');
        const before = readFileSync(transcript, 'utf8');
        const later = '2026-09-30T11:00:00.000Z';
        store.appendMany(
          new Map([['a', [{ kind: 'agent' as const, text: 'two', at: later, agentTitle: 'Named' }]]]),
        );
        const after = readFileSync(transcript, 'utf8');
        expect(after.startsWith(before)).toBe(true);
        expect(after.trimEnd().split('\n').length).toBe(2);
        const reread = createSessionStore(file).get('a');
        expect(reread?.turns.map((turn) => turn.text)).toStrictEqual(['one', 'two']);
        expect(reread?.updatedAt).toBe(later);
        expect(reread?.agentTitle).toBe('Named');
      });
    });

    await it('a conversation that cannot be written costs no other its lines', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        for (const id of ['a', 'b']) store.create(newSession({ id, agent: 'opencode', cwd: '/tmp', at: AT }));
        writeFileSync(join(dir, 'sessions.d', 'a.json'), '{');
        const lines = [{ kind: 'agent' as const, text: 'two', at: AT }];
        const result = store.appendMany(
          new Map([
            ['a', lines],
            ['gone', lines],
            ['b', lines],
          ]),
        );
        expect([...result.failed.keys()]).toStrictEqual(['a']);
        expect(result.missing).toStrictEqual(['gone']);
        expect(store.get('b')?.turns.map((turn) => turn.text)).toStrictEqual(['two']);
      });
    });

    await it('lines whose record could not be written are taken back, so a second try adds none twice', async () => {
      // A read-only directory still takes an append to a file in it, but no new file; root ignores it.
      if (process.platform === 'win32' || process.getuid?.() === 0) return;
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        store.appendMany(new Map([['a', [{ kind: 'agent' as const, text: 'one', at: AT }]]]));
        const sessions = join(dir, 'sessions.d');
        const before = readFileSync(join(sessions, 'a.jsonl'), 'utf8');
        const more = new Map([['a', [{ kind: 'agent' as const, text: 'two', at: AT }]]]);
        chmodSync(sessions, 0o500);
        try {
          expect([...store.appendMany(more).failed.keys()]).toStrictEqual(['a']);
        } finally {
          chmodSync(sessions, 0o700);
        }
        expect(readFileSync(join(sessions, 'a.jsonl'), 'utf8')).toBe(before);
        store.appendMany(more);
        expect(store.get('a')?.turns.map((turn) => turn.text)).toStrictEqual(['one', 'two']);
      });
    });

    await it('moves a version 1 store over once, keeping it as a backup', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const record = {
          ...newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }),
          userTitle: 'Mine',
          turns: [{ kind: 'user', text: 'one', at: AT }],
        };
        v1(file, [record, newSession({ id: 'b', agent: 'pi', cwd: '/tmp', at: AT })]);
        const original = readFileSync(file, 'utf8');
        const store = createSessionStore(file);
        expect(store.get('a')).toStrictEqual(record);
        expect(
          store
            .all()
            .map((r) => r.id)
            .sort(),
        ).toStrictEqual(['a', 'b']);
        expect(readFileSync(join(dir, 'sessions.v1-backup.json'), 'utf8')).toBe(original);
        expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(2);
        expect(readdirSync(dir).sort()).toStrictEqual([
          'sessions.d',
          'sessions.json',
          'sessions.v1-backup.json',
        ]);
      });
    });

    await it('a version 1 store beside a directory moves over again, and the directory is kept aside', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        v1(file, [{ ...newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }), userTitle: 'Kept' }]);
        // A move cut short before the marker, or a backup put back by hand: a directory that holds
        // sessions the version 1 file does not. It is never deleted.
        createSessionStore(join(dir, 'other.json')).create(
          newSession({ id: 'newer', agent: 'pi', cwd: '/tmp', at: AT }),
        );
        renameSync(join(dir, 'other.d'), join(dir, 'sessions.d'));
        const store = createSessionStore(file);
        expect(store.all().map((r) => r.id)).toStrictEqual(['a']);
        expect(store.get('a')?.userTitle).toBe('Kept');
        const aside = readdirSync(dir).filter((name) => name.startsWith('sessions.d.before-'));
        expect(aside.length).toBe(1);
        expect(readdirSync(join(dir, aside[0] ?? '')).sort()).toStrictEqual(['newer.json', 'newer.jsonl']);
      });
    });

    await it('a version 1 record without turns moves over with an empty transcript', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const { turns: _turns, ...bare } = newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT });
        v1(file, [bare]);
        expect(createSessionStore(file).get('a')?.turns).toStrictEqual([]);
      });
    });

    await it('a read that meets an append in progress waits for the writer and sees the whole line', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        createSessionStore(file).create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        const transcript = join(dir, 'sessions.d', 'a.jsonl');
        const whole = `${JSON.stringify({ kind: 'agent', text: 'streamed', at: AT })}\n`;
        // Another process holds the lock and has written half of its line.
        writeFileSync(transcript, whole.slice(0, 10));
        writeFileSync(`${file}.lock`, `424242 other-token -\n`);
        const store = createSessionStore(file, {
          lock: {
            waitMs: 1000,
            alive: () => true,
            sleep: () => {
              writeFileSync(transcript, whole);
              rmSync(`${file}.lock`, { force: true });
            },
          },
        });
        expect(store.get('a')?.turns.map((turn) => turn.text)).toStrictEqual(['streamed']);
      });
    });

    await it('a very long id gets a short file name and still reads back', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        const long = `ses_${'x'.repeat(400)}`;
        store.create(newSession({ id: long, agent: 'opencode', cwd: '/tmp', at: AT }));
        store.appendMany(new Map([[long, [{ kind: 'user' as const, text: 'one', at: AT }]]]));
        expect(store.get(long)?.turns.length).toBe(1);
        expect(store.all().map((r) => r.id)).toStrictEqual([long]);
        expect(readdirSync(join(dir, 'sessions.d')).every((name) => name.length < 200)).toBe(true);
      });
    });

    await it('drops a torn last line, and the next append starts on a line of its own', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        store.appendMany(new Map([['a', [{ kind: 'user' as const, text: 'one', at: AT }]]]));
        const transcript = join(dir, 'sessions.d', 'a.jsonl');
        writeFileSync(transcript, `${readFileSync(transcript, 'utf8')}{"kind":"agent","te`);
        expect(store.get('a')?.turns.map((turn) => turn.text)).toStrictEqual(['one']);
        store.appendMany(new Map([['a', [{ kind: 'agent' as const, text: 'two', at: AT }]]]));
        expect(store.get('a')?.turns.map((turn) => turn.text)).toStrictEqual(['one', 'two']);
      });
    });

    await it('a change that is not an append rewrites the transcript', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        store.append('a', [
          { kind: 'user', text: 'one', at: AT },
          { kind: 'agent', text: 'two', at: AT },
        ]);
        store.update('a', (record) => ({ ...record, turns: [{ kind: 'user', text: 'only', at: AT }] }));
        expect(store.get('a')?.turns.map((turn) => turn.text)).toStrictEqual(['only']);
      });
    });

    await it('names files safely for an id with a slash or dots, and remove takes both files', async () => {
      await withTempDir(async (dir) => {
        const store = createSessionStore(join(dir, 'sessions.json'));
        for (const id of ['../escape', 'a/b', '.hidden']) {
          store.create(newSession({ id, agent: 'opencode', cwd: '/tmp', at: AT }));
          expect(store.get(id)?.id).toBe(id);
        }
        expect(readdirSync(dir).sort()).toStrictEqual(['sessions.d', 'sessions.json']);
        expect(readdirSync(join(dir, 'sessions.d')).every((name) => !name.startsWith('.'))).toBe(true);
        expect(store.remove('a/b')).toStrictEqual(['a/b']);
        expect(
          store
            .all()
            .map((r) => r.id)
            .sort(),
        ).toStrictEqual(['../escape', '.hidden']);
        expect(readdirSync(join(dir, 'sessions.d')).length).toBe(4);
      });
    });
  });

  await describe('createSessionStore — one writer at a time (the lock)', async () => {
    // Several processes write this file (the window, `lotsman listen`, `lotsman mcp`). Without a lock,
    // one that read before another's write and wrote after it dropped that write: a rename was lost.
    const OTHER = 424242;
    const THIRD = 434343;
    // A pid is probed only within this process's pid namespace, so the fixtures name it.
    const NS = (() => {
      try {
        return readlinkSync('/proc/self/ns/pid');
      } catch {
        return '-';
      }
    })();
    const clock = () => {
      let t = 1_000_000_000_000;
      return { now: () => t, sleep: (ms: number) => void (t += ms) };
    };
    const seed = (file: string) =>
      createSessionStore(file).create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));

    await it('leaves no lock behind after a write, nor after a change that throws', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const store = createSessionStore(file);
        store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        expect(existsSync(`${file}.lock`)).toBe(false);
        expect(() =>
          store.update('a', () => {
            throw new Error('caller failed');
          }),
        ).toThrow();
        expect(existsSync(`${file}.lock`)).toBe(false);
        expect(readdirSync(dir).sort()).toStrictEqual(['sessions.d', 'sessions.json']);
      });
    });

    await it('waits for a live holder and gives up with its pid, writing nothing', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        seed(file);
        writeFileSync(`${file}.lock`, `${OTHER} other-token ${NS}\n`);
        const time = clock();
        const store = createSessionStore(file, { lock: { waitMs: 50, alive: () => true, ...time } });
        expect(() => store.update('a', (r) => withUserTitle(r, 'Lotsman'))).toThrow(String(OTHER));
        expect(createSessionStore(file).get('a')?.userTitle).toBe(undefined);
        expect(readFileSync(`${file}.lock`, 'utf8')).toBe(`${OTHER} other-token ${NS}\n`);
      });
    });

    await it('writes once the holder lets go', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        seed(file);
        writeFileSync(`${file}.lock`, `${OTHER} other-token ${NS}\n`);
        const store = createSessionStore(file, {
          lock: { waitMs: 1000, alive: () => true, sleep: () => rmSync(`${file}.lock`, { force: true }) },
        });
        store.update('a', (r) => withUserTitle(r, 'Lotsman'));
        expect(createSessionStore(file).get('a')?.userTitle).toBe('Lotsman');
        expect(existsSync(`${file}.lock`)).toBe(false);
      });
    });

    await it('takes over a lock whose holder is gone', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        seed(file);
        writeFileSync(`${file}.lock`, `${OTHER} other-token ${NS}\n`);
        const store = createSessionStore(file, { lock: { waitMs: 50, alive: (pid) => pid !== OTHER } });
        store.update('a', (r) => withUserTitle(r, 'Lotsman'));
        expect(createSessionStore(file).get('a')?.userTitle).toBe('Lotsman');
        expect(existsSync(`${file}.lock`)).toBe(false);
      });
    });

    await it('leaves a young lock that names no holder alone, and takes over an old one', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        seed(file);
        writeFileSync(`${file}.lock`, '');
        let t = statSync(`${file}.lock`).mtimeMs;
        const fresh = createSessionStore(file, {
          lock: { waitMs: 50, alive: () => true, now: () => t, sleep: (ms) => void (t += ms) },
        });
        expect(() => fresh.update('a', (r) => withUserTitle(r, 'early'))).toThrow();
        const old = createSessionStore(file, {
          lock: {
            waitMs: 50,
            alive: () => true,
            now: () => statSync(file).mtimeMs + 60_000,
            sleep: () => {},
          },
        });
        old.update('a', (r) => withUserTitle(r, 'Lotsman'));
        expect(createSessionStore(file).get('a')?.userTitle).toBe('Lotsman');
      });
    });

    await it('never removes a lock that changed hands while it was judged stale', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        seed(file);
        const lock = `${file}.lock`;
        writeFileSync(lock, `${OTHER} dead-token ${NS}\n`);
        const time = clock();
        const store = createSessionStore(file, {
          lock: {
            waitMs: 20,
            ...time,
            // Between our read and our takeover a third process took the lock over itself.
            alive: (pid) => {
              if (pid === OTHER) {
                writeFileSync(lock, `${THIRD} third-token ${NS}\n`);
                return false;
              }
              return true;
            },
          },
        });
        expect(() => store.update('a', (r) => withUserTitle(r, 'Lotsman'))).toThrow(String(THIRD));
        expect(readFileSync(lock, 'utf8')).toBe(`${THIRD} third-token ${NS}\n`);
        expect(createSessionStore(file).get('a')?.userTitle).toBe(undefined);
      });
    });

    await it("judges a holder in another pid namespace by the lock's age alone", async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        seed(file);
        writeFileSync(`${file}.lock`, `${OTHER} other-token pid:[1]\n`);
        const time = clock();
        // Its pid means nothing here: "not alive" must not steal a live writer's lock.
        const store = createSessionStore(file, { lock: { waitMs: 50, alive: () => false, ...time } });
        expect(() => store.update('a', (r) => withUserTitle(r, 'Lotsman'))).toThrow(String(OTHER));
        const later = createSessionStore(file, {
          lock: { waitMs: 50, alive: () => false, now: () => statSync(file).mtimeMs + 11 * 60_000 },
        });
        later.update('a', (r) => withUserTitle(r, 'Lotsman'));
        expect(createSessionStore(file).get('a')?.userTitle).toBe('Lotsman');
      });
    });

    await it('loses no write when several processes write at once', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        seed(file);
        // The test bundle again, as a writer (`test.mts`): on GJS it is `gjs -m <bundle>`.
        const bundle = process.argv[1]!;
        const [command, args] =
          'imports' in globalThis ? ['gjs', ['-m', bundle]] : [process.execPath, [bundle]];
        const writer = (): Promise<number | null> =>
          new Promise((done, fail) => {
            const child = spawn(command as string, args as string[], {
              env: { ...process.env, [STORE_WRITER_ENV]: file },
              stdio: 'ignore',
            });
            child.on('error', fail);
            child.on('close', done);
          });
        expect(await Promise.all([writer(), writer(), writer()])).toStrictEqual([0, 0, 0]);
        expect(createSessionStore(file).get('a')?.userTitle).toBe(String(3 * WRITES_PER_PROCESS));
        expect(readdirSync(dir).sort()).toStrictEqual(['sessions.d', 'sessions.json']);
      });
    }, 60_000);

    await it("keeps a rename another store wrote between this store's writes", async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'sessions.json');
        const writer = createSessionStore(file);
        writer.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
        writer.append('a', [{ kind: 'user', text: 'one', at: AT }]);
        createSessionStore(file).update('a', (r) => withUserTitle(r, 'Lotsman'));
        writer.append('a', [{ kind: 'agent', text: 'two', at: AT }]);
        const reread = createSessionStore(file).get('a');
        expect(reread?.userTitle).toBe('Lotsman');
        expect(reread?.turns.length).toBe(2);
      });
    });
  });

  await describe('createSessionStore — a page beside the transcript (ADR 0066)', async () => {
    const [one, two] = ['1', '2'].map((digit) => digit.repeat(32)) as [string, string];
    const shown = (text: string, page?: string): TranscriptEntry => ({
      kind: 'agent',
      text,
      at: AT,
      fragment: { id: text, data: {}, ...(page ? { page } : {}) },
    });
    const pages = (dir: string) =>
      readdirSync(join(dir, 'sessions.d')).filter((name) => name.endsWith('.html'));
    const seeded = (dir: string, ids = ['a']) => {
      const store = createSessionStore(join(dir, 'sessions.json'));
      for (const id of ids) store.create(newSession({ id, agent: 'opencode', cwd: '/tmp', at: AT }));
      return store;
    };

    await it('is a file of the person’s alone, and no session', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        store.keepPage('a', one, '<p>ä');
        store.keepPage('a', one, '<p>ä');
        expect(pages(dir)).toStrictEqual([`a.page.${one}.html`]);
        expect(statSync(join(dir, 'sessions.d', pages(dir)[0]!)).mode & 0o777).toBe(0o600);
        expect(createSessionStore(join(dir, 'sessions.json')).page('a', one)).toBe('<p>ä');
        expect([store.page('a', two), store.page('b', one)]).toStrictEqual([null, null]);
        expect(store.heads().length).toBe(1);
      });
    });

    await it('takes no other name, and none for a session that is not there', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        for (const name of ['../a', 'x', '', 'A'.repeat(32), `${one}/`]) {
          expect(() => store.keepPage('a', name, 'x')).toThrow(/no name/);
          expect(store.page('a', name)).toBe(null);
        }
        expect(() => store.keepPage('b', one, 'x')).toThrow(/no session/);
        store.append('a', [shown('kept', one)]);
        expect(store.get('a')?.turns[0]?.fragment?.page).toBe(one);
      });
    });

    await it('goes with its session and with no other, also from the copies', async () => {
      await withTempDir(async (dir) => {
        // `a.page.x` is an id like any other, and its files do not begin like those of `a`.
        const store = seeded(dir, ['a', 'a.page.x', 'ab']);
        for (const id of ['a', 'a.page.x', 'ab']) store.keepPage(id, one, id);
        const aside = join(dir, 'sessions.d.before-1');
        mkdirSync(aside);
        for (const name of [`a.page.${one}.html`, `ab.page.${one}.html`])
          writeFileSync(join(aside, name), 'x');
        store.removeFromCopies(store.remove('a'));
        expect(['a', 'a.page.x', 'ab'].map((id) => store.page(id, one))).toStrictEqual([
          null,
          'a.page.x',
          'ab',
        ]);
        expect(readdirSync(aside)).toStrictEqual([`ab.page.${one}.html`]);
      });
    });

    await it('goes with a subagent’s session, which goes with its parent', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        const child = newSession({ id: 'c', agent: 'opencode', cwd: '/tmp', at: AT });
        store.create({ ...child, parent: 'a', agentChild: true });
        store.keepPage('c', one, 'x');
        store.remove('a');
        expect(pages(dir)).toStrictEqual([]);
      });
    });

    await it('goes with a cut that takes its last line, and stays with one that does not', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        store.keepPage('a', one, 'x');
        store.keepPage('a', two, 'y');
        store.append('a', [shown('1', one), shown('2', two), shown('3', one)]);
        store.truncate('a', { keep: 1, first: { text: '2', at: AT }, at: '2026-10-01T00:00:00.000Z' });
        expect(pages(dir)).toStrictEqual([`a.page.${one}.html`]);
        store.truncate('a', { keep: 0, first: { text: '1', at: AT }, at: '2026-10-01T00:00:00.000Z' });
        expect(pages(dir)).toStrictEqual([]);
      });
    });
  });

  await describe('createSessionStore — cutting a transcript (ADR 0044)', async () => {
    const line = (text: string): TranscriptEntry => ({ kind: 'agent', text, at: AT });
    const later = '2026-10-01T00:00:00.000Z';
    const seeded = (dir: string) => {
      const store = createSessionStore(join(dir, 'sessions.json'));
      store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
      store.append('a', ['1', '2', '3', '4'].map(line));
      return store;
    };
    const linesOf = (path: string): string[] =>
      readFileSync(path, 'utf8')
        .split('\n')
        .filter((text) => text !== '')
        .map((text) => (JSON.parse(text) as TranscriptEntry).text);

    await it('keeps the lines before the cut and puts the rest aside, over several cuts', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        store.truncate('a', { keep: 2, first: line('3'), at: later });
        store.append('a', [line('5')]);
        store.truncate('a', { keep: 1, first: line('2'), at: later });
        expect(
          createSessionStore(join(dir, 'sessions.json'))
            .get('a')
            ?.turns.map((t) => t.text),
        ).toStrictEqual(['1']);
        expect(store.get('a')?.updatedAt).toBe(later);
        // One per cut, on the record: a reader by position learns that its lines are gone.
        expect(store.get('a')?.revision).toBe(2);
        const aside = join(dir, 'sessions.d', 'a.rewound.jsonl');
        expect(linesOf(aside)).toStrictEqual(['3', '4', '2', '5']);
        expect(statSync(aside).mode & 0o777).toBe(0o600);
        // It is no session of its own.
        expect(store.all().length).toBe(1);
      });
    });

    await it('says how what is left ended: a cut takes a failed turn with it, or lays one bare', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        const failed: TranscriptEntry = {
          kind: 'system',
          text: 'no answer',
          at: AT,
          failure: { kind: 'empty' },
        };
        store.append('a', [failed]);
        expect(store.get('a')?.lastTurnFailed).toBe(true);
        store.truncate('a', { keep: 2, first: line('3'), at: later });
        expect('lastTurnFailed' in store.get('a')!).toBe(false);
        store.append('a', [failed]);
        store.append('a', [line('5')]);
        expect('lastTurnFailed' in store.get('a')!).toBe(false);
        store.truncate('a', { keep: 3, first: line('5'), at: later });
        expect(store.get('a')?.lastTurnFailed).toBe(true);
      });
    });

    await it('changes nothing when the transcript is not the one the caller read', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        for (const cut of [
          { keep: 2, first: line('4'), at: later },
          { keep: 9, first: line('3'), at: later },
        ]) {
          expect(() => store.truncate('a', cut)).toThrow();
        }
        expect(store.get('a')?.turns.length).toBe(4);
        expect(existsSync(join(dir, 'sessions.d', 'a.rewound.jsonl'))).toBe(false);
      });
    });

    await it('survives a crash between putting the lines aside and the cut', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        const sessions = join(dir, 'sessions.d');
        // What such a crash leaves: the lines in both files, and a temp file never renamed.
        writeFileSync(join(sessions, 'a.rewound.jsonl'), `${JSON.stringify(line('3'))}\n{"kind":"ag`);
        writeFileSync(join(sessions, '.1-1-1.tmp'), '{"kind"');
        expect(store.get('a')?.turns.length).toBe(4);
        store.truncate('a', { keep: 2, first: line('3'), at: later });
        expect(store.get('a')?.turns.map((t) => t.text)).toStrictEqual(['1', '2']);
        expect(readFileSync(join(sessions, 'a.rewound.jsonl'), 'utf8').endsWith('"}\n')).toBe(true);
      });
    });

    await it('deletes the dropped lines with the session: deleting means the text is gone', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        store.truncate('a', { keep: 1, first: line('2'), at: later });
        store.remove('a');
        expect(readdirSync(join(dir, 'sessions.d'))).toStrictEqual([]);
      });
    });

    await it('drops a promptRef that is not one, and keeps the line', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        store.append('a', [{ ...line('5'), promptRef: { cursor: 7 } } as unknown as TranscriptEntry]);
        store.append('a', [{ ...line('6'), promptRef: { cursor: 'c', model: 'm' } }]);
        const turns = store.get('a')!.turns;
        expect('promptRef' in turns[4]!).toBe(false);
        expect(turns[5]?.promptRef).toStrictEqual({ cursor: 'c', model: 'm' });
      });
    });

    await it('drops a fragment that is not one, and keeps the line', async () => {
      await withTempDir(async (dir) => {
        const store = seeded(dir);
        const fragment = { id: 'c1', data: { v: 9, of: 'a newer version' } };
        store.append('a', [{ ...line('5'), fragment: { id: 'c1', data: 'x' } } as TranscriptEntry]);
        store.append('a', [{ ...line('6'), fragment }]);
        const turns = store.get('a')!.turns;
        expect('fragment' in turns[4]!).toBe(false);
        expect(turns[4]?.text).toBe(line('5').text);
        // What it holds is not the store's to judge: a newer version may read it.
        expect(turns[5]?.fragment).toStrictEqual(fragment);
      });
    });
  });

  await describe('createSessionStore — the archive (ADR 0055)', async () => {
    const LATER = '2026-10-01T00:00:00.000Z';
    const make = (dir: string) => {
      const store = createSessionStore(join(dir, 'sessions.json'));
      const add = (id: string, parent?: string, device?: string): void => {
        const record = newSession({ id, agent: 'opencode', cwd: '/tmp', at: AT });
        store.create(parent === undefined ? record : withParent(record, parent, device));
      };
      return { store, add };
    };
    const prompt: TranscriptEntry = { kind: 'user', text: 'and now?', at: LATER, prompt: true };
    const answer: TranscriptEntry = { kind: 'agent', text: 'a late word', at: LATER };

    await it('a message brings a session back, with what it hangs under; anything else does not', async () => {
      await withTempDir(async (dir) => {
        const { store, add } = make(dir);
        add('top');
        add('mid', 'top');
        add('low', 'mid');
        const marked = (): string[] =>
          store
            .all()
            .filter((r) => r.archivedAt !== undefined)
            .map((r) => r.id)
            .sort();
        store.update('top', (record) => withArchived(record, LATER));
        store.update('low', (record) => withArchived(record, LATER));
        expect(store.get('top')?.updatedAt).toBe(AT);
        store.appendMany(new Map([['low', [answer]]]));
        expect(marked()).toStrictEqual(['low', 'top']);
        store.appendMany(new Map([['low', [prompt]]]));
        expect(marked()).toStrictEqual([]);

        store.update('mid', (record) => withArchived(record, LATER));
        store.append('mid', [prompt]);
        expect(marked()).toStrictEqual([]);
      });
    });

    await it('a parent on another device is not looked for here', async () => {
      await withTempDir(async (dir) => {
        const { store, add } = make(dir);
        add('top');
        add('low', 'top', 'phone');
        store.update('top', (record) => withArchived(record, LATER));
        store.append('low', [prompt]);
        expect(store.get('top')?.archivedAt).toBe(LATER);
      });
    });

    await it('drops a mark that is not a time, and keeps the record', async () => {
      await withTempDir(async (dir) => {
        const { store, add } = make(dir);
        add('a');
        const file = join(dir, 'sessions.d', 'a.json');
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), archivedAt: true }));
        expect('archivedAt' in store.get('a')!).toBe(false);
      });
    });

    await it('reads a star and a last look only as times, and by itself only as `age` (ADR 0067)', async () => {
      await withTempDir(async (dir) => {
        const { store, add } = make(dir);
        add('a');
        const file = join(dir, 'sessions.d', 'a.json');
        const read = (more: object): unknown => {
          writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...more }));
          const { archivedAt, archivedBy, favouriteAt, touchedAt } = store.get('a')!;
          return [archivedAt, archivedBy, favouriteAt, touchedAt];
        };
        const no = undefined;
        expect(read({ archivedBy: 'age', favouriteAt: true, touchedAt: 'x' })).toStrictEqual([
          no,
          no,
          no,
          no,
        ]);
        expect(read({ favouriteAt: LATER, touchedAt: LATER })).toStrictEqual([no, no, LATER, LATER]);
        expect(read({ archivedAt: LATER, archivedBy: 'me' })).toStrictEqual([LATER, no, LATER, LATER]);
        expect(read({ archivedBy: 'age' })).toStrictEqual([LATER, 'age', LATER, LATER]);
      });
    });

    await it('changes a head without its transcript, and never lets it grow a permission', async () => {
      await withTempDir(async (dir) => {
        const { store, add } = make(dir);
        add('a');
        store.append('a', [prompt]);
        store.updateHead('a', (record) => withFavourite(record, LATER));
        expect(store.get('a')?.favouriteAt).toBe(LATER);
        expect(store.get('a')?.turns.length).toBe(1);
        expect(() => store.updateHead('b', (record) => record)).toThrow();
        expect(() => store.updateHead('a', (record) => ({ ...record, grants: [] }))).toThrow();
      });
    });

    await it('a deleted session does not come back with a late write', async () => {
      await withTempDir(async (dir) => {
        const { store, add } = make(dir);
        add('a');
        store.remove('a');
        expect(store.appendMany(new Map([['a', [answer]]])).missing).toStrictEqual(['a']);
        expect(() => store.append('a', [prompt])).toThrow();
        expect(readdirSync(join(dir, 'sessions.d'))).toStrictEqual([]);
      });
    });

    await it('takes deleted sessions out of the copies the move left, and leaves the others there', async () => {
      await withTempDir(async (dir) => {
        const old = (id: string) => newSession({ id, agent: 'opencode', cwd: '/tmp', at: AT });
        const file = join(dir, 'sessions.json');
        writeFileSync(file, JSON.stringify({ version: 1, sessions: [old('a'), old('b')] }));
        const store = createSessionStore(file);
        store.all();
        const aside = join(dir, 'sessions.d.before-1');
        mkdirSync(aside);
        for (const name of ['a.json', 'a.jsonl', 'a.rewound.jsonl', 'b.json'])
          writeFileSync(join(aside, name), '{}');
        writeFileSync(join(dir, 'sessions.v1-backup-2.json'), '"a" and no JSON');

        expect(store.removeFromCopies(store.remove('a'))).toStrictEqual([
          join(dir, 'sessions.v1-backup-2.json'),
        ]);
        const backup = JSON.parse(readFileSync(join(dir, 'sessions.v1-backup.json'), 'utf8'));
        expect(backup.sessions.map((r: { id: string }) => r.id)).toStrictEqual(['b']);
        expect(readdirSync(aside)).toStrictEqual(['b.json']);
      });
    });
  });
};
