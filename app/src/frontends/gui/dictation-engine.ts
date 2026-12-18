/**
 * `frontends/gui/dictation-engine.ts` — the real push-to-talk engine: `@gjsify/speech-recognition` as a
 * `Transcriber` and `@gjsify/media-capture` as a `Recorder` (ADR 0010 stage 2).
 *
 * **The gjsify packages sit behind two small interfaces** (`RecognitionApi`, `MicrophoneApi`), loaded
 * lazily by `loadGjsify`. The adapter's mapping (model states to `RecognitionAvailability`, PCM bytes to
 * `Float32Array`, the sample-rate check) is then testable on Node and GJS with fakes, with no model, no
 * microphone and no native typelib. A host without the sherpa backend or model gets a clean
 * "unavailable" carrying the reason. GStreamer is NOT covered by that: the bundler hoists the
 * `@gjsify/media-capture` import to the top of the bundle, so the GUI needs the `Gst` and `GstApp`
 * typelibs to start at all (a hard runtime dependency, declared in `gjsify.ship` and CI).
 */

import type {
  ConversationEngine,
  EchoCancel,
  PcmAudio,
  PcmSource,
  Recorder,
  RecognitionAvailability,
  StreamingRecognizer,
  Transcriber,
  UtteranceRefiner,
} from '@lotsman/core';

import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { _, fmt } from '../../i18n.ts';
import { syntheticAudio, unavailableDictation, type AppDictation } from './dictation-hook.ts';
import { pipewireEchoCancel } from './echo-cancel.ts';
import { installFailureText, installModel, ModelInstallError, pinModel } from './model-install.ts';

/** What the engine needs from the offline model: 16 kHz mono, the id the gjsify manifest names. */
export const DICTATION_SAMPLE_RATE = 16_000;

/** A download's progress as the ports want it: the part that has arrived, 0 to 1. */
type Progress = (fraction: number) => void;
/** gjsify reports bytes per model; a total of 0 (unknown) says nothing. */
const reportTo = (onProgress?: Progress) =>
  onProgress
    ? {
        onProgress: ({ received, total }: { received: number; total: number }) =>
          void (total > 0 && onProgress(received / total)),
      }
    : {};

export type ModelState = 'available' | 'downloading' | 'downloadable' | 'unavailable';

export interface RecognitionApi {
  /** Whether a native recogniser exists on this host, and if not, why (technical, for the log). */
  backend(): { readonly ok: boolean; readonly detail: string };
  /** The offline model's id and total size, from the manifest. */
  model(): { readonly id: string; readonly bytes: number | null };
  /** Quiet: never downloads. */
  state(): Promise<ModelState>;
  /** Fetch the model. `true` once cached; rejects with a `ModelInstallError` when the download failed. */
  install(signal?: AbortSignal, onProgress?: Progress): Promise<boolean>;
  transcribe(
    samples: Float32Array | string,
    options: {
      lang?: string;
      phrases?: ReadonlyArray<{ phrase: string; boost: number }>;
      signal?: AbortSignal;
    },
  ): Promise<{ text: string; language: string | null; engine: string }>;
  /**
   * The offline model as something that can stay loaded. Absent: every `transcribe` loads the model
   * anew (about 5 s on the OnePlus 6T), which is what push to talk waited on after each release.
   */
  session?(): RecognitionSession;
}

/** One offline model: loaded once by `open`, then `decode` as often as wanted until `close`. */
export interface RecognitionSession {
  readonly name: string;
  /** Load the model off the main loop. */
  open(): Promise<void>;
  /** Decode a whole recording. Synchronous: it holds the main loop for its duration. */
  decode(
    samples: Float32Array,
    phrases?: ReadonlyArray<{ phrase: string; boost: number }>,
  ): { text: string; language: string | null };
  /** Give the model's memory back. Idempotent. */
  close(): void;
}

/** An open capture: `read` yields little-endian F32 chunks and `null` at the end; `stop` is idempotent. */
export interface MicrophoneSession {
  /** `true` when no real device opened and a test tone stands in. */
  readonly synthetic: boolean;
  start(): void;
  read(): Promise<Uint8Array | null>;
  stop(): void;
}

export interface MicrophoneApi {
  /** `deviceId`: a PipeWire node name (the echo-cancelled source); absent, the default input. */
  open(deviceId?: string): MicrophoneSession;
}

