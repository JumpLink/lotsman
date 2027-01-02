/**
 * Other devices' sessions through the process that runs the device node (ADR 0034 §8, plan 4.2).
 *
 * One node per profile: when `lotsman listen` holds it, a window has no channel of its own to another
 * device. It asks `listen` over the local link it already holds for the session host (the token in
 * `host.json` proved it is this machine's user), and `listen` asks the device on its node. No second
 * node, no second protocol: these calls are the device channel's `s.list`/`s.read` and a mirror's answer,
 * relayed. The other device still checks `view`/`reply`/`grant` per call; the link adds no right.
 *
 * Calls (each `{id, op, args}`):
 * - `devices.peers`: the paired devices the node knows, `{id, name, online}`.
 * - `devices.list {device, have?}` / `devices.read {device, id, after?}`: what `s.list`/`s.read` answered, with
 *   the same short answer to a window that has the list already (`listAnswer`).
 * - `devices.page {device, id, page, at}`: one piece of a page (`s.page`, ADR 0066), passed on as it came. This process
 *   keeps nothing of it; the window checks the whole.
 * - `devices.answer {id, text}`: answer a mirror (`R…`) as `lotsman answer` would; the result's message.
 * - `devices.take-over {device, method, params}`: one step of a take-over the window drives (ADR 0040), only
 *   `s.take` … `s.release`. The answer is `{value}`, or `{refused: {code, message}}` for the device's no:
 *   the window must tell that from a link or channel that broke, where the commit may stand.
 * - `devices.offer-prepare {device, id, round}`, `devices.offer {device, id, report?}` and
 *   `devices.offer-outcome {id}`: a move this device starts (`OfferSource`), on `listen`'s node.
 * - `devices.offers`: this link takes sessions other devices offer. Each comes as an event
 *   `{event: 'devices.offer', key, offer}` and is answered with `devices.offer-answer {key, accepted,
 *   message}`. Ends with the link (`host-server.ts` registers it).
 * - `devices.copy-call {device, method, params}`: a request about copied settings (ADR 0070) to a device, answered like
 *   a step of a take-over. `devices.copies`: this link answers those of other devices, each an event
 *   `{event: 'devices.copy', key, request}` answered with `devices.copy-answer {key, reply}`. **A reply may hold keys**:
 *   they are passed on and neither kept nor logged, and only a window of this machine is let in (`host-server.ts`).
 * - `devices.pipe {device}`: this link becomes a tunnel to that device's session host (plan 4.8); every
 *   later frame is the device's, checked there against this device's rights (`host-server.ts`).
 *
 * No `gi://`.
 */

import { RpcError } from '@gjsify/peer';

import { MAX_FRAME_BYTES, type FrameLink, type LinkCaller } from './local-link.ts';
import { base64ToBytes, bytesToBase64 } from '../bytes-base64.ts';
import { takeOver, type TakeOverRequest, type TakeOverResult, type TakeOverTarget } from '../take-over.ts';
import { remoteTakeOverSource, type TakeOverCall } from '../questions/take-over-link.ts';
import {
  parseSessionOffer,
  type OfferAnswer,
  type OfferOutcome,
  type OfferRelay,
  type OfferSource,
  type SessionOffer,
} from '../questions/offer-link.ts';
import {
  isCopyMethod,
  parseCopyReply,
  parseCopyRequest,
  type CopyCall,
  type CopyRelay,
  type CopyReply,
  type CopyRequest,
} from '../questions/copy-link.ts';
import { OLD_HOST } from '../questions/remote-page.ts';
import {
  KnownLists,
  listAnswer,
  listTag,
  parseWireTranscript,
  type SessionFetcher,
  type WireSession,
  type WireTranscript,
} from '../questions/remote-sessions.ts';

export interface DevicePeer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

