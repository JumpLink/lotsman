/** One sentence as a stream: the second request, the limits, whole samples (ADR 0069, point 4). */
import { describe, expect, it } from '@gjsify/unit';
import { firstToSpeak, PieceBuffer, SpeechRefused } from '@lotsman/core';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const limits = { secondAfterMs: 40, firstWithinMs: 400, nextWithinMs: 80 };

/** A request that says `name` after `ms` and then `more` pieces; notes when it is aborted. */
function scripted(plans: Array<{ ms: number; fail?: Error; after?: 'end' | 'hang' }>) {
  const aborted: number[] = [];
  let asked = 0;
  return {
    aborted,
    asked: () => asked,
    async *request(signal: AbortSignal): AsyncGenerator<Uint8Array> {
      const number = asked++;
      const plan = plans[number] ?? { ms: 10_000 };
      const stopped = new Promise<never>((_resolve, reject) =>
        signal.addEventListener('abort', () => {
          aborted.push(number);
          reject(new Error('aborted'));
        }),
      );
      stopped.catch(() => undefined);
      await Promise.race([sleep(plan.ms), stopped]);
      if (plan.fail) throw plan.fail;
      yield new Uint8Array([number, 0]);
      if (plan.after === 'hang') await stopped;
      yield new Uint8Array([number, 1]);
    },
  };
}

async function heard(pieces: AsyncIterable<Uint8Array>): Promise<string> {
  const out: string[] = [];
  try {
    for await (const piece of pieces) out.push([...piece].join(':'));
  } catch (error) {
    out.push((error as Error).message);
  }
  return out.join(' ');
}

export default async () => {
  await describe('firstToSpeak', async () => {
    const run = (script: ReturnType<typeof scripted>, signal = new AbortController().signal) =>
      heard(firstToSpeak((one) => script.request(one), { ...limits, signal }));

    await it('asks once when the answer comes in time', async () => {
      const script = scripted([{ ms: 1 }]);
      expect(await run(script)).toBe('0:0 0:1');
      await sleep(60);
      expect(script.asked()).toBe(1);
    });
    await it('asks once also when the sentence lasts longer than the wait for a second request', async () => {
      let asked = 0;
      const pieces = firstToSpeak(
        async function* () {
          asked++;
          for (let i = 0; i < 5; i++) {
            yield new Uint8Array([i, 0]);
            await sleep(25);
          }
        },
        { ...limits, signal: new AbortController().signal },
      );
      expect((await heard(pieces)).split(' ').length).toBe(5);
      expect(asked).toBe(1);
    });
    await it('asks again when it stays silent, and drops the one that is slower', async () => {
      const script = scripted([{ ms: 5_000 }, { ms: 1 }]);
      expect(await run(script)).toBe('1:0 1:1');
      expect(script.aborted.includes(0)).toBe(true);
    });
    await it('asks again at once after a failure, not after a refusal', async () => {
      const failed = scripted([{ ms: 1, fail: new Error('lost') }, { ms: 1 }]);
      expect(await run(failed)).toBe('1:0 1:1');
      const refused = scripted([{ ms: 1, fail: new SpeechRefused('no') }, { ms: 1 }]);
      expect(await run(refused)).toBe('no');
      expect(refused.asked()).toBe(1);
      const twice = scripted([
        { ms: 1, fail: new Error('lost') },
        { ms: 1, fail: new Error('lost again') },
      ]);
      expect(await run(twice)).toBe('lost again');
      expect(twice.asked()).toBe(2);
    });
    await it('gives up on silence, before the first sound and in the middle', async () => {
      const silent = scripted([]);
      expect((await run(silent)).includes('in time')).toBe(true);
      expect(silent.aborted.length).toBe(2);
      const cut = scripted([{ ms: 1, after: 'hang' }]);
      const text = await run(cut);
      expect(text.startsWith('0:0 ') && text.includes('in time')).toBe(true);
    });
    await it('ends both requests when it is stopped', async () => {
      const script = scripted([]);
      const controller = new AbortController();
      const running = run(script, controller.signal);
      await sleep(60);
      controller.abort();
      expect(await running).toBe('aborted');
      expect(script.aborted.sort().join()).toBe('0,1');
    });
    await it('does not ask again when it is stopped while the first request runs', async () => {
      const script = scripted([]);
      const controller = new AbortController();
      const running = run(script, controller.signal);
      await sleep(5);
      controller.abort();
      expect(await running).toBe('aborted');
      await sleep(60);
      expect(script.asked()).toBe(1);
    });
  });

  await describe('PieceBuffer', async () => {
    await it('reads ahead, hands out whole samples and the failure last', async () => {
      let read = 0;
      const buffer = new PieceBuffer(
        (async function* () {
          for (const piece of [[1, 2, 3], [4], [5, 6, 7]]) {
            read++;
            yield new Uint8Array(piece);
          }
          throw new Error('lost');
        })(),
      );
      await sleep(5);
      expect(read).toBe(3);
      const out: string[] = [];
      for (let piece = await buffer.next(); piece; piece = await buffer.next().catch(() => null))
        out.push([...piece].join());
      expect(out.join(' ')).toBe('1,2 3,4 5,6');
    });
  });
};
