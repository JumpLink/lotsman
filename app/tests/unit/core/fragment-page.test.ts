/** The page of a fragment (ADR 0066 point 6): what an agent may hand over, which file is read, and where it goes. */

import { describe, expect, it } from '@gjsify/unit';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionUpdate } from '@lotsman/acp/types';
import type { TranscriptEntry } from '@lotsman/session';
import {
  PAGE_INLINE_BYTES,
  PAGE_MAX_BYTES,
  FragmentCalls,
  checkFragment,
  fragmentText,
  pageFileProblem,
  pageName,
  parseWireTranscript,
  readFragment,
  readPageFile,
  toTranscript,
  toTranscriptItems,
  toWireEntry,
  transcriptEntryOf,
  type McpServer,
} from '@lotsman/core';

import { ROOT, host, tick } from '../../support/subagent-host.ts';

const HTML = '<!doctype html><title>Trip</title><p>The page of a test.';
const SESSION = 'ses_fixture_0001';
const AT = '2026-12-30T10:00:00.000Z';
const OWN: McpServer = { name: 'my-app', command: '/opt/my-app/bin/my-app', args: ['mcp'], env: [] };
const TOOL = { server: 'my-app', tool: 'show', pages: true };

const shows = (page: Record<string, unknown>, title = 'Trip') => ({
  title,
  summary: 'The room is more than half of it.',
  blocks: [
    { kind: 'text', text: 'Before it' },
    { kind: 'page', ...page },
  ],
});
const problemsOf = (value: unknown, pages = true): string => {
  const check = checkFragment(value, { pages });
  return check.ok ? '' : check.problems.join('\n');
};

