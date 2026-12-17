import { describe, expect, it } from '@gjsify/unit';

import { labelOf, newSession, type TranscriptEntry } from '@lotsman/session';

import { originLine, parseOrigin, toTranscriptItems, type TranscriptItem } from '@lotsman/core';

const AT = '2026-09-30T10:00:00.000Z';
const LATER = '2026-09-30T10:00:01.000Z';

/**
 * One transcript line. Everything here is synthetic — a real prompt or a real reply from a machine's
 * history is exactly what this repo's privacy rule keeps out of a test.
 */
const entry = (
  kind: TranscriptEntry['kind'],
  text: string,
  at: string = AT,
  toolCallId?: string,
): TranscriptEntry => ({ kind, text, at, ...(toolCallId === undefined ? {} : { toolCallId }) });

/** `(kind, text)` per item, for one assertion. The order *is* the thing most of these assert. */
const shape = (items: readonly TranscriptItem[]): [string, string][] =>
  items.map((item) => [
    item.kind,
    item.kind === 'tool' || item.kind === 'thought' ? item.summary : item.text,
  ]);

/**
 * The item's whole text, whichever field it keeps.
 *
 * A thought carries `detail`, a tool call carries `null` there — which is the two-field shape doing
 * its job, and why a test cannot just reach for `.text` on the union.
 */
const textOf = (item: TranscriptItem | undefined): string | null | undefined =>
  item === undefined ? undefined : 'text' in item ? item.text : item.detail;

