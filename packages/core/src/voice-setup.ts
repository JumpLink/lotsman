/**
 * What reading aloud needs before it can speak — ADR 0010 stage 1, the "first use" half.
 *
 * A local voice is a download (Piper's German voice is tens of megabytes), so the engine says whether it
 * can speak now, must fetch a voice first, or cannot at all on this machine. **Lotsman owns the port,
 * the host owns the engine**, exactly like `Transcriber` for dictation: the widget is built against a
 * fake and the gjsify adapter is one object later.
 *
 * The sentences are here and not in the widget so they are tested without a display. Pure, no `gi://`.
 */

import { _, fmt } from './i18n.ts';
import { formatBytes } from './transcribe.ts';

export type VoiceAvailability =
  /** The engine can speak now. */
  | { readonly kind: 'ready' }
  /** A one-time download first. `bytes` is `null` when the size is not known. */
  | { readonly kind: 'needs-voice'; readonly voice: string; readonly bytes: number | null }
  /** This machine cannot speak, and `reason` says why in words a person can read. */
  | { readonly kind: 'unavailable'; readonly reason: string };

export interface VoiceProgress {
  readonly done: number;
  /** `null` when the size is not known. */
  readonly total: number | null;
}

export interface VoiceSetup {
  availability(): Promise<VoiceAvailability>;
  /** Fetch the voice `availability()` named. Rejects with an `AbortError` when `signal` aborts. */
  install(onProgress: (progress: VoiceProgress) => void, signal?: AbortSignal): Promise<void>;
}

/** The first-use dialog, as data: what the one-time download is and what it costs. */
export interface VoiceDownloadNotice {
  readonly heading: string;
  readonly body: string;
  readonly accept: string;
  readonly cancel: string;
}

export function voiceDownloadNotice(bytes: number | null): VoiceDownloadNotice {
  const size = formatBytes(bytes);
  return {
    heading: _('Download the voice?'),
    body: size
      ? fmt(
          _(
            'Reading aloud needs a voice that runs on this computer. It is downloaded once ({size}) and nothing you read leaves the machine.',
          ),
          { size },
        )
      : _(
          'Reading aloud needs a voice that runs on this computer. It is downloaded once and nothing you read leaves the machine.',
        ),
    accept: _('Download'),
    cancel: _('Not now'),
  };
}

/** The progress line while the voice downloads: a share when the total is known, else the amount so far. */
export function voiceProgressText(progress: VoiceProgress): string {
  const done = formatBytes(progress.done) ?? '0 MB';
  const total = formatBytes(progress.total);
  return total ? fmt(_('{done} of {total}'), { done, total }) : done;
}

/** 0..1 for a progress bar, or `null` while the total is unknown (the bar pulses). */
export function voiceProgressFraction(progress: VoiceProgress): number | null {
  if (progress.total === null || progress.total <= 0) return null;
  return Math.min(1, Math.max(0, progress.done / progress.total));
}

export const voiceDownloadingHeading = () => _('Downloading the voice…');
export const voiceDownloadFailed = (message: string) =>
  fmt(_('The voice could not be downloaded: {message}'), { message });

/** The toggle's tooltip when reading aloud cannot be offered, with the reason. */
export function voiceUnavailableTooltip(reason: string): string {
  return fmt(_('Reading aloud is not available here: {reason}'), { reason });
}

/** Whether a toggle that is switched on may be switched on at all. Never prompts: it only reads. */
export function voiceUsableNow(availability: VoiceAvailability): boolean {
  return availability.kind === 'ready';
}

/** What the surface must draw while a voice downloads. `open` shows a cancelable progress, `close` removes it. */
export interface VoiceProgressView {
  open(cancel: () => void): void;
  update(progress: VoiceProgress): void;
  close(): void;
}

export interface VoiceGateOptions {
  /** Absent: the engine needs nothing, every request is granted. */
  readonly setup?: VoiceSetup | undefined;
  /** The one-time download question. `true` means download. */
  readonly confirm: (notice: VoiceDownloadNotice) => Promise<boolean>;
  readonly progress: VoiceProgressView;
  /** The toggle's final state after a request — what the surface should show and the engine should do. */
  readonly onChange: (on: boolean) => void;
  readonly onNotice: (message: string) => void;
}

/**
 * The decision behind the Read aloud toggle: switching on is only granted when the voice exists, after
 * one explained, cancelable download. Pure; the widget supplies the dialogs.
 */
export class VoiceGate {
  readonly #opts: VoiceGateOptions;
  #availability: VoiceAvailability;
  #abort: AbortController | null = null;

  constructor(opts: VoiceGateOptions) {
    this.#opts = opts;
    this.#availability = opts.setup ? { kind: 'unavailable', reason: '' } : { kind: 'ready' };
  }

  get availability(): VoiceAvailability {
    return this.#availability;
  }

  get installing(): boolean {
    return this.#abort !== null;
  }

  /** Ask the engine; never downloads. A throwing engine counts as unavailable. */
  async refresh(): Promise<VoiceAvailability> {
    const setup = this.#opts.setup;
    if (!setup) return this.#availability;
    try {
      this.#availability = await setup.availability();
    } catch (error) {
      this.#availability = {
        kind: 'unavailable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    return this.#availability;
  }

  async request(on: boolean): Promise<void> {
    if (!on) {
      this.#abort?.abort();
      this.#opts.onChange(false);
      return;
    }
    if (!this.#opts.setup) return this.#opts.onChange(true);
    if (this.#abort) return;
    const availability = await this.refresh();
    if (availability.kind === 'ready') return this.#opts.onChange(true);
    if (availability.kind === 'unavailable') return this.#opts.onChange(false);
    if (!(await this.#opts.confirm(voiceDownloadNotice(availability.bytes))))
      return this.#opts.onChange(false);
    await this.#install();
  }

  /**
   * The voice a hands-free conversation answers with: the same explained, cancelable download as the
   * toggle, but **the toggle is not touched** (it stays the choice for typed chats). Resolves `true`
   * when the voice is ready afterwards; a refusal, a failure or no voice on this machine is `false`.
   */
  async ensure(): Promise<boolean> {
    const setup = this.#opts.setup;
    if (!setup) return true;
    if (this.#abort) return false;
    const availability = await this.refresh();
    if (availability.kind === 'ready') return true;
    if (availability.kind === 'unavailable') return false;
    if (!(await this.#opts.confirm(voiceDownloadNotice(availability.bytes)))) return false;
    return this.#install(false);
  }

  async #install(notify = true): Promise<boolean> {
    const setup = this.#opts.setup;
    if (!setup) {
      if (notify) this.#opts.onChange(true);
      return true;
    }
    const abort = new AbortController();
    this.#abort = abort;
    this.#opts.progress.open(() => abort.abort());
    let ok = false;
    try {
      await setup.install((p) => this.#opts.progress.update(p), abort.signal);
      ok = !abort.signal.aborted;
      if (ok) this.#availability = { kind: 'ready' };
    } catch (error) {
      if (!abort.signal.aborted) {
        this.#opts.onNotice(voiceDownloadFailed(error instanceof Error ? error.message : String(error)));
      }
    }
    // The progress goes down before the verdict is applied, so the toggle never moves under a dialog.
    this.#abort = null;
    this.#opts.progress.close();
    if (notify) this.#opts.onChange(ok);
    return ok;
  }
}
