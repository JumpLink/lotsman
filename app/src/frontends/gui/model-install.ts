/**
 * Fetching a speech model so that a failure has a reason.
 *
 * `@gjsify/speech-recognition` answers a failed download with a bare `false`, which left the line
 * under the composer at "could not be installed". On 14 Dec 2026 the model's host replaced a file
 * on the branch the manifest fetched from; every first download was refused for its size, and
 * nothing said so. This module runs the download through `@gjsify/model-store` itself, from the
 * commit the manifest's digests were measured at, and names what went wrong by what was observed
 * (the request threw, the status, the declared size, the error code), never by an error's wording.
 *
 * No `gi://` here: the store and `fetch` are handed in.
 */
import type { FetchLike } from '@gjsify/model-store';

import { _, fmt } from '../../i18n.ts';

export type InstallFailure =
  | { readonly kind: 'unreachable' }
  | { readonly kind: 'http'; readonly status: number }
  /** The server's file is not the one this version can verify. */
  | { readonly kind: 'changed' }
  | { readonly kind: 'disk-full' }
  | { readonly kind: 'other' };

/** A download that failed, with what was observed and the downloader's own words for the log. */
export class ModelInstallError extends Error {
  override readonly name = 'ModelInstallError';
  constructor(
    readonly failure: InstallFailure,
    readonly detail: string,
  ) {
    super(detail);
  }
}

/** The sentence for the person. Core puts "Dictation failed: " in front of it. */
export function installFailureText(failure: InstallFailure): string {
  switch (failure.kind) {
    case 'unreachable':
      return _('The speech model could not be downloaded: the server could not be reached.');
    case 'http':
      return fmt(_('The speech model could not be downloaded: the server answered with error {status}.'), {
        status: String(failure.status),
      });
    case 'changed':
      return _('The speech model on the server has changed and no longer fits this version. Update the app.');
    case 'disk-full':
      return _('There is not enough free space for the speech model.');
    case 'other':
      return _('The speech model could not be installed.');
  }
}

/**
 * The Hugging Face commits the manifest's sizes and digests were measured at. A branch can be
 * rewritten under a digest, a commit cannot.
 */
const PINNED_REVISIONS: Readonly<Record<string, string>> = {
  'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8': 'ed5d745623472f97cfc2e6c2916ee248798fc5a8',
  'csukuangfj/sherpa-onnx-streaming-zipformer-de-kroko-2025-08-06':
    '887db3d083240198c2d2b99fb66cfcfe6948ced8',
};

const HF_BRANCH_URL = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/main\/(.+)$/;

/** `…/resolve/main/…` of a repository pinned above becomes `…/resolve/<commit>/…`; anything else stays. */
export function pinModelUrl(url: string): string {
  const match = HF_BRANCH_URL.exec(url);
  const revision = match ? PINNED_REVISIONS[match[1]!] : undefined;
  return match && revision ? `https://huggingface.co/${match[1]}/resolve/${revision}/${match[2]}` : url;
}

export interface FetchedFile {
  readonly url: string;
  readonly bytes: number;
}

export interface FetchedModel {
  readonly id: string;
  readonly files: readonly FetchedFile[];
}

/** The same entry, fetched from the pinned commits. */
export function pinModel<M extends FetchedModel>(model: M): M {
  return { ...model, files: model.files.map((file) => ({ ...file, url: pinModelUrl(file.url) })) };
}

type Seen = 'nothing' | 'threw' | 'answered' | 'other-size' | { readonly status: number };

/**
 * `inner`, remembering what the last request came to, so a failure of the download around it can
 * be named. A full answer (200) declaring another size than the manifest's is the changed file.
 */
export function watchFetch(
  inner: FetchLike,
  files: readonly FetchedFile[],
): { readonly fetch: FetchLike; failure(error: unknown): InstallFailure } {
  const sizes = new Map(files.map((file) => [file.url, file.bytes]));
  let seen: Seen = 'nothing';
  return {
    fetch: async (url, init) => {
      try {
        const response = await inner(url, init);
        const declared = response.headers.get('content-length');
        const expected = sizes.get(url);
        if (response.status === 200 && declared !== null && expected !== undefined) {
          seen = Number(declared) === expected ? 'answered' : 'other-size';
        } else {
          // 416 is the downloader's own business: a finished partial file, checked or started over.
          seen = response.ok || response.status === 416 ? 'answered' : { status: response.status };
        }
        return response;
      } catch (error) {
        seen = 'threw';
        throw error;
      }
    },
    failure(error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOSPC') return { kind: 'disk-full' };
      if (seen === 'threw') return { kind: 'unreachable' };
      if (seen === 'other-size') return { kind: 'changed' };
      if (typeof seen === 'object') return { kind: 'http', status: seen.status };
      return { kind: 'other' };
    },
  };
}

/** What `installModel` needs of a `ModelStore`. */
export interface ModelInstaller {
  install(
    id: string,
    options: {
      signal?: AbortSignal;
      fetch?: FetchLike;
      monitor?: (monitor: EventTarget) => void;
    },
  ): Promise<unknown>;
}

/**
 * Fetch `model` into the store's cache. Rejects with {@link ModelInstallError}; an abort rejects
 * with whatever the store threw for it, which nobody is shown.
 */
export async function installModel(
  store: ModelInstaller,
  model: FetchedModel,
  fetchImpl: FetchLike,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  const watch = watchFetch(fetchImpl, model.files);
  try {
    await store.install(model.id, {
      fetch: watch.fetch,
      ...(signal ? { signal } : {}),
      ...(onProgress
        ? {
            monitor: (monitor: EventTarget) =>
              monitor.addEventListener('downloadprogress', (event) => {
                const { receivedBytes, totalBytes } = event as unknown as {
                  receivedBytes: number;
                  totalBytes: number;
                };
                if (totalBytes > 0) onProgress(receivedBytes / totalBytes);
              }),
          }
        : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ModelInstallError(watch.failure(error), error instanceof Error ? error.message : String(error));
  }
}