export default async () => {
  await describe('a message another session sent (ADR 0035 §2)', async () => {
    const at = '2026-12-17T10:00:00.000Z';
    await it('reads the sender from the line Lotsman wrote, and shows the message without it', async () => {
      const items = toTranscriptItems([
        { kind: 'user', text: `${originLine('Count "files"')}\nHow many?`, at, prompt: true },
      ]);
      expect(items[0]).toStrictEqual({
        kind: 'user',
        text: 'How many?',
        at,
        from: { session: "Count 'files'", device: 'this device' },
      });
      expect(parseOrigin(`${originLine(null, 'Synthetic desk')}\nhi`)?.from).toStrictEqual({
        session: 'main session',
        device: 'Synthetic desk',
      });
    });
    await it('a line in the middle, or a streamed fragment, is just text', async () => {
      const mid = toTranscriptItems([{ kind: 'user', text: `hi\n${originLine(null)}\nx`, at, prompt: true }]);
      expect('from' in mid[0]!).toBe(false);
      const chunk = toTranscriptItems([{ kind: 'user', text: `${originLine(null)}\nx`, at }]);
      expect('from' in chunk[0]!).toBe(false);
    });
  });

  await describe('toTranscriptItems — what a line becomes', async () => {
    await it('keeps a user line and an agent line as two items, in order', async () => {
      const items = toTranscriptItems([entry('user', 'refactor the types'), entry('agent', 'starting')]);
      expect(shape(items)).toStrictEqual([
        ['user', 'refactor the types'],
        ['agent', 'starting'],
      ]);
    });

    await it('gives a thought a closed line and a body, and a tool call only a closed line', async () => {
      const items = toTranscriptItems([
        entry('thought', 'the registry is circular, so…', AT),
        entry('tool', 'read packages/session/src/model.ts — completed', LATER, 'call_1'),
      ]);
      expect(shape(items)).toStrictEqual([
        ['thought', 'Thought'],
        ['tool', 'read packages/session/src/model.ts — completed'],
      ]);
      const thought = items[0];
      if (thought?.kind !== 'thought') throw new Error('expected a thought item');
      // A thought's body is the reasoning itself, so there always is one.
      expect(thought.detail).toBe('the registry is circular, so…');
      expect(thought.expanded).toBe(false);
      const tool = items[1];
      if (tool?.kind !== 'tool') throw new Error('expected a tool item');
      // `null`, and this is the assertion that says so: lotsman holds a tool call's title and status
      // and no payload (`toTranscript` keeps neither `rawInput` nor `rawOutput`), so a body could
      // only be the summary repeated, the agent's internal id and a raw timestamp.
      expect(tool.detail).toBeNull();
      expect(tool.expanded).toBe(false);
    });

    await it('gives a tool line no body whatever id it carries', async () => {
      const items = toTranscriptItems([
        entry('tool', 'grep — failed'),
        entry('tool', 'ls — completed', LATER, 'call_9'),
      ]);
      expect(items.map((item) => (item.kind === 'tool' ? item.detail : 'x'))).toStrictEqual([null, null]);
    });

    await it('leaves a system line as text, not as a disclosure', async () => {
      // A mode change or a plan is the conversation's own bookkeeping. It is not something anybody
      // said, so it gets no bubble and no expander — the surface decides that from `kind` alone.
      const items = toTranscriptItems([entry('system', 'mode: plan')]);
      expect(items[0]?.kind).toBe('system');
      expect(textOf(items[0])).toBe('mode: plan');
    });

    await it('stamps an item with the time its run started', async () => {
      const items = toTranscriptItems([entry('agent', 'first ', AT), entry('agent', 'second', LATER)]);
      expect(items[0]?.at).toBe(AT);
    });
  });

  await describe('toTranscriptItems — images in a message', async () => {
    const preview = { mimeType: 'image/jpeg', data: 'PREVIEW', width: 118, height: 256 };

    await it('carries the previews of a prompt, and draws one that is only a picture', async () => {
      const items = toTranscriptItems([
        { kind: 'user', text: 'look', at: 't1', prompt: true, images: [preview] },
        { kind: 'user', text: '', at: 't2', prompt: true, images: [preview] },
        { kind: 'user', text: '', at: 't3', prompt: true },
      ]);
      expect(items).toStrictEqual([
        { kind: 'user', text: 'look', at: 't1', images: [preview] },
        { kind: 'user', text: '', at: 't2', images: [preview] },
      ]);
    });

    await it('marks the refusal of an image as an error line', async () => {
      const [item] = toTranscriptItems([
        { kind: 'system', text: 'not sent: the agent does not accept images', at: 't1' },
      ]);
      expect(item?.kind === 'system' && item.tone).toBe('error');
    });
  });

  await describe('toTranscriptItems — merging', async () => {
    await it('joins adjacent agent chunks into one bubble, with nothing between', async () => {
      // THE stream rule. A stream boundary lands wherever the model happened to emit, so a one-word
      // answer arrives as two entries; two bubbles where the person sent one is the artefact this
      // exists to remove.
      expect(
        toTranscriptItems([entry('agent', 'The answer'), entry('agent', ' is forty-two.')]),
      ).toStrictEqual([{ kind: 'agent', text: 'The answer is forty-two.', at: AT }]);
    });

    await it('joins a chunk that split mid-word back into one word', async () => {
      // Measured against `opencode acp` 2.0.19: a one-word answer arrived as `RESUME-` and `OK`.
      // A space between the chunks would make it a different word, and this is the case the rule
      // exists for.
      expect(textOf(toTranscriptItems([entry('agent', 'RESUME-'), entry('agent', 'OK')])[0])).toBe(
        'RESUME-OK',
      );
    });

    await it('keeps the space that was inside a chunk instead of trimming each one', async () => {
      // `'first '` + `'answer'` is `'first answer'`. Trimming per chunk gives `'firstanswer'`, which
      // is the mid-word glue `labelOf` in `@lotsman/session` also refuses to do.
      expect(textOf(toTranscriptItems([entry('agent', 'first '), entry('agent', 'answer')])[0])).toBe(
        'first answer',
      );
    });

    await it('trims the finished run once, at both ends', async () => {
      const items = toTranscriptItems([entry('agent', '\n  '), entry('agent', 'the body.  ')]);
      expect(textOf(items[0])).toBe('the body.');
    });

    await it('joins adjacent user chunks, and adjacent system lines', async () => {
      // Same stream argument for a prompt. A `plan` update emits several system lines at once, and
      // three centred notes with gaps between them is a plan that reads as three events.
      expect(textOf(toTranscriptItems([entry('user', 'fix '), entry('user', 'it')])[0])).toBe('fix it');
      expect(
        shape(
          toTranscriptItems([entry('system', 'plan: [pending] one'), entry('system', 'plan: [pending] two')]),
        ),
      ).toStrictEqual([['system', 'plan: [pending] one\nplan: [pending] two']]);
    });

    await it('does not draw a usage line: the indicator above the composer shows it (ADR 0017)', async () => {
      const items = toTranscriptItems([
        entry('system', 'usage: in 900, out 100'),
        entry('system', 'usage: reported'),
        entry('system', 'usage: context 88000/1000000, 1.2345 USD'),
      ]);
      expect(items).toStrictEqual([]);
    });

    await it("does not draw the agent's title line: the header shows it (ADR 0019)", async () => {
      expect(
        toTranscriptItems([{ ...entry('system', 'title: A greeting'), agentTitle: 'A greeting' }]),
      ).toStrictEqual([]);
      // A store written before `agentTitle` existed holds the line alone.
      expect(toTranscriptItems([entry('system', 'title: A greeting')])).toStrictEqual([]);
    });

    await it('keeps every other system line around a hidden one', async () => {
      const items = toTranscriptItems([
        entry('system', 'mode: plan'),
        entry('system', 'usage: context 10/100, 0.01 USD'),
        { ...entry('system', 'title: T'), agentTitle: 'T' },
        entry('system', 'plan: [pending] one'),
      ]);
      expect(shape(items)).toStrictEqual([['system', 'mode: plan\nplan: [pending] one']]);
    });

    await it('a hidden line inside a streamed answer does not split it into two bubbles', async () => {
      const items = toTranscriptItems([
        entry('agent', 'first '),
        { ...entry('system', 'title: T'), agentTitle: 'T' },
        entry('agent', 'answer'),
      ]);
      expect(shape(items)).toStrictEqual([['agent', 'first answer']]);
    });

    await it('starts a new bubble after a usage line: the agent ended a message there', async () => {
      // Two answers to one prompt, as an agent sends them when it takes a second turn of its own:
      // each ends with its usage, and no user line comes between them.
      const items = toTranscriptItems([
        entry('user', 'a prompt'),
        entry('agent', 'First answer.'),
        entry('system', 'usage: context 10/100, 0.01 USD'),
        entry('agent', 'Second answer.'),
        entry('system', 'usage: context 20/100, 0.02 USD'),
      ]);
      expect(shape(items)).toStrictEqual([
        ['user', 'a prompt'],
        ['agent', 'First answer.'],
        ['agent', 'Second answer.'],
      ]);
    });

    await it('a usage line also ends a thought, but system notes still join across it', async () => {
      const items = toTranscriptItems([
        entry('thought', 'one'),
        entry('system', 'usage: reported'),
        entry('thought', 'two'),
        entry('system', 'mode: plan'),
        entry('system', 'usage: reported'),
        entry('system', 'plan: [pending] a'),
      ]);
      expect(shape(items).map(([kind]) => kind)).toStrictEqual(['thought', 'thought', 'system']);
    });

    await it('marks the agent-exited line as an error', async () => {
      const [item] = toTranscriptItems([entry('system', 'the agent exited during this turn — x')]);
      expect(item?.kind === 'system' ? item.tone : null).toBe('error');
    });

    await it('never merges two prompts, while streamed user chunks still join', async () => {
      const prompt = (text: string): TranscriptEntry => ({ ...entry('user', text), prompt: true });
      expect(
        shape(toTranscriptItems([prompt('Außerdem'), prompt('Lotsman restarted, version v1.')])),
      ).toStrictEqual([
        ['user', 'Außerdem'],
        ['user', 'Lotsman restarted, version v1.'],
      ]);
      expect(shape(toTranscriptItems([prompt('why '), entry('user', 'is this slow?')]))).toStrictEqual([
        ['user', 'why is this slow?'],
      ]);
    });

    await it('merges thoughts into one disclosure, and counts the chunks in its line', async () => {
      // The count is why the summary is not the word "Thought" every time: a person opening "Thought"
      // twice in a row cannot tell whether they are looking at two thoughts or one.
      const items = toTranscriptItems([
        entry('thought', 'the registry '),
        entry('thought', 'is circular'),
        entry('thought', ', so it has to be a function'),
      ]);
      expect(shape(items)).toStrictEqual([['thought', '3 thoughts']]);
      if (items[0]?.kind !== 'thought') throw new Error('expected a thought item');
      expect(items[0].detail).toBe('the registry is circular, so it has to be a function');
      expect(items[0].expanded).toBe(false);
    });

    await it('ends a run at anything that is not the same kind', async () => {
      // Splicing "reading the file" into a sentence that never contained it is the artefact the
      // boundary prevents. Three items, and the answer is split in two.
      const items = toTranscriptItems([
        entry('agent', 'first part '),
        entry('tool', 'read model.ts — completed'),
        entry('agent', 'second part'),
      ]);
      expect(shape(items)).toStrictEqual([
        ['agent', 'first part'],
        ['tool', 'read model.ts — completed'],
        ['agent', 'second part'],
      ]);
    });

    await it('keeps a thought between two chunks as its own item, and splits the answer', async () => {
      const items = toTranscriptItems([
        entry('agent', 'one '),
        entry('thought', 'hmm'),
        entry('agent', 'two'),
      ]);
      expect(shape(items)).toStrictEqual([
        ['agent', 'one'],
        ['thought', 'Thought'],
        ['agent', 'two'],
      ]);
    });

    await it('keeps two tool lines separate, even with the same id', async () => {
      // `toTranscript` records a `tool_call` and each of its updates as its own line, so one read can
      // be three rows. Folding them would have to pick a winner, and a `tool_call_update` may carry a
      // status and no title — so "the newer line wins" drops the title and the row reads ` — completed`.
      // The record has the lines; this projection does not second-guess the agent's stream with them.
      const items = toTranscriptItems([
        entry('tool', 'read model.ts — pending', AT, 'call_1'),
        entry('tool', 'read model.ts — completed', LATER, 'call_1'),
      ]);
      expect(items.length).toBe(2);
      expect(items.map((item) => (item.kind === 'tool' ? item.summary : ''))).toStrictEqual([
        'read model.ts — pending',
        'read model.ts — completed',
      ]);
    });

    await it('agrees with labelOf on the answer it labels a session with', async () => {
      // The two functions join the same run, and the rule is the one `labelOf` documents: raw chunks,
      // joined with nothing, trimmed once at the end. A change to one that the other does not follow
      // fails here instead of showing up in one surface and not the other.
      const turns = [entry('agent', 'Refactored '), entry('agent', 'the types.'), entry('agent', ' Done.')];
      const record = newSession({ id: 's1', agent: 'opencode', cwd: '/tmp', at: AT });
      expect(labelOf({ ...record, turns })).toBe(textOf(toTranscriptItems(turns)[0]));

      // …and on the boundary: a tool line in the middle ends the run in both.
      const interrupted = [
        entry('agent', 'Refactored '),
        entry('tool', 'read a.ts — completed'),
        entry('agent', 'the types.'),
      ];
      expect(labelOf({ ...record, turns: interrupted })).toBe(textOf(toTranscriptItems(interrupted)[0]));
    });
  });

  await describe('toTranscriptItems — the one line a closed disclosure shows', async () => {
    await it('cuts a summary at the measure and marks the cut', async () => {
      // 84 characters is the closed line's whole budget (`SUMMARY_MAX`), chosen so it fits about the
      // same physical width as a bubble's line. A tool title can be an entire shell command, and a
      // disclosure that wraps is a paragraph between two answers.
      const long = `bash -lc ${'x'.repeat(200)}`;
      const items = toTranscriptItems([entry('tool', long)]);
      const tool = items[0];
      if (tool?.kind !== 'tool') throw new Error('expected a tool item');
      expect(tool.summary.length).toBe(84);
      expect(tool.summary.endsWith('…')).toBe(true);
      // The cut is only ever in the summary. Nothing is lost by it: the body of a tool line is nothing,
      // and a thought's body is the whole reasoning, never a summary.
      expect(tool.detail).toBeNull();
    });

    await it('leaves a summary at or under the measure untouched', async () => {
      const items = toTranscriptItems([entry('tool', 'read a.ts')]);
      const tool = items[0];
      if (tool?.kind !== 'tool') throw new Error('expected a tool item');
      expect(tool.summary).toBe('read a.ts');
    });

    await it('flattens newlines in a summary, so a closed row cannot wrap', async () => {
      // An agent's `title` is free text and can hold a newline. A closed row that wraps is a row
      // that has stopped being a disclosure.
      const items = toTranscriptItems([entry('tool', 'read a.ts\n  -- and b.ts')]);
      const tool = items[0];
      if (tool?.kind !== 'tool') throw new Error('expected a tool item');
      expect(tool.summary).toBe('read a.ts -- and b.ts');
    });

    await it('keeps markup characters in a summary as the characters they are', async () => {
      // `<b>&` is not a Pango escape here, it is three characters somebody typed. The transcript is
      // not filtered (`transcript.ts` is explicit about that), so the projection carries the text
      // through untouched and the widget is what must not read it as markup.
      const items = toTranscriptItems([entry('tool', 'diff <<<<<< HEAD <b>&</b>')]);
      const tool = items[0];
      if (tool?.kind !== 'tool') throw new Error('expected a tool item');
      expect(tool.summary).toBe('diff <<<<<< HEAD <b>&</b>');
    });
  });

  await describe('toTranscriptItems — the input is not the projection', async () => {
    await it('returns [] for an empty or all-blank transcript', async () => {
      expect(toTranscriptItems([])).toStrictEqual([]);
      // `toTranscript` already skips empty chunks, so a blank one here means a hand-edited store —
      // and a bubble with nothing in it is a hole in the conversation, not a message.
      expect(
        toTranscriptItems([entry('agent', ''), entry('user', '   '), entry('agent', '\n')]),
      ).toStrictEqual([]);
    });

    await it('does not mutate the input array', async () => {
      // The store's array is shared state: a render that reordered it in place would leave every
      // other reader looking at a list in an order nobody chose. Frozen, so an in-place sort throws
      // here instead of passing quietly.
      const entries = [entry('user', 'b'), entry('agent', 'a')];
      const before = [...entries];
      Object.freeze(entries);

      toTranscriptItems(entries);

      expect(entries).toStrictEqual(before);
    });

    await it('does not reorder by timestamp', async () => {
      // The transcript is a record of what happened in the order it was appended. Sorting it would be
      // re-deriving history the agent's own `session/load` is the authority on — out of timestamps a
      // hand-edited store can carry as garbage.
      const items = toTranscriptItems([
        entry('user', 'asked second', LATER),
        entry('agent', 'answered first', AT),
      ]);
      expect(shape(items)).toStrictEqual([
        ['user', 'asked second'],
        ['agent', 'answered first'],
      ]);
    });

    await it('survives an entry with no text at all', async () => {
      // A hand-edited store, or a line written by a version that did not have the field. The type
      // says `text: string`, the file says otherwise, and a renderer that throws on it takes the
      // whole conversation down.
      const broken = { kind: 'agent', at: AT } as unknown as TranscriptEntry;
      expect(() => toTranscriptItems([broken])).not.toThrow();
      expect(toTranscriptItems([broken])).toStrictEqual([]);
    });
  });

  await describe('toTranscriptItems — the folded tool call (#43)', async () => {
    const line = (text: string, tool: TranscriptEntry['tool'], toolCallId = 'call_1', sessionId = 's1') => ({
      ...entry('tool', text, AT, toolCallId),
      sessionId,
      tool,
    });

    await it('projects a line written before the structured record exactly as before, with call null', async () => {
      const items = toTranscriptItems([entry('tool', 'read a.ts — completed', AT, 'call_1')]);
      expect(items).toStrictEqual([
        { kind: 'tool', summary: 'read a.ts — completed', detail: null, expanded: false, at: AT, call: null },
      ]);
    });

    await it('folds field by field, and keeps the title through an update that had none', async () => {
      const items = toTranscriptItems([
        line('execute — pending', { kind: 'other', title: 'execute', status: 'pending', rawInput: {} }),
        line('— in_progress', {
          status: 'in_progress',
          rawInput: { code: 'tools.probe.probe_echo({})' },
          mcp: [{ server: 'probe', tool: 'probe_echo', source: 'code' }],
        }),
        line('— completed', {
          status: 'completed',
          mcp: [{ server: 'probe', tool: 'probe_echo', source: 'reported', status: 'completed' }],
        }),
      ]);
      // One row per call: its three lines are one row, at the first one's place, in the newest state.
      expect(items.length).toBe(1);
      const last = items[0];
      if (last?.kind !== 'tool') throw new Error('expected a tool item');
      expect(last.call).toStrictEqual({
        toolCallId: 'call_1',
        kind: 'other',
        title: 'execute',
        status: 'completed',
        rawInput: { code: 'tools.probe.probe_echo({})' },
        mcp: [{ server: 'probe', tool: 'probe_echo', source: 'reported', status: 'completed' }],
      });
    });

    const statusOf = (lines: TranscriptEntry[]) => {
      const items = toTranscriptItems(lines);
      expect(items.length).toBe(1);
      const row = items[0];
      return row?.kind === 'tool' ? row.call?.status : null;
    };

    await it('a background command ends done: pending, refinements without a status, then completed', async () => {
      expect(
        statusOf([
          line('Terminal — pending', { kind: 'execute', title: 'Terminal', status: 'pending', rawInput: {} }),
          line('— refined', { title: 'sleep 1' }),
          line('— refined', { title: 'sleep 1', rawInput: { command: 'sleep 1', run_in_background: true } }),
          line('— completed', { status: 'completed' }),
        ]),
      ).toBe('completed');
    });

    await it('a late pending or in_progress after the result does not reopen a finished call', async () => {
      const start = line('Terminal — pending', { kind: 'execute', title: 'Terminal', status: 'pending' });
      // A progress beat for a held call id can arrive after its result; so can a repeated tool_call.
      expect(
        statusOf([
          start,
          line('— completed', { status: 'completed' }),
          line('— beat', { status: 'in_progress' }),
        ]),
      ).toBe('completed');
      expect(
        statusOf([
          start,
          line('— completed', { status: 'completed' }),
          line('— again', { status: 'pending' }),
        ]),
      ).toBe('completed');
      expect(
        statusOf([start, line('— failed', { status: 'failed' }), line('— beat', { status: 'in_progress' })]),
      ).toBe('failed');
    });

    await it('a running call does not fall back to pending, and a final status may still correct a final one', async () => {
      expect(
        statusOf([
          line('Terminal — running', { kind: 'execute', title: 'Terminal', status: 'in_progress' }),
          line('— late tool_call', { status: 'pending' }),
        ]),
      ).toBe('in_progress');
      expect(
        statusOf([
          line('Terminal — pending', { kind: 'execute', title: 'Terminal', status: 'pending' }),
          line('— completed', { status: 'completed' }),
          line('— failed', { status: 'failed' }),
        ]),
      ).toBe('failed');
    });

    await it('lets a later "omitted" replace an earlier input', async () => {
      const items = toTranscriptItems([
        line('write — pending', { title: 'write', rawInput: { a: 1 } }),
        line('write — completed', { status: 'completed', rawInputOmitted: true }),
      ]);
      const last = items[0];
      if (last?.kind !== 'tool') throw new Error('expected a tool item');
      expect(last.call?.rawInput).toBe(undefined);
      expect(last.call?.rawInputOmitted).toBe(true);
    });

    await it('folds a blank line into the next one that has text', async () => {
      const items = toTranscriptItems([
        line('', { title: 'execute' }),
        line('— completed', { status: 'completed' }),
      ]);
      expect(items.length).toBe(1);
      if (items[0]?.kind !== 'tool') throw new Error('expected a tool item');
      expect(items[0].call?.title).toBe('execute');
    });

    await it('keeps the same id in two agent sessions apart', async () => {
      const items = toTranscriptItems([
        line('a — pending', { title: 'a' }, 'call_1', 's1'),
        line('— completed', { status: 'completed' }, 'call_1', 's2'),
      ]);
      if (items[1]?.kind !== 'tool') throw new Error('expected a tool item');
      expect(items[1].call?.title).toBe(undefined);
    });

    await it('shows a call that never got its update as the one row it is, still pending', async () => {
      const items = toTranscriptItems([
        line('read a.ts — pending', { title: 'read a.ts', status: 'pending' }, 'call_1'),
        line('read b.ts — pending', { title: 'read b.ts', status: 'pending' }, 'call_2'),
        line('— completed', { status: 'completed' }, 'call_1'),
      ]);
      expect(items.length).toBe(2);
      expect(items.map((item) => (item.kind === 'tool' ? item.call?.status : ''))).toStrictEqual([
        'completed',
        'pending',
      ]);
    });

    await it('does not fold a line with no id into anything', async () => {
      const items = toTranscriptItems([
        { ...entry('tool', 'a'), tool: { title: 'a' } },
        { ...entry('tool', 'b'), tool: { status: 'completed' } },
      ]);
      if (items[1]?.kind !== 'tool') throw new Error('expected a tool item');
      expect(items[1].call).toStrictEqual({ toolCallId: null, status: 'completed', mcp: [] });
    });
  });

  await describe('toTranscriptItems — newer kinds and the presenter view', async () => {
    const tool = (tool: TranscriptEntry['tool'], at = AT): TranscriptEntry => ({
      ...entry('tool', 'x', at, 'call_1'),
      sessionId: 's1',
      tool,
    });

    await it('turns a kind it does not know into a system note carrying the text', async () => {
      const unknown = { ...entry('user', 'from the future'), kind: 'bookmark' } as unknown as TranscriptEntry;
      const items = toTranscriptItems([unknown]);
      expect(items).toStrictEqual([
        { kind: 'system', text: '(bookmark) from the future', at: AT, tone: null },
      ]);
    });

    await it('hands out a view a presenter cannot use to rewrite the stored entries', async () => {
      const entries = [
        tool({ rawInput: { a: { b: 1 } }, mcp: [{ server: 's', tool: 't', source: 'reported' }] }),
        tool({ status: 'completed' }, LATER),
      ];
      const first = toTranscriptItems(entries)[0];
      if (first?.kind !== 'tool' || !first.call) throw new Error('expected a folded call');
      const view = first.call as unknown as { rawInput: { a: { b: number } }; mcp: { tool: string }[] };
      expect(() => {
        view.rawInput.a.b = 2;
      }).toThrow();
      expect(() => {
        view.mcp[0]!.tool = 'other';
      }).toThrow();
      expect(entries[0]?.tool?.rawInput).toStrictEqual({ a: { b: 1 } });
      expect(entries[0]?.tool?.mcp?.[0]?.tool).toBe('t');
      const again = toTranscriptItems(entries)[0];
      if (again?.kind !== 'tool') throw new Error('expected a tool item');
      expect(again.call?.rawInput).toStrictEqual({ a: { b: 1 } });
    });

    await it('never replaces a reported mcp list with one read off the code', async () => {
      const items = toTranscriptItems([
        tool({ mcp: [{ server: 's', tool: 't', source: 'reported', status: 'completed' }] }),
        tool({ mcp: [{ server: 's', tool: 't', source: 'code' }] }, LATER),
      ]);
      const last = items[0];
      if (last?.kind !== 'tool') throw new Error('expected a tool item');
      expect(last.call?.mcp).toStrictEqual([
        { server: 's', tool: 't', source: 'reported', status: 'completed' },
      ]);
    });
  });

  await describe('toTranscriptItems — host lines', async () => {
    await it('becomes a HostItem and is never merged with the next host line', async () => {
      const items = toTranscriptItems([
        { ...entry('host', 'Order placed'), host: { type: 'order', data: { id: 7 }, icon: 'cart-symbolic' } },
        { ...entry('host', 'Order shipped', LATER), host: { type: 'order' } },
      ]);
      expect(items).toStrictEqual([
        { kind: 'host', type: 'order', text: 'Order placed', data: { id: 7 }, icon: 'cart-symbolic', at: AT },
        { kind: 'host', type: 'order', text: 'Order shipped', data: undefined, icon: null, at: LATER },
      ]);
    });

    await it('survives a host line whose record was dropped as unreadable', async () => {
      const items = toTranscriptItems([entry('host', 'something happened')]);
      expect(items).toStrictEqual([
        { kind: 'host', type: '', text: 'something happened', data: undefined, icon: null, at: AT },
      ]);
    });
  });
};
