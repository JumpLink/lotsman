/**
 * `frontends/gui/echo-cancel.ts` — PipeWire's echo canceller for hands-free barge-in (core's
 * `EchoCancel` port).
 *
 * **Loaded into a `pw-cli` child, never into the person's PipeWire config.** `pw-cli` loads
 * `libpipewire-module-echo-cancel` (WebRTC AEC) into its own process, so the echo-cancelled source
 * lives exactly as long as that child: `close()` ends its stdin and `pw-cli` exits, which takes the
 * module and its nodes with it. A Lotsman that dies closes the pipe as well.
 *
 * **`pw-cli` does not quit on end of input** (measured, 1.6.12): it keeps running, and its module with
 * it. So it runs behind `{ cat; echo quit; } | pw-cli`: `cat` forwards the commands, and when the pipe
 * from Lotsman closes, for whatever reason, `quit` follows. Nothing is written to
 * `~/.config/pipewire`, and the system's default source does not change (the source has the lowest
 * session priority, so WirePlumber never picks it).
 *
 * **Monitor mode**: the reference is the monitor of the default sink, so whatever plays Lotsman's
 * voice (`pw-play`, speech-dispatcher) needs no rerouting.
 *
 * **Ready means the microphone is linked into the canceller, not that its source exists.** A capture
 * that opens in the first moments of the source node hears nothing, for good (measured on the
 * OnePlus 6T, PipeWire 1.6.12: one chunk of 232 bytes, then none in 8 s, while PipeWire shows the
 * link and `pw-record` reads the voice from the same node). The source's port shows about 220 ms
 * after the load, the session manager links the microphone at about 450 ms; a capture opened 100 ms
 * after the port was fine, one opened at the port was deaf. The first conversation after a start
 * escaped it only because the first capture of a process is slow to open, so "Listening…" with
 * nothing heard was every later conversation.
 *
 * **Every load gets a node name of its own** (`…-<pid>-1`, `-2`, …). That was the first answer to
 * the deaf second conversation, on the belief that the reused name was the cause. It was the race
 * above; the name per load stays because it makes the lines of an earlier load unmistakable.
 *
 * Opened per conversation, not per app: the AEC runs on the CPU, and a phone must not pay for it
 * while nobody talks. Where `pw-cli`, the module or the WebRTC plugin is missing (a Flatpak, a host
 * without PipeWire), `open()` answers `false` and hands-free stays half duplex.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

import { envKnob, type EchoCancel as EchoCancelPort } from '@lotsman/core';

/**
 * How long `pw-cli` may take to load the module and see the microphone linked to it before the
 * attempt counts as failed (and hands-free stays half duplex). A host with no microphone ends here.
 */
export const ECHO_CANCEL_TIMEOUT_MS = 4000;

/**
 * The stem of the source node's name, per process, so two Lotsman windows never share one canceller.
 * Each load appends its own number.
 */
export function echoCancelSourceName(pid: number = process.pid): string {
  return `lotsman-echo-cancel-${pid}`;
}

/**
 * The `pw-cli` command that loads the canceller. Mono at 16 kHz, what the recogniser takes, which
 * also keeps the AEC's cost down on a phone.
 */
export function echoCancelCommand(sourceName: string): string {
  return [
    'load-module libpipewire-module-echo-cancel {',
    'library.name = aec/libspa-aec-webrtc',
    'monitor.mode = true',
    'audio.channels = 1',
    'audio.rate = 16000',
    `capture.props = { node.name = "${sourceName}-capture" }`,
    `source.props = { node.name = "${sourceName}" node.description = "Lotsman echo-cancelled microphone" priority.session = 1 priority.driver = 1 }`,
    '}',
  ].join(' ');
}

/** A line-oriented child: `pw-cli`, reduced so a test drives it with no PipeWire. */
export interface LineProcess {
  write(line: string): void;
  onLine(listener: (line: string) => void): void;
  onExit(listener: () => void): void;
  /** End stdin: `pw-cli` quits, and its module with it. Idempotent. */
  end(): void;
}

export interface PipewireEchoCancelOptions {
  /** Starts `pw-cli`; `null` when it cannot. */
  readonly spawn: () => LineProcess | null;
  readonly sourceName?: string;
  readonly timeoutMs?: number;
}

/** What `pw-cli` says once the module is loaded: `1 = @module:22`. */
const MODULE_LOADED = /@module:\d+/;
/** The id of the node a port belongs to, one of the properties `pw-cli` prints for each new port. */
const NODE_ID = /node\.id = "(\d+)"/;
/** A property of the object `pw-cli` is describing; any other line begins the next object. */
const PROPERTY = /^\s+\S+ = /;
/** A failed `load-module`: the module or its AEC plugin is not installed. */
const LOAD_FAILED = /^\s*Error:\s*"(Could not load module|.*aec)/i;

export class PipewireEchoCancel implements EchoCancelPort {
  readonly #opts: PipewireEchoCancelOptions;
  readonly #stem: string;
  /** The node of the latest load; a name is never used twice in one process. */
  #sourceName: string;
  #loads = 0;
  #child: LineProcess | null = null;
  #ready = false;
  #opening: Promise<boolean> | null = null;

