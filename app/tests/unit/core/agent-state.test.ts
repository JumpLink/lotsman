/**
 * `core/agent-state.ts` (ADR 0040 point 3): what of an agent's own session file may cross to another
 * device, and how it is filed there. Synthetic lines only: no real session, id or account.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  AGENT_STATE_MAX,
  agentStateDir,
  agentStateName,
  exportAgentState,
  importAgentState,
  stateAgentOf,
} from '@lotsman/core';

const lines = (...rows: object[]): string => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
const parse = (text: string): Record<string, unknown>[] =>
  text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const PI = lines(
  {
    type: 'session',
    version: 3,
    id: 'synthetic-1',
    timestamp: '2026-01-01T10:00:00.000Z',
    cwd: '/synthetic/pc/proj',
  },
  { type: 'model_change', id: 'a', parentId: null, timestamp: 't', provider: 'p', modelId: 'm' },
  { type: 'message', id: 'b', parentId: 'a', timestamp: 't', message: { role: 'user', content: 'hi' } },
);

const CLAUDE = lines(
  {
    type: 'session-owner',
    sessionId: 'synthetic-1',
    accountUuid: 'acct-synthetic',
    organizationUuid: 'org-synthetic',
    via: 'x',
  },
  { type: 'api-request-route', sessionId: 'synthetic-1', provider: 'p', credential: 'cred-synthetic' },
  { type: 'api-request', sessionId: 'synthetic-1', params: { system: 'synthetic' } },
  {
    type: 'user',
    uuid: 'u1',
    parentUuid: null,
    sessionId: 'synthetic-1',
    cwd: '/synthetic/pc/proj',
    message: { role: 'user', content: 'hi' },
  },
  {
    type: 'assistant',
    uuid: 'u2',
    parentUuid: 'u1',
    sessionId: 'synthetic-1',
    cwd: '/synthetic/pc/proj',
    message: { role: 'assistant', content: 'yo' },
  },
  { type: 'ai-title', sessionId: 'synthetic-1', aiTitle: 'Synthetic' },
  { type: 'cost-state', sessionId: 'synthetic-1', totalCostUSD: 1 },
  {
    type: 'attachment',
    sessionId: 'synthetic-1',
    attachment: { type: 'credential_org', organizationUuid: 'org-in-attachment' },
  },
  {
    type: 'attachment',
    sessionId: 'synthetic-1',
    attachment: { type: 'prompt_snapshot', systemPrompt: 'prompt-in-attachment' },
  },
  {
    type: 'system',
    sessionId: 'synthetic-1',
    subtype: 'hook',
    hookInfos: [{ command: 'hook-command-synthetic' }],
  },
  { type: 'system', sessionId: 'synthetic-1', subtype: 'compact_boundary', uuid: 'u3', content: 'Compacted' },
);

export default async () => {
  await describe('which agents can move their state (ADR 0040)', async () => {
    await it('knows Pi and Claude Code, by launcher id', async () => {
      expect(stateAgentOf('pi')).toBe('pi');
      expect(stateAgentOf('claude')).toBe('claude');
      expect(stateAgentOf('opencode')).toBe(null);
    });
  });

  await describe('exporting the state', async () => {
    await it('keeps a Pi file as it is, once its first line is the session header', async () => {
      expect(exportAgentState('pi', PI)).toStrictEqual({ ok: true, text: PI });
      const noHeader = lines({ type: 'message', id: 'b' });
      expect(exportAgentState('pi', noHeader).ok).toBe(false);
    });

    await it('drops everything of a Claude Code file that is not the conversation: no account, no credential', async () => {
      const result = exportAgentState('claude', CLAUDE);
      if (!result.ok) throw new Error(result.reason);
      expect(parse(result.text).map((row) => row['type'])).toStrictEqual([
        'user',
        'assistant',
        'ai-title',
        'system',
      ]);
      for (const word of [
        'acct-synthetic',
        'org-synthetic',
        'cred-synthetic',
        'accountUuid',
        'credential',
        'org-in-attachment',
        'prompt-in-attachment',
        'hook-command-synthetic',
      ])
        expect(result.text.includes(word)).toBe(false);
    });

    await it('leaves behind what Claude Code itself wrote about a refusal, and closes the gap', async () => {
      const row = (type: string, uuid: string, parentUuid: string | null, more: object = {}) => ({
        type,
        uuid,
        parentUuid,
        sessionId: 'synthetic-1',
        message: { role: type, content: uuid },
        ...more,
      });
      const refused = row('assistant', 'limit', 'u1', { isApiErrorMessage: true });
      const read = exportAgentState(
        'claude',
        lines(row('user', 'u1', null), refused, row('user', 'u2', 'limit')),
      );
      expect(read.ok && parse(read.text).map((one) => [one['uuid'], one['parentUuid']])).toStrictEqual([
        ['u1', null],
        ['u2', 'u1'],
      ]);
    });

    await it('keeps of a Claude Code line only the keys of the conversation', async () => {
      const result = exportAgentState('claude', CLAUDE);
      if (!result.ok) throw new Error(result.reason);
      const user = parse(result.text)[0]!;
      expect(Object.keys(user).sort()).toStrictEqual([
        'cwd',
        'message',
        'parentUuid',
        'sessionId',
        'type',
        'uuid',
      ]);
      for (const word of ['tool-result-synthetic', 'classifier-synthetic', 'permissionMode', 'entrypoint'])
        expect(result.text.includes(word)).toBe(false);
    });

    await it('refuses a line that is not JSON, and a file that is too large', async () => {
      expect(exportAgentState('pi', `${PI}not json\n`).ok).toBe(false);
      expect(exportAgentState('claude', 'x'.repeat(AGENT_STATE_MAX + 1)).ok).toBe(false);
    });
  });

  await describe('filing the state on the target', async () => {
    await it('puts a Pi file under the target folder, with its header pointing there', async () => {
      const filed = importAgentState('pi', PI, '/synthetic/phone/work');
      if (!filed.ok) throw new Error(filed.reason);
      expect(filed.dir).toBe('--synthetic-phone-work--');
      expect(filed.name).toBe('2026-01-01T10-00-00-000Z_synthetic-1.jsonl');
      const rows = parse(filed.text);
      expect(rows[0]!['cwd']).toBe('/synthetic/phone/work');
      expect(rows[0]!['id']).toBe('synthetic-1');
      expect(rows.length).toBe(3);
    });

    await it('puts a Claude Code file under the encoded folder, every line pointing at the target', async () => {
      const exported = exportAgentState('claude', CLAUDE);
      if (!exported.ok) throw new Error(exported.reason);
      const filed = importAgentState('claude', exported.text, '/synthetic/phone/my.work_dir', 'synthetic-1');
      if (!filed.ok) throw new Error(filed.reason);
      expect(filed.dir).toBe('-synthetic-phone-my-work-dir');
      expect(filed.name).toBe('synthetic-1.jsonl');
      for (const row of parse(filed.text))
        if ('cwd' in row) expect(row['cwd']).toBe('/synthetic/phone/my.work_dir');
    });

    await it('refuses a Pi header whose timestamp could build a path', async () => {
      const evil = lines({ type: 'session', id: 'ok-id', timestamp: '/../../../../.ssh/x', cwd: '/a' });
      expect(importAgentState('pi', evil, '/ok').ok).toBe(false);
      const dots = lines({
        type: 'session',
        id: 'ok-id',
        timestamp: '2026-01-01T10:00:00.000Z/../x',
        cwd: '/a',
      });
      expect(importAgentState('pi', dots, '/ok').ok).toBe(false);
    });

    await it('refuses a folder that is not plain: dots, doubled or trailing slashes', async () => {
      for (const cwd of ['/a/../b', '/a//b', '/a/./b', '/a/b/', '/a\\b\n'])
        expect(importAgentState('pi', PI, cwd).ok).toBe(false);
      expect(importAgentState('pi', PI, '/').ok).toBe(true);
    });

    await it('refuses a Claude Code file whose lines belong to another session id', async () => {
      const exported = exportAgentState('claude', CLAUDE);
      if (!exported.ok) throw new Error(exported.reason);
      expect(importAgentState('claude', exported.text, '/ok', 'another-id').ok).toBe(false);
    });

    await it('refuses a file over the cap by its bytes, before it is parsed', async () => {
      const wide = `${'é'.repeat(AGENT_STATE_MAX / 2 + 1)}`;
      expect(wide.length < AGENT_STATE_MAX).toBe(true);
      expect(exportAgentState('pi', wide).ok).toBe(false);
      expect(importAgentState('pi', wide, '/ok').ok).toBe(false);
    });

    await it('refuses a target folder that is not absolute, or a session id that could climb out', async () => {
      expect(importAgentState('pi', PI, 'relative/dir').ok).toBe(false);
      expect(importAgentState('claude', CLAUDE, '/ok', '../../etc/x').ok).toBe(false);
      const evil = lines({
        type: 'session',
        id: '../../x',
        timestamp: '2026-01-01T10:00:00.000Z',
        cwd: '/a',
      });
      expect(importAgentState('pi', evil, '/ok').ok).toBe(false);
    });

    await it('names the dir and file the way the agent looks for them', async () => {
      expect(agentStateDir('pi', '/a/b.c')).toBe('--a-b.c--');
      expect(agentStateDir('claude', '/a/b.c')).toBe('-a-b-c');
      expect(agentStateName('pi', 'id1', '2026-01-01T10:00:00.000Z')).toBe(
        '2026-01-01T10-00-00-000Z_id1.jsonl',
      );
      expect(agentStateName('claude', 'id1')).toBe('id1.jsonl');
    });

    await it('leaves the turns of a rewind behind, and says where the conversation goes on', async () => {
      const row = (type: string, uuid: string, parentUuid: string | null, more: object = {}) => ({
        type,
        uuid,
        parentUuid,
        sessionId: 'synthetic-1',
        message: { content: uuid },
        ...more,
      });
      const file = [
        row('user', 'u1', null),
        row('assistant', 'a1', 'u1'),
        row('user', 'dropped', 'a1'),
        // Not exported, but the chain of the dropped turns runs through it.
        row('attachment', 'x', 'dropped'),
        row('assistant', 'dropped-answer', 'x'),
        row('system', 'boundary', null, { subtype: 'compact_boundary', logicalParentUuid: 'dropped-answer' }),
        row('user', 'dropped-too', 'boundary'),
        { type: 'last-prompt', leafUuid: 'dropped-too', sessionId: 'synthetic-1' },
      ];
      const mark = { resumeSessionAt: 'a1', droppedPromptUuid: 'dropped' };
      const read = (rows: object[], given: typeof mark | null) => {
        const out = exportAgentState('claude', lines(...rows), given);
        if (!out.ok) throw new Error(out.reason);
        return parse(out.text).map((r) => (r['type'] === 'last-prompt' ? `at ${r['leafUuid']}` : r['uuid']));
      };
      // Right after the rewind, and after a message went onto what was kept: the adapter still writes the
      // old place then.
      expect(read(file, mark)).toStrictEqual(['u1', 'a1', 'at a1']);
      const later = [
        ...file,
        row('user', 'u2', 'a1'),
        row('assistant', 'a2', 'u2'),
        row('assistant', 'sub', 'a2', { isSidechain: true }),
        { type: 'last-prompt', leafUuid: 'a1', sessionId: 'synthetic-1' },
      ];
      expect(read(later, mark)).toStrictEqual(['u1', 'a1', 'u2', 'a2', 'sub', 'at a2']);
      // Without a rewind the file goes as before.
      expect(read(file, null).length).toBe(7);
    });

    await it('keeps the line of parents whole over what stays behind, and mends one with gaps', async () => {
      const row = (type: string, uuid: string, parentUuid: string | null) => ({
        type,
        uuid,
        parentUuid,
        sessionId: 'synthetic-1',
        message: { role: type, content: `says ${uuid}` },
      });
      const turns = [
        row('user', 'u1', null),
        row('attachment', 'x1', 'u1'),
        row('assistant', 'a1', 'x1'),
        row('attachment', 'x2', 'a1'),
        { type: 'last-prompt', leafUuid: 'x2', sessionId: 'synthetic-1' },
        row('user', 'u2', 'x2'),
        row('attachment', 'x3', 'u2'),
        row('assistant', 'a2', 'x3'),
      ];
      const links = (read: ReturnType<typeof exportAgentState>) =>
        read.ok ? parse(read.text).map((one) => one['parentUuid'] ?? one['leafUuid'] ?? null) : read.reason;
      const once = exportAgentState('claude', lines(...turns));
      expect(links(once)).toStrictEqual([null, 'u1', 'a1', 'a1', 'u2']);
      // As an earlier Lotsman moved it: the rows between are gone, and nothing says what they hung on.
      const gaps = turns.filter(({ type }) => type !== 'attachment');
      const more = [row('user', 'u3', 'a2'), row('assistant', 'a3', 'u3')];
      const mark = { resumeSessionAt: 'a2', droppedPromptUuid: 'u3' };
      expect(links(exportAgentState('claude', lines(...gaps, ...more), mark))).toStrictEqual([
        null,
        'u1',
        'a1',
        'u2',
        'a2',
      ]);
      // Back to before a turn that itself has a gap: its answer goes with it.
      const early = exportAgentState('claude', lines(...gaps), {
        resumeSessionAt: 'a1',
        droppedPromptUuid: 'u2',
      });
      expect(links(early)).toStrictEqual([null, 'u1', 'a1']);
    });

    await it('leaves every earlier rewind behind too, also one to the same place', async () => {
      const row = (type: string, uuid: string, parentUuid: string | null, more: object = {}) => ({
        type,
        uuid,
        parentUuid,
        sessionId: 'synthetic-1',
        message: { content: uuid },
        ...more,
      });
      const result = (uuid: string, parentUuid: string) =>
        row('user', uuid, parentUuid, { message: { content: [{ type: 'tool_result', content: uuid }] } });
      const read = (rows: object[], mark: { resumeSessionAt: string; droppedPromptUuid: string }) => {
        const out = exportAgentState('claude', lines(...rows), mark);
        if (!out.ok) return out.reason;
        return parse(out.text).map((r) => (r['type'] === 'last-prompt' ? `at ${r['leafUuid']}` : r['uuid']));
      };
      const kept = [
        row('user', 'u1', null),
        // Two tools at once: the answer to the first hangs beside the line the conversation runs through.
        row('assistant', 'tool-1', 'u1'),
        row('assistant', 'tool-2', 'tool-1'),
        result('result-1', 'tool-1'),
        result('result-2', 'tool-2'),
        row('assistant', 'a1', 'result-2'),
        // Not exported, and the place the agent goes on from.
        row('attachment', 'point', 'a1'),
      ];
      const conversation = ['u1', 'tool-1', 'tool-2', 'result-1', 'result-2', 'a1'];
      const twice = [
        ...kept,
        row('user', 'first', 'point'),
        row('assistant', 'first-answer', 'first'),
        row('user', 'first-helper', null, { isSidechain: true }),
        row('user', 'second', 'point'),
        row('assistant', 'second-answer', 'second'),
      ];
      const mark = { resumeSessionAt: 'point', droppedPromptUuid: 'second' };
      expect(read(twice, mark)).toStrictEqual([...conversation, 'at a1']);
      const later = [...twice, row('user', 'third', 'point'), row('assistant', 'third-answer', 'third')];
      expect(read(later, mark)).toStrictEqual([...conversation, 'third', 'third-answer', 'at third-answer']);
      // Back to the same place a third time, over more than one message.
      const again = [...later, row('user', 'fourth', 'third-answer')];
      expect(read(again, { ...mark, droppedPromptUuid: 'third' })).toStrictEqual([...conversation, 'at a1']);
      // A mark that does not fit the file says nothing about what was dropped.
      for (const wrong of [
        { ...mark, resumeSessionAt: 'elsewhere' },
        { ...mark, droppedPromptUuid: 'elsewhere' },
      ])
        expect(read(twice, wrong)).toContain('the chat was reset');
    });
  });
};
