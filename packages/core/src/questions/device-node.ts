/**
 * The peer node of `lotsman listen` and the `devices` question channel (ADR 0030, plan step 2.2).
 *
 * Built on `@gjsify/peer`: a TLS endpoint, the signed UDP beacon plus the manual addresses of the
 * device list, and one `PeerLink` per paired device (parallel path race, reconnect). On top of it:
 *
 * - **Out.** Every open question asked *here* goes to each connected device the person gave `view`.
 *   On (re)connect all questions still open go out again. When a question closes, the origin says
 *   so (`q.resolved`) and names the device it was answered on.
 * - **In.** A question from another device is kept in the question store as a **mirror**
 *   (`Question.origin`), under a local id `R1`, `R2`, … so the window and `lotsman questions` show it.
 *   A mirror holds no session, no action and no token.
 * - **Answers.** Answering a mirror sends the text to the origin (`q.answer`). The origin checks the
 *   channel's device against the rights (`view`, and `grant` for a permission, `reply` for a reply or
 *   person question; revoked devices never) and then calls `answerQuestion` like any other channel,
 *   so **the first answer wins** and a yes mints its single-use token **there**, nowhere else.
 *
 * An agent never answers: the only way in is a request on a channel of a paired device, and what a
 * device carries is a person's answer (ADR 0014, ADR 0023). Rights say which *kind* of answer a
 * device may carry; they are never a stored permission.
 *
 * No `gi://` here: the peer package reaches `Gio.NetworkMonitor` itself, and only on GJS.
 */

import { basename } from 'node:path';
import type { BlobDecision, BlobOffer } from '@gjsify/peer';
import { FILE_MAX_BYTES, promptOf } from '../files.ts';
import {
  BeaconService,
  CandidateBook,
  PeerEndpoint,
  PeerLink,
  RpcError,
  type BeaconOptions,
  type Channel,
  type Device,
  type DeviceIdentity,
  type DeviceList,
  type PeerLinkOptions,
  type RelayAccess,
  type RelayStatus,
} from '@gjsify/peer';

import {
  archivedIds,
  isAgentChild,
  isPageName,
  type ListedSession,
  type TailWindow,
  type TranscriptTail,
} from '@lotsman/session';

import { _, fmt } from '../i18n.ts';
import { mayCall, type Principal } from '../host/host-calls.ts';
import type { FrameLink } from '../host/local-link.ts';
import { DeviceTunnels } from '../host/device-tunnels.ts';
import { TUNNEL_TOPIC } from '../host/tunnel.ts';
import type { QuestionBook } from '../task/deps.ts';
import {
  AllowedRooms,
  InternetStates,
  mayMeetOverInternet,
  type InternetState,
} from '../devices-internet.ts';
import { DEVICES_APP_ID, knownRights, mayAnswer, mergeDeviceList } from '../devices.ts';
import type { AnswerResult } from './answer.ts';
import { PresenceGrace } from './presence-grace.ts';
import { BeaconTargets, SoughtDevices } from './beacon-thrift.ts';
import type { QuestionChannel } from './channel.ts';
import {
  MIRROR_ID_PREFIX,
  findQuestions,
  isOpen,
  nextQuestionId,
  parseAnswer,
  type AnswerKind,
  type Question,
  type QuestionKind,
} from './question.ts';
import { parseQuestionCard, type QuestionCard } from './question-card.ts';
import {
  KnownLists,
  METHOD_READ,
  METHOD_SESSIONS,
  READ_WINDOW,
  listAnswer,
  parseWireTranscript,
  toWireSession,
  toWireTranscript,
  wireListed,
  type WireSession,
  type WireTranscript,
} from './remote-sessions.ts';
import { METHOD_PAGE, toWirePagePiece } from './remote-page.ts';
import { WINDOW_ID_PREFIX, WINDOW_USER } from './window-publish.ts';
import {
  METHOD_ROUND,
  ROUND_WAIT_MS,
  TOPIC_MOVED,
  TakeOverServer,
  remoteTakeOverSource,
  type TakeOverHost,
} from './take-over-link.ts';
import {
  METHOD_OFFER,
  OfferSender,
  serveOffer,
  type OfferAnswer,
  type OfferSource,
  type SessionOffer,
} from './offer-link.ts';
import { isCopyMethod, serveCopy, type CopyMethod, type CopyReply, type CopyRequest } from './copy-link.ts';
import { takeOver, type TakeOverRequest, type TakeOverResult, type TakeOverTarget } from '../take-over.ts';

/** What crosses the wire for an open question: what the person is shown, never a session or a digest. */
export interface WireQuestion {
  readonly id: string;
  readonly user: string;
  readonly task: string;
  readonly kind: QuestionKind;
  readonly text: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly acceptsCode?: boolean;
  readonly deferred?: boolean;
  /** A window chat's `lotsman_ask_person` (ADR 0032): the offered answers. */
  readonly choices?: readonly string[];
  /** A window question only (ADR 0034): the session it waits in, so the viewer can go to its card. */
  readonly sessionId?: string;
  /** A window question only: what its card shows, so the viewer draws the same card. */
  readonly card?: QuestionCard;
}

export interface WireResolved {
  readonly id: string;
  readonly user: string;
  readonly status: 'answered' | 'expired' | 'cancelled';
  readonly answer: AnswerKind | null;
  /** The name of the device the question was answered on. */
  readonly by: string;
}

const TOPIC_OPEN = 'q.open';
const TOPIC_RESOLVED = 'q.resolved';
const METHOD_ANSWER = 'q.answer';

/** Answers that did not take: the question stays as it was. */
const NOT_TAKEN = new Set(['unknown', 'dropped', 'expired', 'busy', 'invalid']);

const ID_PATTERN = /^[A-Za-z]\d{1,6}$/;
const MAX_TEXT = 20_000;