  constructor(opts: PipewireEchoCancelOptions) {
    this.#opts = opts;
    this.#stem = opts.sourceName ?? echoCancelSourceName();
    this.#sourceName = this.#stem;
  }

  /** The module is loaded, the microphone is linked into it, and its `pw-cli` is alive. */
  get running(): boolean {
    return this.#ready;
  }

  /** The node to capture from while the canceller runs; `null` otherwise. */
  get target(): string | null {
    return this.#ready ? this.#sourceName : null;
  }

  open(): Promise<boolean> {
    if (this.#ready) return Promise.resolve(true);
    this.#opening ??= this.#start().finally(() => {
      this.#opening = null;
    });
    return this.#opening;
  }

  close(): void {
    this.#ready = false;
    const child = this.#child;
    this.#child = null;
    try {
      child?.end();
    } catch {
      // Already gone: nothing left to unload.
    }
  }

  #start(): Promise<boolean> {
    let child: LineProcess | null;
    try {
      child = this.#opts.spawn();
    } catch {
      child = null;
    }
    if (!child) return Promise.resolve(false);
    this.#child = child;
    const started = child;
    this.#sourceName = `${this.#stem}-${++this.#loads}`;
    const capturePort = `"${this.#sourceName}-capture:input_`;
    return new Promise<boolean>((resolve) => {
      let loaded = false;
      // The id of the canceller's capture node, once one object showed both its port and a node id.
      // The two are read from the same object in either order: which property comes first is
      // PipeWire's choice, and a node id taken from the neighbouring port would never be linked.
      let captureNode: string | null = null;
      let isCapturePort = false;
      let nodeOfObject: string | null = null;
      let settled = false;
      const settle = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // A close() meanwhile, or a failure: the child must not linger.
        if (ok && this.#child === started) {
          this.#ready = true;
        } else {
          if (this.#child === started) this.#child = null;
          try {
            started.end();
          } catch {
            // Same.
          }
          ok = false;
        }
        resolve(ok);
      };
      const timer = setTimeout(() => settle(false), this.#opts.timeoutMs ?? ECHO_CANCEL_TIMEOUT_MS);
      started.onExit(() => {
        if (this.#child === started) {
          this.#child = null;
          this.#ready = false;
        }
        settle(false);
      });
      started.onLine((line) => {
        if (LOAD_FAILED.test(line)) settle(false);
        else if (MODULE_LOADED.test(line)) loaded = true;
        else if (!loaded) return;
        else if (!PROPERTY.test(line)) {
          isCapturePort = false;
          nodeOfObject = null;
        } else if (captureNode === null) {
          if (line.includes(capturePort)) isCapturePort = true;
          else nodeOfObject = NODE_ID.exec(line)?.[1] ?? nodeOfObject;
          if (isCapturePort && nodeOfObject !== null) captureNode = nodeOfObject;
        }
        // The microphone feeds the canceller: only now does a capture of its source hear anything.
        else if (line.includes(`link.input.node = "${captureNode}"`)) settle(true);
      });
      started.write(echoCancelCommand(this.#sourceName));
    });
  }
}

/**
 * The shell around `pw-cli`: forward stdin, then `quit` once it ends. `$0` is the `pw-cli` path, so the
 * path is never parsed as shell code.
 */
export const PW_CLI_WRAPPER = '{ cat; echo quit; } | exec "$0"';

/** `pw-cli` on `PATH` as a `LineProcess` that quits when its stdin ends, or `null`. */
export function spawnPwCli(): LineProcess | null {
  const paths = (process.env['PATH'] ?? '').split(':');
  const dir = paths.find((entry) => entry !== '' && existsSync(join(entry, 'pw-cli')));
  if (!dir) return null;
  const child = spawn('sh', ['-c', PW_CLI_WRAPPER, join(dir, 'pw-cli')], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let ended = false;
  let buffered = '';
  const lineListeners: ((line: string) => void)[] = [];
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (data: string) => {
    buffered += data;
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) for (const listener of lineListeners) listener(line);
  });
  // A spawn that fails (no such file after all) is an exit, not a throw into the main loop.
  child.on('error', () => {});
  return {
    write: (line) => {
      if (!ended) child.stdin?.write(`${line}\n`);
    },
    onLine: (listener) => void lineListeners.push(listener),
    onExit: (listener) => {
      child.on('exit', () => listener());
      child.on('error', () => listener());
    },
    end: () => {
      if (ended) return;
      ended = true;
      child.stdin?.end();
    },
  };
}

/**
 * The app's echo canceller, or `null` when it is switched off: `LOTSMAN_ECHO_CANCEL=0` (or `false`)
 * keeps hands-free half duplex even where PipeWire could cancel.
 */
export function pipewireEchoCancel(
  env: Record<string, string | undefined> = process.env,
): PipewireEchoCancel | null {
  const knob = envKnob(env, 'ECHO_CANCEL')?.toLowerCase();
  if (knob === '0' || knob === 'false') return null;
  return new PipewireEchoCancel({ spawn: spawnPwCli });
}
