/**
 * `core/claude-file.ts` (ADR 0056 point 12): which parts of a long Claude Code file go, that the agent finds its
 * way through what went, and that nothing the model has is lost. Synthetic lines only.
 */
import { describe, expect, it } from '@gjsify/unit';

import { ClaudeFile, lineOf, type RewindMark } from '@lotsman/core';

type Row = Record<string, unknown>;

const ID = 'synthetic-1';
const row = (type: string, uuid: string, parentUuid: string | null, more: Row = {}): Row => ({
  type,
  uuid,
  parentUuid,
  sessionId: ID,
  message: { role: type, content: `says ${uuid}` },
  ...more,
});
/** A compaction after the message `after`, which kept `uuids` of the ones before it, and its summary. */
const compaction = (name: string, after: string, uuids: string[] = [], more: Row = {}): Row[] => [
  {
    type: 'system',
    subtype: 'compact_boundary',
    uuid: name,
    parentUuid: null,
    logicalParentUuid: after,
    sessionId: ID,
    content: 'Compacted',
    compactMetadata: {
      trigger: 'auto',
      preTokens: 1000,
      preCompactOrganizations: ['org-synthetic'],
      ...(uuids.length > 0
        ? {
            preservedSegment: { headUuid: uuids[0], anchorUuid: `${name}-summary`, tailUuid: uuids.at(-1) },
            preservedMessages: { anchorUuid: `${name}-summary`, uuids },
          }
        : {}),
      ...more,
    },
  },
  row('user', `${name}-summary`, name, { isCompactSummary: true }),
];

/** What goes, as the agent on the other side reads it. */
function moved(rows: readonly Row[], budget: number | null, mark: RewindMark | null = null) {
  const file = new ClaudeFile();
  const texts = rows.map((one) => JSON.stringify(one));
  for (const [at, text] of texts.entries()) if (!file.add(text, at, text.length)) throw new Error(text);
  const choice = file.choose(mark, budget);
  if (typeof choice === 'string') throw new Error(choice);
  const out = [
    ...[...choice.lines].map(([at, change]) => JSON.parse(lineOf(texts[at]!, change)!) as Row),
    ...choice.added,
  ];
  return { choice, out, ids: out.map((one) => one['uuid'] ?? `${String(one['type'])}`) };
}

/** Nothing names a line that is not there: the chain of parents ends at a start, not at a hole. */
function holes(out: readonly Row[]): unknown[] {
  const there = new Set(out.map((one) => one['uuid']));
  const named = out.flatMap((one) => {
    const data = one['compactMetadata'] as
      | {
          preservedMessages?: { uuids: string[]; anchorUuid: string };
          preservedSegment?: Record<string, string>;
        }
      | undefined;
    return [
      one['parentUuid'],
      one['logicalParentUuid'],
      one['leafUuid'],
      ...(data?.preservedMessages?.uuids ?? []),
      data?.preservedMessages?.anchorUuid,
      ...Object.values(data?.preservedSegment ?? {}),
    ];
  });
  return named.filter((id) => typeof id === 'string' && !there.has(id));
}

/** The messages the model gets when Claude Code loads `rows`, by its rule: what a compaction kept is hung behind the summary. */
function loaded(rows: readonly Row[]): string[] {
  const parents = new Map(rows.map((one) => [one['uuid'], one['parentUuid'] ?? null]));
  for (const one of rows) {
    const kept = (one['compactMetadata'] as { preservedMessages?: { uuids: string[]; anchorUuid: string } })
      ?.preservedMessages;
    if (!kept || kept.uuids.some((id) => !parents.has(id))) continue;
    const { uuids, anchorUuid } = kept;
    for (const [id, parent] of parents)
      if (parent === anchorUuid && id !== uuids[0]) parents.set(id, uuids.at(-1)!);
    uuids.forEach((id, index) => parents.set(id, index === 0 ? anchorUuid : uuids[index - 1]!));
  }
  const line: string[] = [];
  const last = rows.filter((one) => one['type'] === 'user' || one['type'] === 'assistant').at(-1);
  for (let at: unknown = last?.['uuid']; typeof at === 'string' && !line.includes(at); at = parents.get(at))
    line.push(at);
  return line.reverse();
}

const LONG = [
  { type: 'ai-title', aiTitle: 'Synthetic', sessionId: ID },
  row('user', 'u1', null),
  row('assistant', 'a1', 'u1'),
  ...compaction('c1', 'a1'),
  row('user', 'u2', 'c1-summary'),
  row('attachment', 'x2', 'u2'),
  row('assistant', 'a2', 'x2'),
  { type: 'last-prompt', leafUuid: 'a2', sessionId: ID },
  ...compaction('c2', 'a2', ['u2', 'x2', 'a2']),
  row('user', 'u3', 'c2-summary'),
  row('assistant', 'a3', 'u3'),
  { type: 'last-prompt', leafUuid: 'a3', sessionId: ID },
];
const LAST_PART = ['u2', 'a2', 'c2', 'c2-summary', 'u3', 'a3'];

