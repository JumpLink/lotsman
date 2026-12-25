/**
 * Everything a chat needs to know about the agents on this computer, in one place, for Lotsman's window and for
 * an app that embeds the chat (ADR 0062): which are here and which one a new chat starts on, the person's
 * accounts, the last choice, an adapter that is missing, what can be downloaded when there is nothing, and
 * what each agent offers.
 *
 * **Held to the host's tools unless the host writes `limits: 'none'`.** An agent brings the person's shell,
 * servers and settings along, so the short way has to be the safe one. Under limits an agent that cannot be held
 * is in `notOffered` with the reason, not in `agents`.
 *
 * No widget and no `gi://`: `EmbeddedChat` draws it, and a host may draw it itself.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import type { AgentRef } from '@lotsman/session';

import type { AgentAccounts } from './agents/accounts.ts';
import { adaptersToInstall, type AdapterOffer } from './agents/adapter-setup.ts';
import type { AgentChoice } from './agents/choice.ts';
import { agentDownload, installAgent, type AgentDownload, type InstallOptions } from './agents/install.ts';
import { DEFAULT_AGENT, requireLauncher } from './agents/launcher.ts';
import { newChatAgents, withAccounts, withoutAccounts, type NewChatAgent } from './agents/new-chat.ts';
import { folderGone, gatherResolveContextAsync } from './agents/probe.ts';
import {
  resolveDefaultWithNote,
  resolveRecorded,
  type RecordedResolution,
  type ResolveContext,
  type ResolvedAgent,
} from './agents/resolve.ts';
import { currentSandboxFacts, isSandboxed } from './agents/sandbox.ts';
import type { AgentCommand } from './agents/stdio.ts';
import type { ProbeStore } from './config-cache.ts';
import { fileConfigCache } from './config-cache-file.ts';
import { emptyStateView, type EmptyStateView } from './empty-state.ts';
import type { HostLimits } from './limits/host-limits.ts';
import { offeredUnderLimits, type LimitLookup, type NotOffered } from './limits/offered.ts';
import { modelBlock, modelPolicyUnder, type ModelPolicy } from './model-policy.ts';
import { fileNewSessionMemory, type NewSessionMemoryStore } from './new-session-file.ts';
import { rememberNewSession, type NewSessionMemory, type NewSessionSpec } from './new-session.ts';
import { optionsProber, type OptionsProber, type OptionsSweep } from './options-probe.ts';
import type { LotsmanPaths } from './paths.ts';

/** What a host says about limits: some of its own tools need no question, or it wants none and says so. */
export type LimitsChoice = 'none' | Pick<HostLimits, 'unasked'>;

export interface AgentSetupOptions {
  /** `lotsmanPathsUnder(<a folder of the host's>)`. Everything below is kept in its `dataDir`. */
  readonly paths: LotsmanPaths;
  /**
   * Absent: every agent has the host's MCP tools and nothing else (ADR 0062). `'none'`: agents run with all they
   * and the person's settings allow, and `gate`, `hostTools` and `confirmTool` see only what an agent asks about.
   */
  readonly limits?: LimitsChoice;
  /** Start this and look for nothing: a stand-in, for a test of the host. */
  readonly pinned?: AgentCommand;
  /** The agent the person set as the default, asked at each look. */
  readonly setting?: () => AgentChoice | null;
  /** The person's further accounts, asked each time: one may be added while the app runs. */
  readonly accounts?: () => AgentAccounts | undefined;
  /** What New chat remembers. Absent: `new-chat.json` in `dataDir`. */
  readonly memory?: NewSessionMemoryStore;
  /** What each agent last offered. Absent: `agent-options.json` in `dataDir`. */
  readonly cache?: ProbeStore;
  /** The folder an agent is asked in for what it offers. Absent: one in `dataDir`. */
  readonly probeDir?: string;
  /** One line for the host's log. */
  readonly log?: (line: string) => void;
  /** Injected by tests. */
  readonly gather?: () => Promise<ResolveContext>;
  readonly lookup?: LimitLookup;
  readonly install?: Pick<InstallOptions, 'fetch' | 'unpack' | 'platform' | 'arch'> &
    Parameters<typeof agentDownload>[1];
  readonly open?: OptionsSweep['open'];
}

