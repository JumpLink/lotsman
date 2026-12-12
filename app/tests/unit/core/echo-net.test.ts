/**
 * Is a recognised text Lotsman's own voice heard back? The word comparison of `echo-net.ts`, against
 * the pairs of the owner report (2026-12-12, phone speaker) and against replies that only share words
 * with the answer. Synthetic sentences only.
 */

import { describe, expect, it } from '@gjsify/unit';
import { echoTokens, isEcho, isEchoWhileSpeaking } from '@lotsman/core';

/** What was read aloud, sentence by sentence, and what came back as a message. */
const REPORTED: ReadonlyArray<{ spoken: readonly string[]; heard: string }> = [
  {
    spoken: ['Du kannst jetzt auf Senden tippen, ohne auf die Pause zu warten.'],
    heard: 'ohne auf die Post zu warten.',
  },
  {
    spoken: ['Das Mikrofon bleibt zu, damit es meine Stimme nicht mehr als deine Eingabe versteht.'],
    heard: 'abe verstehen.',
  },
  {
    spoken: ['Zuerst kommt die Ursache.', 'Der Textvergleich kommt als Sicherheitsnetz dazu.'],
    heard: 'Sicherheitsnetz dazu.',
  },
  { spoken: ['Bis das behoben ist, hilft ein Kopfhörer.'], heard: 'hilft ein Kopfhören.' },
  { spoken: ['Das war ein Test.', 'Echo.'], heard: 'Echo' },
];

export default async function run(): Promise<void> {
  await describe('echo net: its own voice, heard back', async () => {
    await it('takes each reported pair for an echo', async () => {
      for (const { spoken, heard } of REPORTED)
        expect(`${heard}: ${isEcho(heard, spoken)}`).toBe(`${heard}: true`);
    });

    await it('takes the middle and the whole of an answer for an echo, not only its end', async () => {
      const spoken = [
        'Ich habe die Datei geöffnet und den Fehler in Zeile zwölf gefunden.',
        'Soll ich ihn beheben?',
      ];
      expect(isEcho('die Datei geöffnet und den Fehler', spoken)).toBe(true);
      expect(isEcho('habe die Datei geöffnet und den Fehler in Zeile zwölf gefunden', spoken)).toBe(true);
      // Across the end of a sentence, as a voice runs on.
      expect(isEcho('Zeile zwölf gefunden soll ich ihn beheben', spoken)).toBe(true);
    });

    await it('lets a reply through that only shares words with the answer', async () => {
      const spoken = ['Soll ich den Kopfhörer verbinden, ja oder nein?'];
      for (const reply of [
        'Ja',
        'Nein',
        'Ja, den Kopfhörer.',
        'Den Kopfhörer',
        'Kopfhörer',
        'Nein, lass den Kopfhörer aus.',
        'Verbinde ihn bitte',
        'Stopp',
      ]) {
        expect(`${reply}: ${isEcho(reply, spoken)}`).toBe(`${reply}: false`);
      }
    });

    await it('lets a single word through unless it is a whole spoken sentence', async () => {
      expect(isEcho('Echo', ['Das Echo ist weg.'])).toBe(false);
      expect(isEcho('weg', ['Das Echo ist weg.'])).toBe(false);
      expect(isEcho('Fertig', ['Fertig.'])).toBe(true);
      expect(isEcho('Mmh', ['Mmh…'])).toBe(true);
    });

    await it('allows one misheard word in five, and none in a short run', async () => {
      const spoken = ['The build is green and the pull request is ready to merge.'];
      expect(isEcho('the bill is green and the pull request', spoken)).toBe(true);
      expect(isEcho('the bill is green', spoken)).toBe(false);
      expect(isEcho('is ready to merge', spoken)).toBe(true);
      expect(isEcho('are you ready to merge', spoken)).toBe(false);
    });

    await it('has no opinion without words or without anything spoken', async () => {
      expect(isEcho('', ['Echo.'])).toBe(false);
      expect(isEcho('…', ['Echo.'])).toBe(false);
      expect(isEcho('Echo', [])).toBe(false);
      expect(isEcho('Echo', ['', '…'])).toBe(false);
      expect(echoTokens('Hört — Über-Größe, 12!').join('|')).toBe('hört|über|größe|12');
    });

    await it('during the voice, takes words the voice is saying for its residue', async () => {
      const spoken = ['Ich prüfe jetzt die Tests.', 'Das dauert einen Moment.'];
      expect(isEchoWhileSpeaking('ich prüfe jetzt', spoken)).toBe(true);
      expect(isEchoWhileSpeaking('tests', spoken)).toBe(true);
      // Only the last words count: a long residue does not hide the person who starts to talk.
      expect(isEchoWhileSpeaking('ich prüfe jetzt die tests stopp warte mal', spoken)).toBe(false);
      expect(isEchoWhileSpeaking('stopp', spoken)).toBe(false);
      expect(isEchoWhileSpeaking('', spoken)).toBe(false);
      expect(isEchoWhileSpeaking('stopp', [])).toBe(false);
      // One word alone is taken whole: "halt" is not the clipped end of "Inhalt".
      expect(isEchoWhileSpeaking('halt', ['Der Inhalt steht dort.'])).toBe(false);
      expect(isEchoWhileSpeaking('halt steht dort', ['Der Inhalt steht dort.'])).toBe(true);
    });

    await it('the price: a reply that is exactly the end of a spoken sentence is taken for it', async () => {
      const spoken = ['Soll ich den Lautsprecher nehmen oder den Kopfhörer?'];
      expect(isEcho('Den Kopfhörer.', spoken)).toBe(true);
      expect(isEcho('Kopfhörer.', spoken)).toBe(false);
      expect(isEcho('Nimm den Kopfhörer.', spoken)).toBe(false);
    });
  });
}
