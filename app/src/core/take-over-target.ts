/**
 * The target side of a take-over (ADR 0040): what this device does when the person continues a session
 * that runs on another one. `TakeOverTarget` is what the order of steps (`takeOver`) drives; this builds
 * it from ports, so what is filed, started and taken back is tested without a window or an agent.
 *
 * **Nothing from the source is trusted.** The record is rebuilt for this device (its principal, its
 * place in a tree on another device, any mark it carried), the folder must exist here, and the agent's
 * file goes through `fileAgentState`, which checks what it files.
 *
 * **A failure leaves nothing behind.** `discard` removes the record, stops the agent and takes the
 * session file back; a session that was here before (it was moved away once and now comes back) is put
 * back as it was.
 */

import {
  namesFor,
  stateAgentOf,
  type StateAgent,
  type StateResult,
  type TakeOverPayload,
  type TakeOverTarget,
  type McpOffer,
} from '@lotsman/core';
import { isAbsolute } from 'node:path';

import {
  LOCAL_PRINCIPAL,
  cleanMcp,
  cleanWanted,
  isFavourite,
  isMoved,
  withMcp,
  withReported,
  withWanted,
  type SessionRecord,
} from '@lotsman/session';

import { _, fmt } from '../i18n.ts';

export interface TakeOverTargetPorts {
  /** The launcher ids this device can start. */
  agents(): readonly string[];
  /** Whether this device has that account of the agent (ADR 0056). */
  hasAccount(agent: string, account: string): boolean;
  /** The card: the old agent's report (`null` without a round), accepted or declined by the person. */
  review(report: string | null): Promise<'accept' | 'decline'>;
  isFolder(path: string): boolean;
  /** Whether a session of this device already runs in `path`: a folder the person uses. */
  knownFolder(path: string): boolean;
  /** The folder is one this device has not worked in; the person says whether the session may run there. */
  confirmFolder(path: string): Promise<boolean>;
  /** This device's MCP servers and their defaults (ADR 0052). */
  servers(): readonly McpOffer[];
  /** The session had servers that are off by default here; the person says whether it gets them. */
  confirmServers(names: readonly string[]): Promise<boolean>;
  /** Another folder for the session when the old one is not here; `null`: the person gave none. */
  chooseFolder?(cwd: string): Promise<string | null>;
  /** The stored session with this id, read fresh. */
  record(id: string): SessionRecord | undefined;
  /** File the record (replacing a moved one); throws when it cannot be written. */
  put(record: SessionRecord): void;
  /** Take the filed record away, or put `previous` back. */
  unput(id: string, previous: SessionRecord | undefined): void;
  fileState(
    agent: StateAgent,
    text: string,
    cwd: string,
    id: string,
    replace: boolean,
    account?: string,
  ): StateResult<{ path: string; backup?: string }>;
  unfileState(path: string, backup?: string): void;
  /** Open the session on its agent (`session/load`) and send `note` as the first message. */
  start(id: string, note: string): void | Promise<void>;
  /** Stop what `start` started. */
  stop(id: string): Promise<void>;
}

/**
 * The record as this device holds it. Built from a list of fields, not from a copy: what the other device
 * wrote in a field this list does not know does not come along. Its own principal, no tree on another
 * device, no mark, and the agent is the one of this device's list (`agentSource` is not carried; the account
 * is, once `adopt` has found it here). `mcp` is what `adoptedServers` left of its server names.
 */
export function adoptedRecord(record: SessionRecord, cwd: string, mcp: readonly string[]): SessionRecord {
  const base: SessionRecord = {
    id: record.id,
    agent: record.agent,
    cwd,
    principal: LOCAL_PRINCIPAL,
    boundTo: null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    title: record.title,
    reattach: 'load',
    turns: record.turns,
  };
  for (const key of ['agentTitle', 'userTitle', 'namedTitle', 'avatarIcon'] as const) {
    const value = record[key];
    if (typeof value === 'string') base[key] = value;
  }
  if (typeof record.agentAccount === 'string') base.agentAccount = record.agentAccount;
  // The person's star, for the list only (ADR 0067). What this list does not show as one has none here either.
  if (
    typeof record.favouriteAt === 'string' &&
    !Number.isNaN(Date.parse(record.favouriteAt)) &&
    isFavourite(record)
  )
    base.favouriteAt = record.favouriteAt;
  // The one mark on what it may do that comes along: it only takes away, so any value of it counts (ADR 0053).
  if ('supervised' in record) base.supervised = true;
  // The model and the effort only: a permission mode another device wrote there is dropped (ADR 0049).
  const chosen = withWanted(base, cleanWanted(record.wanted) ?? {});
  return withMcp(withReported(chosen, cleanWanted(record.reported) ?? {}), mcp);
}

