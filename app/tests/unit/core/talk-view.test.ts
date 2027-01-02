/** The talk view's control and words, as data (ADR 0061, point 7): no widget, no microphone. */

import { describe, expect, it } from '@gjsify/unit';
import {
  TALK_WORDS_MAX,
  talkControl,
  talkQueueLine,
  talkWords,
  type HandsFreeState,
  type TalkFacts,
  type TranscriptItem,
} from '@lotsman/core';

const AT = '2026-01-01T10:00:00.000Z';
const rest: TalkFacts = {
  conversation: { kind: 'idle' },
  availability: { kind: 'ready', local: true },
  dictation: null,
  busy: false,
  questions: 0,
  closed: null,
  textOnly: false,
};
const at = (facts: Partial<TalkFacts>) => talkControl({ ...rest, ...facts });
const user = (text: string, more: object = {}): TranscriptItem => ({ kind: 'user', text, at: AT, ...more });
const agent = (text: string): TranscriptItem => ({ kind: 'agent', text, at: AT });
const failure: TranscriptItem = {
  kind: 'system',
  text: 'x',
  at: AT,
  tone: 'error',
  failure: { kind: 'empty' },
};
const words = (items: readonly TranscriptItem[], more: object = {}) =>
  talkWords({ items, pending: '', greeting: 'Hello', busy: false, ...more });

