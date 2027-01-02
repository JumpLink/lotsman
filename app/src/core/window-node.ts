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
  type CopyCall,
  type DeviceNodeOptions,
  type FrameLink,
  type OfferSource,
  type Principal,
  type QuestionBook,
  type RunDeps,
  type SessionFetcher,
  type SessionSource,
  type TakeOverRequest,
  type TakeOverResult,
  type TakeOverTarget,
  type WireSession,
  type WireTranscript,
} from '@lotsman/core';

import { remotePeers, type RemotePeer } from './remote-peers.ts';
import { devicePaths, deviceStore, nodeLock, openDeviceNode } from './devices-state.ts';

export type { RemotePeer } from './remote-peers.ts';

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
  /** A tunnel to a device's session host through this window's node (plan 4.8); throws while it runs none. */
  openTunnel(device: string): FrameLink;
  /** Send bytes to a device as a file (ADR 0036); resolves with the transfer id once it has them. */
  sendFile(
    device: string,
    bytes: Uint8Array,
    offer: { readonly name?: string; readonly mime?: string; readonly meta?: unknown },
  ): Promise<string>;
  /**
   * Take a session over from device `device` (ADR 0040) through this window's node; rejects while it runs
   * none (`listen` holds it: `remoteSource` then goes through `listen`'s).
   */
  takeOver(
    device: string,
    request: Omit<TakeOverRequest, 'toDevice'>,
    target: TakeOverTarget,
  ): Promise<TakeOverResult>;
  /** Move a session of this window to a device (ADR 0040); rejects while this window runs no node. */
  readonly offers: OfferSource;
  /** A request about copied settings to a device (ADR 0070); rejects while this window runs no node. */
  readonly copyCall: CopyCall;
  /** A device as this window's host sees it, its rights read now (plan 4.8). */
  principalOf(device: string): Principal;
  dispose(): Promise<void>;
}

export function windowDevices(options: {
  readonly stateDir: string;
  readonly questions: QuestionBook;
  readonly log?: (line: string) => void;
  /** The sessions this window shows to devices with `view` (ADR 0034). */
  readonly sessions?: SessionSource;
  /** Serve a device's tunnel to this profile's session host (plan 4.8). */
  readonly tunnels?: (deviceId: string, link: FrameLink) => void;
  /** Hand sessions over to a device with `move` (ADR 0040). */
  readonly takeOver?: DeviceNodeOptions['takeOver'];
  /** Take a session another device offers (ADR 0040). */
  readonly takeOffer?: DeviceNodeOptions['takeOffer'];
  /** Answer what another device asks about copied settings (ADR 0070). */
  readonly copies?: DeviceNodeOptions['copies'];
  readonly moved?: DeviceNodeOptions['moved'];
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
        ...(options.tunnels ? { tunnels: options.tunnels } : {}),
        ...(options.takeOver ? { takeOver: options.takeOver } : {}),
        ...(options.takeOffer ? { takeOffer: options.takeOffer } : {}),
        ...(options.copies ? { copies: options.copies } : {}),
        ...(options.moved ? { moved: options.moved } : {}),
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

  const offers = (): OfferSource => {
    if (!running) throw new Error('no node in this window');
    return running.offers;
  };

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
      return remotePeers(manager.list().devices, node.presence());
    },
    fetcher: {
      listSessions: (device: string): Promise<WireSession[]> =>
        running ? running.listSessions(device) : Promise.reject(new Error('no node in this window')),
      readSession: (device: string, id: string, after?: number): Promise<WireTranscript> =>
        running
          ? running.readSession(device, id, after)
          : Promise.reject(new Error('no node in this window')),
      readPagePiece: (device, id, page, at) =>
        running
          ? running.readPagePiece(device, id, page, at)
          : Promise.reject(new Error('no node in this window')),
    },
    sendFile: (device, bytes, offer) =>
      running ? running.sendFile(device, bytes, offer) : Promise.reject(new Error('no node in this window')),
    openTunnel: (device) => {
      if (!running) throw new Error('no node in this window');
      return running.openTunnel(device);
    },
    takeOver: (device, request, target) =>
      running
        ? running.takeOver(device, request, target)
        : Promise.reject(new Error('no node in this window')),
    offers: {
      prepare: async (device, id, round) => offers().prepare(device, id, round),
      offer: async (device, id, report) => offers().offer(device, id, report),
      outcome: async (id) => offers().outcome(id),
    },
    copyCall: (device, method, params) =>
      running
        ? running.copyCall(device, method, params)
        : Promise.reject(new Error('no node in this window')),
    principalOf: (device) =>
      running ? running.principalOf(device) : { kind: 'device', id: device, rights: [] },
    dispose: () => keeper.dispose(),
  };
}