/** What is on this computer. */
export interface AgentLook {
  /** What a new chat starts on, or `null`: nothing that can be used is here. */
  readonly agent: ResolvedAgent | null;
  /** Why the person's set default was not taken, or `null`. */
  readonly note: string | null;
  /** The default first, without accounts. */
  readonly agents: readonly NewChatAgent[];
  /** Here, and not to be held to the host's tools. */
  readonly notOffered: readonly NotOffered[];
  /** Agents that lack only their adapter. */
  readonly adapters: readonly AdapterOffer[];
  /** With no agent: what can be fetched for the person. */
  readonly download: AgentDownload | null;
}

const NOTHING: AgentLook = {
  agent: null,
  note: null,
  agents: [],
  notOffered: [],
  adapters: [],
  download: null,
};

export class AgentSetup {
  readonly #options: AgentSetupOptions;
  readonly #prober: OptionsProber;
  readonly #lookup: LimitLookup;
  #look: AgentLook = NOTHING;
  /** What each agent last offered, for the new chat's card. */
  readonly cache: ProbeStore;
  readonly memory: NewSessionMemoryStore;
  /** `undefined` only when the host wrote `limits: 'none'`. */
  readonly limits: HostLimits | undefined;
  /** An agent said what it offers: a chat on screen draws it (`LotsmanChat.refreshOffered`). */
  onOffered: () => void = () => undefined;