export default async function run(): Promise<void> {
  await describe('talk view: the control', async () => {
    await it('says so as long as a service hears', async () => {
      const service = 'ElevenLabs';
      expect(at({ conversation: { kind: 'listening', partial: '' }, service }).status).toBe(
        'ElevenLabs listens…',
      );
      const speaking = { kind: 'speaking', listening: true } as const;
      expect(at({ conversation: speaking, service }).status).toBe('☁ I am speaking');
      expect(at({ conversation: speaking }).status).toBe('I am speaking');
    });
    await it('a tap talks, sends, interrupts or ends, by what is going on', async () => {
      const taps: [HandsFreeState, string][] = [
        [{ kind: 'idle' }, 'talk'],
        [{ kind: 'ended', reason: 'silence' }, 'talk'],
        [{ kind: 'starting' }, 'end'],
        [{ kind: 'installing', percent: 4 }, 'end'],
        [{ kind: 'listening', partial: '' }, 'end'],
        [{ kind: 'listening', partial: '', endsIn: 3 }, 'end'],
        [{ kind: 'listening', partial: 'start the' }, 'send'],
        [{ kind: 'speaking' }, 'interrupt'],
        [{ kind: 'error', message: 'x' }, 'talk'],
      ];
      for (const [conversation, action] of taps) expect(at({ conversation }).action).toBe(action);
    });

    await it('says open only while the microphone is open', async () => {
      expect(at({ conversation: { kind: 'listening', partial: '' } }).tone).toBe('open');
      expect(at({ conversation: { kind: 'speaking', listening: true } }).tone).toBe('open');
      expect(at({ dictation: { kind: 'recording', held: true } }).tone).toBe('open');
      for (const conversation of [
        { kind: 'idle' },
        { kind: 'starting' },
        { kind: 'installing' },
        { kind: 'speaking' },
      ] as const)
        expect(at({ conversation }).tone).toBe('calm');
    });

    await it('without a model a tap offers it, with its size', async () => {
      const view = at({ availability: { kind: 'needs-model', model: 'm', bytes: 68_000_000 } });
      expect(view.action).toBe('setup');
      expect(view.tap.includes('68 MB')).toBe(true);
    });

    await it('without a microphone, or where nothing can be sent, a tap leads to writing', async () => {
      expect(at({ availability: { kind: 'unavailable', reason: 'x' } }).action).toBe('write');
      const closed = at({ closed: 'Read only', conversation: { kind: 'listening', partial: '' } });
      expect(closed.action).toBe('write');
      expect(closed.status).toBe('Read only');
    });

    await it('a waiting question is said in every state that is not a word or a voice', async () => {
      const asks = 'A question for you';
      expect(at({ questions: 1 }).status).toBe(asks);
      expect(at({ questions: 2 }).status).toBe('2 questions for you');
      expect(at({ questions: 1, busy: true }).status).toBe(asks);
      expect(at({ questions: 1, conversation: { kind: 'listening', partial: '' } }).status).toBe(asks);
      expect(at({ questions: 1, availability: { kind: 'unavailable', reason: 'x' } }).status).toBe(asks);
    });

    await it('moves only with a voice or a wait', async () => {
      expect(at({}).motion).toBe('still');
      expect(at({ busy: true }).motion).toBe('wait');
      expect(at({ conversation: { kind: 'listening', partial: '' }, busy: true }).motion).toBe('wait');
      expect(at({ conversation: { kind: 'listening', partial: 'a' }, busy: true }).motion).toBe('hear');
      expect(at({ availability: { kind: 'unavailable', reason: 'x' } }).motion).toBe('grey');
    });

    await it('a hold that may still be a tap changes nothing', async () => {
      expect(JSON.stringify(at({ dictation: { kind: 'recording', held: false } }))).toBe(
        JSON.stringify(at({})),
      );
    });
  });

  await describe('talk view: the words', async () => {
    await it('greets before anything was said', async () => {
      const view = words([]);
      expect(view.said).toBe('Hello');
      expect(view.news).toBe('said');
    });

    await it('the newest of the two is the news', async () => {
      const asked = words([user('What is on?'), agent('Two things.'), user('And then?')]);
      expect([asked.heard, asked.said, asked.news].join('|')).toBe('And then?||heard');
      const answered = words([user('What is on?'), agent('Two things.')]);
      expect([answered.heard, answered.said, answered.news].join('|')).toBe('What is on?|Two things.|said');
    });

    await it('of what an agent showed: the title and what to take from it', async () => {
      const data = {
        v: 1 as const,
        title: 'Trip',
        summary: 'It costs about 410 €.',
        blocks: [{ kind: 'text' as const, text: 'Not said.' }],
      };
      const shown: TranscriptItem = {
        kind: 'agent',
        text: 'all of it',
        at: AT,
        fragment: { id: 'c1', data },
      };
      const { said } = words([user('What does it cost?'), shown]);
      expect(said).toContain('Trip');
      expect(said).toContain('410 €');
      expect(said).not.toContain('Not said');
    });

    await it('what is being said now stands alone', async () => {
      const view = words([user('a'), agent('b')], { pending: ' Start the ' });
      expect([view.heard, view.said, view.news].join('|')).toBe('Start the||heard');
    });

    await it('of an answer with work in between the last message counts', async () => {
      expect(words([user('a'), agent('I look.'), agent('Done.')]).said).toBe('Done.');
    });

    await it('no code, and a sentence where nothing else is left', async () => {
      expect(words([user('a'), agent('**Done.**\n```\nrm x\n```')]).said).toBe('Done.');
      expect(words([user('a'), agent('```\nls\n```')]).said).toBe('The answer is in the text.');
    });

    await it("a message of another session or of the host is not the person's", async () => {
      const from = { session: 'Tests', device: 'this device' };
      const other = words([user('a'), agent('b'), user('ready', { from }), agent('Tests are done.')]);
      expect([other.heard, other.said].join('|')).toBe('|Tests are done.');
      const own = words([user('a'), agent('b'), user('Session x: finished.')], {
        person: (text: string) => !text.startsWith('Session '),
      });
      expect([own.heard, own.said].join('|')).toBe('a|b.');
    });

    await it('a failed turn says so, until the next one runs', async () => {
      const failed = words([user('a'), failure]);
      expect(failed.failed).toBe(true);
      expect(failed.said.includes('without an answer')).toBe(true);
      expect(words([user('a'), failure], { busy: true }).failed).toBe(false);
      expect(words([user('a'), failure, user('b'), agent('c')]).failed).toBe(false);
    });

    await it('long words are smaller, and cut at a word', async () => {
      expect(words([user('a'), agent('x')]).size).toBe('large');
      expect(words([user('a'), agent('word '.repeat(50))]).size).toBe('middle');
      const long = words([user('a'), agent('word '.repeat(2000))]);
      expect(long.size).toBe('small');
      expect(long.said.length <= TALK_WORDS_MAX + 2).toBe(true);
      expect(long.said.endsWith('word …')).toBe(true);
    });

    await it('counts what waits for its turn', async () => {
      expect(talkQueueLine(0)).toBe('');
      expect(talkQueueLine(1)).toBe('1 message is sent after this.');
      expect(talkQueueLine(3)).toBe('3 messages are sent after this.');
    });
  });
}
