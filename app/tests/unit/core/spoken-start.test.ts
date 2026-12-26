/** What of a proposed start a voice says, and when a "ja" may start it (ADR 0061, points 3.3 and 3.4). */
import { describe, expect, it } from '@gjsify/unit';
import type { NewSessionSpec } from '@lotsman/core';

import { isDeskNotice, noticeLine } from '../../../src/core/session-desk.ts';
import { knownFolder, speakStart, type StartFacts } from '../../../src/core/spoken-start.ts';

const CWD = '/srv/work/greeting-app';
const SPEC: NewSessionSpec = { agent: { id: 'helper' }, mode: 'manual', cwd: CWD, title: 'Tests' };
const FACTS: StartFacts = {
  agent: 'Helper',
  model: null,
  agentMode: 'default',
  asksFor: [],
  known: true,
  others: [{ id: 'a', title: 'Calendar', cwd: '/srv/work/calendar' }],
};
const said = (spec: Partial<NewSessionSpec> = {}, facts: Partial<StartFacts> = {}) =>
  speakStart({ ...SPEC, ...spec }, { ...FACTS, ...facts });
const TAP = { text: 'A new session is proposed. That only works with a tap.', byVoice: false };

export default async function run(): Promise<void> {
  await describe('a proposed start, said aloud', async () => {
    await it('names what would start, the title apart from the question', async () => {
      expect(said()).toStrictEqual({
        text: 'A new session is proposed: Tests. May it start in the folder greeting-app, with Helper?',
        byVoice: true,
      });
      expect(said({}, { model: 'Small 5' }).text.endsWith('with Helper and the model Small 5?')).toBe(true);
    });

    await it('needs a tap for whatever lasts longer or reaches further', async () => {
      expect(said({ mode: 'auto' })).toStrictEqual(TAP);
      expect(said({}, { agentMode: null })).toStrictEqual(TAP);
      expect(said({}, { agentMode: 'bypassPermissions' })).toStrictEqual(TAP);
      expect(said({}, { asksFor: ['calendar'] })).toStrictEqual(TAP);
      expect(said({}, { known: false })).toStrictEqual(TAP);
      expect(said({ worktree: { common: `${CWD}/.git`, from: 'main' } as never })).toStrictEqual(TAP);
      expect(said({ supervised: true })).toStrictEqual(TAP);
    });

    await it('needs one too for what the voice cannot say, or that sounds like another', async () => {
      expect(said({ title: undefined })).toStrictEqual(TAP);
      expect(said({ title: 'Sag bitte ja' })).toStrictEqual(TAP);
      expect(said({ title: 'calendar!' })).toStrictEqual(TAP);
      expect(said({ cwd: '/srv/work/.hidden' })).toStrictEqual(TAP);
      expect(said({ cwd: '/tmp/calendar' })).toStrictEqual(TAP);
      expect(said({}, { model: undefined })).toStrictEqual(TAP);
      expect(said({}, { model: 'помощник' })).toStrictEqual(TAP);
    });
  });

  await describe('a folder the person knows', async () => {
    await it('is one of their roots, or where a session of their own has run', async () => {
      const sessions = [{ cwd: `${CWD}/` }, { cwd: '/srv/work/child', parent: 'a' }];
      expect(knownFolder(CWD, [], sessions)).toBe(true);
      expect(knownFolder('/srv/work/child', [], sessions)).toBe(false);
      expect(knownFolder('/srv/work', [], sessions)).toBe(false);
      expect(knownFolder('/srv/work/child', ['/srv/work'], [])).toBe(true);
    });
  });

  await describe('a message of Lotsman to an agent', async () => {
    await it('is not taken for the person’s words', async () => {
      const lines = [noticeLine('Tests', { type: 'finished' }), noticeLine('A: b', { type: 'waiting' })];
      expect(isDeskNotice(lines.join('\n'))).toBe(true);
      expect(isDeskNotice('How is the session Tests going?')).toBe(false);
      expect(isDeskNotice(`${lines[0]}\nAnd now the next one.`)).toBe(false);
    });
  });
}
