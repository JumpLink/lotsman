/**
 * From the agent's stream into the transcript (ADR 0065 point 1): one call gives one fragment, however often
 * it is told. The shapes are those `scripts/probes/acp-show.mjs` measures; everything in them is synthetic.
 */

import { describe, expect, it } from '@gjsify/unit';

import type { SessionUpdate } from '@lotsman/acp/types';
import type { TranscriptEntry } from '@lotsman/session';
import {
  FragmentCalls,
  TranscriptProjection,
  fragmentText,
  parseWireTranscript,
  readFragment,
  toTranscript,
  toTranscriptItems,
  toWireEntry,
  transcriptEntryOf,
  type McpServer,
  type ShowTool,
} from '@lotsman/core';

import { SHOW_TOOL, ownMcpServer } from '../../../src/core/own-mcp.ts';
import { CHILD, ROOT, host, tick } from '../../support/subagent-host.ts';

const SESSION = 'ses_fixture_0001';
const AT = '2026-12-30T10:00:00.000Z';

const OWN: McpServer = { name: 'my-app', command: '/opt/my-app/bin/my-app', args: ['mcp'], env: [] };
const TOOL: ShowTool = {
  server: 'my-app',
  tool: 'show',
  ours: (server) => !('type' in server) && server.command === '/opt/my-app/bin/my-app',
};

const input = (title: string) => ({
  title,
  summary: 'The room is more than half of it.',
  blocks: [{ kind: 'figures', items: [{ label: 'Total', value: '410 €' }] }],
});

type Update = Record<string, unknown>;
const call = (id: string, more: Update): Update => ({ sessionUpdate: 'tool_call', toolCallId: id, ...more });
const update = (id: string, more: Update): Update => ({
  sessionUpdate: 'tool_call_update',
  toolCallId: id,
  ...more,
});

/** How each agent tells one direct call. */
const DIRECT: Record<string, (id: string, value: unknown, end?: string) => Update[]> = {
  claude: (id, value, end = 'completed') => [
    call(id, { title: 'my-app: show', kind: 'other', status: 'pending', rawInput: {} }),
    update(id, { rawInput: value }),
    update(id, {}),
    update(id, { status: end }),
  ],
  opencode: (id, value, end = 'completed') => [
    call(id, { title: 'my-app_show', kind: 'other', status: 'pending', rawInput: {} }),
    update(id, { title: 'my-app_show', status: 'in_progress', rawInput: value }),
    update(id, end === 'failed' ? { title: 'my-app_show', status: end, rawInput: value } : { status: end }),
  ],
  pi: (id, value, end = 'completed') => [
    call(id, { title: 'mcp__my_app__show', kind: 'other', status: 'pending' }),
    update(id, { status: 'pending', rawInput: value }),
    update(id, { status: 'in_progress', rawInput: value }),
    update(id, { status: end, rawOutput: { details: { server: 'my-app', tool: 'show' } } }),
  ],
};

const script = (id: string, values: readonly unknown[], tool = 'my-app.show'): Update[] => [
  call(id, { title: 'execute', kind: 'other', status: 'pending', rawInput: {} }),
  update(id, {
    title: 'execute',
    status: 'in_progress',
    rawInput: { code: 'await tools["my-app"].show({})' },
  }),
  update(id, {
    status: 'completed',
    rawOutput: {
      metadata: { toolCalls: values.map((value) => ({ tool, status: 'completed', input: value })) },
    },
  }),
];