/** Echo cancellation as the conversation engine needs it: the port, and the node to capture from. */
export interface EchoCancelSource extends EchoCancel {
  /** The cancelled source while open, else `null` (the default input). */
  readonly target: string | null;
}

/** The streaming German model (ADR 0010 stage 3), ended by a voice-activity detector at Lotsman's silence. */
export interface StreamingApi {
  backend(): { readonly ok: boolean; readonly detail: string };
  model(): { readonly id: string; readonly bytes: number | null };
  state(): Promise<ModelState>;
  /** As {@link RecognitionApi.install}. */
  install(signal?: AbortSignal, onProgress?: Progress): Promise<boolean>;
  /** A fresh recogniser over the cached model, loaded off the main loop; rejects when it cannot load. */
  open(options: { readonly endOfTurnMs: number }): Promise<StreamingRecognizer>;
}

export interface GjsifyApis {
  readonly recognition: RecognitionApi;
  readonly microphone: MicrophoneApi;
  readonly streaming?: StreamingApi;
}

/** The languages asked of the model: it is multilingual, so this only selects the offline entry. */
const MODEL_LANGS = ['en', 'de'];
const STREAMING_OPTIONS = { langs: ['de'], kind: 'streaming' as const, quality: 'dictation' as const };

/** Import the two gjsify packages and wrap them. Throws when either cannot load (no typelib, no native). */
export async function loadGjsify(): Promise<GjsifyApis> {
  const speech = await import('@gjsify/speech-recognition');
  const capture = await import('@gjsify/media-capture');
  const entry = speech.findRecognitionModel(speech.DEFAULT_TRANSCRIBE_MODEL);
  const bytes = entry ? entry.files.reduce((sum, file) => sum + file.bytes, 0) : null;
  const options = { langs: MODEL_LANGS, kind: 'offline', quality: 'conversation' } as const;
  const streamingEntry = speech.findRecognitionModel(speech.DEFAULT_RECOGNITION_MODEL);
  // fixed upstream in gjsify: speech-recognition's install() drops the reason of a failed download and fetches from a branch that can change under its digests (gjsify/gjsify#2853)
  const { ModelStore } = await import('@gjsify/model-store');
  const store = new ModelStore({
    capability: 'speech',
    models: speech.RECOGNITION_MODELS.map(pinModel),
    defaultModel: speech.DEFAULT_RECOGNITION_MODEL,
  });
  // The store joins a second install of one model only when it comes with the same `fetch`, and
  // every install here wraps its own: so a second caller joins the running one here.
  const fetching = new Map<string, Promise<void>>();
  const fetchModel = (id: string, signal?: AbortSignal, onProgress?: Progress): Promise<void> => {
    const running = fetching.get(id);
    if (running) return running;
    const started = installModel(
      store,
      store.require(id),
      (url, init) => fetch(url, init),
      signal,
      onProgress,
    ).finally(() => fetching.delete(id));
    fetching.set(id, started);
    return started;
  };
  /** The package's own store does not see this one's download running. */
  const stateOf = (id: string, state: ModelState): ModelState =>
    state === 'downloadable' && store.availability(id) === 'downloading' ? 'downloading' : state;
  const streaming: StreamingApi | undefined = streamingEntry
    ? {
        backend: () => ({ ok: speech.hasRecognitionBackend(), detail: speech.describeRecognitionBackend() }),
        model: () => ({
          id: streamingEntry.id,
          bytes: streamingEntry.files.reduce((sum, file) => sum + file.bytes, 0),
        }),
        state: async () => stateOf(streamingEntry.id, await speech.available(STREAMING_OPTIONS)),
        install: async (signal, onProgress) => {
          // `available` also when a speech service of the desktop has the language: nothing to fetch then.
          if ((await speech.available(STREAMING_OPTIONS)) !== 'available')
            await fetchModel(streamingEntry.id, signal, onProgress);
          // The recogniser is cached by now; what is left to this call is the voice-activity model.
          return speech.installStreamingPipeline({
            langs: STREAMING_OPTIONS.langs,
            quality: STREAMING_OPTIONS.quality,
            ...(signal ? { signal } : {}),
            ...reportTo(onProgress),
          });
        },
        open: async ({ endOfTurnMs }) => {
          // One model load per conversation (about 6 s on the OnePlus 6T, off the main loop): the next
          // utterance resets it. The detector ends the turn at `endOfTurnMs`; the pipeline flushes the
          // last words itself, so nothing here feeds silence.
          const pipeline = await speech.openStreamingPipeline({
            lang: 'de',
            quality: STREAMING_OPTIONS.quality,
            endOfTurnMs,
            numThreads: 2,
          });
          return {
            accept: (samples) => pipeline.accept(samples),
            finish: () => pipeline.finish(),
            reset: () => pipeline.reset(),
            close: () => pipeline.close(),
          };
        },
      }
    : undefined;
  return {
    ...(streaming ? { streaming } : {}),
    recognition: {
      backend: () => ({ ok: speech.hasRecognitionBackend(), detail: speech.describeRecognitionBackend() }),
      model: () => ({ id: speech.DEFAULT_TRANSCRIBE_MODEL, bytes }),
      state: async () => stateOf(speech.DEFAULT_TRANSCRIBE_MODEL, await speech.available(options)),
      install: async (signal, onProgress) => {
        if (entry && speech.hasRecognitionBackend()) await fetchModel(entry.id, signal, onProgress);
        return speech.install({ ...options, ...(signal ? { signal } : {}), ...reportTo(onProgress) });
      },
      transcribe: (samples, opts) =>
        speech.transcribe(samples, {
          ...(opts.lang ? { lang: opts.lang } : {}),
          ...(opts.phrases
            ? { phrases: opts.phrases.map((p) => new speech.SpeechRecognitionPhrase(p.phrase, p.boost)) }
            : {}),
          ...(opts.signal ? { signal: opts.signal } : {}),
        }),
      // fixed upstream in gjsify: speech-recognition has no transcriber that stays loaded, and does
      // not export `resolveRecognitionModel`; `transcribe()` loads and frees the model on every call.
      ...(entry
        ? {
            session: (): RecognitionSession => {
              const file = (name: string): string => join(speech.modelCacheDir(), entry.id, name);
              const engine = speech.createSherpaOfflineEngine({
                name: `sherpa-onnx/${entry.id}`,
                encoder: file(entry.encoder),
                decoder: file(entry.decoder),
                joiner: file(entry.joiner),
                tokens: file(entry.tokens),
                ...(entry.modelType ? { modelType: entry.modelType } : {}),
                sampleRate: entry.sampleRate,
              });
              return {
                name: engine.name,
                open: () => engine.open(),
                decode: (samples, phrases) =>
                  engine.transcribe(
                    samples,
                    engine.hotwords && phrases?.length ? { hotwords: phrases.map((p) => p.phrase) } : {},
                  ),
                close: () => engine.close(),
              };
            },
          }
        : {}),
    },
    microphone: {
      open: (deviceId) =>
        capture.openPcmSource({
          sampleRate: DICTATION_SAMPLE_RATE,
          format: 'F32LE',
          ...(deviceId ? { deviceId } : {}),
        }),
    },
  };
}

