/** "Reset to here" (ADR 0044): what a row offers and what the question says. Synthetic text only. */

import { describe, expect, it } from '@gjsify/unit';
import type { TranscriptEntry } from '@lotsman/session';

import {
  messageIndexOf,
  messagesFrom,
  originLine,
  resetChoice,
  resetQuestion,
  textToRestore,
  TranscriptProjection,
  type RewindPoint,
  type RewindTargets,
} from '@lotsman/core';

const at = (minute: number): string => `2026-12-22T10:0${minute}:00.000Z`;
const asked = (text: string, minute: number): TranscriptEntry => ({
  kind: 'user',
  text,
  at: at(minute),
  prompt: true,
});
const said = (text: string, minute: number): TranscriptEntry => ({ kind: 'agent', text, at: at(minute) });
const tool = (id: string, minute: number, status = 'completed'): TranscriptEntry => ({
  kind: 'tool',
  text: `Read — ${status}`,
  at: at(minute),
  toolCallId: id,
  tool: { title: 'Read', status },
});

const TURNS = [
  { kind: 'system', text: 'mode: plan', at: at(0) } as TranscriptEntry,
  asked('one', 1),
  said('1', 1),
  asked('two\nwith more', 2),
  tool('t1', 2),
  said('2', 2),
  asked('three', 3),
  said('3', 3),
];
const project = (turns: TranscriptEntry[]): TranscriptProjection => {
  const projection = new TranscriptProjection();
  projection.push(turns);
  return projection;
};
const { items } = project(TURNS);
const point = (minute: number, text: string): RewindPoint => ({
  cursorId: `c${minute}`,
  index: 0,
  text,
  at: at(minute),
  model: null,
  prompts: 1,
});
const targets = (over: Partial<RewindTargets> = {}): RewindTargets => ({
  loaded: true,
  offered: true,
  points: [point(3, 'three')],
  ...over,
});
const reasonAt = (index: number, over: Partial<RewindTargets> = {}, rewinding = false): string => {
  const choice = resetChoice(items, index, targets(over), rewinding);
  return choice.kind === 'disabled' ? choice.reason : choice.kind;
};
const quiet = { working: false, queued: false, children: [] };

export default async () => {
  await describe('reset to here — what a row offers', async () => {
    await it('stands for the message at or before it: an answer resets to its question', async () => {
      expect([0, 1, 2, 3, 4, 5, 7].map((index) => messageIndexOf(items, index))).toStrictEqual([
        -1, 1, 1, 3, 3, 3, 6,
      ]);
      for (const index of [6, 7]) {
        const choice = resetChoice(items, index, targets(), false);
        expect(choice.kind === 'ready' && choice.point.cursorId).toBe('c3');
      }
    });

    await it('says why it cannot', async () => {
      expect(reasonAt(0)).toContain('No message of yours');
      expect(reasonAt(2)).toContain('first message');
      expect(reasonAt(4)).toContain('no longer has this message');
      expect(reasonAt(4, { offered: false, points: [] })).toContain('cannot go back in a chat');
      expect(reasonAt(7, {}, true)).toContain('already being reset');
    });

    await it('asks the agent only where its answer matters: not for the first message', async () => {
      const unloaded = { loaded: false, offered: false, points: [] };
      expect(reasonAt(4, unloaded)).toBe('load');
      expect(reasonAt(1, unloaded)).toContain('first message');
      // An older transcript that begins in the middle: the agent knows what came before.
      expect(reasonAt(1, { points: [point(1, 'one')] })).toBe('ready');
    });
  });

  await describe('reset to here — the question', async () => {
    await it('a message added to a running turn: says so, unless the agent can go back to it', async () => {
      const added: TranscriptEntry = { ...asked('and this', 4), steered: true };
      const projection = project([...TURNS, added, said('4', 4)]);
      const at = projection.items.length - 1;
      const choice = resetChoice(projection.items, at, targets(), false);
      expect(choice.kind === 'disabled' && choice.reason).toContain('added to a running turn');
      const known = targets({ points: [point(4, 'and this')] });
      expect(resetChoice(projection.items, at, known, false).kind).toBe('ready');
      // "Send again" repeats what started the turn.
      expect(projection.lastPrompt?.text).toBe('three');
    });

    await it('counts messages, not tool lines, and names the one that goes', async () => {
      expect(messagesFrom(items, 3)).toBe(4);
      const { body } = resetQuestion(items, 3, quiet);
      expect(body).toContain('“two”');
      expect(body).toContain('4 messages');
      expect(body).toContain('Files that were changed stay as they are.');
      for (const word of ['stopped', 'running', 'waiting']) expect(body.includes(word)).toBe(false);
    });

    await it('says what stops, what keeps running and what is held back', async () => {
      const body = (children: string[]): string =>
        resetQuestion(items, 6, { working: true, queued: true, children }).body;
      expect(body([])).toContain('is stopped');
      expect(body([])).toContain('are not sent');
      expect(body(['Count files'])).toContain('Keeps running: Count files.');
      expect(body(['A', 'B', 'C', 'D', 'E'])).toContain('Keep running: A, B, C and 2 more.');
    });

    await it('has words for a single message and for one that was only a picture', async () => {
      expect(resetQuestion(project([asked('alone', 1)]).items, 0, quiet).body).toContain(
        '“alone” is removed.',
      );
      const image = { mimeType: 'image/png', data: 'aGk=', width: 1, height: 1 };
      const picture = project([{ ...asked('', 1), images: [image] } as TranscriptEntry, said('nice', 1)]);
      const { body } = resetQuestion(picture.items, 0, quiet);
      expect(body.includes('“”')).toBe(false);
      expect(body).toContain('2 in total');
    });

    await it('gives the person their words back, and never another session’s', async () => {
      expect(textToRestore({ text: 'two\nwith more' })).toBe('two\nwith more');
      expect(textToRestore({ text: `${originLine('Count files')}\nDone.` })).toBe('');
    });
  });

  await describe('TranscriptProjection.cut', async () => {
    await it('leaves what a projection of the kept lines would be, and goes on like it', async () => {
      const projection = project(TURNS);
      projection.cut(3);
      expect(projection.items).toStrictEqual(project(TURNS.slice(0, 3)).items);
      expect(projection.lastPrompt?.text).toBe('one');
      const next = [asked('instead', 4), tool('t1', 4, 'pending'), said('4', 4)];
      projection.push(next);
      expect(projection.items.map((item) => item.kind)).toStrictEqual(
        project([...TURNS.slice(0, 3), ...next]).items.map((item) => item.kind),
      );
    });

    await it('can empty it', async () => {
      const projection = project(TURNS);
      projection.cut(0);
      expect(projection.items.length).toBe(0);
      expect(projection.lastPrompt).toBeNull();
    });
  });
};