/** What the node's owner (`listen`) offers a window over the link. */
export interface DeviceDesk extends SessionFetcher {
  peers(): readonly DevicePeer[];
  /** Answer a mirror through the node; resolves to the line `lotsman answer` would print. */
  answer(id: string, text: string): Promise<string>;
  /** A tunnel to the device's session host (plan 4.8); absent: `devices.pipe` is refused. */
  openTunnel?(device: string): FrameLink;
  /** One step of a take-over from the device (`DeviceNode.takeOverCall`); absent: it is refused. */
  takeOverCall?(device: string, method: string, params: unknown): Promise<unknown>;
  /** Move a session of this device to another (`DeviceNode.offers`); absent: it is refused. */
  readonly offers?: OfferSource;
  /** Where offers of other devices wait for a window; absent: no window takes one through this host. */
  readonly offerRelay?: OfferRelay;
  /** One request about copied settings to a device (`DeviceNode.copyCall`); absent: it is refused. */
  readonly copyCall?: CopyCall;
  /** Where those of other devices wait for a window; absent: no window answers them through this host. */
  readonly copyRelay?: CopyRelay;
  /** Bytes to the device as a file (`DeviceNode.sendFile`, ADR 0036); absent: `devices.send-file` is refused. */
  sendFile?(device: string, bytes: Uint8Array, offer: FileOffer): Promise<string>;
}

/** What a file sent to a device says about itself; all of it is the sender's to give. */
export interface FileOffer {
  readonly name?: string;
  readonly mime?: string;
  readonly meta?: unknown;
}

/**
 * The largest file that passes through `listen`'s link: base64 makes it a third larger, and the whole
 * call has to fit one frame of the local link with room for its envelope.
 */
export const LINK_FILE_MAX_BYTES = Math.floor(((MAX_FRAME_BYTES - 64 * 1024) * 3) / 4);

/** The longest base64 text of a file that passes: what `LINK_FILE_MAX_BYTES` encodes to. */
const LINK_FILE_MAX_BASE64 = Math.ceil(LINK_FILE_MAX_BYTES / 3) * 4;
/** The longest name or mime of a file sent through the link, in UTF-16 units. */
const OFFER_TEXT_MAX = 255;
/** The longest `meta` of a file sent through the link, as JSON in UTF-16 units. */
const OFFER_META_MAX = 8 * 1024;

/**
 * What is wrong with `offer` for the link, or `null`. **Bounded so the envelope fits its headroom**:
 * name, mime and meta stay under about 26 KiB as UTF-8 even at three bytes a unit, inside the 64 KiB
 * the file leaves. A frame past the limit closes the whole link, every call on it with it.
 */
function offerProblem(offer: FileOffer): string | null {
  if (offer.name !== undefined && (typeof offer.name !== 'string' || offer.name.length > OFFER_TEXT_MAX))
    return `the file name is longer than ${OFFER_TEXT_MAX} characters`;
  if (offer.mime !== undefined && (typeof offer.mime !== 'string' || offer.mime.length > OFFER_TEXT_MAX))
    return `the file type is longer than ${OFFER_TEXT_MAX} characters`;
  if (offer.meta !== undefined && (JSON.stringify(offer.meta)?.length ?? 0) > OFFER_META_MAX)
    return `what is said about the file is longer than ${OFFER_META_MAX} characters`;
  return null;
}

export const DEVICE_OPS = [
  'devices.peers',
  'devices.list',
  'devices.read',
  'devices.page',
  'devices.answer',
  'devices.take-over',
  'devices.offer-prepare',
  'devices.offer',
  'devices.offer-outcome',
  'devices.offer-answer',
  'devices.copy-call',
  'devices.copy-answer',
  'devices.send-file',
] as const;

/** Registers a link as a window that takes offers; needs the link itself, so it is no `DeviceOp`. */
export const OP_TAKE_OFFERS = 'devices.offers';
/** The event an offer comes as on such a link. */
export const EVENT_OFFER = 'devices.offer';
/** Registers a link as a window that answers requests about copied settings, like `OP_TAKE_OFFERS`. */
export const OP_TAKE_COPIES = 'devices.copies';
/** The event such a request comes as. */
export const EVENT_COPY = 'devices.copy';
export type DeviceOp = (typeof DEVICE_OPS)[number];

export function isDeviceOp(value: unknown): value is DeviceOp {
  return typeof value === 'string' && (DEVICE_OPS as readonly string[]).includes(value);
}

