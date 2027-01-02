/**
 * Questions said aloud and their closed answers (ADR 0061, 3.3 and 3.4): what may be allowed by voice
 * at all, which words count, and from when on.
 */
import { describe, expect, it } from '@gjsify/unit';
import {
  ANSWER_ECHO_MS,
  closedAnswer,
  HOST_YES,
  permissionView,
  QUESTION_REPEATS,
  readAloud,
  speakQuestion,
  SpokenQuestions,
  type PermissionQuestion,
  type PermissionView,
  type SpokenSession,
  type SpokenQuestionMode,
} from '@lotsman/core';

const CWD = '/home/me/project';
const OPTIONS = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always', name: 'Always', kind: 'allow_always' },
  { optionId: 'no', name: 'Decline', kind: 'reject_once' },
  { optionId: 'never', name: 'Never', kind: 'reject_always' },
];

/** Through the real projection, so a changed `rawInput` shape is noticed here. */
function view(
  kind: string,
  rawInput: unknown,
  path?: string,
  more: Partial<PermissionView> = {},
  options: unknown[] = OPTIONS,
): PermissionView {
  const request = {
    sessionId: 'ses_test',
    toolCall: {
      toolCallId: 'call',
      title: 'A tool',
      kind,
      rawInput,
      ...(path ? { locations: [{ path }] } : {}),
    },
    options,
  };
  return { ...permissionView(request as unknown as Parameters<typeof permissionView>[0]), ...more };
}
const byVoice = (asked: PermissionView, cwd: string | null = CWD) => speakQuestion(asked, cwd).byVoice;
const run = (command: string, more: object = {}) => view('execute', { command, ...more });
const edit = view('edit', { file_path: `${CWD}/src/greeting.ts` }, `${CWD}/src/greeting.ts`);

function chat(mode: () => SpokenQuestionMode | null = () => 'answer') {
  const state = { quiet: true, held: false };
  const said: string[] = [];
  const lines: Array<{ cut: boolean; failed: boolean; followed: boolean }> = [];
  const settled: string[] = [];
  const unclear: string[] = [];
  const shown: string[] = [];
  const questions = new SpokenQuestions({
    mode,
    quiet: () => state.quiet,
    say: (text) => {
      if (state.held) return null;
      said.push(text);
      lines.push({ cut: false, failed: false, followed: false });
      return lines[lines.length - 1]!;
    },
    settle: (id, option) => {
      settled.push(`${id}: ${option}`);
      questions.drop(id);
    },
    show: (id) => shown.push(id),
    onUnclear: (text) => unclear.push(text),
  });
  const ask = (id: string, asked: PermissionView = edit) =>
    questions.ask({ id, view: asked } satisfies PermissionQuestion, CWD);
  return { questions, ask, state, said, lines, settled, unclear, shown };
}