/**
 * Run an install and turn its failure into the sentence for the person. The downloader's own words
 * (URL, sizes, digests) go to the log: they are for whoever reads the journal, not for a phone line.
 */
async function installOrExplain(install: () => Promise<boolean>): Promise<void> {
  let cached: boolean;
  try {
    cached = await install();
  } catch (error) {
    if (!(error instanceof ModelInstallError)) throw error;
    console.error(`lotsman: the speech model could not be installed: ${error.detail}`);
    throw new Error(installFailureText(error.failure));
  }
  if (!cached) throw new Error(_('The speech model could not be installed.'));
}

/** A turn of the main loop long enough for one frame: what was just set on screen gets painted. */
export const PAINT_MS = 40;
const paintFrame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, PAINT_MS));

/**
 * `Transcriber` over the offline engine. Phrases are forwarded; the engine ignores them for now.
 *
 * **The model stays loaded between `prepare` and `unload`** when the host has a `session`: measured on
 * the OnePlus 6T, about 5 of the 7 s between release and text were the model loading again, on every
 * single dictation. Who loads and who unloads is core's decision (`PushToTalk`); here is only the one
 * session and the rule that a load under way is shared, never doubled.
 *
 * `paint` runs between the load and the decode. The decode is synchronous and holds the main loop
 * for a second or two, so the "Transcribing…" line has to be on screen before it starts.
 */
