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
  NodeKeeper,
  answerQuestion,
  type AnswerResult,
  type QuestionBook,
  type RunDeps,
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
  dispose(): Promise<void>;
}

export function windowDevices(options: {
  readonly stateDir: string;
  readonly questions: QuestionBook;
  readonly log?: (line: string) => void;
}): WindowDevices {
  const paths = devicePaths(options.stateDir);
  const lock = nodeLock(paths);
  const log = options.log ?? (() => undefined);
  let refresh: (() => void) | null = null;
  let forward: NonNullable<RunDeps['forward']> | null = null;
  let deps: RunDeps | null = null;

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
      });
      const fwd: NonNullable<RunDeps['forward']> = (question, text) => peer.node.forward(question, text);
      deps = windowAnswerDeps(options.questions, fwd);
      return {
        start: async () => {
          await peer.node.start();
          forward = fwd;
          refresh = peer.refresh;
        },
        stop: async () => {
          forward = null;
          refresh = null;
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
    dispose: () => keeper.dispose(),
  };
}
