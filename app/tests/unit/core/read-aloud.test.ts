/**
 * The read-aloud driver against a **fake** speech engine — which is the order ADR 0009 chose: "core
 * and widget do not [wait for a gjsify release]: they are built and merged against a fake first".
 *
 * Nothing here may make a sound: the fake records the texts it was told to speak and the times it was
 * cancelled, which is the whole of what the driver decides. A real engine in a test would be audible
 * on the machine running it.
 */

import { describe, expect, it } from '@gjsify/unit';

import { readAloud, readAloudOffered, type SpeechEngine, type SpeechUtteranceLike } from '@lotsman/core';

/** `toEqual` compares with `==`, which is no use on arrays. */
function same(actual: unknown, expected: unknown): void {
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

interface Fake extends SpeechEngine {
  /** Every text handed to `speak`, in order, including the ones a later `cancel` threw away. */
  readonly spoken: string[];
  /** The same as they were handed over. */
  readonly queued: SpeechUtteranceLike[];
  readonly cancels: () => number;
}

/** What an engine does that could not say its last sentence. */
const fail = (engine: Fake): void =>
  (engine.queued[engine.queued.length - 1]?.onerror as (() => void) | undefined)?.();

function fakeEngine(onSpeak?: (text: string) => void): Fake {
  const spoken: string[] = [];
  const queued: SpeechUtteranceLike[] = [];
  let cancels = 0;
  let speaking = false;
  return {
    spoken,
    queued,
    cancels: () => cancels,
    utterance: (text: string): SpeechUtteranceLike => ({ text }),
    synthesis: {
      speak(utterance: SpeechUtteranceLike): void {
        onSpeak?.(utterance.text);
        spoken.push(utterance.text);
        queued.push(utterance);
        speaking = true;
      },
      cancel(): void {
        cancels++;
        speaking = false;
      },
      get speaking(): boolean {
        return speaking;
      },
    },
  };
}

const REPLY = 'Die Rechnung ist am 15. März 2026 fällig. Ich habe sie geprüft. Alles gut.';

export default async () => {
  await describe('readAloudOffered', async () => {
    await it('needs an engine: no speech option, no toggle', async () => {
      expect(readAloudOffered(undefined, 'any')).toBe(false);
      expect(readAloudOffered(null, null)).toBe(false);
    });

    await it('is refused by the voice policy "off"', async () => {
      expect(readAloudOffered(fakeEngine(), 'off')).toBe(false);
    });

    await it('offers for any, local-only, and no limit at all', async () => {
      for (const voice of ['any', 'local-only', null] as const) {
        expect(readAloudOffered(fakeEngine(), voice)).toBe(true);
      }
    });
  });

  await describe('ReadAloud', async () => {
    await it('says nothing until it is enabled', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      expect(aloud.enabled).toBe(false);
      aloud.feed(REPLY);
      aloud.end();
      same(engine.spoken, []);
    });

    await it('speaks each sentence in order, while the reply is still streaming', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      aloud.feed('Die Rechnung ist am 15. März 2026 fällig. Ich habe');
      // Spoken before the turn ended, and only the sentence that is complete.
      same(engine.spoken, ['Die Rechnung ist am 15. März 2026 fällig.']);
      aloud.feed(' sie geprüft. Alles gut');
      same(engine.spoken, ['Die Rechnung ist am 15. März 2026 fällig.', 'Ich habe sie geprüft.']);
      aloud.end();
      same(engine.spoken, [
        'Die Rechnung ist am 15. März 2026 fällig.',
        'Ich habe sie geprüft.',
        'Alles gut.',
      ]);
    });

    await it('speaks the same sentences however the stream is cut', async () => {
      for (const size of [1, 3, 11, 1000]) {
        const engine = fakeEngine();
        const aloud = readAloud({ engine });
        aloud.setEnabled(true);
        for (let i = 0; i < REPLY.length; i += size) aloud.feed(REPLY.slice(i, i + size));
        aloud.end();
        same(engine.spoken, [
          'Die Rechnung ist am 15. März 2026 fällig.',
          'Ich habe sie geprüft.',
          'Alles gut.',
        ]);
      }
    });

    await it('does not read code aloud', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      aloud.feed('So geht es:\n\n```sh\nrm -rf x\n```\n\nFertig.\n');
      aloud.end();
      same(engine.spoken, ['So geht es:', 'Fertig.']);
    });

    await it('stop() empties the queue and drops the half-built sentence', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      aloud.feed('Erster Satz. Der zweite ist noch nicht');
      same(engine.spoken, ['Erster Satz.']);
      aloud.stop();
      expect(engine.cancels()).toBe(1);
      aloud.end();
      // The unfinished sentence is gone, not spoken late.
      same(engine.spoken, ['Erster Satz.']);
      expect(aloud.enabled).toBe(true);
    });

    await it('starts the next reply clean after a stop', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      aloud.feed('Abgebrochen mitten im');
      aloud.stop();
      // Not prefixed by the fragment, and the chunker's own state is fresh.
      aloud.feed('Neuer Satz. Und weiter');
      same(engine.spoken, ['Neuer Satz.']);
    });

    await it('turning the toggle off stops what is playing', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      aloud.feed('Ein Satz. ');
      aloud.setEnabled(false);
      expect(aloud.enabled).toBe(false);
      expect(engine.cancels()).toBe(1);
      aloud.feed('Noch ein Satz. ');
      same(engine.spoken, ['Ein Satz.']);
    });

    await it('leaves a shared engine alone when it has spoken nothing', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.stop();
      aloud.setEnabled(true);
      aloud.stop();
      expect(engine.cancels()).toBe(0);
    });

    await it('reports the engine it is speaking through', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      expect(aloud.speaking).toBe(false);
      aloud.setEnabled(true);
      aloud.feed('Ein Satz. ');
      expect(aloud.speaking).toBe(true);
      aloud.stop();
      expect(aloud.speaking).toBe(false);
    });

    await it('acknowledge() queues ahead of what feed says next, and is silent while off', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.acknowledge('Mmh…');
      same(engine.spoken, []);
      aloud.setEnabled(true);
      aloud.acknowledge('Mmh…');
      aloud.feed('Erster Satz. ');
      same(engine.spoken, ['Mmh…', 'Erster Satz.']);
    });

    await it('interrupt() leaves the rest of this reply unread, and the next one is read', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      aloud.feed('Erster Satz. Zwei');
      aloud.interrupt();
      expect(aloud.audible).toBe(false);
      // The person talked over it: the reply streams on, but nothing more of it is said.
      aloud.feed('ter Satz. Dritter Satz. ');
      same(engine.spoken, ['Erster Satz.']);
      aloud.end();
      same(engine.spoken, ['Erster Satz.']);
      aloud.feed('Neue Antwort. ');
      same(engine.spoken, ['Erster Satz.', 'Neue Antwort.']);
      aloud.interrupt();
      aloud.stop();
      aloud.feed('Noch eine. ');
      same(engine.spoken, ['Erster Satz.', 'Neue Antwort.', 'Noch eine.']);
    });

    await it('switches itself off and notices when the engine throws', async () => {
      const notices: string[] = [];
      const engine = fakeEngine((text) => {
        if (text.startsWith('Zweiter')) throw new Error('no voice installed');
      });
      const aloud = readAloud({ engine, onNotice: (message) => notices.push(message) });
      aloud.setEnabled(true);
      aloud.feed('Erster Satz. Zweiter Satz. Dritter Satz. ');
      expect(aloud.enabled).toBe(false);
      same(engine.spoken, ['Erster Satz.']);
      expect(notices.length).toBe(1);
      expect(notices[0]!.includes('no voice installed')).toBe(true);
    });

    await it('is audible from the first sentence until quiet, and only for its own voice', async () => {
      const engine = fakeEngine();
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      expect(aloud.audible).toBe(false);
      aloud.feed('Erster Satz. ');
      expect(aloud.audible).toBe(true);
      // The engine is between two utterances: still ours, not yet quiet by the engine's word.
      (engine.synthesis as { cancel(): void }).cancel();
      expect(aloud.audible).toBe(false);
      aloud.feed('Zweiter Satz. ');
      expect(aloud.audible).toBe(true);
      aloud.stop();
      expect(aloud.audible).toBe(false);
    });

    await it('a queued utterance counts as audible, and whenQuiet clears it', async () => {
      let speaking = false;
      let pending = true;
      const engine: SpeechEngine = {
        utterance: (text: string): SpeechUtteranceLike => ({ text }),
        synthesis: {
          speak(): void {},
          cancel(): void {},
          get speaking(): boolean {
            return speaking;
          },
          get pending(): boolean {
            return pending;
          },
        },
      };
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      aloud.feed('Ein Satz. ');
      expect(aloud.audible).toBe(true);
      pending = false;
      speaking = false;
      await aloud.whenQuiet(async () => {});
      expect(aloud.audible).toBe(false);
    });
  });

  await describe('ReadAloud in a conversation', async () => {
    const warm = () => {
      const engine = fakeEngine();
      const log: string[] = [];
      const aloud = readAloud({
        engine: { ...engine, prepare: () => log.push('prepare'), release: () => log.push('release') },
      });
      return { aloud, engine, log };
    };

    await it('loads the voice with the conversation, again after a cut, and gives it back', async () => {
      const { aloud, log } = warm();
      aloud.setConversation(true);
      same(log, ['prepare']);
      aloud.feed(REPLY);
      // Cancelling ends the voice's process: the next answer would wait for a new one.
      aloud.interrupt();
      same(log, ['prepare', 'prepare']);
      aloud.setConversation(false);
      same(log, ['prepare', 'prepare', 'release']);
    });

    await it('keeps the voice for a chat that is read aloud anyway, and loads none for typed chats', async () => {
      const { aloud, log } = warm();
      aloud.setEnabled(true);
      aloud.feed(REPLY);
      aloud.stop();
      same(log, []);
      aloud.setConversation(true);
      aloud.setConversation(false);
      same(log, ['prepare']);
    });

    await it('a late "Mmh…" fills a silence and never stands before an answer', async () => {
      for (const [between, wanted] of [
        [() => {}, ['Mmh…']],
        // The first words are here, the sentence is not finished: it comes in a moment.
        [(aloud: ReturnType<typeof readAloud>) => aloud.feed('Drei Sitz'), []],
      ] as const) {
        const { aloud, engine } = warm();
        aloud.setConversation(true);
        let late: () => void = () => {};
        const said = aloud.acknowledgeLate(
          'Mmh…',
          new Promise<void>((resolve) => (late = resolve)),
          () => true,
        );
        same(engine.spoken, []);
        between(aloud);
        late();
        await said;
        same(engine.spoken, wanted);
      }
      const { aloud, engine } = warm();
      aloud.setConversation(true);
      await aloud.acknowledgeLate('Mmh…', Promise.resolve(), () => false);
      same(engine.spoken, []);
    });

    await it('"Warte" keeps the answer until the wait is over', async () => {
      const { aloud, engine } = warm();
      aloud.setConversation(true);
      aloud.hold();
      aloud.acknowledge('Mmh…');
      aloud.feed('Drei Sitzungen laufen. Zwei ');
      expect(aloud.audible).toBe(false);
      same(engine.spoken, []);
      aloud.release();
      same(engine.spoken, ['Drei Sitzungen laufen.']);
      aloud.feed('sind fertig.');
      aloud.end();
      same(engine.spoken, ['Drei Sitzungen laufen.', 'Zwei sind fertig.']);
    });

    await it('a line of its own comes after what the agent began to say, and knows whether it was cut', async () => {
      const { aloud, engine } = warm();
      expect(aloud.line('Darf er?')).toBe(null);
      aloud.setConversation(true);
      aloud.feed('Ich lege los');
      const line = aloud.line('Darf er?');
      same(engine.spoken, ['Ich lege los.', 'Darf er?']);
      expect(line?.cut).toBe(false);
      aloud.interrupt();
      expect(line?.cut).toBe(true);
      // The rest of that reply stays unread; a question is not part of it.
      aloud.feed('und mache weiter. ');
      const again = aloud.line('Darf er?');
      same(engine.spoken, ['Ich lege los.', 'Darf er?', 'Darf er?']);
      aloud.hold();
      expect(aloud.line('Darf er?')).toBe(null);
      expect(again?.cut).toBe(false);
    });

    await it('a line the engine could not say counts as not heard', async () => {
      const { aloud, engine } = warm();
      aloud.setConversation(true);
      const line = aloud.line('Darf er?');
      expect(line?.failed).toBe(false);
      fail(engine);
      expect(line?.cut && line.failed).toBe(true);
      // Silenced by the person: the engine reports that as an error too, but nobody wants it again.
      const cut = aloud.line('Darf er?');
      aloud.stop();
      fail(engine);
      expect(cut?.cut).toBe(true);
      expect(cut?.failed).toBe(false);
    });

    await it('an answer the person moved on from is not read after the wait', async () => {
      const { aloud, engine } = warm();
      aloud.setConversation(true);
      aloud.hold();
      aloud.feed('Drei Sitzungen laufen. ');
      aloud.stop();
      aloud.release();
      same(engine.spoken, []);
      // Nor does a wait outlast its conversation.
      aloud.hold();
      aloud.setConversation(false);
      aloud.setConversation(true);
      aloud.feed('Hallo. ');
      same(engine.spoken, ['Hallo.']);
    });
  });
};