export function gjsifyTranscriber(api: RecognitionApi, paint: () => Promise<void> = paintFrame): Transcriber {
  /** The session being loaded or loaded, and its load; `null` after `unload`. */
  interface Load {
    readonly session: RecognitionSession;
    readonly ready: Promise<void>;
    landed: boolean;
  }
  let current: Load | null = null;
  /** A load `unload` overtook that has not landed yet: the next load takes it back instead of starting a second. */
  let overtaken: Load | null = null;

  const load = (): Promise<RecognitionSession> | null => {
    if (!api.session) return null;
    if (!current && overtaken) {
      current = overtaken;
      overtaken = null;
    }
    if (!current) {
      const session = api.session();
      const mine = { session, ready: session.open(), landed: false };
      current = mine;
      // A load that fails, or that `unload` overtook, must not leave a model behind. Closing under a
      // running load is not safe, so an overtaken one is closed here, when it lands.
      mine.ready.then(
        () => {
          mine.landed = true;
          if (overtaken === mine) overtaken = null;
          if (current !== mine) session.close();
        },
        () => {
          if (current === mine) current = null;
          if (overtaken === mine) overtaken = null;
        },
      );
    }
    const { session, ready } = current;
    return ready.then(() => session);
  };

  return {
    async prepare(): Promise<void> {
      await load();
    },

    unload(): void {
      const loaded = current;
      current = null;
      // Still loading: the load closes it when it lands — unless it is wanted again before that.
      if (loaded?.landed) loaded.session.close();
      else if (loaded) overtaken = loaded;
    },

    async availability(): Promise<RecognitionAvailability> {
      const backend = api.backend();
      if (!backend.ok) {
        return {
          kind: 'unavailable',
          reason: fmt(_('Speech recognition is not available here: {detail}'), { detail: backend.detail }),
        };
      }
      switch (await api.state()) {
        case 'available':
          return { kind: 'ready', local: true };
        case 'downloadable': {
          const { id, bytes } = api.model();
          return { kind: 'needs-model', model: id, bytes };
        }
        case 'downloading':
          return {
            kind: 'unavailable',
            reason: _('The speech model is being downloaded. Try again in a moment.'),
          };
        case 'unavailable':
          return { kind: 'unavailable', reason: _('No speech model fits this machine.') };
      }
    },

    install: (signal?: AbortSignal, onProgress?: Progress) =>
      installOrExplain(() => api.install(signal, onProgress)),

    async transcribe(input, options = {}) {
      if (typeof input !== 'string' && input.sampleRate !== DICTATION_SAMPLE_RATE) {
        throw new Error(fmt(_('Expected {rate} Hz audio.'), { rate: String(DICTATION_SAMPLE_RATE) }));
      }
      const aborted = (): void => {
        // Never shown: core drops the answer of a cancelled recording.
        if (options.signal?.aborted)
          throw Object.assign(new Error('transcription aborted'), { name: 'AbortError' });
      };
      // A file goes the package's own way (it reads and resamples it); so does a host without sessions.
      for (let attempt = 0; typeof input !== 'string' && attempt < 2; attempt++) {
        const loading = load();
        if (!loading) break;
        const session = await loading;
        aborted();
        await paint();
        aborted();
        // `unload` ran while this waited: that session is closed or closing, take a fresh one.
        if (current?.session !== session) continue;
        const heard = session.decode(input.samples, options.phrases);
        return { text: heard.text, language: heard.language ?? options.lang ?? '', engine: session.name };
      }
      const result = await api.transcribe(typeof input === 'string' ? input : input.samples, {
        ...(options.lang ? { lang: options.lang } : {}),
        ...(options.phrases ? { phrases: options.phrases } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      return { text: result.text, language: result.language ?? options.lang ?? '', engine: result.engine };
    },
  };
}

/**
 * One loaded model for several users: each handle holds it from its first `prepare` or `transcribe`
 * until its `unload`, and the model is given back when the last holder lets go.
 *
 * Why: push to talk and the conversation both want the offline model (1.0 GB on the OnePlus 6T), a
 * second copy does not fit beside the agents, and either one unloading it must not take it from the
 * other in the middle of a turn.
 */
export function shareTranscriber(transcriber: Transcriber): () => Transcriber {
  let holders = 0;
  return () => {
    let holding = false;
    const hold = (): void => {
      if (holding) return;
      holding = true;
      holders++;
    };
    return {
      availability: () => transcriber.availability(),
      ...(transcriber.install
        ? {
            install: (signal?: AbortSignal, onProgress?: Progress) =>
              transcriber.install?.(signal, onProgress) ?? Promise.resolve(),
          }
        : {}),
      transcribe(input, options) {
        // A transcription loads the model as well, so it is held like a `prepare`.
        hold();
        return transcriber.transcribe(input, options);
      },
      async prepare(): Promise<void> {
        hold();
        await transcriber.prepare?.();
      },
      unload(): void {
        if (!holding) return;
        holding = false;
        if (--holders === 0) transcriber.unload?.();
      },
    };
  };
}

/**
 * The conversation's second hearing over the offline model (`UtteranceRefiner`). It answers only once
 * the model is loaded: an utterance that ends during the load is sent as the streaming model heard
 * it, at once, instead of waiting seconds for a better text.
 */
export function utteranceRefiner(transcriber: Transcriber): UtteranceRefiner {
  let ready = false;
  let epoch = 0;
  return {
    prepare(): void {
      const mine = ++epoch;
      ready = false;
      // A host whose engine keeps nothing loaded would load it per utterance: no second hearing there.
      if (!transcriber.prepare) return;
      transcriber.prepare().then(
        () => {
          if (mine === epoch) ready = true;
        },
        () => {
          // No model: the streaming text stands.
        },
      );
    },
    async refine(samples: Float32Array): Promise<string> {
      if (!ready) throw new Error('the offline model is not loaded');
      const heard = await transcriber.transcribe({ samples, sampleRate: DICTATION_SAMPLE_RATE });
      return heard.text;
    },
    release(): void {
      epoch++;
      ready = false;
      transcriber.unload?.();
    },
  };
}

/** Whole little-endian F32 samples from byte chunks of any alignment; a trailing partial sample is dropped. */
export function joinFloat32(chunks: readonly Uint8Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const whole = total - (total % 4);
  const bytes = new Uint8Array(whole);
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= whole) break;
    const part = chunk.byteLength <= whole - offset ? chunk : chunk.subarray(0, whole - offset);
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return new Float32Array(bytes.buffer, 0, whole / 4);
}

/**
 * `Recorder` over a 16 kHz mono F32 capture. `stop` returns the buffer, `cancel` drops it.
 *
 * `paint` runs before the capture opens: opening it holds the main loop (250 to 750 ms on the OnePlus
 * 6T, PipeWire connecting the stream), and without one painted frame first the pressed button and the
 * recording line appear only after that, which reads as a press that was not taken.
 */
export function gjsifyRecorder(api: MicrophoneApi, paint: () => Promise<void> = paintFrame): Recorder {
  let session: MicrophoneSession | null = null;
  let pump: Promise<Uint8Array[]> | null = null;
  /** Bumped by `stop` and `cancel`, so a start still waiting for its frame opens nothing afterwards. */
  let epoch = 0;

  const drain = async (source: MicrophoneSession): Promise<Uint8Array[]> => {
    const chunks: Uint8Array[] = [];
    for (;;) {
      const chunk = await source.read();
      if (chunk === null) return chunks;
      chunks.push(chunk);
    }
  };

  return {
    async start(): Promise<void> {
      if (session) return;
      const mine = ++epoch;
      await paint();
      if (mine !== epoch || session) return;
      const source = api.open();
      if (source.synthetic) {
        source.stop();
        throw new Error(_('No microphone could be opened.'));
      }
      source.start();
      session = source;
      pump = drain(source);
    },

    async stop(): Promise<PcmAudio> {
      const source = session;
      const reading = pump;
      session = null;
      pump = null;
      epoch++;
      if (!source || !reading) return syntheticAudio(0);
      source.stop();
      return { samples: joinFloat32(await reading), sampleRate: DICTATION_SAMPLE_RATE };
    },

    cancel(): void {
      const source = session;
      const reading = pump;
      session = null;
      pump = null;
      epoch++;
      source?.stop();
      reading?.catch(() => {});
    },
  };
}

/** A capture as `Float32Array` chunks. A chunk of any byte alignment is joined to whole samples. */
export function gjsifyPcmSource(api: MicrophoneApi, deviceId?: string): PcmSource {
  let session: MicrophoneSession | null = null;
  let carry = new Uint8Array(0);
  return {
    start() {
      const source = api.open(deviceId);
      if (source.synthetic) {
        source.stop();
        throw new Error(_('No microphone could be opened.'));
      }
      source.start();
      session = source;
    },
    async read() {
      const source = session;
      if (!source) return null;
      const chunk = await source.read();
      if (chunk === null) return null;
      const joined = new Uint8Array(carry.byteLength + chunk.byteLength);
      joined.set(carry, 0);
      joined.set(chunk, carry.byteLength);
      const whole = joined.byteLength - (joined.byteLength % 4);
      carry = joined.slice(whole);
      return joinFloat32([joined.subarray(0, whole)]);
    },
    stop() {
      const source = session;
      session = null;
      source?.stop();
    },
  };
}

/**
 * `ConversationEngine` over the streaming model and the microphone. The source opens only per listening,
 * on the echo-cancelled node while `echoCancel` runs. With a `refiner`, the streaming model only ends
 * the turn and shows the words; the text sent is the refiner's.
 */
export function gjsifyConversation(
  streaming: StreamingApi,
  microphone: MicrophoneApi,
  echoCancel?: EchoCancelSource | null,
  refiner?: UtteranceRefiner | null,
): ConversationEngine {
  return {
    ...(echoCancel ? { echoCancel } : {}),
    ...(refiner ? { refiner } : {}),
    sampleRate: DICTATION_SAMPLE_RATE,
    engine: streaming.model().id,
    async availability(): Promise<RecognitionAvailability> {
      const backend = streaming.backend();
      if (!backend.ok) {
        return {
          kind: 'unavailable',
          reason: fmt(_('Speech recognition is not available here: {detail}'), { detail: backend.detail }),
        };
      }
      switch (await streaming.state()) {
        case 'available':
          return { kind: 'ready', local: true };
        case 'downloadable': {
          const { id, bytes } = streaming.model();
          return { kind: 'needs-model', model: id, bytes };
        }
        case 'downloading':
          return {
            kind: 'unavailable',
            reason: _('The speech model is being downloaded. Try again in a moment.'),
          };
        case 'unavailable':
          return { kind: 'unavailable', reason: _('No speech model fits this machine.') };
      }
    },
    install: (signal?: AbortSignal, onProgress?: Progress) =>
      installOrExplain(() => streaming.install(signal, onProgress)),
    openSource: () => gjsifyPcmSource(microphone, echoCancel?.target ?? undefined),
    openRecognizer: (options) => streaming.open(options),
  };
}

/**
 * The tick that says "speak now", through `feedbackd` (`fbcli`, what phosh itself uses): a phone
 * answers a held button in the hand before the eye finds the line under the entry. A host without it
 * (a desktop) fails the first spawn and is never asked again.
 */
export function captureCue(run: (onFailed: () => void) => void = runFbcli): () => void {
  let dead = false;
  return () => {
    if (dead) return;
    try {
      run(() => (dead = true));
    } catch {
      dead = true;
    }
  };
}

function runFbcli(onFailed: () => void): void {
  const child = spawn('fbcli', ['-E', 'button-pressed'], { stdio: 'ignore' });
  child.on('error', onFailed);
  child.on('exit', (code) => {
    if (code !== 0) onFailed();
  });
}

/** The real engine, or the clean "unavailable" when the packages or their native parts do not load. */
export async function realDictation(
  load: () => Promise<GjsifyApis> = loadGjsify,
  echoCancel: () => EchoCancelSource | null = pipewireEchoCancel,
): Promise<AppDictation> {
  try {
    const { recognition, microphone, streaming } = await load();
    // One offline model, held by push to talk and by the conversation's second hearing in turn.
    const share = shareTranscriber(gjsifyTranscriber(recognition));
    return {
      transcriber: share(),
      recorder: gjsifyRecorder(microphone),
      onCapturing: captureCue(),
      ...(streaming
        ? { conversation: gjsifyConversation(streaming, microphone, echoCancel(), utteranceRefiner(share())) }
        : {}),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return unavailableDictation(fmt(_('Speech recognition is not available here: {detail}'), { detail }));
  }
}
