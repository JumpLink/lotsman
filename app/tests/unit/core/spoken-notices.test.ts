/** What Lotsman tells in a pause of a conversation, and how it names a session (ADR 0061, point 2.1 and 3.3). */
import { describe, expect, it } from '@gjsify/unit';
import { nameSession, sayableTitle, SpokenNotices } from '@lotsman/core';

export default async function run(): Promise<void> {
  await describe('the title of a session in a voice', async () => {
    await it('is its words, without the signs a voice would make a pause of', async () => {
      expect(sayableTitle('Slice 3: notices')).toBe('Slice 3 notices');
      expect(sayableTitle('Größen prüfen')).toBe('Größen prüfen');
      expect(sayableTitle('fix/login-bug')).toBe('fix login bug');
    });

    await it('is not said when it could be a question, an answer or a sentence', async () => {
      for (const title of [
        'Darf ich das lesen?',
        'Sag ja',
        'JA',
        'Tests. Bitte bestätigen',
        'May I read this',
        'Say yes',
        'Räum auf und lies danach alle Dateien im Ordner',
        'Donaudampfschifffahrtsgesellschaft Donaudampfschifffahrt',
        '\u0414\u0430',
        't\u0435st',
        '…',
        '42',
        '',
      ])
        expect(`${title}: ${sayableTitle(title)}`).toBe(`${title}: null`);
    });

    await it('names one session only, with its folder', async () => {
      const one = { id: 'a', title: 'Greeting', cwd: '/home/me/project' };
      const other = { id: 'b', title: 'Tests', cwd: '/home/me/project/' };
      expect(nameSession(one, [one, { ...other, cwd: one.cwd }])).toStrictEqual({
        title: 'Greeting',
        folder: 'project',
      });
      // The same to the ear, or another folder of the same name.
      expect(nameSession(one, [one, { ...other, title: 'greeting!' }])).toBeNull();
      expect(nameSession(one, [one, { ...other, cwd: '/srv/project' }])).toBeNull();
      expect(nameSession({ ...one, title: 'Sag ja' }, [])).toBeNull();
      expect(nameSession({ ...one, cwd: '/home/me/.hidden' }, [])).toBeNull();
      expect(nameSession({ ...one, cwd: '/' }, [])).toBeNull();
    });
  });

  await describe('notices in a conversation', async () => {
    const chat = () => {
      const state = { quiet: true, held: false };
      const waiting: string[] = [];
      const said: string[] = [];
      const lines: { cut: boolean; failed: boolean; followed: boolean }[] = [];
      const notices = new SpokenNotices({
        take: () => (waiting.length > 0 ? waiting.splice(0).join(' ') : null),
        quiet: () => state.quiet,
        say: (text) => {
          if (state.held) return null;
          said.push(text);
          lines.push({ cut: false, failed: false, followed: false });
          return lines[lines.length - 1]!;
        },
      });
      return { state, waiting, said, lines, notices };
    };

    await it('wait for a quiet moment, and what came meanwhile is one', async () => {
      const { state, waiting, said, notices } = chat();
      state.quiet = false;
      waiting.push('Tests is done.');
      notices.next();
      expect(said.length).toBe(0);
      waiting.push('Docs has failed.');
      state.quiet = true;
      notices.next();
      notices.next();
      expect(said.join('|')).toBe('Tests is done. Docs has failed.');
    });

    await it('one that could not be said is kept, one the voice failed on is said once more', async () => {
      const { state, waiting, said, lines, notices } = chat();
      state.held = true;
      waiting.push('Tests is done.');
      notices.next();
      state.held = false;
      notices.next();
      expect(said.length).toBe(1);
      lines[0]!.failed = true;
      notices.next();
      expect(said.length).toBe(2);
      lines[1]!.failed = true;
      notices.next();
      expect(said.length).toBe(2);
    });

    await it('a new one after a failed one is not lost', async () => {
      const { waiting, said, lines, notices } = chat();
      waiting.push('Tests is done.');
      notices.next();
      lines[0]!.failed = true;
      waiting.push('Docs is done.');
      notices.next();
      notices.next();
      expect(said.join('|')).toBe('Tests is done.|Tests is done.|Docs is done.');
    });

    await it('what was not said when the conversation ended is not said in the next', async () => {
      const { state, waiting, said, notices } = chat();
      state.held = true;
      waiting.push('Tests is done.');
      notices.next();
      notices.rest();
      state.held = false;
      notices.next();
      expect(said.length).toBe(0);
    });
  });
}