/** A device's answer, or its no in a form that is told apart from a link that broke. */
async function answered(call: () => Promise<unknown>): Promise<unknown> {
  try {
    return { value: (await call()) ?? null };
  } catch (error) {
    if (error instanceof RpcError) return { refused: { code: error.code, message: error.message } };
    throw error;
  }
}

const text = (value: unknown, what: string): string => {
  if (typeof value !== 'string' || value === '') throw new Error(`no ${what}`);
  return value;
};

function offersOf(desk: DeviceDesk): OfferSource {
  if (!desk.offers) throw new Error('no session is offered through this host');
  return desk.offers;
}

function parseOfferAnswer(value: unknown): OfferAnswer {
  const v = (value ?? {}) as { accepted?: unknown; message?: unknown };
  return {
    accepted: v.accepted === true,
    message: typeof v.message === 'string' ? v.message.slice(0, 1000) : '',
  };
}

/** The node hands out the same array while nothing changed, so its tag is made once. */
const tags = new WeakMap<readonly WireSession[], string>();
function tagOf(sessions: readonly WireSession[]): string {
  const tag = tags.get(sessions) ?? listTag(sessions);
  tags.set(sessions, tag);
  return tag;
}

/** Serve one device call; `args` came off the wire and is checked here. Throws the error to send back. */
export async function callDevices(
  desk: DeviceDesk,
  op: DeviceOp,
  args: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  switch (op) {
    case 'devices.peers':
      return desk.peers().map((peer) => ({ id: peer.id, name: peer.name, online: peer.online }));
    case 'devices.list':
      return listAnswer(await desk.listSessions(text(args['device'], 'device')), args['have'], tagOf);
    case 'devices.read': {
      const after = args['after'];
      if (after !== undefined && (!Number.isInteger(after) || (after as number) < 0))
        throw new Error('bad position');
      return desk.readSession(
        text(args['device'], 'device'),
        text(args['id'], 'session id'),
        after as number | undefined,
      );
    }
    case 'devices.page': {
      const at = args['at'];
      if (!Number.isSafeInteger(at) || (at as number) < 0) throw new Error('bad position');
      if (!desk.readPagePiece) throw new Error('no page comes through this host');
      return desk.readPagePiece(
        text(args['device'], 'device'),
        text(args['id'], 'session id'),
        text(args['page'], 'page'),
        at as number,
      );
    }
    case 'devices.answer': {
      const answer = args['text'];
      if (typeof answer !== 'string') throw new Error('no answer');
      return desk.answer(text(args['id'], 'question id'), answer);
    }
    case 'devices.take-over': {
      const { takeOverCall } = desk;
      if (!takeOverCall) throw new Error('no session is taken over through this host');
      const device = text(args['device'], 'device');
      const method = text(args['method'], 'method');
      return answered(() => takeOverCall(device, method, args['params']));
    }
    case 'devices.copy-call': {
      const { copyCall } = desk;
      if (!copyCall) throw new Error('no settings are copied through this host');
      const device = text(args['device'], 'device');
      const method = args['method'];
      if (!isCopyMethod(method)) throw new Error('that is no step of a copy');
      return answered(() => copyCall(device, method, args['params']));
    }
    case 'devices.copy-answer':
      return desk.copyRelay?.answer(text(args['key'], 'request'), parseCopyReply(args['reply'])) ?? false;
    case 'devices.offer-prepare': {
      const report = await offersOf(desk).prepare(
        text(args['device'], 'device'),
        text(args['id'], 'session id'),
        args['round'] === true,
      );
      return { report };
    }
    case 'devices.offer': {
      const report = args['report'];
      if (report !== undefined && typeof report !== 'string') throw new Error('a bad report');
      return offersOf(desk).offer(
        text(args['device'], 'device'),
        text(args['id'], 'session id'),
        report ?? null,
      );
    }
    case 'devices.offer-outcome':
      return offersOf(desk).outcome(text(args['id'], 'session id'));
    case 'devices.offer-answer':
      return desk.offerRelay?.answer(text(args['key'], 'offer'), parseOfferAnswer(args)) ?? false;
    case 'devices.send-file': {
      if (!desk.sendFile) throw new Error('no file is sent through this host');
      const data = args['data'];
      if (typeof data !== 'string') throw new Error('no file');
      // Checked here too: the window is trusted to bound it, listen does not depend on that.
      if (data.length > LINK_FILE_MAX_BASE64)
        throw new Error('the file is too large to send through lotsman listen');
      const offer: { name?: string; mime?: string; meta?: unknown } = {};
      if (typeof args['name'] === 'string') offer.name = args['name'];
      if (typeof args['mime'] === 'string') offer.mime = args['mime'];
      if (args['meta'] !== undefined) offer.meta = args['meta'];
      const problem = offerProblem(offer);
      if (problem) throw new Error(problem);
      return { tid: await desk.sendFile(text(args['device'], 'device'), base64ToBytes(data), offer) };
    }
  }
}

