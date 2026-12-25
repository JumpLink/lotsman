/** The command words of a conversation, what counts as one, and the gate before the recogniser. */

import { describe, expect, it } from '@gjsify/unit';
import {
  commandOverVoice,
  commandWasSpoken,
  isCorrection,
  isEcho,
  ResidueGate,
  voiceCommand,
  withoutEchoPrefix,
} from '@lotsman/core';

const SPOKEN = ['Ich habe mir die drei Sitzungen angesehen.', 'Zwei davon sind fast fertig.'];

export default async function run(): Promise<void> {
  await describe('command words', async () => {
    await it('count only as the whole utterance, fillers aside', async () => {
      for (const text of ['Stopp.', 'stop', 'Halt!', 'Ruhe bitte', 'Stopp, stopp!'])
        expect(voiceCommand(text)).toBe('stop');
      for (const text of [
        'Warte.',
        'Warte mal kurz',
        'Moment',
        'Einen Moment bitte.',
        'Halt, warte mal',
        'hold on',
      ])
        expect(voiceCommand(text)).toBe('wait');
      for (const text of [
        '',
        'Bitte.',
        'mal kurz',
        'Stopp den Testlauf',
        'Warte auf die Tests',
        'Im Moment nicht',
        'Ja.',
        'stoppen',
      ])
        expect(voiceCommand(text)).toBe(null);
    });

    await it('follow the languages of the person', async () => {
      expect(voiceCommand('Ruhe', ['en'])).toBe(null);
      expect(voiceCommand('quiet', ['en'])).toBe('stop');
    });

    await it('are found behind the residue of the voice, and only there', async () => {
      expect(commandOverVoice('Ich habe mir die drei Stopp', SPOKEN)).toBe('stop');
      expect(commandOverVoice('Ich habe mir die drei. Warte mal', SPOKEN)).toBe('wait');
      expect(commandOverVoice('Stopp', SPOKEN)).toBe('stop');
      // Somebody's sentence that ends in the word is a sentence.
      expect(commandOverVoice('und dann drückst du auf Stopp', SPOKEN)).toBe(null);
    });

    await it('are never those Lotsman said itself, also as part of a word', async () => {
      expect(commandOverVoice('Sag einfach Stopp', ['Sag einfach Stopp.'])).toBe(null);
      expect(commandWasSpoken('Stopp', ['Der Testlauf wurde gestoppt.'])).toBe(true);
      expect(commandWasSpoken('Stopp', ['Im Moment laufen drei.'])).toBe(false);
      expect(commandWasSpoken('Moment', ['Im Moment laufen drei.'])).toBe(true);
    });

    await it('a correction has more words than its first, and an answer is none', async () => {
      for (const text of ['Nein, die andere Sitzung', 'Halt, das war falsch', 'Ich meinte den zweiten Bau'])
        expect(isCorrection(text)).toBe(true);
      for (const text of ['Nein.', 'Nein danke', 'Halt', 'Starte den Bau', 'Und nein, das nicht'])
        expect(isCorrection(text)).toBe(false);
    });
  });

  await describe('the words of the voice before those of the person', async () => {
    await it('are cut, and nothing of the person with them', async () => {
      expect(withoutEchoPrefix('Ich habe mir die drei Sitzungen. Nein, die andere.', SPOKEN)).toBe(
        'Nein, die andere.',
      );
      expect(withoutEchoPrefix('Nein, die andere.', SPOKEN)).toBe('Nein, die andere.');
      expect(withoutEchoPrefix('Ich habe mir die drei', SPOKEN)).toBe('');
    });

    await it('two words the recogniser writes as one are still an echo', async () => {
      expect(isEcho('auch von dir aus Lautsagen', ['Du kannst auch von dir aus laut sagen.'])).toBe(true);
    });
  });

  await describe('the gate before the recogniser', async () => {
    const RATE = 1000;
    const chunk = (level: number): Float32Array => new Float32Array(100).fill(level);
    const heard = (gate: ResidueGate, levels: number[]): number[] =>
      levels
        .flatMap((level) => gate.push(chunk(level), level))
        .map((one) => (one.length === 100 ? Math.round((one[0] ?? 0) * 1000) / 1000 : -one.length));

    await it('lets through what is loud, with a little before and after', async () => {
      const gate = new ResidueGate({ sampleRate: RATE, level: 0.015 });
      const quiet = 0.002;
      const out = heard(gate, [
        quiet,
        quiet,
        quiet,
        quiet,
        0.1,
        0.1,
        quiet,
        quiet,
        quiet,
        quiet,
        quiet,
        quiet,
      ]);
      expect(out.join()).toBe('0,0,0.002,0.002,0.1,0.1,0.002,0.002,0.002,-1500,0');
    });

    await it('hears nothing of a voice that is only residue, and hurries for no click', async () => {
      const gate = new ResidueGate({ sampleRate: RATE, level: 0.015 });
      expect(
        heard(
          gate,
          Array.from({ length: 20 }, () => 0.01),
        ).every((one) => one === 0),
      ).toBe(true);
      const click = new ResidueGate({ sampleRate: RATE * 4, level: 0.015 });
      expect(heard(click, [0.1, ...Array.from({ length: 60 }, () => 0)]).some((one) => one < 0)).toBe(false);
    });

    await it('gives back what it held when it opens', async () => {
      const gate = new ResidueGate({ sampleRate: RATE, level: 0.015 });
      heard(gate, [0, 0, 0.1]);
      expect(gate.open().length).toBe(2);
      expect(gate.open().length).toBe(0);
    });
  });
}
