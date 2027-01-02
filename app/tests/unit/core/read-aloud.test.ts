/**
 * The read-aloud driver against a **fake** speech engine — which is the order ADR 0009 chose: "core
 * and widget do not [wait for a gjsify release]: they are built and merged against a fake first".
 *
 * Nothing here may make a sound: the fake records the texts it was told to speak and the times it was
 * cancelled, which is the whole of what the driver decides. A real engine in a test would be audible
 * on the machine running it.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  ELEVENLABS_TAGS,
  readAloud,
  readAloudOffered,
  WaitingWords,
  type SpeechEngine,
  type SpeechUtteranceLike,
} from '@lotsman/core';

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
      aloud.acknowledge('One moment.');
      same(engine.spoken, []);
      aloud.setEnabled(true);
      aloud.acknowledge('One moment.');
      aloud.feed('Erster Satz. ');
      same(engine.spoken, ['One moment.', 'Erster Satz.']);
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

    /** The waiting phrases of a turn against a clock that `after` moves. */
    const working = () => {
      const { aloud, engine } = warm();
      aloud.setConversation(true);
      let clock = 0;
      let due: { at: number; go: () => void }[] = [];
      let now: 'say' | 'skip' | 'over' = 'say';
      // Always the first of those that may come.
      const words = new WaitingWords(() => 0);
      const fill = (fillers = true) =>
        aloud.fillSilence(
          words.turn(fillers),
          (ms) => new Promise<void>((go) => due.push({ at: clock + ms, go })),
          () => now,
        );
      const after = async (ms: number) => {
        for (const end = clock + ms; ;) {
          const next = due.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
          clock = next?.at ?? end;
          if (!next) return;
          due = due.filter((one) => one !== next);
          next.go();
          for (let turns = 0; turns < 4; turns++) await Promise.resolve();
        }
      };
      return { aloud, engine, fill, after, is: (state: typeof now) => void (now = state) };
    };

    await it('says little while an agent works, and then nothing', async () => {
      const { engine, fill, after } = working();
      const done = fill();
      await after(2400);
      same(engine.spoken, []);
      await after(100);
      same(engine.spoken, ['Let me see.']);
      await after(5500);
      same(engine.spoken, ['Let me see.', 'One moment.']);
      await after(12_000);
      same(engine.spoken.slice(2), ['I am still working on it.']);
      await done;
      await after(600_000);
      expect(engine.spoken.length).toBe(3);
    });

    await it('never the same phrase twice running, and no short one in two turns running', async () => {
      const { aloud, engine, fill, after } = working();
      const turn = async (ms: number) => {
        const before = engine.spoken.length;
        void fill();
        await after(ms);
        aloud.feed('Fertig. ');
        aloud.end();
        return engine.spoken.slice(before, -1);
      };
      same(await turn(3000), ['Let me see.']);
      same(await turn(3000), []);
      same(await turn(3000), ['Let me think.']);
      same(await turn(21_000), ['One moment.', 'I am still working on it.']);
      // A quick answer costs the next wait nothing: what was not said is not spent.
      same(await turn(1000), []);
      same(await turn(21_000), ['Let me see.', 'This takes a moment.', 'I am not done yet.']);
    });

    await it('without filler words only long work is announced', async () => {
      const { engine, fill, after } = working();
      void fill(false);
      await after(19_900);
      same(engine.spoken, []);
      await after(100);
      same(engine.spoken, ['I am still working on it.']);
    });

    await it('no phrase stands before an answer, and one comes when the agent is silent after it', async () => {
      const { aloud, engine, fill, after } = working();
      void fill();
      // The first words are here, the sentence is not finished: it comes in a moment.
      aloud.feed('Drei Sitz');
      await after(9000);
      same(engine.spoken, []);
      aloud.feed('ungen laufen. Ich sehe nach. ');
      await after(19_000);
      same(engine.spoken, ['Drei Sitzungen laufen.', 'Ich sehe nach.']);
      await after(25_000);
      same(engine.spoken.slice(2), ['I am still working on it.']);
    });

    await it('no phrase into a question or the person’s words, after the turn, or for the turn before', async () => {
      const { engine, fill, after, is } = working();
      const first = fill();
      is('skip');
      await after(30_000);
      same(engine.spoken, []);
      is('over');
      await after(20_000);
      await first;
      is('say');
      void fill();
      void fill();
      await after(2500);
      same(engine.spoken, ['Let me see.']);
    });

    await it('*Text only* silences a conversation, and what is said next is heard again', async () => {
      const { aloud, engine, log } = warm();
      aloud.setConversation(true);
      aloud.setMuted(true);
      aloud.feed('Drei Sitzungen laufen. ');
      aloud.acknowledge('One moment.');
      expect(aloud.line('Tests is done.')).toBeNull();
      same(engine.spoken, []);
      aloud.stop();
      same(log, ['prepare']);
      aloud.setMuted(false);
      aloud.end();
      aloud.feed('Zwei sind fertig. ');
      aloud.end();
      same(engine.spoken, ['Zwei sind fertig.']);
    });

    await it('hands tags to an engine that knows what to do with them, and never in its own sentences', async () => {
      for (const knows of [true, false]) {
        const engine = fakeEngine();
        const aloud = readAloud({ engine: knows ? { ...engine, tags: () => ELEVENLABS_TAGS } : engine });
        expect(aloud.tags).toBe(knows ? ELEVENLABS_TAGS : null);
        aloud.setConversation(true);
        aloud.feed('[laughs] Das war knapp. [sighs]\n\n');
        aloud.end();
        aloud.line('Darf ich „[whispers] rm“ ausführen?');
        aloud.acknowledge('[sighs] Moment.');
        const own = ['Darf ich „rm“ ausführen?', 'Moment.'];
        same(engine.spoken, [knows ? '[laughs] Das war knapp.' : 'Das war knapp.', ...own]);
        // What an echo would repeat: the words.
        same(aloud.recent, ['Das war knapp.', ...own]);
      }
    });

    await it('one sentence after a conversation, and the voice is given back', async () => {
      const { aloud, engine, log } = warm();
      let polls = 0;
      // The sentence sounds until the third look.
      const wait = async () => {
        if (++polls === 3) engine.synthesis.cancel();
      };
      expect(await aloud.once('Tests is done.', wait)).toBe(true);
      same(engine.spoken, ['Tests is done.']);
      same(log, ['release']);
      aloud.setConversation(true);
      expect(await aloud.once('Tests is done.', async () => {})).toBe(false);
      expect(engine.spoken.length).toBe(1);
    });

    await it('"Warte" keeps the answer until the wait is over', async () => {
      const { aloud, engine } = warm();
      aloud.setConversation(true);
      aloud.hold();
      aloud.acknowledge('One moment.');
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

  await describe('a finished sentence before the work', async () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    /** The pauses end when the test says so. */
    const paused = () => {
      const engine = fakeEngine();
      const due: (() => void)[] = [];
      const wait = () => new Promise<void>((resolve) => due.push(resolve));
      const aloud = readAloud({ engine, wait });
      aloud.setEnabled(true);
      return { engine, aloud, pause: async () => (due.splice(0).forEach((end) => end()), await sleep(0)) };
    };

    await it('is said when the text pauses, and once', async () => {
      const { engine, aloud, pause } = paused();
      aloud.feed('Ich prüfe ');
      aloud.feed('das kurz.');
      same(engine.spoken, []);
      await pause();
      same(engine.spoken, ['Ich prüfe das kurz.']);
      aloud.feed('\n\nAlles ist grün.');
      aloud.end();
      await pause();
      same(engine.spoken, ['Ich prüfe das kurz.', 'Alles ist grün.']);
    });

    await it('is not said after the person silenced it', async () => {
      const { engine, aloud, pause } = paused();
      aloud.feed('Ich prüfe das kurz.');
      aloud.stop();
      await pause();
      aloud.feed('Und weiter.');
      aloud.interrupt();
      await pause();
      same(engine.spoken, []);
    });
  });
};
