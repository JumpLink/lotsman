/**
 * A speech model's download, and the reason a failed one gives. The store and `fetch` are fakes:
 * nothing is fetched, nothing is written.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  installFailureText,
  installModel,
  ModelInstallError,
  pinModel,
  pinModelUrl,
  type InstallFailure,
  type ModelInstaller,
} from '../../../src/frontends/gui/model-install.ts';

const URL = 'https://models.example/encoder.onnx';
const MODEL = { id: 'fake-model', files: [{ url: URL, bytes: 1000 }] };

type Fetch = Parameters<typeof installModel>[2];

function answer(status: number, length: string | null = null): Fetch {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name === 'content-length' ? length : null) },
    arrayBuffer: async () => new ArrayBuffer(0),
  });
}

/** A store that makes one request for the model's file and then fails with `error`, or succeeds. */
function store(error?: unknown): ModelInstaller & { monitored: boolean } {
  const self = {
    monitored: false,
    async install(_id: string, options: Parameters<ModelInstaller['install']>[1]) {
      if (options.monitor) {
        const target = new EventTarget();
        options.monitor(target);
        self.monitored = true;
        target.dispatchEvent(
          Object.assign(new Event('downloadprogress'), { receivedBytes: 250, totalBytes: 1000 }),
        );
      }
      await options.fetch?.(URL, {});
      if (error !== undefined) throw error;
    },
  };
  return self;
}

async function failureOf(run: Promise<void>): Promise<InstallFailure | 'none' | 'not-explained'> {
  try {
    await run;
    return 'none';
  } catch (error) {
    return error instanceof ModelInstallError ? error.failure : 'not-explained';
  }
}

export default async () => {
  await describe('model install: pinned revisions', async () => {
    await it('fetches a known repository from its commit and leaves every other URL alone', async () => {
      expect(
        pinModelUrl(
          'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/main/encoder.int8.onnx',
        ),
      ).toBe(
        'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/encoder.int8.onnx',
      );
      const unknown = 'https://huggingface.co/someone/some-model/resolve/main/model.onnx';
      expect(pinModelUrl(unknown)).toBe(unknown);
      // Already a commit, as a fixed manifest will say it: nothing to do.
      const pinned =
        'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/0123456789abcdef0123456789abcdef01234567/tokens.txt';
      expect(pinModelUrl(pinned)).toBe(pinned);
      expect(pinModelUrl(URL)).toBe(URL);
    });

    await it('pins every file of an entry and keeps its other fields', async () => {
      const entry = {
        id: 'zipformer',
        license: 'x',
        files: [
          {
            url: 'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-de-kroko-2025-08-06/resolve/main/tokens.txt',
            bytes: 5,
            sha256: 'abc',
          },
        ],
      };
      const pinned = pinModel(entry);
      expect(pinned.license).toBe('x');
      expect(pinned.files[0]?.sha256).toBe('abc');
      expect(pinned.files[0]?.url.includes('/resolve/887db3d083240198c2d2b99fb66cfcfe6948ced8/')).toBe(true);
    });
  });

  await describe('model install: the reason of a failure', async () => {
    await it('resolves when the store does, and reports progress as a fraction', async () => {
      const fractions: number[] = [];
      const fake = store();
      const run = installModel(fake, MODEL, answer(200, '1000'), undefined, (f) => void fractions.push(f));
      expect(await failureOf(run)).toBe('none');
      expect(fractions).toStrictEqual([0.25]);
    });

    await it("names a file whose declared size is not the manifest's as changed", async () => {
      const refused = new Error(
        'Downloading fake-model refused: declares 1031 bytes, the manifest says 1000',
      );
      const failure = await failureOf(installModel(store(refused), MODEL, answer(200, '1031')));
      expect(failure).toStrictEqual({ kind: 'changed' });
    });

    await it('names an error status, and a request that never got an answer', async () => {
      const failed = new Error('HTTP 503');
      expect(await failureOf(installModel(store(failed), MODEL, answer(503)))).toStrictEqual({
        kind: 'http',
        status: 503,
      });
      const offline: Fetch = async () => {
        throw new TypeError('network');
      };
      expect(await failureOf(installModel(store(), MODEL, offline))).toStrictEqual({ kind: 'unreachable' });
    });

    await it('names a full disk by its code, whatever the request came to', async () => {
      const full = Object.assign(new Error('write'), { code: 'ENOSPC' });
      expect(await failureOf(installModel(store(full), MODEL, answer(200, '1000')))).toStrictEqual({
        kind: 'disk-full',
      });
    });

    await it('claims nothing it did not see: a failure after a fitting answer stays unnamed', async () => {
      const digest = new Error('sha256 mismatch');
      expect(await failureOf(installModel(store(digest), MODEL, answer(200, '1000')))).toStrictEqual({
        kind: 'other',
      });
      // A resumed download (206) carries the rest's length, not the file's: not a changed file.
      expect(await failureOf(installModel(store(digest), MODEL, answer(206, '400')))).toStrictEqual({
        kind: 'other',
      });
    });

    await it("keeps the downloader's words for the log", async () => {
      try {
        await installModel(store(new Error('HTTP 503 from models.example')), MODEL, answer(503));
        expect('resolved').toBe('rejected');
      } catch (error) {
        expect((error as ModelInstallError).detail).toBe('HTTP 503 from models.example');
      }
    });

    await it('passes an abort through unexplained', async () => {
      const controller = new AbortController();
      controller.abort();
      const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' });
      const run = installModel(store(aborted), MODEL, answer(200, '1000'), controller.signal);
      expect(await failureOf(run)).toBe('not-explained');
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