/** Pi tells a nested call twice: as a call of its own, and in the details of the script's. */
const nested = (id: string, value: unknown): Update[] => {
  const listed = {
    details: {
      calls: [{ id: `${id}/1`, name: 'mcp__my_app__show', args: JSON.stringify(value), status: 'ok' }],
    },
  };
  return [
    call(id, { title: 'codemode', kind: 'other', status: 'pending' }),
    update(id, { status: 'in_progress', rawInput: { code: 'await tools.mcp__my_app__show({})' } }),
    call(`${id}/1`, { title: 'mcp__my_app__show', kind: 'other', status: 'in_progress', rawInput: value }),
    update(`${id}/1`, {
      status: 'completed',
      rawOutput: { details: { server: 'my-app', tool: 'show' } },
    }),
    update(id, { status: 'in_progress', rawOutput: listed }),
    update(id, { status: 'completed', rawOutput: listed }),
  ];
};

function stage(options: { servers?: readonly McpServer[]; tool?: ShowTool } = {}) {
  const record: TranscriptEntry[] = [];
  const started = () =>
    new FragmentCalls({
      tool: options.tool ?? TOOL,
      servers: () => options.servers ?? [OWN],
      record: () => record,
    });
  let calls = started();
  return {
    record,
    /** What a restarted window has: the record, and nothing in memory. */
    restart: () => void (calls = started()),
    tell: (updates: readonly Update[]) => {
      for (const one of updates) {
        const sent = one as unknown as SessionUpdate;
        record.push(...calls.take(SESSION, sent, AT, toTranscript({ sessionId: SESSION, update: sent }, AT)));
      }
    },
    fragments: () => record.filter((entry) => entry.fragment !== undefined),
    items: () => toTranscriptItems(record),
    titles: () =>
      toTranscriptItems(record).map((item) =>
        item.kind === 'agent' ? (item.fragment?.data.title ?? item.text) : item.kind,
      ),
  };
}

