/**
 * The device node of the window (ADR 0030, plan 2.8): when no `lotsman listen` of this profile runs, the
 * window itself is the node, so a phone with only the window open still receives questions and answers
 * them. `NodeLock` (`@lotsman/core`) keeps it to one node per profile; `listen` wins and the window hands
 * over (and takes back) on its own.
 *
 * No `gi://`: a host timer calls `tick()`; the window only draws what the questions store gets.
 */

import { hostname } from 'node:os';

import {
  DeviceManager,
  type DeviceNode,
  NodeKeeper,
  answerQuestion,
  type AnswerResult,
  type QuestionBook,
  type RunDeps,
  type SessionFetcher,
  type SessionSource,
  type WireSession,
  type WireTranscript,
} from '@lotsman/core';

import { devicePaths, deviceStore, nodeLock, openDeviceNode } from './devices-state.ts';

/** What `answerQuestion` needs in a window: the store and the way to a mirror's origin; no tasks, no agents. */
export function windowAnswerDeps(
  questions: QuestionBook,
  forward: NonNullable<RunDeps['forward']>,
  now: () => Date = () => new Date(),
): RunDeps {
  const nothing = (): never => {
    throw new Error('the window answers questions of devices; it runs no tasks');
  };
  return {
    users: [],
    profiles: [],
    open: () => Promise.reject(new Error('the window answers questions of devices; it runs no tasks')),
    commandFor: nothing,
    channel: { name: 'window', send: () => undefined },
    questions,
    now,
    sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    skill: () => null,
    forward,
  };
}

export interface WindowDevices {
  readonly manager: DeviceManager;
  readonly keeper: NodeKeeper;
  /** Call every few seconds: takes or hands over the node, keeps the device file current. */
  tick(): Promise<void>;
  /** Answer a question mirrored from another device through this window's node; `null` when it does not run one. */
  answerMirror(id: string, text: string): Promise<AnswerResult> | null;
  /**
   * The paired devices that are not revoked, with whether the node reaches them now (ADR 0034). Empty
   * while the window runs no node (`listen` holds it): then the window shows no remote sessions.
   */
  peers(): RemotePeer[];
  /** Reads sessions of other devices through this window's node; rejects while it runs none. */
  readonly fetcher: SessionFetcher;
  dispose(): Promise<void>;
}

export interface RemotePeer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

export function windowDevices(options: {
  readonly stateDir: string;
  readonly questions: QuestionBook;
  readonly log?: (line: string) => void;
  /** The sessions this window shows to devices with `view` (ADR 0034). */
  readonly sessions?: SessionSource;
}): WindowDevices {
  const paths = devicePaths(options.stateDir);
  const lock = nodeLock(paths);
  const log = options.log ?? (() => undefined);
  let refresh: (() => void) | null = null;
  let forward: NonNullable<RunDeps['forward']> | null = null;
  let deps: RunDeps | null = null;
  let running: DeviceNode | null = null;

  const keeper = new NodeKeeper({
    lock,
    log,
    create: () => {
      const peer = openDeviceNode({
        stateDir: options.stateDir,
        name: hostname(),
        questions: options.questions,
        answer: (id, text) => answerQuestion(id, text, deps!),
        onProblem: (problem) => log(problem),
        log: (line) => log(`devices: ${line}`),
        ...(options.sessions ? { sessions: options.sessions } : {}),
      });
      const fwd: NonNullable<RunDeps['forward']> = (question, text) => peer.node.forward(question, text);
      deps = windowAnswerDeps(options.questions, fwd);
      return {
        start: async () => {
          await peer.node.start();
          running = peer.node;
          forward = fwd;
          refresh = peer.refresh;
        },
        stop: async () => {
          forward = null;
          refresh = null;
          running = null;
          await peer.node.stop();
        },
      };
    },
  });

  const manager = new DeviceManager({
    store: deviceStore(paths),
    name: () => hostname(),
  });

  return {
    manager,
    keeper,
    tick: async () => {
      await keeper.tick();
      refresh?.();
    },
    answerMirror: (id, text) => (forward && deps ? answerQuestion(id, text, deps) : null),
    peers: () => {
      const node = running;
      if (!node) return [];
      const presence = new Map(node.presence().map((entry) => [entry.id, entry.connected]));
      return manager
        .list()
        .devices.filter((device) => !device.revoked && presence.has(device.id))
        .map((device) => ({ id: device.id, name: device.name, online: presence.get(device.id) === true }));
    },
    fetcher: {
      listSessions: (device: string): Promise<WireSession[]> =>
        running ? running.listSessions(device) : Promise.reject(new Error('no node in this window')),
      readSession: (device: string, id: string, after?: number): Promise<WireTranscript> =>
        running
          ? running.readSession(device, id, after)
          : Promise.reject(new Error('no node in this window')),
    },
    dispose: () => keeper.dispose(),
  };
}
