/**
 * The reason a speech model's failed download gives. gjsify's `install` and `fetch` are fakes:
 * nothing is fetched, nothing is written.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  explainedInstall,
  installFailureText,
  ModelInstallError,
  type FetchLike,
  type InstallFailure,
  type InstallHooks,
} from '../../../src/frontends/gui/model-install.ts';

const URL = 'https://models.example/encoder.onnx';
const FILES = [{ url: URL, bytes: 1000 }];

function answer(status: number, length: string | null = null): FetchLike {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name === 'content-length' ? length : null) },
    arrayBuffer: async () => new ArrayBuffer(0),
  });
}

/** gjsify's `install`: one request for the model's file, then cached, or `false` with `error` as the reason. */
function gjsify(error?: unknown): (hooks: InstallHooks) => Promise<boolean> {
  return async ({ fetchImpl, onError }) => {
    try {
      await fetchImpl!(URL, {});
      if (error !== undefined) throw error;
      return true;
    } catch (reason) {
      onError?.(reason);
      return false;
    }
  };
}

async function failureOf(
  run: Promise<boolean>,
): Promise<InstallFailure | 'cached' | 'false' | 'not-explained'> {
  try {
    return (await run) ? 'cached' : 'false';
  } catch (error) {
    return error instanceof ModelInstallError ? error.failure : 'not-explained';
  }
}

const failure = (fetchImpl: FetchLike, error?: unknown) =>
  failureOf(explainedInstall(FILES, fetchImpl, gjsify(error))());

export default async () => {
  await describe('model install: the reason of a failure', async () => {
    await it('resolves when the model is cached, and reports progress as a fraction', async () => {
      const fractions: number[] = [];
      const install = explainedInstall(FILES, answer(200, '1000'), async ({ onProgress }) => {
        onProgress?.({ modelId: 'fake', received: 0, total: 0 });
        onProgress?.({ modelId: 'fake', received: 250, total: 1000 });
        return true;
      });
      expect(await failureOf(install(undefined, (f) => void fractions.push(f)))).toBe('cached');
      expect(fractions).toStrictEqual([0.25]);
    });

    await it("names a file whose declared size is not the manifest's as changed", async () => {
      const refused = new Error('refused: declares 1031 bytes, the manifest says 1000');
      expect(await failure(answer(200, '1031'), refused)).toStrictEqual({ kind: 'changed' });
    });

    await it('names an error status, and a request that never got an answer', async () => {
      expect(await failure(answer(503), new Error('HTTP 503'))).toStrictEqual({ kind: 'http', status: 503 });
      const offline: FetchLike = async () => {
        throw new TypeError('network');
      };
      expect(await failure(offline)).toStrictEqual({ kind: 'unreachable' });
    });

    await it('names a full disk by its code, whatever the request came to', async () => {
      const full = Object.assign(new Error('write'), { code: 'ENOSPC' });
      expect(await failure(answer(200, '1000'), full)).toStrictEqual({ kind: 'disk-full' });
    });

    await it('claims nothing it did not see: a failure after a fitting answer stays unnamed', async () => {
      const digest = new Error('sha256 mismatch');
      expect(await failure(answer(200, '1000'), digest)).toStrictEqual({ kind: 'other' });
      // A resumed download (206) carries the rest's length, not the file's: not a changed file.
      expect(await failure(answer(206, '400'), digest)).toStrictEqual({ kind: 'other' });
    });

    await it('answers `false` where gjsify gives no reason: no model for this machine', async () => {
      expect(await failureOf(explainedInstall(FILES, answer(200), async () => false)())).toBe('false');
    });

    await it("keeps gjsify's words for the log", async () => {
      try {
        await explainedInstall(FILES, answer(503), gjsify(new Error('HTTP 503 from models.example')))();
        expect('resolved').toBe('rejected');
      } catch (error) {
        expect((error as ModelInstallError).detail).toBe('HTTP 503 from models.example');
      }
    });

    await it('passes an abort on as an abort, for the one who aborted and for who had joined', async () => {
      const nameOf = async (run: Promise<boolean>): Promise<string> => {
        try {
          return String(await run);
        } catch (error) {
          return (error as Error).name;
        }
      };
      const controller = new AbortController();
      controller.abort();
      // gjsify says nothing of an abort to the one who aborted.
      expect(await nameOf(explainedInstall(FILES, answer(200), async () => false)(controller.signal))).toBe(
        'AbortError',
      );
      const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' });
      expect(await nameOf(explainedInstall(FILES, answer(200), gjsify(aborted))())).toBe('AbortError');
    });

    await it('gives overlapping calls the same fetch, so gjsify joins them, and both the reason', async () => {
      const seen: unknown[] = [];
      const refused = gjsify(new Error('HTTP 503'));
      const install = explainedInstall(FILES, answer(503), async (hooks) => {
        seen.push(hooks.fetchImpl);
        return refused(hooks);
      });
      const [first, second] = await Promise.all([failureOf(install()), failureOf(install())]);
      expect([first, second]).toStrictEqual([
        { kind: 'http', status: 503 },
        { kind: 'http', status: 503 },
      ]);
      expect(seen[0] === seen[1]).toBe(true);
    });

    await it('does not blame a new failure on what the download before it saw', async () => {
      let attempt = 0;
      const refused = gjsify(new Error('HTTP 503'));
      const install = explainedInstall(FILES, answer(503), async (hooks) => {
        if (++attempt === 1) return refused(hooks);
        // Fails before it asks the server.
        hooks.onError?.(Object.assign(new Error('mkdir'), { code: 'EACCES' }));
        return false;
      });
      expect(await failureOf(install())).toStrictEqual({ kind: 'http', status: 503 });
      expect(await failureOf(install())).toStrictEqual({ kind: 'other' });
    });

    await it('has a sentence for every failure, and the status in the one that has one', async () => {
      const kinds: InstallFailure[] = [
        { kind: 'unreachable' },
        { kind: 'http', status: 503 },
        { kind: 'changed' },
        { kind: 'disk-full' },
        { kind: 'other' },
      ];
      const texts = kinds.map(installFailureText);
      expect(new Set(texts).size).toBe(kinds.length);
      expect(texts[1]?.includes('503')).toBe(true);
    });
  });
};