/** A session's folder, its temporary one, and a place that is neither. */
function withFolders(body: (at: { work: string; tmp: string; out: string; own: string[] }) => void): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lotsman-page-')));
  try {
    const [work, tmp, out] = ['work', 'tmp', 'out'].map((name) => join(root, name)) as [
      string,
      string,
      string,
    ];
    for (const folder of [work, tmp, out]) mkdirSync(folder);
    body({ work, tmp, out, own: [work, tmp] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

type Update = Record<string, unknown>;
const calls = (id: string, input: unknown, status = 'completed'): Update[] => [
  { sessionUpdate: 'tool_call', toolCallId: id, title: 'my-app: show', status: 'pending', rawInput: input },
  { sessionUpdate: 'tool_call_update', toolCallId: id, status },
];

/** The stream of a session with a place for pages. */
function stage(folders: readonly string[] = [], failing = false) {
  const record: TranscriptEntry[] = [];
  const kept = new Map<string, string>();
  const started = () =>
    new FragmentCalls({
      tool: TOOL,
      servers: () => [OWN],
      record: () => record,
      pages: {
        folders: () => folders,
        keep: (_id, name, html) => {
          if (failing) throw new Error('no space left on device');
          kept.set(name, html);
        },
      },
    });
  let taking = started();
  return {
    record,
    kept,
    restart: () => void (taking = started()),
    tell: (updates: readonly Update[]) => {
      for (const one of updates) {
        const sent = one as unknown as SessionUpdate;
        record.push(
          ...taking.take(SESSION, sent, AT, toTranscript({ sessionId: SESSION, update: sent }, AT)),
        );
      }
    },
    fragments: () => record.flatMap((entry) => (entry.fragment ? [entry.fragment] : [])),
  };
}

export default async () => {
  await describe('a page in a fragment — what an agent writes', async () => {
    await it('is taken out of the data, which only says that there is one', async () => {
      const check = checkFragment(shows({ html: HTML }), { pages: true });
      if (!check.ok) throw new Error(check.problems.join());
      expect(check.page).toStrictEqual({ html: HTML });
      expect(check.fragment.blocks.at(-1)).toStrictEqual({ kind: 'page' });
      expect(JSON.stringify(check.fragment).includes('doctype')).toBe(false);
      expect(readFragment(JSON.parse(JSON.stringify(check.fragment)))).toStrictEqual(check.fragment);
      expect(fragmentText(check.fragment)).toContain('HTML page');
    });

    await it('does not count towards the limit for data, and has one of its own', async () => {
      const page = (bytes: number) => shows({ html: `<p>${'x'.repeat(bytes - 3)}` });
      expect(problemsOf(page(PAGE_INLINE_BYTES))).toBe('');
      const large = problemsOf(page(PAGE_INLINE_BYTES + 1));
      expect(large).toContain(`${PAGE_INLINE_BYTES + 1} bytes`);
      expect(large).toContain('give "file"');
      expect(problemsOf(shows({ html: '€'.repeat(PAGE_INLINE_BYTES / 3 + 1) }))).toContain('at most');
    });

    await it('is one, in one way, and says what is wrong without repeating the page', async () => {
      const file = '/work/a.html';
      expect(problemsOf(shows({ file }))).toBe('');
      expect(problemsOf(shows({}))).toContain('blocks[1]: needs either');
      expect(problemsOf(shows({ file, html: HTML }))).toContain('needs either');
      for (const html of ['', '  \n', 7, null])
        expect(problemsOf(shows({ html }))).toContain('.html: must be');
      for (const wrong of [
        'a.html',
        '../a.html',
        '~/a.html',
        '',
        7,
        `/work/\0.html`,
        `/${'x'.repeat(5000)}.html`,
      ])
        expect(problemsOf(shows({ file: wrong }))).toContain('must be an absolute path');
      for (const wrong of ['/work/.env', '/work/id_ed25519', '/work/a.html/', '/work/a.html.txt'])
        expect(problemsOf(shows({ file: wrong }))).toContain('must end in .html');
      expect(problemsOf(shows({ html: HTML, onload: HTML }))).toContain('unknown field "onload"');
      expect(problemsOf(shows({ html: '' })).includes('doctype')).toBe(false);
      const two = { ...shows({ html: HTML }), blocks: [1, 2].map(() => ({ kind: 'page', html: HTML })) };
      expect(problemsOf(two)).toContain('only one page');
    });

    await it('is an unknown kind where the host opens none', async () => {
      const problem = problemsOf(shows({ html: HTML }), false);
      expect(problem).toContain('blocks[1].kind: must be one of');
      expect(problem.includes('page')).toBe(false);
    });
  });

  await describe('a page in a fragment — the file', async () => {
    await it('is read from the folders of the session, wherever in them', async () => {
      withFolders(({ work, tmp, own }) => {
        mkdirSync(join(work, 'deep', 'er'), { recursive: true });
        for (const file of [
          join(work, 'a.html'),
          join(work, 'deep', 'er', 'ä b.htm'),
          join(tmp, '..a.html'),
        ]) {
          writeFileSync(file, HTML);
          expect(pageFileProblem(file, own)).toBe(null);
          expect(readPageFile(file, own)).toBe(HTML);
        }
        // A link that stays inside is as good as what it leads to.
        symlinkSync(join(work, 'a.html'), join(tmp, 'link.html'));
        expect(readPageFile(join(tmp, 'link.html'), own)).toBe(HTML);
      });
    });

    await it('is not read from anywhere else, whichever way it is named', async () => {
      withFolders(({ work, tmp, out, own }) => {
        const secret = join(out, 'secret.html');
        writeFileSync(secret, HTML);
        symlinkSync(secret, join(work, 'link.html'));
        symlinkSync(out, join(work, 'folder'));
        mkdirSync(`${work}-two`);
        writeFileSync(join(`${work}-two`, 'a.html'), HTML);
        for (const file of [
          secret,
          join(work, 'link.html'),
          join(work, 'folder', 'secret.html'),
          `${work}/../out/secret.html`,
          join(`${work}-two`, 'a.html'),
        ]) {
          expect(pageFileProblem(file, own)).toContain('must lie in');
          expect(readPageFile(file, own)).toBe(null);
        }
        expect(readPageFile(secret, [])).toBe(null);
        // A folder that is gone allows nothing, and takes nothing from the other one.
        rmSync(tmp, { recursive: true });
        writeFileSync(join(work, 'a.html'), HTML);
        expect(readPageFile(join(work, 'a.html'), own)).toBe(HTML);
        expect(readPageFile(secret, own)).toBe(null);
      });
    });

    await it('says no size and no kind of what lies outside', async () => {
      withFolders(({ work, out, own }) => {
        const said = (path: string) => pageFileProblem(path, own);
        writeFileSync(join(out, 'empty.html'), '');
        mkdirSync(join(out, 'folder.html'));
        expect(said(join(out, 'empty.html'))).toBe(said(join(out, 'folder.html')));
        writeFileSync(join(work, 'empty.html'), '');
        expect(said(join(work, 'empty.html'))).toBe('is empty');
      });
    });

    await it('has to be an ordinary file of at most 2 MB with something in it', async () => {
      withFolders(({ work, own }) => {
        const file = join(work, 'a.html');
        expect(pageFileProblem(file, own)).toContain('no such file');
        mkdirSync(join(work, 'b.html'));
        expect(pageFileProblem(join(work, 'b.html'), own)).toContain('ordinary file');
        expect(readPageFile(join(work, 'b.html'), own)).toBe(null);
        writeFileSync(file, ' \n');
        expect(readPageFile(file, own)).toBe(null);
        writeFileSync(file, 'x'.repeat(PAGE_MAX_BYTES));
        expect(readPageFile(file, own)?.length).toBe(PAGE_MAX_BYTES);
        writeFileSync(file, 'x'.repeat(PAGE_MAX_BYTES + 1));
        expect(pageFileProblem(file, own)).toContain(`${PAGE_MAX_BYTES + 1} bytes`);
        expect(readPageFile(file, own)).toBe(null);
        // Each broken byte is three when it is kept.
        writeFileSync(file, Buffer.alloc(PAGE_MAX_BYTES, 0xff));
        expect(readPageFile(file, own)).toBe(null);
      });
    });

    await it('is only looked at where the folders are not known', async () => {
      withFolders(({ out }) => {
        const file = join(out, 'a.html');
        expect(pageFileProblem(file, null)).toContain('no such file');
        writeFileSync(file, HTML);
        expect(pageFileProblem(file, null)).toBe(null);
      });
    });
  });

  await describe('a page in a fragment — from the stream', async () => {
    await it('is kept once, and the transcript has its name and nothing of it', async () => {
      const s = stage();
      s.tell(calls('c1', shows({ html: HTML })));
      s.restart();
      s.tell(calls('c1', shows({ html: HTML })));
      expect(s.fragments().map(({ page }) => page)).toStrictEqual([pageName(HTML)]);
      expect([...s.kept]).toStrictEqual([[pageName(HTML), HTML]]);
      expect(JSON.stringify(s.record).includes('doctype')).toBe(false);
      const [item] = toTranscriptItems(s.record);
      expect(item!.kind === 'agent' && item!.fragment?.page).toBe(pageName(HTML));
    });

    await it('is what the file held at the call, also when the call is told again later', async () => {
      withFolders(({ work, own }) => {
        const file = join(work, 'a.html');
        writeFileSync(file, HTML);
        const s = stage(own);
        s.tell(calls('call_0', shows({ file })));
        rmSync(file);
        s.restart();
        s.tell(calls('call_0', shows({ file })));
        expect(s.fragments().map(({ page }) => page)).toStrictEqual([pageName(HTML)]);
        // A new state of it is a new call, whatever number the provider gives that.
        writeFileSync(file, `${HTML} More.`);
        s.tell(calls('call_0', shows({ file })));
        expect(s.fragments().map(({ id, page }) => [id, page])).toStrictEqual([
          ['call_0', pageName(HTML)],
          ['call_0~2', pageName(`${HTML} More.`)],
        ]);
        expect(JSON.stringify(s.record).includes(file)).toBe(false);
      });
    });

    await it('leaves its title and summary when it cannot be read or kept', async () => {
      withFolders(({ out, own }) => {
        writeFileSync(join(out, 'a.html'), HTML);
        const outside = stage(own);
        outside.tell(calls('c1', shows({ file: join(out, 'a.html') })));
        const full = stage(own, true);
        full.tell(calls('c1', shows({ html: HTML })));
        for (const s of [outside, full]) {
          expect(s.fragments().map((one) => 'page' in one)).toStrictEqual([false]);
          expect(readFragment(s.fragments()[0]!.data)?.title).toBe('Trip');
          expect(s.kept.size).toBe(0);
        }
      });
    });

    await it('is not kept when the call failed', async () => {
      const s = stage();
      s.tell(calls('c1', shows({ html: HTML }), 'failed'));
      expect([s.fragments().length, s.kept.size]).toStrictEqual([0, 0]);
      expect(JSON.stringify(s.record).includes('doctype')).toBe(false);
    });

    await it('crosses to another device by its name, and only by a name', async () => {
      const s = stage();
      s.tell(calls('c1', shows({ html: HTML })));
      const line = s.record.find((entry) => entry.fragment)!;
      const cross = (fragment: unknown) => {
        const entries = [{ ...toWireEntry(line), fragment }];
        const sent = JSON.parse(JSON.stringify({ id: SESSION, total: 1, from: 0, entries })) as unknown;
        return transcriptEntryOf(parseWireTranscript(sent)!.entries[0]!).fragment;
      };
      expect(cross(line.fragment)).toStrictEqual(line.fragment);
      for (const page of ['../../secret', 7, null, 'A'.repeat(32)])
        expect('page' in cross({ ...line.fragment, page })!).toBe(false);
    });
  });

  await describe('a page in a fragment — in a session', async () => {
    const withTool = { showTool: TOOL, mcpServers: [OWN] };
    const pagesIn = (dir: string) =>
      readdirSync(join(dir, 'sessions.d')).filter((name) => name.endsWith('.html'));

    await it('lies beside the transcript, and goes with the session', async () => {
      const h = await host({}, undefined, 'open', withTool);
      for (const one of calls('c1', shows({ html: HTML }))) h.agent.pushUpdate(ROOT, one);
      await tick();
      expect(pagesIn(h.dir).length).toBe(1);
      expect(h.store.page(ROOT, h.turns(ROOT).find((entry) => entry.fragment)!.fragment!.page!)).toBe(HTML);
      h.store.remove(ROOT);
      expect(pagesIn(h.dir)).toStrictEqual([]);
      await h.close();
    });

    await it('is an ordinary row where the host opens none', async () => {
      const h = await host({}, undefined, 'open', { ...withTool, showTool: { ...TOOL, pages: false } });
      for (const one of calls('c1', shows({ html: HTML }))) h.agent.pushUpdate(ROOT, one);
      await tick();
      expect(h.turns(ROOT).some((entry) => entry.fragment)).toBe(false);
      expect(pagesIn(h.dir)).toStrictEqual([]);
      await h.close();
    });
  });
};
