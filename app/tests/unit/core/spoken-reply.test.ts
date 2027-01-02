/**
 * What a conversation speaks: only the agent's reply text, never thinking, tools, plans, diffs or
 * terminal output, and inside the reply no code, commands, paths, tables or URLs. Synthetic fixtures;
 * nothing here makes a sound.
 */

import { describe, expect, it } from '@gjsify/unit';
import {
  checkFragment,
  fragmentText,
  speakableSentences,
  spokenEntry,
  spokenText,
  VOICE_TURN_CONTEXT,
  withVoiceContext,
  type SpeechEngine,
  readAloud,
} from '@lotsman/core';

const text = (value: string) => ({ type: 'text', text: value });
const reply = (value: string) => ({ sessionUpdate: 'agent_message_chunk', content: text(value) });

function same(actual: unknown, expected: unknown): void {
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

function engine(speaking: () => boolean) {
  const spoken: string[] = [];
  let cancels = 0;
  const e: SpeechEngine = {
    utterance: (t) => ({ text: t }),
    synthesis: {
      speak: (u) => void spoken.push(u.text),
      cancel: () => void cancels++,
      get speaking() {
        return speaking();
      },
    },
  };
  return { e, spoken, cancels: () => cancels };
}

const AT = '2026-12-01T10:00:00.000Z';

export default async function run(): Promise<void> {
  await describe('the voice and what an agent showed', async () => {
    const checked = checkFragment({
      title: 'Trip',
      summary: 'It costs about 410 €.',
      blocks: [{ kind: 'table', columns: ['Room', 'Price'], rows: [['Attic', 195]] }],
    });
    if (!checked.ok) throw new Error('the fixture is no fragment');
    const { fragment } = checked;
    const line = { kind: 'agent' as const, text: fragmentText(fragment), at: AT };

    await it('reads its title and summary, and none of its blocks', async () => {
      const said = spokenEntry({ ...line, fragment: { id: 'c1', data: fragment } });
      same(said.trim().split(/\n+/), ['Trip', 'It costs about 410 €.']);
    });

    await it('reads the text of one it cannot draw, an answer as it is, and nothing else', async () => {
      same(spokenEntry({ ...line, fragment: { id: 'c1', data: { v: 2 } } }), line.text);
      same(spokenEntry({ kind: 'agent', text: 'Hello.', at: AT }), 'Hello.');
      same(spokenEntry({ kind: 'thought', text: 'Hm.', at: AT }), '');
    });
  });

  await describe('the spoken reply', async () => {
    await it('speaks the reply text and nothing else', async () => {
      same(
        speakableSentences([
          { sessionUpdate: 'agent_thought_chunk', content: text('Ich überlege geheim. ') },
          { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run rm -rf build', status: 'pending' },
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't1',
            title: 'Run rm -rf build',
            status: 'completed',
          },
          {
            sessionUpdate: 'plan',
            entries: [{ content: 'Schritt eins', priority: 'high', status: 'pending' }],
          },
          { sessionUpdate: 'user_message_chunk', content: text('Frage von mir. ') },
          reply('Der Build ist grün. '),
          reply('Alles gut.'),
        ]),
        ['Der Build ist grün.', 'Alles gut.'],
      );
    });

    await it('is silent for thoughts, tools, plans and non-text replies', async () => {
      expect(spokenText({ sessionUpdate: 'agent_thought_chunk', content: text('x') })).toBe('');
      expect(spokenText({ sessionUpdate: 'tool_call', title: 'x' })).toBe('');
      expect(spokenText({ sessionUpdate: 'plan', entries: [] })).toBe('');
      expect(spokenText({ sessionUpdate: 'agent_message_chunk', content: { type: 'image' } })).toBe('');
      expect(spokenText(reply('Hallo.'))).toBe('Hallo.');
    });

    await it('drops fenced code, diffs and terminal output inside the reply', async () => {
      const sentences = speakableSentences([
        reply('Ich habe es geändert.\n\n```diff\n- alt\n+ neu\n```\n\n'),
        reply('```sh\n$ npm test\nok 12 passed\n```\n\nDanach läuft alles.'),
      ]);
      same(sentences, ['Ich habe es geändert.', 'Danach läuft alles.']);
    });

    await it('drops commands in inline code, file paths, raw URLs and tables', async () => {
      const joined = speakableSentences([
        reply('Starte `npm run build` in src/app/main.ts. '),
        reply('Mehr steht auf https://example.test/docs/x. '),
        reply('\n| a | b |\n|---|---|\n| 1 | 2 |\n\n'),
        reply('Das war es.'),
      ]).join(' ');
      for (const bad of ['npm', 'main.ts', 'https', 'example.test', '|', '---']) {
        expect(joined.includes(bad)).toBe(false);
      }
      expect(joined.includes('Das war es.')).toBe(true);
    });

    await it('asks the agent for a spoken answer only while a conversation is on', async () => {
      expect(withVoiceContext(false, 'Hallo')).toBe('Hallo');
      expect(withVoiceContext(true, 'Hallo').endsWith('\n\nHallo')).toBe(true);
      expect(VOICE_TURN_CONTEXT.includes('no markdown')).toBe(true);
      expect(VOICE_TURN_CONTEXT.includes('Ich prüfe das kurz.')).toBe(true);
      expect(VOICE_TURN_CONTEXT.includes('Begin with the answer itself')).toBe(true);
    });
  });

  await describe('read aloud in a conversation', async () => {
    await it('speaks with the toggle off while a conversation is on, and stops when it ends', async () => {
      const f = engine(() => false);
      const ra = readAloud({ engine: f.e, dropInlineCode: true, dropPaths: true });
      ra.feed('Nicht gesprochen. ');
      same(f.spoken, []);
      ra.setConversation(true);
      ra.feed('Gesprochen. ');
      ra.end();
      same(f.spoken, ['Gesprochen.']);
      ra.setConversation(false);
      expect(f.cancels()).toBe(1);
      ra.feed('Wieder still. ');
      same(f.spoken, ['Gesprochen.']);
    });

    await it('whenQuiet resolves only after two quiet polls, and at once when nothing was spoken', async () => {
      let busy = true;
      const f = engine(() => busy);
      const ra = readAloud({ engine: f.e });
      let waits = 0;
      await ra.whenQuiet(async () => void waits++);
      expect(waits).toBe(0);
      ra.setConversation(true);
      ra.feed('Ein Satz. ');
      let resolved = false;
      const done = ra
        .whenQuiet(async () => {
          waits++;
          if (waits >= 3) busy = false;
        })
        .then(() => (resolved = true));
      await done;
      expect(resolved).toBe(true);
      expect(busy).toBe(false);
      expect(waits).toBe(4);
    });
  });
}