export default async function run_(): Promise<void> {
  await describe('what a voice may allow', async () => {
    await it('files inside the folder, named', async () => {
      expect(speakQuestion(edit, CWD)).toStrictEqual({
        text: 'May the agent change greeting.ts in src?',
        byVoice: true,
      });
      expect(speakQuestion(view('read', {}, `${CWD}/README.md:3`), CWD).text).toBe(
        'May the agent read README.md?',
      );
      expect(speakQuestion({ ...edit, subagent: 'helper' }, CWD).text.includes('subagent')).toBe(true);
    });

    await it('nothing outside, hidden, unnamed or not to be read out', async () => {
      expect(byVoice(view('edit', {}, '/etc/hosts'))).toBe(false);
      expect(byVoice(view('edit', {}, `${CWD}-other/a.ts`))).toBe(false);
      expect(byVoice(view('edit', {}, `${CWD}/../other/a.ts`))).toBe(false);
      expect(byVoice(view('edit', {}, '../a.ts'))).toBe(false);
      expect(byVoice(view('edit', {}, `${CWD}/.git/hooks/pre-commit`))).toBe(false);
      expect(byVoice(view('edit', {}))).toBe(false);
      expect(byVoice(view('edit', {}, `${CWD}/a\u202Eb.ts`))).toBe(false);
      // The input names another file than the location the agent reports.
      expect(byVoice(view('edit', { file_path: '/etc/hosts' }, `${CWD}/a.ts`))).toBe(false);
      expect(byVoice(edit, null)).toBe(false);
      // An app's own tool that calls itself read-only: no location, or its MCP name.
      expect(byVoice(view('read', { path: `${CWD}/a.ts` }))).toBe(false);
      expect(byVoice({ ...edit, tool: 'mcp__books__export' })).toBe(false);
    });

    await it('a short plain command, said word for word', async () => {
      expect(speakQuestion(run('npm test', { description: 'Tests' }), CWD).text).toBe(
        'May the agent run this command: npm test?',
      );
      for (const command of [
        'rm -r build',
        'npm run clean',
        'sudo ls',
        'git push --force',
        'npm test; ls',
        'echo a > b',
        'ls $HOME',
        'tar -x',
        'npm test\nls',
        `echo ${'a'.repeat(60)}`,
      ])
        expect(byVoice(run(command))).toBe(false);
      // Signs a voice swallows: "git checkout" says nothing of the dot that throws the work away.
      for (const command of [
        'git add .',
        'git diff -- src',
        'git log ..',
        'ls ..',
        'cat .env',
        'cat ../notes.txt',
        'cat src/.env',
        'cat a/../b',
        'node --env-file=.env',
        './build',
      ])
        expect(byVoice(run(command))).toBe(false);
      // Work thrown away, or gone out to others.
      for (const command of [
        'git checkout -- .',
        'git checkout .',
        'git restore .',
        'git restore src',
        'git checkout main',
        'git revert HEAD',
        'npm publish',
        'npm run deploy',
        'git push',
        'gh pr merge 12',
        'npm run release',
      ])
        expect(byVoice(run(command))).toBe(false);
      for (const command of ['git status', 'cat src/greeting.ts', 'npm run test:unit', 'node --test'])
        expect(byVoice(run(command))).toBe(true);
      // A field nobody told the person about.
      expect(byVoice(run('npm test', { dangerouslyDisableSandbox: true }))).toBe(false);
      expect(byVoice(view('execute', { command: ['npm', 'test'] }))).toBe(false);
      expect(byVoice(view('execute', null))).toBe(false);
    });

    await it('no letter that looks like another one', async () => {
      // A Cyrillic "а" and "с": the voice leaves them out or says something else.
      expect(byVoice(run('npm run \u0441heck'))).toBe(false);
      expect(byVoice(view('edit', {}, `${CWD}/re\u0430dme.md`))).toBe(false);
      expect(byVoice(view('edit', {}, `${CWD}/Übersicht Größen.md`))).toBe(true);
    });

    await it('a page, but not an address that carries something along', async () => {
      expect(speakQuestion(view('fetch', { url: 'https://www.example.org/a' }), CWD).text).toBe(
        'May the agent open a page of example.org?',
      );
      for (const url of [
        'https://example.org/?q=secret',
        'http://example.org/',
        'https://me@example.org/',
        'x',
      ])
        expect(byVoice(view('fetch', { url }))).toBe(false);
    });

    await it('never: deleting, moving, unknown tools, modes, and what is not clearly the agent’s one request', async () => {
      for (const kind of ['delete', 'move', 'other', 'switch_mode', 'unknown', 'think', 'search'])
        expect(byVoice(view(kind, { path: `${CWD}/a.ts` }, `${CWD}/a.ts`))).toBe(false);
      expect(byVoice({ ...edit, foreign: true })).toBe(false);
      expect(byVoice({ ...edit, answering: 'Another session' })).toBe(false);
      expect(byVoice({ ...edit, changeNotShown: true })).toBe(false);
      const onlyAlways = view('edit', {}, `${CWD}/a.ts`, {}, [OPTIONS[1], OPTIONS[2]]);
      expect(byVoice(onlyAlways)).toBe(false);
      const two = view('edit', {}, `${CWD}/a.ts`, {}, [...OPTIONS, { ...OPTIONS[0], optionId: 'other' }]);
      expect(byVoice(two)).toBe(false);
    });
  });

  await describe('closed answers', async () => {
    await it('only the whole utterance', async () => {
      for (const yes of ['Ja', 'ja.', 'Ja, bitte.', 'Yes.']) expect(closedAnswer(yes)).toBe(true);
      for (const no of ['Nein', 'Nein danke.', 'nee', 'No.']) expect(closedAnswer(no)).toBe(false);
      for (const other of ['', 'Ja ja', 'Ja, aber', 'Ja nein', 'Immer', 'Ok', 'bitte', 'Jahr'])
        expect(closedAnswer(other)).toBe(null);
    });

    await it('"ja" allows once, "nein" declines, and both are said back', async () => {
      const one = chat();
      one.ask('q1');
      expect(one.questions.hear('Ja.', 900)).toBe(true);
      expect(one.settled.join()).toBe('q1: once');
      expect(one.said[1]).toBe('Allowed.');
      const other = chat();
      other.ask('q1');
      expect(other.questions.hear('Nein.', 900)).toBe(true);
      expect(other.settled.join()).toBe('q1: no');
      // Nothing waits any more: the next "ja" is a message again.
      expect(other.questions.hear('Ja.', 900)).toBe(false);
    });

    await it('not one that began before the question was over, or nobody knows when', async () => {
      for (const since of [-1, null]) {
        const { ask, questions, settled, said } = chat();
        ask('q1');
        expect(questions.hear('Ja.', since)).toBe(true);
        expect(settled.length).toBe(0);
        // Asked once more, now with the words.
        expect(said[1]!.endsWith('Please say yes or no.')).toBe(true);
        // Which its own echo repeats: that must have begun later.
        expect(questions.hear('Ja.', ANSWER_ECHO_MS - 1)).toBe(true);
        expect(settled.length).toBe(0);
      }
      const late = chat();
      late.ask('q1');
      late.questions.hear('Hm.', 900);
      late.questions.hear('Ja.', ANSWER_ECHO_MS);
      expect(late.settled.join()).toBe('q1: once');
    });

    await it('not one to a question that was cut off', async () => {
      const { ask, questions, settled, lines } = chat();
      ask('q1');
      lines[0]!.cut = true;
      questions.hear('Ja.', 900);
      expect(settled.length).toBe(0);
      questions.hear('Ja.', 900);
      expect(settled.join()).toBe('q1: once');
    });

    await it('two unclear answers leave it to the screen, and words are messages again', async () => {
      const { ask, questions, settled, said, unclear, shown } = chat();
      ask('q1');
      expect(questions.hear('Was meinst du?', 900)).toBe(true);
      expect(questions.hear('Ach so.', 900)).toBe(true);
      expect(unclear.join('|')).toBe('Was meinst du?|Ach so.');
      expect(said[2]).toBe('The question stays on the screen.');
      expect(shown.join()).toBe('q1');
      expect(questions.hear('Dann mach die Tests.', 900)).toBe(false);
      // Lotsman said so, thus a "ja" later in the talk is to something else.
      for (const word of ['Ja.', 'Nein.']) expect(questions.hear(word, 60_000)).toBe(false);
      questions.next();
      expect(said.length).toBe(3);
      expect(settled.length).toBe(0);
    });

    await it('a correction is a message, not an unclear answer', async () => {
      const { ask, questions } = chat();
      ask('q1');
      expect(questions.hear('Nein, die andere Datei.', 900)).toBe(false);
    });
  });

  await describe('questions in a conversation', async () => {
    await it('wait for a quiet moment, and for the end of "Warte"', async () => {
      const { ask, questions, state, said } = chat();
      state.quiet = false;
      ask('q1');
      expect(said.length).toBe(0);
      // Not asked yet: a "ja" now is to something else.
      expect(questions.hear('Ja.', 900)).toBe(false);
      state.quiet = true;
      state.held = true;
      questions.next();
      expect(questions.hear('Ja.', 900)).toBe(false);
      state.held = false;
      questions.next();
      expect(said.length).toBe(1);
      questions.next();
      expect(said.length).toBe(1);
    });

    await it('one the voice failed on is said again, and no answer counts before', async () => {
      const { ask, questions, said, lines, settled } = chat();
      ask('q1');
      lines[0] = Object.assign(lines[0]!, { cut: true, failed: true });
      questions.next();
      expect(said.length).toBe(2);
      questions.hear('Ja.', 900);
      expect(settled.join()).toBe('q1: once');
      // A voice that never works leaves it to the screen instead of trying for ever.
      ask('q2');
      for (let i = 0; i < 5; i++) {
        Object.assign(lines[lines.length - 1]!, { cut: true, failed: true });
        questions.next();
      }
      expect(said.length).toBe(5);
      expect(questions.hear('Ja.', 900)).toBe(false);
    });

    await it('no answer once something else was said after it; it is said again', async () => {
      // With the real voice queue, by each way something can come after a question.
      const ways: Record<string, (aloud: ReturnType<typeof readAloud>) => void> = {
        'a sentence of a reply': (aloud) => aloud.feed('Soll ich auch die Tests anpassen? Dann '),
        'the end of a reply': (aloud) => {
          aloud.feed('Soll ich auch die Tests anpassen?');
          aloud.end();
        },
        'what "Warte" kept': (aloud) => {
          aloud.hold();
          aloud.feed('Soll ich auch die Tests anpassen? Dann ');
          aloud.release();
        },
        'a filler': (aloud) => aloud.acknowledge('One moment.'),
        // The voice was over; what is silenced now is not the question.
        'a reply after a tap': (aloud) => {
          aloud.stop();
          aloud.feed('Soll ich auch die Tests anpassen? Dann ');
        },
      };
      for (const [way, between] of Object.entries(ways)) {
        const said: string[] = [];
        let speaking = false;
        const aloud = readAloud({
          engine: {
            utterance: (text) => ({ text }),
            synthesis: {
              speak: ({ text }) => {
                said.push(text);
                speaking = true;
              },
              cancel: () => void (speaking = false),
              get speaking() {
                return speaking;
              },
            },
          },
        });
        aloud.setConversation(true);
        const settled: Array<string | null> = [];
        const questions = new SpokenQuestions({
          mode: () => 'answer',
          quiet: () => !aloud.audible,
          say: (text) => aloud.line(text),
          settle: (_id, option) => settled.push(option),
        });
        questions.ask({ id: 'q1', view: edit }, CWD);
        speaking = false;
        between(aloud);
        speaking = false;
        expect(`${way}: ${questions.hear('Ja.', 900)}`).toBe(`${way}: false`);
        expect(questions.hear('Nein.', 900)).toBe(false);
        expect(settled.length).toBe(0);
        questions.next();
        expect(said[said.length - 1]).toBe(said[0]);
        speaking = false;
        expect(questions.hear('Ja.', 900)).toBe(true);
        expect(settled.join()).toBe('once');
      }
    });

    await it('a reply that goes on and on leaves it to the screen', async () => {
      const { ask, questions, said, lines, shown } = chat();
      ask('q1');
      for (let i = 0; i < QUESTION_REPEATS + 3; i++) {
        lines[lines.length - 1]!.followed = true;
        questions.next();
      }
      expect(said.length).toBe(1 + QUESTION_REPEATS + 1);
      expect(said[said.length - 1]).toBe('The question stays on the screen.');
      expect(shown.join()).toBe('q1');
    });

    await it('"nein" after something else declines nothing that needs a tap either', async () => {
      const { ask, questions, lines, settled } = chat();
      ask('q1', view('delete', {}, `${CWD}/a.ts`));
      lines[0]!.followed = true;
      for (const word of ['Ja.', 'Nein.']) expect(questions.hear(word, 900)).toBe(false);
      expect(settled.length).toBe(0);
    });

    await it('one after the other', async () => {
      const { ask, questions, said, settled } = chat();
      ask('q1');
      ask('q2', run('npm test'));
      expect(said.length).toBe(1);
      questions.hear('Ja.', 900);
      expect(said[said.length - 1]!.includes('npm test')).toBe(true);
      questions.hear('Nein.', 900);
      expect(settled.join()).toBe('q1: once,q2: no');
    });

    await it('only a tap allows the rest: it says so, shows it, and still takes a "nein"', async () => {
      const { ask, questions, said, shown, settled } = chat();
      ask('q1', view('delete', {}, `${CWD}/a.ts`));
      expect(said[0]).toBe('The agent wants to delete something. That only works with a tap.');
      expect(shown.join()).toBe('q1');
      expect(questions.hear('Ja.', 900)).toBe(true);
      expect(said[1]).toBe('That only works with a tap.');
      expect(settled.length).toBe(0);
      // Everything else is a message as before.
      expect(questions.hear('Was genau?', 900)).toBe(false);
      questions.hear('Nein.', 900);
      expect(settled.join()).toBe('q1: no');
    });

    await it('several of those are one sentence, and no word answers one of them', async () => {
      const { ask, questions, state, said, settled } = chat();
      state.quiet = false;
      for (const id of ['q1', 'q2', 'q3']) ask(id, view('delete', {}, `${CWD}/a.ts`));
      state.quiet = true;
      questions.next();
      questions.next();
      expect(said.join()).toBe('3 questions wait on the screen. That only works with a tap.');
      questions.hear('Nein.', 900);
      expect(settled.length).toBe(0);
    });

    await it('what is no permission question takes no answer at all', async () => {
      const { questions, said, settled } = chat();
      questions.tell('host', 'You confirm that in the window.');
      expect(said.join()).toBe('You confirm that in the window.');
      for (const word of ['Ja.', 'Nein.']) expect(questions.hear(word, 900)).toBe(true);
      expect(settled.length).toBe(0);
      questions.drop('host');
      expect(questions.hear('Ja.', 900)).toBe(false);
    });

    await it('told only: neither "ja" nor "nein" counts, also when the screen locks after the question', async () => {
      let mode: SpokenQuestionMode = 'answer';
      const { ask, questions, settled } = chat(() => mode);
      ask('q1');
      mode = 'tell';
      questions.hear('Ja.', 900);
      questions.hear('Nein.', 900);
      expect(settled.length).toBe(0);
      const silent = chat(() => null);
      silent.ask('q1');
      expect(silent.said.length).toBe(0);
      expect(silent.questions.hear('Ja.', 900)).toBe(false);
    });

    await it('answered on the screen: gone here too; the next conversation says again what waits', async () => {
      const { ask, questions, said } = chat();
      ask('q1');
      questions.drop('q1');
      expect(questions.hear('Ja.', 900)).toBe(false);
      ask('q2');
      questions.rest();
      expect(questions.hear('Ja.', 900)).toBe(false);
      questions.next();
      expect(said.length).toBe(3);
    });
  });

  await describe('a question of the host itself', async () => {
    const START = { text: 'May it start?', byVoice: true };

    await it('is answered by the rules of the others, with a yes or nothing', async () => {
      const { questions, said, lines, settled } = chat();
      questions.askHost('start 1', START);
      expect(said.join()).toBe('May it start?');
      lines[0]!.followed = true;
      expect(questions.hear('Ja.', 900)).toBe(false);
      questions.next();
      expect(questions.hear('Ja.', 900)).toBe(true);
      expect(settled.join()).toBe(`start 1: ${HOST_YES}`);
      const no = chat();
      no.questions.askHost('start 1', START);
      expect(no.questions.hear('Nein.', 900)).toBe(true);
      expect(no.settled.join()).toBe('start 1: null');
    });

    await it('takes no word when it needs a tap, or on a locked screen', async () => {
      const tap = chat();
      tap.questions.askHost('start 1', { text: 'That only works with a tap.', byVoice: false });
      const locked = chat(() => 'tell');
      locked.questions.askHost('start 1', START);
      expect(locked.said[0]).toBe('A question waits on the screen. That only works with a tap.');
      for (const { questions, settled } of [tap, locked]) {
        questions.hear('Ja.', 900);
        questions.hear('Nein.', 900);
        expect(settled.length).toBe(0);
      }
    });
  });

  await describe('a question of another session', async () => {
    const FROM: SpokenSession = { title: 'Greeting', folder: 'project' };
    const elsewhere = (asked: PermissionView, from: SpokenSession | null = FROM) => {
      const made = chat();
      made.questions.askFor('ses_a q1', { id: 'q1', view: asked }, CWD, from);
      return made;
    };

    await it('names the session in a sentence before the question, and the folder in it', async () => {
      const { questions, said, settled } = elsewhere(edit);
      expect(said[0]).toBe(
        'The session Greeting has a question. May this be changed there, in the folder project: greeting.ts in src?',
      );
      expect(questions.hear('Ja.', 900)).toBe(true);
      expect(settled.join()).toBe('ses_a q1: once');
      expect(
        speakQuestion(run('npm test'), CWD, FROM).text.endsWith('in the folder project: npm test?'),
      ).toBe(true);
    });

    await it('is allowed by the same words as one of its own, and by no more', async () => {
      const others: PermissionView[] = [
        view('delete', {}, `${CWD}/a.ts`),
        run('git push'),
        view('edit', {}, '/home/me/other/a.ts'),
        { ...edit, tool: 'mcp__notes__write' },
        { ...edit, foreign: true },
      ];
      for (const asked of others) {
        const { questions, said, settled } = elsewhere(asked);
        expect(said[0]).toBe('The session Greeting is waiting for you. That only works with a tap.');
        // The sentence does not say what waits, so a "nein" declines nothing either.
        expect(questions.hear('Ja.', 900)).toBe(true);
        expect(questions.hear('Nein.', 900)).toBe(true);
        expect(settled.length).toBe(0);
      }
    });

    await it('one that cannot be named, or on a locked screen, takes no answer', async () => {
      const { questions, said, settled } = elsewhere(edit, null);
      expect(said[0]).toBe('Another session is waiting for you. That only works with a tap.');
      questions.hear('Ja.', 900);
      expect(settled.length).toBe(0);
      const locked = chat(() => 'tell');
      locked.questions.askFor('ses_a q1', { id: 'q1', view: run('npm test') }, CWD, FROM);
      expect(locked.said[0]).toBe('The session Greeting is waiting for you. That only works with a tap.');
      locked.questions.hear('Ja.', 900);
      expect(locked.settled.length).toBe(0);
    });

    await it('counts only as the last thing said, and only once, like the others', async () => {
      const { questions, said, lines, settled } = elsewhere(edit);
      lines[0]!.followed = true;
      expect(questions.hear('Ja.', 900)).toBe(false);
      questions.next();
      expect(said[1]).toBe(said[0]);
      questions.hear('Ja.', 900);
      expect(questions.hear('Ja.', 900)).toBe(false);
      expect(settled.length).toBe(1);
    });

    await it('is open until it is answered, left to the screen, or only a tap is left', async () => {
      const { questions } = elsewhere(edit);
      expect(questions.open).toBe(true);
      questions.hear('Vielleicht.', 900);
      questions.hear('Weiß nicht.', 900);
      expect(questions.open).toBe(false);
      expect(elsewhere(edit, null).questions.open).toBe(false);
      expect(chat().questions.open).toBe(false);
    });
  });
}