/** A `devices.peers` answer as it came off the link: entries without the shape are dropped. */
export function parseDevicePeers(value: unknown): DevicePeer[] {
  if (!Array.isArray(value)) return [];
  const out: DevicePeer[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const v = item as Record<string, unknown>;
    if (typeof v['id'] !== 'string' || v['id'] === '' || typeof v['name'] !== 'string') continue;
    out.push({ id: v['id'], name: v['name'], online: v['online'] === true });
  }
  return out;
}

/** The window's end: the same shape as its own node's, every call over the link. */
export interface LinkedDevices {
  peers(): Promise<DevicePeer[]>;
  readonly fetcher: SessionFetcher;
  answer(id: string, text: string): Promise<string>;
  /** Take a session over from `device`: the steps go through `listen`'s node, `target` stays here. */
  takeOver(
    device: string,
    request: Omit<TakeOverRequest, 'toDevice'>,
    target: TakeOverTarget,
  ): Promise<TakeOverResult>;
  /** Bytes to `device` as a file through `listen`'s node; resolves with the transfer id. */
  sendFile(device: string, bytes: Uint8Array, offer: FileOffer): Promise<string>;
  /** Move a session `listen` runs to another device, on `listen`'s node. */
  readonly offers: OfferSource;
  /** Take the sessions other devices offer, as long as the link lives. */
  takeOffers(receive: (offer: SessionOffer) => Promise<OfferAnswer>): Promise<void>;
  /** One request about copied settings to a device, through `listen`'s node. */
  readonly copyCall: CopyCall;
  /** Answer those of other devices, as long as the link lives. */
  takeCopies(receive: (request: CopyRequest) => Promise<CopyReply>): Promise<void>;
}

/** An answer off the link: the device's value, or its refusal as the `RpcError` it was. */
function stepAnswer(reply: unknown): unknown {
  if (typeof reply !== 'object' || reply === null) throw new Error('a malformed answer of a device');
  const { refused } = reply as { refused?: { code?: unknown; message?: unknown } };
  if (refused === undefined) return (reply as { value?: unknown }).value;
  throw new RpcError(String(refused?.code ?? 'error'), String(refused?.message ?? ''));
}