/**
 * The servers a moved session gets here (ADR 0052). The names came from another device, so they decide only
 * among this device's own servers, and one that is off by default here needs the person's yes: `asks`. A
 * record that names none is from an older Lotsman there, and gets this device's defaults, never everything.
 */
export function adoptedServers(
  record: SessionRecord,
  offers: readonly McpOffer[],
): { readonly on: readonly string[]; readonly asks: readonly string[] } {
  const names = cleanMcp(record.mcp);
  const mine = namesFor(
    record.agent,
    offers.map((offer) => offer.name),
  );
  const had = offers
    .filter((offer) => mine.includes(offer.name))
    .filter((offer) => (names === null ? offer.on : names.includes(offer.name)));
  return {
    on: had.filter((offer) => offer.on).map((offer) => offer.name),
    asks: had.filter((offer) => !offer.on).map((offer) => offer.name),
  };
}

/** What this take-over was asked for; the transfer must be it. */
export interface TakeOverAsk {
  /** The agent the person's request named (launcher id). */
  readonly agent: string;
  /** The device the session comes from, as this device's list names it. */
  readonly from: string;
}

export function takeOverTarget(ports: TakeOverTargetPorts, ask: TakeOverAsk): TakeOverTarget {
  let filed: {
    readonly id: string;
    readonly previous: SessionRecord | undefined;
    state?: { readonly path: string; readonly backup?: string };
    started: boolean;
  } | null = null;

  return {
    hasAgent: (agent) => ports.agents().includes(agent),
    review: (report) => ports.review(report),

    adopt: async (transfer, note) => {
      const { record, state } = transfer as TakeOverPayload;
      // The agent named in the request is the one that runs, and the file is that agent's.
      if (record.agent !== ask.agent || !ports.agents().includes(record.agent))
        throw new Error(_('The transfer is not for the agent that was asked for.'));
      if (state && state.agent !== stateAgentOf(record.agent))
        throw new Error(_('The agent file does not belong to the agent of the session.'));
      // Never on another login instead: the conversation belongs to the account it was held on.
      const account = record.agentAccount;
      if (account !== undefined && !ports.hasAccount(record.agent, account))
        throw new Error(
          fmt(_('This device has no account “{account}” for the agent of the session.'), {
            account: String(account),
          }),
        );
      const previous = ports.record(record.id);
      // Only a session that this very device took away comes back over its old record and file.
      // Any other record with the id is another conversation, and is not ours to replace.
      if (previous && !(isMoved(previous) && previous.movedTo?.device === ask.from))
        throw new Error(_('This device already has a session with that id.'));
      // A relative path would mean a folder of wherever the app was started.
      const usable = (path: string): boolean => isAbsolute(path) && ports.isFolder(path);
      let cwd = record.cwd;
      if (!usable(cwd)) {
        const chosen = await ports.chooseFolder?.(cwd);
        if (!chosen || !usable(chosen))
          throw new Error(fmt(_('The folder {cwd} is not on this device.'), { cwd }));
        cwd = chosen;
      }
      // The other device names the folder the agent will work in: a place this device never worked in
      // is for the person to allow.
      if (!ports.knownFolder(cwd) && !(await ports.confirmFolder(cwd)))
        throw new Error(fmt(_('The folder {cwd} was not allowed.'), { cwd }));
      const servers = adoptedServers(record, ports.servers());
      const mcp =
        servers.asks.length > 0 && (await ports.confirmServers(servers.asks))
          ? [...servers.on, ...servers.asks]
          : servers.on;
      filed = { id: record.id, previous, started: false };
      if (state) {
        const placed = ports.fileState(
          state.agent,
          state.text,
          cwd,
          record.id,
          previous !== undefined,
          account,
        );
        if (!placed.ok) throw new Error(placed.reason);
        filed.state = placed.backup === undefined ? { path: placed.path } : placed;
      }
      ports.put(adoptedRecord(record, cwd, mcp));
      filed.started = true;
      await ports.start(record.id, note);
    },

    discard: async () => {
      const mine = filed;
      filed = null;
      if (!mine) return;
      const failures: string[] = [];
      const attempt = async (step: () => void | Promise<void>): Promise<void> => {
        try {
          await step();
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        }
      };
      if (mine.started) await attempt(() => ports.stop(mine.id));
      await attempt(() => ports.unput(mine.id, mine.previous));
      if (mine.state) {
        const { path, backup } = mine.state;
        await attempt(() => ports.unfileState(path, backup));
      }
      if (failures.length > 0) throw new Error(failures.join('; '));
    },
  };
}