function isString(value: unknown, max = 500): value is string {
  return typeof value === 'string' && value.length <= max;
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/** Read an `q.open` payload from a device; anything malformed is `null` and ignored. */
export function parseWireQuestion(value: unknown): WireQuestion | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!isString(v['id'], 16) || !ID_PATTERN.test(v['id'])) return null;
  if (!isString(v['user']) || !isString(v['task'])) return null;
  if (v['kind'] !== 'permission' && v['kind'] !== 'reply' && v['kind'] !== 'person') return null;
  if (!isString(v['text'], MAX_TEXT) || !isDate(v['createdAt']) || !isDate(v['expiresAt'])) return null;
  return {
    id: v['id'],
    user: v['user'],
    task: v['task'],
    kind: v['kind'],
    text: v['text'],
    createdAt: v['createdAt'],
    expiresAt: v['expiresAt'],
    ...(v['acceptsCode'] === true ? { acceptsCode: true } : {}),
    ...(v['deferred'] === true ? { deferred: true } : {}),
    ...(wireChoices(v['choices']) ? { choices: v['choices'] as string[] } : {}),
    ...(isString(v['sessionId'], 200) && v['sessionId'] !== '' ? { sessionId: v['sessionId'] } : {}),
    ...withCard(parseQuestionCard(v['card'])),
  };
}

const withCard = (card: QuestionCard | null): { card?: QuestionCard } => (card ? { card } : {});

function wireChoices(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 6 && value.every((choice) => isString(choice, 200));
}

export function parseWireResolved(value: unknown): WireResolved | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!isString(v['id'], 16) || !ID_PATTERN.test(v['id']) || !isString(v['user'])) return null;
  if (v['status'] !== 'answered' && v['status'] !== 'expired' && v['status'] !== 'cancelled') return null;
  const answer = v['answer'] === 'yes' || v['answer'] === 'no' || v['answer'] === 'text' ? v['answer'] : null;
  return {
    id: v['id'],
    user: v['user'],
    status: v['status'],
    answer,
    by: isString(v['by'], 200) ? v['by'] : '',
  };
}

/**
 * Where a device endpoint listens: every interface. `@gjsify/peer` defaults to loopback, but the
 * addresses a pairing code and the beacon announce are LAN addresses, so a loopback listener is
 * unreachable from any other device (found in the first two-device run, 2026-12-13).
 */
export const DEVICE_LISTEN_HOST = '0.0.0.0';

export interface DeviceNodeOptions {
  readonly identity: DeviceIdentity;
  /** The device list. The node keeps it current with `refreshDevices` and never writes it. */
  readonly devices: DeviceList;
  /** This device's name, shown to others as the place a question was answered. */
  readonly name: string;
  readonly questions: QuestionBook;
  readonly now?: () => Date;
  /** What a remote answer ends in: `answerQuestion` over this device's own deps. Same as every channel. */
  readonly answer: (id: string, text: string) => Promise<AnswerResult>;
  /** Port and address to listen on; default any port on all interfaces. */
  readonly port?: number;
  readonly host?: string;
  /** `false`: no beacon, manual addresses only. */
  readonly beacon?: false | Partial<Omit<BeaconOptions, 'identity' | 'app' | 'devices' | 'port'>>;
  readonly link?: Partial<Omit<PeerLinkOptions, 'candidates'>>;
  /**
   * The person's relay (ADR 0059). `access` is asked again and again, so a relay that was set up or removed
   * applies without a restart. Absent: devices are met on direct paths only, and no rooms are agreed on.
   */
  readonly relay?: {
    readonly access: () => RelayAccess | undefined;
    /** Where the room secrets are kept; in memory without it. */
    readonly roomsFile?: string;
    /** Head start of the direct paths. Default 3 s. */
    readonly delayMs?: number;
  };
  readonly heartbeatMs?: number;
  readonly deadAfterMs?: number;
  /** How long a device stays online after its last channel closed (a path swap). Default 5 s. */
  readonly onlineGraceMs?: number;
  /** How long an open tunnel waits for a new channel (ADR 0059 §13). Default 45 s. */
  readonly tunnelGraceMs?: number;
  /** How often the question store is compared with what each device was told. Default 2 s. */
  readonly syncMs?: number;
  /** How long a remote answer waits for `answerQuestion` before it reports "continuing". Default 5 s. */
  readonly answerWaitMs?: number;
  /** Timeout of a forwarded answer. Default 30 s. */
  readonly forwardTimeoutMs?: number;
  readonly log?: (line: string) => void;
  /**
   * The sessions this device serves to a device with `view` (`s.list`, `s.read`, ADR 0034). Absent:
   * it serves none and answers both with an empty list.
   */
  readonly sessions?: SessionSource;
  /**
   * Hand sessions over to a device with `move` (ADR 0040): what this device does as the source of a
   * take-over. Absent: it hands none over, and answers `s.take` with a refusal.
   */
  readonly takeOver?: TakeOverHost;
  /**
   * Another device offers a session (`s.offer`, ADR 0040): the window takes it with the pull it already
   * has, and answers at once whether it will. The node checked the sender's `start` right. Absent: every
   * offer is refused, because no window can take one here.
   */
  readonly takeOffer?: (offer: SessionOffer) => Promise<OfferAnswer>;
  /**
   * A request about copied settings (`copy.*`, ADR 0070), for the window here. The node checked the sender and, for
   * an offer, its `start` right. Absent: every one is refused, because nobody can be asked here.
   */
  readonly copies?: (request: CopyRequest) => Promise<CopyReply>;
  /**
   * A session moved, on this device or on another one: the window refreshes its lists. Display only: a
   * peer announced it, so it never marks a record. The mark is written by the source's own `finish`.
   */
  readonly moved?: (event: { readonly id: string; readonly from: string; readonly to: string }) => void;
  /**
   * Serve a tunnel a paired device opened (plan 4.8): the session host's calls with this device as the
   * principal (`principalOf`). Absent: a tunnel is closed at once and the device's chat says so.
   */
  readonly tunnels?: (deviceId: string, link: FrameLink) => void;
  /**
   * Files from paired devices (ADR 0036). The node checks the device and its `files` right and the
   * per-file cap; `accept` says where it lands (and may refuse, e.g. a full inbox), `received` gets
   * the stored file. Absent: every offer is refused.
   */
  readonly files?: {
    accept(device: Device, offer: BlobOffer & { readonly tid: string }): BlobDecision;
    received(device: Device, offer: BlobOffer & { readonly tid: string }, path: string): void;
  };
}

