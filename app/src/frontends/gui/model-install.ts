/**
 * Fetching a speech model so that a failure has a reason.
 *
 * `@gjsify/speech-recognition` fetches and checks the files, and hands a failure over as an error for
 * the log. The person needs a sentence, in their language. So the requests are watched on their way
 * through, and what went wrong is named by what was observed (the request threw, the status, the
 * declared size, the error code), never by an error's wording.
 *
 * No `gi://` here: the install and `fetch` are handed in.
 */
import type { SpeechRecognitionInstallOptions } from '@gjsify/speech-recognition';

import { _, fmt } from '../../i18n.ts';

export type FetchLike = NonNullable<SpeechRecognitionInstallOptions['fetchImpl']>;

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

export interface FetchedFile {
  readonly url: string;
  readonly bytes: number;
}

type Seen = 'nothing' | 'threw' | 'answered' | 'other-size' | { readonly status: number };

/**
 * `inner`, remembering what the last request came to, so a failure of the download around it can
 * be named. A full answer (200) declaring another size than the manifest's is the changed file.
 */
function watchFetch(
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

/** A download's progress as the ports want it: the part that has arrived, 0 to 1. */
export type Progress = (fraction: number) => void;

/** What gjsify's `install()` takes besides the languages. It resolves `false` after `onError`, and after an abort. */
export type InstallHooks = Pick<
  SpeechRecognitionInstallOptions,
  'fetchImpl' | 'onError' | 'onProgress' | 'signal'
>;

/**
 * `install` for the model made of `files`, with a reason when it fails: rejects with
 * {@link ModelInstallError}, and with the abort itself after one, which nobody is shown.
 *
 * gjsify joins a second call to a running download only when both bring the same `fetch`. So calls
 * that overlap share one watch, and the next download starts with a fresh one.
 */
export function explainedInstall(
  files: readonly FetchedFile[],
  fetchImpl: FetchLike,
  install: (hooks: InstallHooks) => Promise<boolean>,
): (signal?: AbortSignal, onProgress?: Progress) => Promise<boolean> {
  let shared: { readonly watch: ReturnType<typeof watchFetch>; calls: number } | null = null;
  return async (signal, onProgress) => {
    const mine = (shared ??= { watch: watchFetch(fetchImpl, files), calls: 0 });
    mine.calls++;
    let failed: { readonly error: unknown } | undefined;
    const onError = (error: unknown): void => void (failed = { error });
    try {
      const cached = await install({
        fetchImpl: mine.watch.fetch,
        onError,
        ...(signal ? { signal } : {}),
        ...(onProgress
          ? // A total of 0 (unknown) says nothing.
            { onProgress: ({ received, total }) => void (total > 0 && onProgress(received / total)) }
          : {}),
      });
      if (cached) return true;
      signal?.throwIfAborted();
      if (!failed) return false;
      const { error } = failed;
      // The call this one had joined was aborted.
      if ((error as { name?: unknown } | null)?.name === 'AbortError') throw error;
      throw new ModelInstallError(
        mine.watch.failure(error),
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      if (--mine.calls === 0) shared = null;
    }
  };
}