  constructor(options: AgentSetupOptions) {
    const { dataDir } = options.paths;
    this.#options = options;
    this.#lookup = options.lookup ?? {};
    this.limits =
      options.limits === 'none' ? undefined : { tools: 'host-only', dir: dataDir, ...options.limits };
    this.cache = options.cache ?? fileConfigCache(join(dataDir, 'agent-options.json'));
    this.memory = options.memory ?? fileNewSessionMemory(join(dataDir, 'new-chat.json'));
    this.#prober = optionsProber({
      context: () => this.context(),
      store: this.cache,
      cwd: options.probeDir ?? join(dataDir, 'options-probe'),
      changed: () => this.onOffered(),
      ...(this.limits ? { limits: this.limits } : {}),
      ...(options.log ? { log: options.log } : {}),
      ...(options.open ? { open: options.open } : {}),
      ...this.#lookup,
    });
  }

  /** What the last `look` found. */
  get found(): AgentLook {
    return this.#look;
  }

  /** The facts of this moment, the person's accounts included. Asks the host when in a Flatpak, without blocking. */
  async context(): Promise<ResolveContext> {
    const context = await (this.#options.gather ?? (() => gatherResolveContextAsync(this.#options.paths)))();
    const accounts = this.#options.accounts?.();
    return accounts ? { ...context, accounts, home: homedir(), folderGone } : context;
  }

  /** Look at this computer, at the start and again when something was installed. Starts no agent. */
  async look(): Promise<AgentLook> {
    const { pinned } = this.#options;
    if (pinned) {
      const agent = { command: pinned, source: 'host', version: null, isolation: null } as const;
      return (this.#look = { ...NOTHING, agent });
    }
    const context = await this.context();
    const setting = this.#options.setting?.() ?? null;
    const adapters = adaptersToInstall(context.detections);
    if (!this.limits) {
      const { agent, note } = resolveDefaultWithNote(context, setting);
      const agents = withoutAccounts(newChatAgents(context, setting));
      return (this.#look = { ...NOTHING, agent, note, agents, adapters, download: this.#download(agent) });
    }
    const offered = await offeredUnderLimits(context, setting, this.#lookup);
    const agents = withoutAccounts(offered.agents);
    const first = agents[0] ? resolveRecorded(agents[0].id, agents[0].source, context) : null;
    const agent = first && 'agent' in first ? first.agent : null;
    // An agent outside the app's sandbox cannot be held, so its adapter would be installed for nothing.
    const outside = (this.#lookup.sandboxed ?? (() => isSandboxed(currentSandboxFacts())))();
    return (this.#look = {
      agent,
      note: null,
      agents,
      notOffered: offered.notOffered,
      adapters: outside ? [] : adapters,
      download: this.#download(agent),
    });
  }

  #download(agent: ResolvedAgent | null): AgentDownload | null {
    return agent === null ? agentDownload(this.#options.paths.dataDir, this.#options.install) : null;
  }

  /**
   * Fetch what `look` offered, after the person said yes, and look again.
   * @throws {AgentInstallError}
   */
  async fetchAgent(how: Pick<InstallOptions, 'onProgress' | 'signal'> = {}): Promise<AgentLook> {
    const download = this.#look.download;
    if (download)
      await installAgent(download.agent, this.#options.paths.dataDir, { ...this.#options.install, ...how });
    return this.look();
  }

  /** What New chat offers, the default first, each agent's accounts behind it. */
  newChatAgents(): NewChatAgent[] {
    return withAccounts(this.#look.agents, this.#options.accounts?.());
  }

  /** The agent a stored session or a choice in New chat names. */
  async resolve(id: string, source: AgentRef['source'], account?: string): Promise<RecordedResolution> {
    const { agent } = this.#look;
    if (this.#options.pinned && agent) return { agent };
    try {
      return resolveRecorded(id, source, await this.context(), account);
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Ask agents what they offer, so that New chat shows models, and what is said about them, before the first
   * message. Only those that were not asked in this version, one after another; sends no message.
   */
  probe(
    agents: readonly NewChatAgent[] = this.#look.agents,
    how?: { readonly force?: boolean },
  ): Promise<void> {
    // The person may have signed in elsewhere since: one that had only free models is asked again.
    const again = how?.force ? [] : agents.filter(({ id }) => this.needsProvider(id));
    if (again.length > 0) void this.#prober.probe(again, { force: true });
    return this.#prober.probe(
      agents.filter((agent) => !again.includes(agent)),
      how,
    );
  }

  /**
   * Whether an agent last offered nothing that may be used here, only free models: those do not answer under limits
   * (ADR 0062), and `modelPolicy` may rule out more.
   */
  needsProvider(agentId: string, modelPolicy?: ModelPolicy): boolean {
    const policy = modelPolicyUnder(this.limits, modelPolicy);
    return modelBlock(this.cache.read(agentId), policy)?.needsProvider === true;
  }

  /** End a probe that runs, with its process. */
  stop(): Promise<void> {
    return this.#prober.stop();
  }

  /** The part of `LotsmanChat`'s options that is about agents, for what the last `look` found. */
  chatOptions(): AgentChatOptions {
    const { agent, agents, adapters, notOffered } = this.#look;
    const empty = emptyStateView({ agent, adapters });
    return {
      agent: agent?.command ?? requireLauncher(DEFAULT_AGENT),
      agentSource: agent?.source ?? 'host',
      ...(agents.length > 0 ? { newChatAgents: () => this.newChatAgents() } : {}),
      ...(adapters.length > 0 ? { adapterOffers: adapters } : {}),
      ...(notOffered.length > 0 ? { notOffered } : {}),
      ...(empty.kind === 'no-agent' ? { noAgent: empty } : {}),
      ...(this.limits ? { limits: this.limits } : {}),
      resolveAgent: (id, source, account) => this.resolve(id, source, account),
      configCache: this.cache,
      newSessionMemory: () => this.memory.read(),
      onNewSessionUsed: (spec) => this.#remember(spec),
      ...(this.limits
        ? {
            onSignedIn: (id: string) =>
              void this.probe(
                this.#look.agents.filter((agent) => agent.id === id),
                { force: true },
              ),
          }
        : {}),
    };
  }

  #remember(spec: NewSessionSpec): void {
    try {
      this.memory.write(rememberNewSession(this.memory.read(), spec));
    } catch (error) {
      this.#options.log?.(
        `lotsman: could not remember the new chat's settings — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/** What `AgentSetup.chatOptions` gives a `LotsmanChat`. */
export interface AgentChatOptions {
  readonly agent: AgentCommand;
  readonly agentSource: ResolvedAgent['source'];
  readonly newChatAgents?: () => readonly NewChatAgent[];
  readonly adapterOffers?: readonly AdapterOffer[];
  readonly notOffered?: readonly NotOffered[];
  readonly noAgent?: Extract<EmptyStateView, { kind: 'no-agent' }>;
  readonly limits?: HostLimits;
  readonly resolveAgent: (
    id: string,
    source: AgentRef['source'],
    account?: string,
  ) => Promise<RecordedResolution>;
  readonly configCache: ProbeStore;
  readonly newSessionMemory: () => NewSessionMemory;
  readonly onNewSessionUsed: (spec: NewSessionSpec) => void;
  readonly onSignedIn?: (agentId: string) => void;
}
