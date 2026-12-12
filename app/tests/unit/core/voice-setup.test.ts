/**
 * Reading aloud's first use: the download question, progress, cancel, and the filtering of what is
 * spoken. Everything runs against recording fakes; nothing here may make a sound.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  readAloud,
  sentenceChunker,
  speakableText,
  VoiceGate,
  voiceDownloadNotice,
  voiceProgressFraction,
  voiceProgressText,
  type SpeechEngine,
  type VoiceAvailability,
  type VoiceProgress,
  type VoiceSetup,
} from '@lotsman/core';

function same(actual: unknown, expected: unknown): void {
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

const FILTER = { dropInlineCode: true, dropPaths: true } as const;

function stream(text: string, size: number): string[] {
  const chunker = sentenceChunker(FILTER);
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(...chunker.feed(text.slice(i, i + size)));
  out.push(...chunker.flush());
  return out;
}

function recordingEngine() {
  const spoken: string[] = [];
  let cancels = 0;
  const engine: SpeechEngine = {
    utterance: (text) => ({ text }),
    synthesis: {
      speak: (u) => void spoken.push(u.text),
      cancel: () => void cancels++,
      speaking: false,
    },
  };
  return { engine, spoken, cancels: () => cancels };
}

class FakeSetup implements VoiceSetup {
  installs = 0;
  constructor(
    public state: VoiceAvailability,
    private readonly steps: VoiceProgress[] = [],
    private readonly fail = false,
  ) {}
  async availability() {
    return this.state;
  }
  async install(onProgress: (p: VoiceProgress) => void, signal?: AbortSignal): Promise<void> {
    this.installs++;
    for (const step of this.steps) {
      if (signal?.aborted) throw new Error('aborted');
      onProgress(step);
    }
    if (this.fail) throw new Error('offline');
    this.state = { kind: 'ready' };
  }
}

function gate(setup: VoiceSetup | undefined, answer: boolean) {
  const log: string[] = [];
  const notices: string[] = [];
  const asked: string[] = [];
  let cancel: (() => void) | null = null;
  const g = new VoiceGate({
    setup,
    confirm: async (notice) => {
      asked.push(notice.body);
      return answer;
    },
    progress: {
      open: (c) => {
        cancel = c;
        log.push('open');
      },
      update: (p) => log.push(`update:${p.done}`),
      close: () => log.push('close'),
    },
    onChange: (on) => log.push(`change:${on}`),
    onNotice: (m) => notices.push(m),
  });
  return { g, log, notices, asked, cancel: () => cancel?.() };
}

export default async () => {
  await describe('what is spoken', async () => {
    await it('drops inline code and paths, keeps the words around them', async () => {
      same(
        speakableText('Ich habe `npm test` in src/app/main.ts geändert.', FILTER),
        'Ich habe in geändert.',
      );
      same(speakableText('Siehe /etc/hosts und ~/notes/a.md:12 dazu.', FILTER), 'Siehe und dazu.');
    });

    await it('drops URLs by default and keeps a plain word with a slash', async () => {
      same(speakableText('Mehr unter https://example.org/x dazu.', FILTER), 'Mehr unter dazu.');
      same(speakableText('Das ist ein Ja/Nein Feld.', FILTER), 'Das ist ein Ja/Nein Feld.');
    });

    await it('keeps inline code and paths when the options are off', async () => {
      same(speakableText('Nimm `foo` in a/b.ts.'), 'Nimm foo in a/b.ts.');
    });

    await it('skips tool lines and code blocks', async () => {
      same(speakableText('Read file — completed\n\n```sh\nrm x\n```\n\nFertig.', FILTER), 'Fertig.');
    });

    await it('streams to the same sentences however the text is cut', async () => {
      const text = 'Ich habe `foo()` und src/a.ts geprüft. Danach lief alles.\n\n```ts\nx.y();\n```\n\nEnde.';
      const expected = ['Ich habe und geprüft.', 'Danach lief alles.', 'Ende.'];
      for (const size of [1, 2, 5, 1000]) same(stream(text, size), expected);
    });
  });

  await describe('stop semantics', async () => {
    await it('stop cancels the queue and drops the half sentence', async () => {
      const { engine, spoken, cancels } = recordingEngine();
      const aloud = readAloud({ engine, ...FILTER });
      aloud.setEnabled(true);
      aloud.feed('Erster Satz. Zweiter ohne');
      aloud.stop();
      aloud.feed(' Ende. Neu.');
      aloud.end();
      expect(cancels()).toBe(1);
      same(spoken, ['Erster Satz.', 'Ende.', 'Neu.']);
    });

    await it('stop without speech does not cancel a shared engine', async () => {
      const { engine, cancels } = recordingEngine();
      const aloud = readAloud({ engine });
      aloud.setEnabled(true);
      aloud.stop();
      expect(cancels()).toBe(0);
    });
  });

  await describe('the first-use notice', async () => {
    await it('names the size, or leaves it out when unknown', async () => {
      expect(voiceDownloadNotice(67_000_000).body.includes('67 MB')).toBe(true);
      expect(voiceDownloadNotice(null).body.includes('MB')).toBe(false);
    });

    await it('formats progress', async () => {
      expect(voiceProgressText({ done: 10_000_000, total: 67_000_000 })).toBe('10 MB of 67 MB');
      expect(voiceProgressFraction({ done: 33_500_000, total: 67_000_000 })).toBe(0.5);
      expect(voiceProgressFraction({ done: 1, total: null })).toBe(null);
    });
  });

  await describe('VoiceGate', async () => {
    await it('turns on at once when the engine needs nothing', async () => {
      const t = gate(undefined, false);
      await t.g.request(true);
      same(t.log, ['change:true']);
    });

    await it('turns on without asking when the voice is ready', async () => {
      const t = gate(new FakeSetup({ kind: 'ready' }), false);
      await t.g.request(true);
      same(t.log, ['change:true']);
      expect(t.asked.length).toBe(0);
    });

    await it('asks once, shows progress, then turns on', async () => {
      const setup = new FakeSetup({ kind: 'needs-voice', voice: 'v', bytes: 67_000_000 }, [
        { done: 1, total: 2 },
        { done: 2, total: 2 },
      ]);
      const t = gate(setup, true);
      await t.g.request(true);
      same(t.log, ['open', 'update:1', 'update:2', 'close', 'change:true']);
      expect(t.asked.length).toBe(1);
      expect(t.asked[0]!.includes('67 MB')).toBe(true);
      await t.g.request(true);
      expect(setup.installs).toBe(1);
    });

    await it('stays off and downloads nothing when the person declines', async () => {
      const setup = new FakeSetup({ kind: 'needs-voice', voice: 'v', bytes: null });
      const t = gate(setup, false);
      await t.g.request(true);
      same(t.log, ['change:false']);
      expect(setup.installs).toBe(0);
    });

    await it('stays off when unavailable', async () => {
      const t = gate(new FakeSetup({ kind: 'unavailable', reason: 'no backend' }), true);
      await t.g.request(true);
      same(t.log, ['change:false']);
      expect(t.asked.length).toBe(0);
    });

    await it('cancelling the download leaves it off, without a failure notice', async () => {
      const setup = new FakeSetup({ kind: 'needs-voice', voice: 'v', bytes: 1 }, [{ done: 1, total: 2 }]);
      const t = gate(setup, true);
      const original = setup.install.bind(setup);
      setup.install = async (onProgress, signal) => {
        t.cancel();
        return original(onProgress, signal);
      };
      await t.g.request(true);
      expect(t.log[t.log.length - 1]).toBe('change:false');
      expect(t.notices.length).toBe(0);
    });

    await it('reports a failed download and stays off', async () => {
      const setup = new FakeSetup({ kind: 'needs-voice', voice: 'v', bytes: 1 }, [], true);
      const t = gate(setup, true);
      await t.g.request(true);
      expect(t.notices.length).toBe(1);
      expect(t.log[t.log.length - 1]).toBe('change:false');
      expect(t.log.includes('close')).toBe(true);
    });

    await it('ensure downloads once for a conversation and leaves the toggle alone', async () => {
      const setup = new FakeSetup({ kind: 'needs-voice', voice: 'v', bytes: 1 }, [{ done: 1, total: 1 }]);
      const t = gate(setup, true);
      expect(await t.g.ensure()).toBe(true);
      expect(t.asked.length).toBe(1);
      expect(t.log.some((l) => l.startsWith('change:'))).toBe(false);
      expect(await t.g.ensure()).toBe(true);
      expect(t.asked.length).toBe(1);
    });

    await it('ensure is false when the download is declined or the voice cannot exist', async () => {
      const declined = gate(new FakeSetup({ kind: 'needs-voice', voice: 'v', bytes: 1 }), false);
      expect(await declined.g.ensure()).toBe(false);
      const none = gate(new FakeSetup({ kind: 'unavailable', reason: 'no backend' }), true);
      expect(await none.g.ensure()).toBe(false);
      expect(await gate(undefined, true).g.ensure()).toBe(true);
    });

    await it('treats a throwing engine as unavailable', async () => {
      const setup = new FakeSetup({ kind: 'ready' });
      setup.availability = async () => {
        throw new Error('boom');
      };
      const t = gate(setup, true);
      await t.g.request(true);
      same(t.log, ['change:false']);
    });
  });
};