/** For the channel that stays when two were dialled: it was there 4 to 8 ms later. Who waits sees "Loading…". */
const OTHER_CHANNEL_MS = 1_000;

/**
 * Where the node reads the sessions it serves, on every call. **Other devices ask every two seconds, for as
 * long as their window is open**, so neither answer may cost a pass over the transcripts.
 */
export interface SessionSource {
  /** What `s.list` shows. There is no transcript in it, and none is to be read for it. */
  heads(): readonly ListedSession[];
  /** The end of one session's transcript for `s.read`; `undefined` for a session that is not served. */
  tail(sessionId: string, window: TailWindow): TranscriptTail | undefined;
  /** A page of a line of this session (ADR 0066); `null` for one that is not served or not kept. Absent: none is. */
  page?(sessionId: string, name: string): string | null;
  /** Whether a turn runs in this session now; absent: never said. */
  running?(sessionId: string): boolean;
  /** Whether an agent of its own runs for this session, working or not; absent: never said. */
  agentRuns?(sessionId: string): boolean;
}

/** Whether a device is connected to this node now, and when it was last seen: what the Devices page shows. */
export interface DevicePresence {
  readonly id: string;
  readonly connected: boolean;
  readonly lastSeen: number | null;
  /** Connected through the relay. */
  readonly relayed?: boolean;
  /** For a device that may be met over the internet, while a relay is set up. */
  readonly internet?: InternetState;
}

const none = (mode: AnswerResult['mode'], message: string, question: Question | null): AnswerResult => ({
  mode,
  message,
  question,
  run: null,
});

export class DeviceNode {
  readonly #options: DeviceNodeOptions;
  readonly #endpoint: PeerEndpoint;
  readonly #candidates: CandidateBook;
  readonly #links = new Map<string, PeerLink>();
  /** Per connected device: question key → what it was last told (`open`, or the closing status). */
  readonly #told = new Map<string, Map<string, string>>();
  /** The lists of other devices as last read (`listSessions`); memory only, gone with the right to see them. */
  readonly #lists = new KnownLists();
  /** Who answered a question of ours remotely, so the resolution can name the device. */
  readonly #answeredBy = new Map<string, string>();
  readonly #tunnels: DeviceTunnels;
  readonly #takes: TakeOverServer;
  readonly #sender: OfferSender;
  readonly #presence: PresenceGrace;
  readonly #rooms: AllowedRooms | undefined;
  readonly #internet: InternetStates;
  /** Relay and allowed devices as last applied. */
  #relayed = '';
  #beacon: BeaconService | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #port = 0;
  #stopped = true;

  /** The `QuestionChannel` named `devices`: a message about a question is a reason to sync now. */
  readonly channel: QuestionChannel;

