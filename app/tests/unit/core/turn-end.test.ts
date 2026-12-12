/**
 * Finished, or only thinking? The word rule of `turn-end.ts`, the waits of each patience, and how a
 * fragment and its continuation become one message. Synthetic sentences only.
 */

import { describe, expect, it } from '@gjsify/unit';
import {
  DEFAULT_PATIENCE,
  graceMs,
  isPatience,
  joinFragments,
  MIN_END_OF_TURN_MS,
  PATIENCES,
  patienceTimes,
  turnEnd,
} from '@lotsman/core';

export default async function run(): Promise<void> {
  await describe('turn end: does a fragment look finished', async () => {
    await it('takes a fragment that ends on a function word for unfinished', async () => {
      for (const text of [
        'Der Freihandmodus ist',
        // The streaming model closes every cut with a full stop: it says nothing.
        'Der Feuermodus ist.',
        'Ich möchte, dass',
        'Starte den Build und',
        'Öffne die Datei mit den',
        'Das liegt im',
        'Ich glaube, ähm',
        'Das kann',
        'Was ist',
        'The mode is',
        'Open the',
        'Run the tests and',
        'I think that it is because',
      ]) {
        expect(`${text} → ${turnEnd(text)}`).toBe(`${text} → unfinished`);
      }
    });

    await it('takes a sentence that could stand alone for finished', async () => {
      for (const text of [
        'Der Freihandmodus ist an.',
        'Mach das Licht an',
        'Hör bitte auf',
        'Schalt es ein',
        'Was ist das',
        'Weißt du was',
        'Starte den Build noch einmal',
        // A subordinate clause ends on its verb.
        'Ich weiß nicht, wo das ist',
        'Sag mir, ob der Test grün ist.',
        'Mach es, wenn du kannst',
        'Tell me what it is',
        'Turn it on',
        'Log in',
        'Lotsman',
        '',
      ]) {
        expect(`${text} → ${turnEnd(text)}`).toBe(`${text} → finished`);
      }
    });

    await it('knows a closed answer, which waits for nothing', async () => {
      for (const text of ['Ja', 'nein.', 'Stopp!', 'Ja bitte', 'Okay, gut.', 'Yes', 'no', 'Stop.', 'go on']) {
        expect(`${text} → ${turnEnd(text)}`).toBe(`${text} → answer`);
      }
      // Four words are a sentence, and a sentence made of other words is not an answer.
      expect(turnEnd('ja ja ja ja')).toBe('finished');
      expect(turnEnd('Ja, mach das')).toBe('finished');
    });

    await it('reads a comma, colon or dash at the end as more to come', async () => {
      expect(turnEnd('Zuerst der Build,')).toBe('unfinished');
      expect(turnEnd('Drei Dinge:')).toBe('unfinished');
      expect(turnEnd('Ja,')).toBe('unfinished');
    });

    await it('is language-aware: one language alone keeps its own words', async () => {
      // German "an" closes a sentence; alone in English it is an article.
      expect(turnEnd('Mach das Licht an', ['de'])).toBe('finished');
      expect(turnEnd('It is an', ['en'])).toBe('unfinished');
      expect(turnEnd('It is an')).toBe('finished');
      expect(turnEnd('Das liegt in', ['de'])).toBe('unfinished');
      expect(turnEnd('Log in', ['en'])).toBe('finished');
    });
  });

  await describe('turn end: the patience setting', async () => {
    await it('has three values, normal by default, each more patient than the last', async () => {
      expect(PATIENCES.join(',')).toBe('short,normal,long');
      expect(DEFAULT_PATIENCE).toBe('normal');
      expect(isPatience('long')).toBe(true);
      expect(isPatience('eternal')).toBe(false);
      expect(isPatience(undefined)).toBe(false);
      const total = (p: (typeof PATIENCES)[number]) => {
        const t = patienceTimes(p);
        return [t.silenceMs, t.silenceMs + t.finishedMs, t.silenceMs + t.unfinishedMs].join('/');
      };
      expect(total('short')).toBe('1200/1500/3000');
      expect(total('normal')).toBe('1500/2500/5000');
      expect(total('long')).toBe('1800/4000/8000');
      expect(MIN_END_OF_TURN_MS).toBe(1200);
    });

    await it('waits nothing after an answer, longest after an unfinished fragment', async () => {
      const times = patienceTimes('normal');
      expect(graceMs('answer', times)).toBe(0);
      expect(graceMs('finished', times)).toBe(1000);
      expect(graceMs('unfinished', times)).toBe(3500);
    });
  });

  await describe('turn end: joining a fragment and its continuation', async () => {
    await it('drops the full stop the model set at the cut', async () => {
      expect(joinFragments('Der Feuermodus ist.', 'an.')).toBe('Der Feuermodus ist an.');
      expect(joinFragments('Starte den Build und', 'dann die Tests.')).toBe(
        'Starte den Build und dann die Tests.',
      );
      // A finished sentence continued in lower case was not finished either.
      expect(joinFragments('Starte den Build.', 'noch einmal bitte')).toBe(
        'Starte den Build noch einmal bitte',
      );
    });

    await it('keeps two sentences two', async () => {
      expect(joinFragments('Starte den Build.', 'Danach die Tests.')).toBe(
        'Starte den Build. Danach die Tests.',
      );
    });

    await it('is the other half when one is empty', async () => {
      expect(joinFragments('', ' hallo ')).toBe('hallo');
      expect(joinFragments('hallo', '')).toBe('hallo');
    });
  });
}