export default async () => {
  await describe('a fragment from the stream — one call, one fragment', async () => {
    for (const [agent, told] of Object.entries(DIRECT)) {
      await it(`${agent}: the input of a completed call, in the row of the call`, async () => {
        const s = stage();
        s.tell(told('c1', input('Trip')));
        expect(s.fragments().length).toBe(1);
        expect(s.titles()).toStrictEqual(['Trip']);
        const [line] = s.fragments();
        expect(line!.kind).toBe('agent');
        expect(line!.text.trim()).toBe(fragmentText(readFragment(line!.fragment!.data)!));
        // An older version joins neighbouring lines of the agent.
        expect(line!.text.startsWith('\n\n') && line!.text.endsWith('\n\n')).toBe(true);
      });

      await it(`${agent}: a replay of the call gives no second one, with and without a restart`, async () => {
        const s = stage();
        s.tell(told('c1', input('Trip')));
        s.tell(told('c1', input('Trip')));
        s.restart();
        s.tell(told('c1', input('Trip')));
        expect(s.fragments().length).toBe(1);
        expect(s.titles()).toStrictEqual(['Trip']);
      });

      await it(`${agent}: a failed call stays a row and shows nothing`, async () => {
        const s = stage();
        s.tell(told('c1', input('Trip'), 'failed'));
        expect(s.fragments().length).toBe(0);
        expect(s.titles()).toStrictEqual(['tool']);
      });

      await it(`${agent}: the input is on record once`, async () => {
        const s = stage();
        s.tell(told('c1', input('Only once')));
        const lines = s.record.filter((entry) => entry.kind === 'tool');
        expect(JSON.stringify(lines).includes('Only once')).toBe(false);
      });
    }

    await it('opencode’s script: each of its calls once, also when it is told again', async () => {
      const s = stage();
      s.tell(script('c1', [input('One'), input('Two')]));
      s.restart();
      s.tell(script('c1', [input('One'), input('Two')]));
      expect(s.titles()).toStrictEqual(['One', 'Two']);
      expect(JSON.stringify(s.record.filter((entry) => entry.kind === 'tool')).includes('Two')).toBe(false);
    });

    await it('opencode’s script: one over the cap of a stored input is whole', async () => {
      const large = {
        ...input('Large'),
        blocks: ['a', 'b', 'c', 'd', 'e'].map((letter) => ({ kind: 'text', text: letter.repeat(1900) })),
      };
      const s = stage();
      s.tell(script('c1', [large]));
      expect(s.titles()).toStrictEqual(['Large']);
    });

    await it('opencode’s script: its row stays when it did something else as well', async () => {
      const s = stage();
      const [first, second, last] = script('c1', [input('One')]) as [Update, Update, Update];
      const { toolCalls } = (last['rawOutput'] as { metadata: { toolCalls: Update[] } }).metadata;
      toolCalls.push({ tool: 'orders.list', status: 'completed', input: {} });
      s.tell([first, second, last]);
      expect(s.titles()).toStrictEqual(['tool', 'One']);
    });

    await it('Pi’s script: the nested call, not its mention in the script’s details', async () => {
      const s = stage();
      s.tell(nested('c1', input('Trip')));
      s.restart();
      s.tell(nested('c1', input('Trip')));
      expect(s.fragments().length).toBe(1);
      expect(s.titles()).toStrictEqual(['tool', 'Trip']);
    });

    await it('a provider that uses an id again for another call: both are shown', async () => {
      const s = stage();
      s.tell(DIRECT['opencode']!('call_0', input('One')));
      s.tell(DIRECT['opencode']!('call_0', input('Two')));
      expect(s.titles()).toStrictEqual(['One', 'Two']);
      s.restart();
      s.tell(DIRECT['opencode']!('call_0', input('Two')));
      expect(s.titles()).toStrictEqual(['One', 'Two']);
      // And a call of another tool under that id keeps a row.
      s.tell([call('call_0', { title: 'List files', status: 'pending' })]);
      expect(s.titles()).toStrictEqual(['One', 'Two', 'tool']);
    });

    await it('a late sign of progress does not bring the row of the call back', async () => {
      const s = stage();
      s.tell(DIRECT['claude']!('c1', input('Trip')));
      s.tell([update('c1', { status: 'in_progress' })]);
      expect(s.titles()).toStrictEqual(['Trip']);
    });
  });

  await describe('a fragment from the stream — whose tool it is', async () => {
    const nothing = async (updates: readonly Update[], servers?: readonly McpServer[]) => {
      const s = stage(servers ? { servers } : {});
      s.tell(updates);
      return s.fragments().length;
    };
    const told = (title: string, more: Update = {}, first: Update = {}) => [
      call('c1', { title, status: 'pending', rawInput: input('Trip'), ...first }),
      update('c1', { status: 'completed', ...more }),
    ];

    await it('another server’s tool of the same name shows nothing', async () => {
      for (const title of [
        'shop: show',
        'shop_show',
        'mcp__shop__show',
        'show',
        'x my-app: show',
        'my-app: show it',
      ])
        expect(await nothing(told(title))).toBe(0);
      expect(await nothing(script('c1', [input('Trip')], 'shop.show'))).toBe(0);
    });

    await it('a server the person called like ours is theirs', async () => {
      const theirs: McpServer = { ...OWN, command: '/home/fixture/bin/my-app' };
      const remote: McpServer = { type: 'http', name: 'my-app', url: 'https://example.invalid', headers: [] };
      for (const server of [theirs, remote]) expect(await nothing(told('my-app: show'), [server])).toBe(0);
      expect(await nothing(told('my-app: show'), [])).toBe(0);
      expect(await nothing(script('c1', [input('Trip')]), [theirs])).toBe(0);
    });

    await it('a host that names every server itself needs no more than the name', async () => {
      const tool: ShowTool = { server: 'my-app', tool: 'show' };
      const s = stage({ tool, servers: [{ ...OWN, command: '/anywhere/my-app' }] });
      s.tell(told('shop: show'));
      expect(s.fragments().length).toBe(0);
      s.tell(told('my-app: show'));
      expect(s.fragments().length).toBe(1);
      const without = stage({ tool, servers: [{ ...OWN, name: 'shop' }] });
      without.tell(told('my-app: show'));
      expect(without.fragments().length).toBe(0);
    });

    await it('what names a tool and not a title counts more', async () => {
      expect(await nothing(told('Showing the trip', {}, { name: 'my-app_show' }))).toBe(1);
      expect(await nothing(told('my-app: show', {}, { name: 'shop_show' }))).toBe(0);
      expect(
        await nothing(
          told('mcp__my_app__show', { rawOutput: { details: { server: 'my_app', tool: 'show' } } }),
        ),
      ).toBe(0);
    });

    await it('a title that two servers can have is nobody’s', async () => {
      const other: McpServer = { ...OWN, name: 'my', command: '/opt/my' };
      const tool: ShowTool = { ...TOOL, server: 'my_app' };
      const s = stage({ tool, servers: [{ ...OWN, name: 'my_app' }, other] });
      s.tell(told('my_app_show'));
      expect(s.fragments().length).toBe(0);
      s.tell([call('c2', { title: 'my_app: show', status: 'completed', rawInput: input('Trip') })]);
      expect(s.fragments().length).toBe(1);
    });

    await it('an input that is no fragment is not shown, whatever the tool said', async () => {
      const s = stage();
      s.tell(DIRECT['claude']!('c1', { title: 'Trip' }));
      s.tell(DIRECT['claude']!('c2', 'text'));
      expect(s.titles()).toStrictEqual(['tool', 'tool']);
    });
  });

  await describe('a fragment from the stream — Lotsman’s own server', async () => {
    await it('is told by what it starts, in every layout', async () => {
      const starts = (command: string, ...args: string[]) => ({ name: 'lotsman', command, args, env: [] });
      const here = ownMcpServer({
        argv: ['gjs', '/opt/x/lotsman-app.gjs.mjs'],
        execPath: '/usr/bin/gjs',
        exists: (path) => path === '/opt/x/lotsman.gjs.mjs',
      })!;
      for (const server of [
        here,
        starts('/app/bin/lotsman', 'mcp'),
        starts('node', '/x/lotsman.gjs.mjs', 'mcp'),
      ])
        expect(SHOW_TOOL.ours(server)).toBe(true);
      for (const server of [
        starts('/home/fixture/lotsman-tools', 'mcp'),
        starts('npx', 'tools', 'mcp'),
        starts('/app/bin/lotsman', 'status'),
        starts('mcp'),
        { ...starts('/app/bin/lotsman', 'mcp'), name: 'other' },
        { type: 'http' as const, name: 'lotsman', url: 'https://example.invalid/lotsman/mcp', headers: [] },
      ])
        expect(SHOW_TOOL.ours(server)).toBe(false);
    });
  });

  await describe('a fragment in a session', async () => {
    const options = { showTool: TOOL, mcpServers: [OWN] };
    const titles = (entries: readonly TranscriptEntry[]) =>
      entries.flatMap((entry) => (entry.fragment ? [readFragment(entry.fragment.data)?.title] : []));

    await it('is on record and on screen, once, also after another process loaded the session', async () => {
      const h = await host({}, undefined, 'open', options);
      for (const one of DIRECT['opencode']!('c1', input('Trip'))) h.agent.pushUpdate(ROOT, one);
      await tick();
      expect(titles(h.turns(ROOT))).toStrictEqual(['Trip']);
      expect(titles(h.parent.entries)).toStrictEqual(['Trip']);
      for (const one of DIRECT['opencode']!('c1', input('Trip'))) h.agent.pushUpdate(ROOT, one);
      await tick();
      expect(titles(h.turns(ROOT))).toStrictEqual(['Trip']);
      await h.close(true);
      const again = await host({}, h.dir, 'open', options);
      for (const one of DIRECT['opencode']!('c1', input('Trip'))) again.agent.pushUpdate(ROOT, one);
      await tick();
      expect(titles(again.turns(ROOT))).toStrictEqual(['Trip']);
      await again.close();
    });

    await it('of a subagent is on its page, once, though both channels tell it', async () => {
      const h = await host({}, undefined, 'open', options);
      await h.start();
      for (const one of DIRECT['opencode']!('c1', input('Count'))) {
        await h.tell({ type: 'update', update: one });
        h.agent.pushUpdate(CHILD, one);
        await tick();
      }
      expect(titles(h.turns(CHILD))).toStrictEqual(['Count']);
      expect(titles(h.turns(ROOT))).toStrictEqual([]);
      await h.close();
    });

    await it('is not taken where the host names no tool', async () => {
      const h = await host({}, undefined, 'open', { mcpServers: [OWN] });
      for (const one of DIRECT['opencode']!('c1', input('Trip'))) h.agent.pushUpdate(ROOT, one);
      await tick();
      expect(titles(h.turns(ROOT))).toStrictEqual([]);
      await h.close();
    });
  });

  await describe('a fragment in the transcript', async () => {
    const agent = (text: string): TranscriptEntry => ({ kind: 'agent', text, at: AT, sessionId: SESSION });

    await it('is never joined with the answer around it', async () => {
      const s = stage();
      s.record.push(agent('Here '), agent('it is:'));
      s.tell(DIRECT['claude']!('c1', input('Trip')));
      s.record.push(agent('Shall '), agent('I?'));
      expect(s.titles()).toStrictEqual(['Here it is:', 'Trip', 'Shall I?']);
    });

    await it('line by line it is the same as at once, for every shape', async () => {
      const s = stage();
      s.record.push(agent('Here:'));
      for (const [name, told] of Object.entries(DIRECT)) s.tell(told(name, input(name)));
      s.tell(script('s', [input('One'), input('Two')]));
      s.tell(nested('n', input('Nested')));
      s.record.push(agent('Done.'));
      const projection = new TranscriptProjection();
      s.record.forEach((entry, index) => {
        projection.push([entry]);
        expect(JSON.stringify(projection.items)).toBe(
          JSON.stringify(toTranscriptItems(s.record.slice(0, index + 1))),
        );
      });
    });

    await it('one of a newer version, or a broken one, is its text', async () => {
      for (const data of [{ v: 2, title: 'x' }, {}, { v: 1, title: 'x' }]) {
        const [item] = toTranscriptItems([{ ...agent('\n\nThe text\n\n'), fragment: { id: 'c1', data } }]);
        expect(item).toStrictEqual({ kind: 'agent', text: 'The text', at: AT });
      }
    });
  });

  await describe('a fragment on another device', async () => {
    const line = (): TranscriptEntry => {
      const s = stage();
      s.tell(DIRECT['claude']!('c1', input('Trip')));
      return s.fragments()[0]!;
    };
    const cross = (entry: unknown) =>
      parseWireTranscript(
        JSON.parse(JSON.stringify({ id: SESSION, total: 1, from: 0, entries: [entry] })) as unknown,
      )?.entries[0];

    await it('crosses with its line', async () => {
      const got = cross(toWireEntry(line()))!;
      const [item] = toTranscriptItems([transcriptEntryOf(got)]);
      expect(item!.kind === 'agent' && item!.fragment?.data.title).toBe('Trip');
    });

    await it('a broken one from a peer is dropped, and its text is there', async () => {
      const wire = toWireEntry(line());
      for (const fragment of [
        7,
        null,
        { id: 'c1' },
        { id: 1, data: wire.fragment!.data },
        { id: 'c1', data: { v: 1 } },
      ]) {
        const got = cross({ ...wire, fragment })!;
        expect(got.fragment).toBe(undefined);
        expect(got.text.includes('410 €')).toBe(true);
      }
      expect(cross({ ...wire, kind: 'user' })!.fragment).toBe(undefined);
    });
  });
};