  constructor(options: DeviceNodeOptions) {
    this.#options = options;
    this.#candidates = new CandidateBook(options.devices);
    this.#presence = new PresenceGrace(options.onlineGraceMs ?? 5000, () => this.#now().getTime());
    this.#internet = new InternetStates(() => this.#now().getTime());
    const { relay } = options;
    try {
      this.#rooms = relay && new AllowedRooms(options.devices, relay.roomsFile);
    } catch (error) {
      // A broken file takes the way over the internet, not the devices at home.
      this.#log(`no relay: ${describe(error)}`);
    }
    this.#endpoint = new PeerEndpoint({
      identity: options.identity,
      app: DEVICES_APP_ID,
      name: options.name,
      devices: options.devices,
      handler: (method, params, context) => this.#handle(method, params, context.device),
      ...(options.heartbeatMs !== undefined ? { heartbeatMs: options.heartbeatMs } : {}),
      ...(options.deadAfterMs !== undefined ? { deadAfterMs: options.deadAfterMs } : {}),
      ...(relay && this.#rooms
        ? {
            relay: {
              access: relay.access,
              rooms: this.#rooms,
              ...(relay.delayMs !== undefined ? { delayMs: relay.delayMs } : {}),
            },
          }
        : {}),
    });
    this.#tunnels = new DeviceTunnels({
      channelFor: (id) => this.#endpoint.channelFor(id),
      serve: (id) => {
        const serve = this.#options.tunnels;
        return serve && !this.#isRevoked(id) ? (link) => serve(id, link) : null;
      },
      ...(options.tunnelGraceMs !== undefined ? { graceMs: options.tunnelGraceMs } : {}),
    });
    this.#takes = new TakeOverServer({
      devices: options.devices,
      host: options.takeOver,
      now: () => this.#now().getTime(),
      announce: (topic, data) => this.#announceMoved(topic, data),
      log: (line) => this.#log(line),
      onTicket: (event) => this.#sender.note(event),
    });
    this.#sender = new OfferSender({
      devices: options.devices,
      host: options.takeOver,
      now: () => this.#now().getTime(),
      request: (device, method, params) => this.#request(device, method, params),
    });
    this.#endpoint.on('channel', (channel: Channel) => this.#attach(channel));
    this.#endpoint.on('relay', (status: RelayStatus) => {
      if (status.state === 'waiting') this.#internet.waiting(status.deviceId);
      else this.#internet.failed(status.deviceId, status.error);
    });
    this.channel = {
      name: 'devices',
      send: () => {
        this.sync();
      },
    };
  }

  get port(): number {
    return this.#port;
  }

  get deviceId(): string {
    return this.#endpoint.deviceId;
  }

  /** Whether a channel to this device is open right now. */
  connected(deviceId: string): boolean {
    return this.#endpoint.channelFor(deviceId)?.isOpen === true;
  }

  /** Every paired device: connected now, and last seen. Written to the presence file for other processes. */
  presence(): DevicePresence[] {
    return this.#options.devices.list().map((device) => {
      const { id } = device;
      const state = this.#mayRelay(id) ? this.#internetState(id) : undefined;
      return {
        id,
        connected: device.revokedAt === undefined && (this.connected(id) || this.#presence.online(id)),
        lastSeen: device.lastSeen ?? null,
        ...(this.#endpoint.channelFor(id)?.path === 'relayed' ? { relayed: true } : {}),
        ...(state ? { internet: state } : {}),
      };
    });
  }

  #internetState(deviceId: string): InternetState | undefined {
    return this.#rooms?.knows(deviceId) ? this.#internet.of(deviceId) : 'unmet';
  }

  #mayRelay(deviceId: string): boolean {
    return (
      this.#options.relay?.access() !== undefined && mayMeetOverInternet(this.#options.devices.get(deviceId))
    );
  }

  #endRelayed(channel: Channel): void {
    channel.close('not over the internet any more');
  }

  /** Bring what goes over the relay in line with its settings and with the devices that may. */
  #applyRelay(): void {
    const { relay, devices } = this.#options;
    if (!relay || this.#stopped) return;
    const access = relay.access();
    const allowed = devices.list().filter(({ id }) => this.#mayRelay(id));
    for (const { id } of devices.list()) {
      const channel = this.#endpoint.channelFor(id);
      if (channel?.path === 'relayed' && !this.#mayRelay(id)) this.#endRelayed(channel);
    }
    const now = JSON.stringify([access?.url, access?.key, allowed.map(({ id }) => id).sort()]);
    if (now === this.#relayed) return;
    this.#relayed = now;
    this.#internet.clear();
    void this.#endpoint.startRelay().catch((error: unknown) => this.#log(`relay: ${describe(error)}`));
    for (const { id } of allowed) if (!this.connected(id)) this.#links.get(id)?.reconnectNow('relay');
  }

  async start(): Promise<number> {
    this.#stopped = false;
    this.#port = await this.#endpoint.listen(
      this.#options.port ?? 0,
      this.#options.host ?? DEVICE_LISTEN_HOST,
    );
    if (this.#options.beacon !== false) {
      const sought = new SoughtDevices(
        this.#options.devices,
        (id) => this.connected(id),
        () => this.#now().getTime(),
      );
      const targets = new BeaconTargets();
      const beacon = new BeaconService({
        identity: this.#options.identity,
        app: DEVICES_APP_ID,
        devices: sought,
        port: () => this.#port,
        // Read again for every beacon.
        get targets() {
          return targets.now();
        },
        ...(this.#options.beacon ?? {}),
      });
      // One goes out every five seconds; on a network that takes none the same line would fill the log.
      let told = '';
      beacon.on('error', (error: unknown) => {
        const problem = describe(error);
        if (problem !== told) this.#log(`beacon: ${problem}`);
        told = problem;
      });
      beacon.on('discovered', (device: Device, address: string) => {
        sought.heard(device.id);
        this.#candidates.seen(device.id, address);
        // Also with a channel: over the relay, this is the sign that a direct path may be possible again.
        this.#links.get(device.id)?.discovered();
      });
      try {
        await beacon.start();
        this.#beacon = beacon;
      } catch (error) {
        // No beacon (a port in use, no network): manual addresses still work.
        this.#log(`beacon not started: ${describe(error)}`);
      }
    }
    for (const { id, revokedAt } of this.#options.devices.list())
      if (revokedAt !== undefined && this.#rooms?.knows(id)) this.#rooms.delete(id);
    this.#linkDevices();
    this.#applyRelay();
    this.#timer = setInterval(() => {
      this.sync();
      // Reservations and offers end on their own time, not on the next request.
      this.#takes.sweep();
      this.#sender.sweep();
    }, this.#options.syncMs ?? 2000);
    this.#timer.unref?.();
    return this.#port;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#tunnels.stop();
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    // Nothing sweeps from here on: whoever waits for an outcome hears it now.
    this.#sender.close();
    this.#beacon?.stop();
    this.#beacon = undefined;
    for (const link of this.#links.values()) link.stop();
    this.#links.clear();
    this.#lists.clear();
    await this.#endpoint.close();
  }

  /** Call after a network change so devices on the LAN notice this one at once. */
  announce(): void {
    this.#beacon?.announce();
  }

  /** Take the device file's current state; starts links to new devices and drops mirrors of revoked ones. */
  refreshDevices(fresh: DeviceList): boolean {
    const known = new Map(this.#options.devices.list().map(({ id, addresses }) => [id, [...addresses]]));
    const changed = mergeDeviceList(this.#options.devices, fresh);
    // An attempt at an address nobody answers at hangs for minutes, and a link makes one at a time: a device
    // with a new address gets a new link, or the address would have to wait for that.
    for (const { id, addresses } of this.#options.devices.list()) {
      const before = known.get(id);
      if (!before || addresses.every((address) => before.includes(address))) continue;
      if (this.connected(id)) {
        // It may be the direct way out of a connection over the relay.
        this.#links.get(id)?.discovered();
        continue;
      }
      this.#links.get(id)?.stop();
      this.#links.delete(id);
    }
    if (!this.#stopped) this.#linkDevices();
    this.#applyRelay();
    this.#dropRevokedMirrors();
    return changed;
  }

  // ─── out: our questions to the devices that may see them ─────────────────────────────────────

  /** Compare the store with what each connected device was told, and tell it the difference. */
  sync(): void {
    if (this.#stopped) return;
    this.#dropRevokedMirrors();
    const now = this.#now();
    const local = this.#options.questions.read().filter((question) => question.origin === undefined);
    for (const [deviceId, told] of this.#told) {
      const channel = this.#endpoint.channelFor(deviceId);
      const device = this.#options.devices.get(deviceId);
      if (!channel?.isOpen || !device || device.revokedAt !== undefined) continue;
      if (!device.rights.includes('view')) continue;
      let sent = 0;
      for (const question of local) {
        const key = keyOf(question.user, question.id);
        const state = told.get(key);
        try {
          if (isOpen(question, now)) {
            if (state === 'open') continue;
            channel.publish(TOPIC_OPEN, toWire(question));
            told.set(key, 'open');
            sent += 1;
          } else if (state === 'open' || state === undefined) {
            // `undefined`: this device was never told about it on this link. It may still hold a mirror
            // from before (answered while it was away, #358), so it hears the close once; a device with
            // no such mirror ignores it.
            const status = question.status === 'open' ? 'expired' : question.status;
            const resolved: WireResolved = {
              id: question.id,
              user: question.user,
              status,
              answer: question.answer,
              by: this.#answeredBy.get(key) ?? this.#options.name,
            };
            channel.publish(TOPIC_RESOLVED, resolved);
            told.set(key, status);
          }
        } catch (error) {
          this.#log(`${device.name}: ${describe(error)}`);
        }
      }
      if (sent > 0) this.#log(`${device.name}: sent ${sent} open question(s)`);
    }
  }

  // ─── in: what a device asks of us ─────────────────────────────────────────────────────────────

  async #handle(method: string, params: unknown, who: Device): Promise<unknown> {
    if (method === METHOD_SESSIONS || method === METHOD_READ || method === METHOD_PAGE)
      return this.#serveSessions(method, params, who);
    if (TakeOverServer.serves(method)) return this.#takes.handle(method, params, who);
    if (method === METHOD_OFFER) {
      try {
        const answer = await serveOffer(
          params,
          this.#options.devices.get(who.id),
          this.#options.name,
          this.#options.takeOffer,
        );
        this.#log(`${who.name}: offered a session, accepted`);
        return answer;
      } catch (error) {
        this.#log(`${who.name}: offered a session, refused (${describe(error)})`);
        throw error;
      }
    }
    if (isCopyMethod(method)) {
      const { devices, name, copies } = this.#options;
      try {
        const value = await serveCopy(method, params, devices.get(who.id), name, copies);
        this.#log(`${who.name}: ${method}`);
        return value;
      } catch (error) {
        this.#log(`${who.name}: ${method} refused`);
        throw error;
      }
    }
    if (method !== METHOD_ANSWER) throw new RpcError('unknown-method', `no method ${method}`);
    const p = typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {};
    if (!isString(p['id'], 16) || !isString(p['user']) || !isString(p['text'], MAX_TEXT))
      throw new RpcError('malformed', 'id, user and text are required');
    const { id, user, text } = { id: p['id'], user: p['user'], text: p['text'] };
    // The list is read now, not at connect: a right taken away applies to the next answer.
    const device = this.#options.devices.get(who.id);
    const question = findQuestions(this.#options.questions.read(), id, user).find(
      (candidate) => candidate.origin === undefined,
    );
    if (!device || device.revokedAt !== undefined) throw new RpcError('forbidden', 'device is revoked');
    if (!question) throw new RpcError('unknown-question', `there is no question ${id}`);
    if (!device.rights.includes('view') || !mayAnswer(device, question.kind)) {
      this.#log(`${device.name}: refused ${question.kind} answer to ${id} (no right)`);
      throw new RpcError(
        'forbidden',
        fmt(_('{device} may not answer this {kind} question'), {
          device: this.#options.name,
          kind: question.kind,
        }),
      );
    }
    const key = keyOf(question.user, question.id);
    const earlier = this.#answeredBy.get(key);
    this.#answeredBy.set(key, device.name);
    const done = this.#options.answer(id, text);
    const settled = await Promise.race([
      done.then((result) => ({ result })),
      new Promise<{ result: null }>((resolve) => {
        const timer = setTimeout(() => resolve({ result: null }), this.#options.answerWaitMs ?? 5000);
        timer.unref?.();
      }),
    ]);
    done.catch((error: unknown) => this.#log(`answer ${id}: ${describe(error)}`));
    if (settled.result === null) {
      // A reply question is still continuing its session; the store already says answered.
      this.#markAnsweredOn(question, device.name);
      this.#log(`${id} answered on ${device.name}`);
      this.sync();
      return { mode: 'continuing', message: _('the answer was taken; the session is continuing') };
    }
    const { result } = settled;
    if (NOT_TAKEN.has(result.mode)) {
      // Someone else's answer (or none) stands; do not claim this device answered.
      if (earlier === undefined) this.#answeredBy.delete(key);
      else this.#answeredBy.set(key, earlier);
    } else {
      this.#markAnsweredOn(question, device.name);
      this.#log(`${id} answered on ${device.name}`);
    }
    this.sync();
    return { mode: result.mode, message: result.message };
  }

  /**
   * `s.list`, `s.read` (ADR 0034 §4) and `s.page` (ADR 0066): the list is read now, not at connect, so a `view` taken away
   * applies to the next call. Only lines of the records cross, never tool input or images; a page only when it is
   * asked for by the name on its line.
   */
  #serveSessions(method: string, params: unknown, who: Device): unknown {
    const device = this.#options.devices.get(who.id);
    if (!device || device.revokedAt !== undefined) throw new RpcError('forbidden', 'device is revoked');
    // The same table the session host checks (`mayCall`), so 4.8's `s.prompt`/`s.cancel` are rows of it.
    const principal = { kind: 'device', id: device.id, rights: knownRights(device) } as const;
    if (!mayCall(principal, 'list').ok)
      throw new RpcError(
        'forbidden',
        fmt(_('{device} does not show its sessions to you'), { device: this.#options.name }),
      );
    const p = typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {};
    if (method === METHOD_SESSIONS) {
      const records = this.#options.sessions?.heads() ?? [];
      const now = this.#now();
      const waiting = new Set(
        this.#options.questions
          .read()
          .filter((q) => q.origin === undefined && q.sessionId !== '' && isOpen(q, now))
          .map((q) => q.sessionId),
      );
      const running = this.#options.sessions?.running;
      const restarts = mayCall(principal, 'restart').ok ? this.#options.sessions?.agentRuns : undefined;
      const archived = archivedIds(records);
      const mayArchive = mayCall(principal, 'archive').ok;
      const sessions = wireListed(records, archived).map((record) =>
        toWireSession(
          record,
          waiting.has(record.id) ? 'waiting' : running?.(record.id) ? 'running' : undefined,
          device.id,
          restarts?.(record.id) === true,
          {
            archived: archived.has(record.id),
            mayArchive: mayArchive && !isAgentChild(record),
            mayFavourite: mayArchive && record.parent === undefined && !archived.has(record.id),
          },
        ),
      );
      return listAnswer(sessions, p['have']);
    }
    const id = p['id'];
    const after = p['after'];
    if (!isString(id, 200)) throw new RpcError('malformed', 'id is required');
    if (method === METHOD_PAGE) return this.#servePage(id, p);
    if (after !== undefined && !(Number.isInteger(after) && (after as number) >= 0))
      throw new RpcError('malformed', 'after is an index');
    const tail = this.#options.sessions?.tail(id, {
      max: READ_WINDOW,
      ...(after === undefined ? {} : { after: after as number }),
    });
    if (!tail) throw new RpcError('unknown-session', `there is no session ${id}`);
    return toWireTranscript(tail);
  }

  #servePage(id: string, { page: name, at }: Readonly<Record<string, unknown>>): unknown {
    if (!isPageName(name) || !Number.isSafeInteger(at) || (at as number) < 0)
      throw new RpcError('malformed', 'page is a name and at a position');
    const html = this.#options.sessions?.page?.(id, name) ?? null;
    const piece = html === null ? null : toWirePagePiece(html, at as number);
    if (!piece) throw new RpcError('unknown-page', 'there is no such page');
    return piece;
  }

  /**
   * The sessions of a connected device (`s.list`); throws when it is not connected or refuses. The same array
   * as the last time when nothing changed there.
   */
  async listSessions(deviceId: string): Promise<WireSession[]> {
    const sessions = await this.#lists.ask(deviceId, (have) =>
      this.#request(deviceId, METHOD_SESSIONS, { have }),
    );
    if (!sessions) throw new Error('a malformed session list');
    return sessions;
  }

  /** A transcript window of a session on a connected device (`s.read`). */
  async readSession(deviceId: string, id: string, after?: number): Promise<WireTranscript> {
    const reply = await this.#request(deviceId, METHOD_READ, after === undefined ? { id } : { id, after });
    const transcript = parseWireTranscript(reply);
    if (!transcript || transcript.id !== id) throw new Error('a malformed transcript');
    return transcript;
  }

  /**
   * The piece of a page there from byte `at` on (`s.page`), as it came: `fetchPage` checks it. When both
   * sides dialled at once, one of the two channels is closed as a duplicate with what was asked on it, a moment after the
   * device was there and sometimes some ms before the other one is. The piece is asked for once more on that one: reading
   * it twice changes nothing.
   */
  async readPagePiece(deviceId: string, id: string, page: string, at: number): Promise<unknown> {
    const ask = async (): Promise<unknown> => {
      await this.#otherChannel(deviceId);
      return this.#request(deviceId, METHOD_PAGE, { id, page, at });
    };
    try {
      return await ask();
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'closed') throw error;
      return ask();
    }
  }

  /** Resolves when there is a channel to the device, or after `OTHER_CHANNEL_MS` without one. */
  #otherChannel(deviceId: string): Promise<void> {
    if (this.connected(deviceId)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.#endpoint.off('channel', look);
        resolve();
      };
      const look = (): void => {
        if (this.connected(deviceId)) done();
      };
      const timer = setTimeout(done, OTHER_CHANNEL_MS);
      this.#endpoint.on('channel', look);
    });
  }

  async #request(deviceId: string, method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const channel = this.#endpoint.channelFor(deviceId);
    if (!channel?.isOpen) throw new Error('not connected');
    return channel.request(method, params, timeoutMs ?? this.#options.forwardTimeoutMs ?? 30_000);
  }

  /**
   * One request of a take-over (`s.take` … `s.release`) to a connected device. A window drives a take-over
   * with it through `listen`'s node (`devices.take-over`); any other method is refused here.
   */
  async takeOverCall(deviceId: string, method: string, params: unknown): Promise<unknown> {
    if (!TakeOverServer.serves(method)) throw new Error(`${method} is no step of a take-over`);
    return this.#request(deviceId, method, params, method === METHOD_ROUND ? ROUND_WAIT_MS : undefined);
  }

  /**
   * Take the session `request.sessionId` over from a connected device (ADR 0040). `target` is this
   * device's side: the card, filing the session, starting the agent. The source is untouched until the
   * target adopted, and a failure on the way leaves it where it was.
   */
  async takeOver(
    deviceId: string,
    request: Omit<TakeOverRequest, 'toDevice'>,
    target: TakeOverTarget,
  ): Promise<TakeOverResult> {
    const source = remoteTakeOverSource((method, params) => this.takeOverCall(deviceId, method, params));
    const result = await takeOver({ ...request, toDevice: this.deviceId }, source, target);
    if (result.state === 'moved' || result.state === 'unconfirmed') {
      try {
        this.#options.moved?.({ id: request.sessionId, from: deviceId, to: this.deviceId });
      } catch {
        // a window callback must not turn a committed move into a failure
      }
    }
    return result;
  }

  /** One request about copied settings to a connected device (ADR 0070). What it carries is the window's. */
  async copyCall(deviceId: string, method: CopyMethod, params: unknown): Promise<unknown> {
    if (!isCopyMethod(method)) throw new Error('that is no step of a copy');
    return this.#request(deviceId, method, params);
  }

  /** Move a session of this device to a connected one: the round here, the offer, its outcome (ADR 0040). */
  get offers(): OfferSource {
    return this.#sender;
  }

  /** Tell every connected device a session moved: `s.moved {id, from, to}`. */
  #announceMoved(topic: string, data: unknown): void {
    const moved = data as { id: string; to: string };
    const event = { id: moved.id, from: this.deviceId, to: moved.to };
    for (const device of this.#options.devices.list()) {
      const channel = this.#endpoint.channelFor(device.id);
      if (!channel?.isOpen || device.revokedAt !== undefined || !device.rights.includes('view')) continue;
      try {
        channel.publish(topic, event);
      } catch (error) {
        this.#log(`${device.name}: ${describe(error)}`);
      }
    }
    this.#options.moved?.(event);
  }

  /**
   * A paired device as the session host sees it: its rights in this node's list, read now, so a right
   * taken away applies to its next call. A revoked or unknown device has none.
   */
  principalOf(deviceId: string): Principal {
    const device = this.#options.devices.get(deviceId);
    const rights = device && device.revokedAt === undefined ? knownRights(device) : [];
    return { kind: 'device', id: deviceId, rights };
  }

  /**
   * A tunnel to the session host of a connected device (plan 4.8): a `LinkCaller` over it follows and
   * drives that device's sessions as far as the device lets this one. Throws when it is not connected.
   */
  openTunnel(deviceId: string): FrameLink {
    if (!this.connected(deviceId)) throw new Error('not connected');
    return this.#tunnels.open(deviceId);
  }

  #isRevoked(deviceId: string): boolean {
    const device = this.#options.devices.get(deviceId);
    return !device || device.revokedAt !== undefined;
  }

  /** The window shows "answered on <device>" (ADR 0032): note the device on the answered question. */
  #markAnsweredOn(question: Question, name: string): void {
    const book = this.#options.questions.read();
    const mine = (q: Question): boolean =>
      q.id === question.id && q.user === question.user && q.origin === undefined && q.status === 'answered';
    if (!book.some(mine)) return;
    this.#options.questions.write(book.map((q) => (mine(q) ? { ...q, answeredOn: name } : q)));
  }

  // ─── mirrors: the other side of the same conversation ─────────────────────────────────────────

  /**
   * `deps.forward`: send an answer for a mirror to its origin and report what the origin said. The
   * origin decides (rights, first answer wins); this side only carries the person's text.
   */
  readonly forward = async (question: Question, text: string): Promise<AnswerResult> => {
    const origin = question.origin;
    if (!origin) return none('invalid', 'not a mirrored question', question);
    const channel = this.#endpoint.channelFor(origin.device);
    if (!channel?.isOpen)
      return none(
        'invalid',
        fmt(_('{device} is not connected; the question stays open'), { device: origin.name }),
        question,
      );
    try {
      const reply = (await channel.request(
        METHOD_ANSWER,
        { id: origin.id, user: question.user, text },
        this.#options.forwardTimeoutMs ?? 30_000,
      )) as { mode?: unknown; message?: unknown } | null;
      const mode = typeof reply?.mode === 'string' ? reply.mode : 'allowed';
      const message = typeof reply?.message === 'string' ? reply.message.slice(0, 500) : '';
      if (NOT_TAKEN.has(mode)) {
        return none(mode as AnswerResult['mode'], message, question);
      }
      const updated = this.#closeMirror(origin.device, question.id, {
        status: 'answered',
        answer: parseAnswer(text).kind,
        by: this.#options.name,
      });
      return {
        mode: mode as AnswerResult['mode'],
        message: fmt(_('{id} was answered on {device}'), { id: `#${question.id}`, device: origin.name }),
        question: updated ?? question,
        run: null,
      };
    } catch (error) {
      // A refusal comes back as the origin's own sentence.
      const message = error instanceof RpcError ? error.message : describe(error);
      return none('invalid', message, question);
    }
  };

  #attach(channel: Channel): void {
    const deviceId = channel.device.id;
    // It was on its way while the person turned this off.
    if (channel.path === 'relayed' && !this.#mayRelay(deviceId)) return this.#endRelayed(channel);
    // ADR 0036: every offer is checked when it arrives, against the list as it is now.
    const offers = new Map<string, BlobOffer & { tid: string }>();
    channel.onBlobOffer((offer) => {
      const decision = this.#offer(deviceId, offer);
      if (decision.accept) offers.set(offer.tid, offer);
      else this.#log(`${channel.device.name}: refused a file (${decision.why})`);
      return decision;
    });
    channel.onBlobDone((result) => {
      const offer = offers.get(result.tid);
      offers.delete(result.tid);
      const device = this.#options.devices.get(deviceId);
      if ('error' in result) {
        this.#log(`${channel.device.name}: a file did not arrive (${result.error})`);
        return;
      }
      if (offer && device) this.#options.files?.received(device, offer, result.path);
    });
    // A path swap replaces the channel every few seconds (parallel race): what the device was told
    // stays, so a swap resends nothing. Only a device that went away starts again from nothing.
    if (!this.#told.has(deviceId)) this.#told.set(deviceId, new Map());
    const device = this.#options.devices.get(deviceId);
    // A path swap is no news: log only when the device comes online.
    if (this.#presence.opened(deviceId))
      this.#log(
        `${channel.device.name}: connected (${channel.dialledByUs ? 'dialled' : 'accepted'}${channel.path === 'relayed' ? ', over the relay' : ''}), ` +
          `view ${device?.rights.includes('view') ? 'granted' : 'not granted'}, ` +
          `${this.#options.questions.read().filter((q) => q.origin === undefined && isOpen(q, this.#now())).length} open here`,
      );
    channel.on('event', (topic: string, data: unknown) =>
      topic === TUNNEL_TOPIC
        ? this.#tunnels.receive(deviceId, data)
        : this.#onEvent(channel.device, topic, data),
    );
    channel.once('close', () => {
      this.#tunnels.detached(deviceId, this.#isRevoked(deviceId));
      // Only forget if this channel is still the one in the table (a duplicate may have replaced it).
      if (this.#endpoint.channelFor(deviceId) === undefined) {
        this.#told.delete(deviceId);
        this.#presence.closed(deviceId);
      }
    });
    this.#tunnels.attached(deviceId);
    // A new channel gets every question still open, via the same diff.
    this.sync();
  }

  #offer(deviceId: string, offer: BlobOffer & { tid: string }): BlobDecision {
    const device = this.#options.devices.get(deviceId);
    if (!device || device.revokedAt !== undefined) return { accept: false, why: 'device is revoked' };
    if (!this.#options.files) return { accept: false, why: `${this.#options.name} takes no files` };
    if (!knownRights(device).includes('files'))
      return {
        accept: false,
        why: `${this.#options.name} takes no files from you: allow “Send files” for this device under Devices there`,
      };
    // An image for a prompt drives that session (§2), like `s.prompt`.
    if (promptOf(offer) !== null && !knownRights(device).includes('start'))
      return {
        accept: false,
        why: `${this.#options.name} takes no prompts from you: allow “Start sessions” for this device under Devices there`,
      };
    if (offer.size > FILE_MAX_BYTES)
      return { accept: false, why: `the file is larger than ${FILE_MAX_BYTES / (1024 * 1024)} MiB` };
    return this.#options.files.accept(device, offer);
  }

  /**
   * Send the file at `path` to a connected device (ADR 0036); resolves once it confirmed the hash.
   * Throws when it is not connected or refused, with its reason.
   */
  async sendFile(
    deviceId: string,
    source: string | Uint8Array,
    offer: { readonly name?: string; readonly mime?: string; readonly meta?: unknown } = {},
  ): Promise<string> {
    const channel = this.#endpoint.channelFor(deviceId);
    if (!channel?.isOpen) throw new Error('not connected');
    const name = offer.name ?? (typeof source === 'string' ? basename(source) : 'file');
    const { tid } = await channel.sendBlob(
      {
        name,
        ...(offer.mime !== undefined ? { mime: offer.mime } : {}),
        ...(offer.meta !== undefined ? { meta: offer.meta } : {}),
      },
      source,
    );
    return tid;
  }

  #onEvent(from: Device, topic: string, data: unknown): void {
    if (topic === TOPIC_OPEN) {
      const wire = parseWireQuestion(data);
      if (wire) this.#upsertMirror(from, wire);
    } else if (topic === TOPIC_RESOLVED) {
      const wire = parseWireResolved(data);
      if (wire) this.#resolveMirror(from, wire);
    } else if (topic === TOPIC_MOVED) {
      // Display only: the lists are asked again; nothing is believed from this frame.
      const v = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
      if (isString(v['id'], 200) && isString(v['to'], 200))
        this.#options.moved?.({ id: v['id'], from: from.id, to: v['to'] });
    }
  }

  #upsertMirror(from: Device, wire: WireQuestion): void {
    const book = this.#options.questions.read();
    const existing = book.find(
      (question) =>
        question.origin?.device === from.id && question.origin.id === wire.id && question.user === wire.user,
    );
    const name = this.#options.devices.get(from.id)?.name ?? from.name;
    const mirror: Question = {
      id: existing?.id ?? nextQuestionId(book, wire.user, MIRROR_ID_PREFIX),
      user: wire.user,
      task: wire.task,
      kind: wire.kind,
      sessionId: wire.sessionId ?? '',
      action: null,
      text: wire.text,
      createdAt: wire.createdAt,
      expiresAt: wire.expiresAt,
      status: 'open',
      answer: null,
      answeredAt: null,
      resolution: null,
      ...(wire.acceptsCode ? { acceptsCode: true } : {}),
      ...(wire.deferred ? { deferred: true } : {}),
      ...(wire.choices ? { choices: [...wire.choices] } : {}),
      ...(wire.card ? { card: wire.card } : {}),
      origin: { device: from.id, name, id: wire.id },
    };
    if (!existing) this.#log(`${name}: received a question (${wire.kind})`);
    this.#options.questions.write(
      existing ? book.map((question) => (question === existing ? mirror : question)) : [...book, mirror],
    );
  }

  #resolveMirror(from: Device, wire: WireResolved): void {
    const mirror = this.#options.questions
      .read()
      .find(
        (question) =>
          question.origin?.device === from.id &&
          question.origin.id === wire.id &&
          question.user === wire.user,
      );
    if (!mirror) return;
    const closed = this.#closeMirror(from.id, mirror.id, wire);
    if (closed?.status === 'answered' && mirror.status === 'open')
      this.#log(`${mirror.id} answered on ${wire.by || mirror.origin!.name}`);
  }

  #closeMirror(
    deviceId: string,
    localId: string,
    result: { status: 'answered' | 'expired' | 'cancelled'; answer: AnswerKind | null; by: string },
  ): Question | null {
    let updated: Question | null = null;
    const book = this.#options.questions.read().map((question) => {
      if (question.id !== localId || question.origin?.device !== deviceId) return question;
      if (question.status === 'answered') return (updated = question); // the first resolution stands
      updated = {
        ...question,
        status: result.status,
        answer: result.status === 'answered' ? result.answer : null,
        answeredAt: result.status === 'answered' ? this.#now().toISOString() : null,
        resolution:
          result.status === 'answered'
            ? fmt(_('answered on {device}'), { device: result.by || question.origin.name })
            : result.status === 'expired'
              ? _('expired on the device that asked it')
              : _('cancelled on the device that asked it'),
      };
      return updated;
    });
    if (updated) this.#options.questions.write(book);
    return updated;
  }

  /** A device that is revoked here can no longer be answered to: its open mirrors are cancelled. */
  #dropRevokedMirrors(): void {
    const book = this.#options.questions.read();
    let changed = false;
    const next = book.map((question) => {
      if (!question.origin || question.status !== 'open') return question;
      const device = this.#options.devices.get(question.origin.device);
      if (device && device.revokedAt === undefined) return question;
      changed = true;
      return {
        ...question,
        status: 'cancelled' as const,
        resolution: _('the device that asked it is revoked'),
      };
    });
    if (changed) this.#options.questions.write(next);
  }

  // ─── links ────────────────────────────────────────────────────────────────────────────────────

  #linkDevices(): void {
    for (const device of this.#options.devices.list()) {
      const link = this.#links.get(device.id);
      if (device.revokedAt !== undefined) {
        if (link) {
          link.stop();
          this.#links.delete(device.id);
        }
        this.#lists.forget(device.id);
        continue;
      }
      if (link) continue;
      const created = new PeerLink(this.#endpoint, device.id, {
        candidates: () => this.#candidates.candidates(device.id),
        ...this.#options.link,
      });
      created.on('error', (error: unknown) => this.#log(`${device.name}: ${describe(error)}`));
      this.#links.set(device.id, created);
      created.start().catch((error: unknown) => this.#log(`${device.name}: ${describe(error)}`));
    }
  }

  #now(): Date {
    return (this.#options.now ?? (() => new Date()))();
  }

  #log(line: string): void {
    this.#options.log?.(line);
  }
}

function keyOf(user: string, id: string): string {
  return `${user}/${id}`;
}

function toWire(question: Question): WireQuestion {
  return {
    id: question.id,
    user: question.user,
    task: question.task,
    kind: question.kind,
    text: question.text,
    createdAt: question.createdAt,
    expiresAt: question.expiresAt,
    ...(question.acceptsCode ? { acceptsCode: true } : {}),
    ...(question.deferred ? { deferred: true } : {}),
    ...(question.choices && question.choices.length > 0 ? { choices: [...question.choices] } : {}),
    // The session and the card only for a window question: a task's session has no card to go to.
    ...(question.user === WINDOW_USER && question.id.startsWith(WINDOW_ID_PREFIX) && question.sessionId !== ''
      ? { sessionId: question.sessionId, ...(question.card ? { card: question.card } : {}) }
      : {}),
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