export function linkedDevices(caller: LinkCaller): LinkedDevices {
  const lists = new KnownLists();
  return {
    peers: async () => parseDevicePeers(await caller.call('devices.peers')),
    fetcher: {
      listSessions: async (device: string): Promise<WireSession[]> => {
        const sessions = await lists.ask(device, (have) => caller.call('devices.list', { device, have }));
        if (!sessions) throw new Error('a malformed session list');
        return sessions;
      },
      readSession: async (device: string, id: string, after?: number): Promise<WireTranscript> => {
        const reply = await caller.call(
          'devices.read',
          after === undefined ? { device, id } : { device, id, after },
        );
        const transcript = parseWireTranscript(reply);
        if (!transcript || transcript.id !== id) throw new Error('a malformed transcript');
        return transcript;
      },
      readPagePiece: async (device, id, page, at) => {
        try {
          return await caller.call('devices.page', { device, id, page, at });
        } catch (error) {
          // A host from before the call says exactly this, without a code: it runs since before an update.
          if (error instanceof Error && error.message === 'unknown call devices.page')
            throw Object.assign(new Error(error.message), { code: OLD_HOST });
          throw error;
        }
      },
    },
    answer: async (id, text) => {
      const reply = await caller.call('devices.answer', { id, text });
      return typeof reply === 'string' ? reply : '';
    },
    takeOver: (device, request, target) => {
      const call: TakeOverCall = async (method, params) =>
        stepAnswer(await caller.call('devices.take-over', { device, method, params }));
      // `toDevice` stays empty: the source marks the session with the device its ticket belongs to.
      return takeOver({ ...request, toDevice: '' }, remoteTakeOverSource(call), target);
    },
    offers: {
      prepare: async (device, id, round) => {
        const reply = await caller.call('devices.offer-prepare', { device, id, round });
        const report = (reply as { report?: unknown } | null)?.report;
        return typeof report === 'string' ? report : null;
      },
      offer: async (device, id, report) =>
        parseOfferAnswer(
          await caller.call('devices.offer', { device, id, ...(report === null ? {} : { report }) }),
        ),
      outcome: async (id): Promise<OfferOutcome> => {
        const reply = (await caller.call('devices.offer-outcome', { id })) as {
          state?: unknown;
          message?: unknown;
        } | null;
        if (reply?.state === 'moved') return { state: 'moved' };
        return { state: 'kept', message: typeof reply?.message === 'string' ? reply.message : '' };
      },
    },
    takeOffers: async (receive) => {
      caller.listen((frame) => {
        if (frame['event'] !== EVENT_OFFER) return;
        const offer = parseSessionOffer(frame['offer']);
        const key = frame['key'];
        if (!offer || typeof key !== 'string') return;
        void receive(offer)
          .catch((error: unknown): OfferAnswer => ({
            accepted: false,
            message: error instanceof Error ? error.message : String(error),
          }))
          .then((answer) => caller.call('devices.offer-answer', { key, ...answer }))
          // The link went away: `listen` answered for this window when it closed.
          .catch(() => undefined);
      });
      // A host that was started again has not heard of it.
      caller.onRelink(() => void caller.call(OP_TAKE_OFFERS).catch(() => undefined));
      await caller.call(OP_TAKE_OFFERS);
    },
    copyCall: async (device, method, params) =>
      stepAnswer(await caller.call('devices.copy-call', { device, method, params })),
    takeCopies: async (receive) => {
      caller.listen((frame) => {
        if (frame['event'] !== EVENT_COPY) return;
        const request = parseCopyRequest(frame['request']);
        const key = frame['key'];
        if (!request || typeof key !== 'string') return;
        void receive(request)
          // Without its text, which may quote what it could not handle; `{}` is a no (`parseCopyReply`).
          .catch(() => ({}))
          .then((reply) => caller.call('devices.copy-answer', { key, reply }))
          .catch(() => undefined);
      });
      caller.onRelink(() => void caller.call(OP_TAKE_COPIES).catch(() => undefined));
      await caller.call(OP_TAKE_COPIES);
    },
    sendFile: async (device, bytes, offer) => {
      if (bytes.length > LINK_FILE_MAX_BYTES)
        throw new Error(
          `the file is too large to send through lotsman listen (at most ${Math.floor(LINK_FILE_MAX_BYTES / (1024 * 1024))} MiB)`,
        );
      const problem = offerProblem(offer);
      if (problem) throw new Error(problem);
      const reply = await caller.call('devices.send-file', {
        device,
        data: bytesToBase64(bytes),
        ...(offer.name !== undefined ? { name: offer.name } : {}),
        ...(offer.mime !== undefined ? { mime: offer.mime } : {}),
        ...(offer.meta !== undefined ? { meta: offer.meta } : {}),
      });
      const tid = typeof reply === 'object' && reply !== null ? (reply as { tid?: unknown }).tid : undefined;
      if (typeof tid !== 'string') throw new Error('a malformed answer to a file');
      return tid;
    },
  };
}