export default async () => {
  await describe('a long Claude Code file (ADR 0056)', async () => {
    await it('goes whole below the budget, and the model gets what a compaction kept', () => {
      const { choice, out } = moved(LONG, 1_000_000);
      expect(choice.cut).toBe(false);
      expect(holes(out)).toStrictEqual([]);
      // Without the list of the compaction Claude Code would load its summary alone.
      expect(loaded(out)).toStrictEqual(['c2', 'c2-summary', 'u2', 'a2', 'u3', 'a3']);
      expect(JSON.stringify(out).includes('org-synthetic')).toBe(false);
    });

    await it('is cut at the oldest compaction that fits', () => {
      const whole = moved(LONG, null).choice.bytes;
      const { choice, out, ids } = moved(LONG, whole - 1);
      expect(choice.cut).toBe(true);
      expect(choice.bytes < whole).toBe(true);
      expect(ids.includes('u1')).toBe(false);
      expect(ids.includes('c1')).toBe(true);
      expect(holes(out)).toStrictEqual([]);
    });

    await it('keeps at least what follows the last compaction, and what that one kept', () => {
      const { out, ids } = moved(LONG, 1);
      expect(ids).toStrictEqual(['ai-title', ...LAST_PART, 'last-prompt']);
      expect(holes(out)).toStrictEqual([]);
      expect(loaded(out)).toStrictEqual(loaded(moved(LONG, null).out));
      // The first line that is kept begins the chain, and the compaction still says what it followed.
      expect([out[1]?.['parentUuid'], out[3]?.['logicalParentUuid']]).toStrictEqual([null, 'a2']);
    });

    await it('is not cut twice into something else when it moves on', () => {
      const once = moved(LONG, 1).out;
      expect(moved(once, 1).out).toStrictEqual(once);
    });

    await it('goes whole when there is no compaction to cut at', () => {
      const { choice } = moved([row('user', 'u1', null), row('assistant', 'a1', 'u1')], 1);
      expect([choice.cut, choice.messages.size]).toStrictEqual([false, 2]);
    });

    await it('reads the first and the last kept message of an older version', () => {
      const old = LONG.map((one) => {
        const data = one['compactMetadata'] as Row | undefined;
        if (!data?.['preservedMessages']) return one;
        const { preservedMessages: _newer, ...rest } = data;
        return { ...one, compactMetadata: rest };
      });
      const { out, ids } = moved(old, 1);
      expect(ids).toStrictEqual(['ai-title', ...LAST_PART, 'last-prompt']);
      expect((out[3]!['compactMetadata'] as Row)['preservedSegment']).toStrictEqual({
        headUuid: 'u2',
        anchorUuid: 'c2-summary',
        tailUuid: 'a2',
      });
    });

    await it('finds what a compaction followed when Claude Code named a message it never wrote', () => {
      const rows = LONG.map((one) => (one['uuid'] === 'c2' ? { ...one, logicalParentUuid: 'never' } : one));
      const { out } = moved(rows, null);
      expect(holes(out)).toStrictEqual([]);
      expect(out.find((one) => one['uuid'] === 'c2')?.['logicalParentUuid']).toBe('a2');
    });
  });

  await describe('a long file of a chat that was reset (ADR 0044)', async () => {
    const reset = [
      ...LONG,
      row('user', 'dropped', 'a3'),
      row('assistant', 'dropped-answer', 'dropped'),
      { type: 'last-prompt', leafUuid: 'dropped-answer', sessionId: ID },
    ];

    await it('after the cut: the dropped turns stay behind', () => {
      const mark = { resumeSessionAt: 'a3', droppedPromptUuid: 'dropped' };
      const now = moved(reset, 1, mark);
      expect(now.ids).toStrictEqual(['ai-title', ...LAST_PART, 'last-prompt']);
      expect(now.out.at(-1)?.['leafUuid']).toBe('a3');
      expect(holes(now.out)).toStrictEqual([]);
      const later = moved([...reset, row('user', 'u4', 'a3')], 1, mark);
      expect(later.ids).toStrictEqual(['ai-title', ...LAST_PART, 'u4', 'last-prompt']);
    });

    await it('before the cut: an old mark takes nothing that was said since', () => {
      const rows = [
        row('user', 'u1', null),
        row('assistant', 'a1', 'u1'),
        row('user', 'dropped', 'a1'),
        row('assistant', 'dropped-answer', 'dropped'),
        row('user', 'u2', 'a1'),
        row('assistant', 'a2', 'u2'),
        ...compaction('c1', 'a2', ['a2']),
        row('user', 'u3', 'c1-summary'),
      ];
      const mark = { resumeSessionAt: 'a1', droppedPromptUuid: 'dropped' };
      expect(moved(rows, null, mark).ids).toStrictEqual([
        'u1',
        'a1',
        'u2',
        'a2',
        'c1',
        'c1-summary',
        'u3',
        'last-prompt',
      ]);
      const { out, ids } = moved(rows, 1, mark);
      expect(ids).toStrictEqual(['a2', 'c1', 'c1-summary', 'u3', 'last-prompt']);
      expect(holes(out)).toStrictEqual([]);
    });

    await it('to before a compaction: the cut is not at that one, which is on a dead branch', () => {
      const rows = [...LONG, row('user', 'u4', 'a2'), row('assistant', 'a4', 'u4')];
      for (const mark of [null, { resumeSessionAt: 'a2', droppedPromptUuid: 'u3' }]) {
        const { out, ids } = moved(rows, 1, mark);
        // The same as from the file before the cut.
        expect(loaded(out)).toStrictEqual(
          loaded(moved(rows, null, mark).out).filter((id) => id !== 'u1' && id !== 'a1'),
        );
        for (const id of ['c1', 'c1-summary', 'u2', 'a2', 'u4', 'a4']) expect(ids.includes(id)).toBe(true);
        expect(ids.includes('u1')).toBe(false);
        expect(holes(out)).toStrictEqual([]);
        expect(loaded(out).slice(-4)).toStrictEqual(['u2', 'a2', 'u4', 'a4']);
      }
    });
  });
};
