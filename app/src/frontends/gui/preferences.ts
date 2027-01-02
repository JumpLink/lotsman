/**
 * The preferences dialog: which agent lotsman connects to and how `lotsman listen` asks.
 *
 * **Action rows with radio check buttons, not an `Adw.ComboRow`.** A combo row shows one line per item
 * and no subtitle, so the path and version that tell "my opencode" from "the bundled one" would be lost —
 * and the popover is the widget the devtools plane cannot operate (`hooks.ts`). A group of rows wraps its
 * subtitles at 360 px and every choice is visible at once. Titles and subtitles are plain text
 * (`useMarkup: false`): a path may contain `&`.
 *
 * What is listed is decided in `core/settings-view.ts`; this file renders it and passes a choice back.
 * **An unavailable row is selectable**: the choice may be for an install that is coming, and the note says
 * what runs meanwhile. A write that fails is shown here, and the rows are re-read so they show what the
 * file really holds. A settings file lotsman must not overwrite locks the rows (`ChoicesView.readOnly`).
 *
 * **The dialog opens before the host has answered.** `load(null)` is the cheap view; where a host question
 * exists (a Flatpak) `detect()` runs it asynchronously, and the rows are drawn again from its result. A
 * dialog closed in the meantime ignores the late answer, and `ready()` is what a dev hook waits on.
 *
 * **More pages come from the caller** (`extraPages`): the widget's provider settings (#45) are the
 * conversation's, not this dialog's, so the window hands them in and this file only lays them out.
 */

import { _, fmt } from '../../i18n.ts';
import { AccountsPage, type AccountsPageActions } from './accounts-page.ts';
import { DevicesPage, type DevicesPageActions } from './devices-page.ts';
import { pickFolder } from './folder-dialog.ts';
import { McpServersPage, type McpPageActions } from './mcp-page.ts';
import type { ProgramUpdates } from './program-updates.ts';
import { UpdatesPage } from './updates-page.ts';
import { voicesPage, type VoicesPageActions } from './voices-page.ts';
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  displayCwd,
  CLAUDE_COMMAND,
  DEFAULT_PATIENCE,
  PATIENCES,
  patienceTimes,
  type Patience,
  contextLimitChoices,
  contextLimitProblem,
  parseTokenCount,
  HEARING_VENDORS,
  hearingProtocol,
  KEY_PAGES,
  keyNeeds,
  VENDOR_NAMES,
  type HearingVendor,
  type KeyUse,
  type KeyVerdict,
  type SpeechVendor,
  speechSettingsProblem,
  type SpeechProviderId,
  type SpeechProviderSettings,
  type AgentChoice,
  DEFAULT_NAMING,
  denyFreeHostedModels,
  modelAllowed,
  type NamingSetting,
  type ResolveContext,
} from '@lotsman/core';
import {
  AUTO_ARCHIVE_DAYS,
  type AutoArchiveDays,
  type DesktopMode,
  type MainSessionSettings,
  type PromisedNotices,
} from '../../core/settings.ts';
import { formatRoots, parseRootsText } from '../../core/main-session.ts';
import { DEFAULT_MAX_CHILDREN } from '../../core/session-desk.ts';
import {
  DEFAULT_MEMORY_AGENT,
  MEMORY_AGENT_STARTS,
  pickMemoryAgent,
  type MemoryAgentChoice,
  type MemoryAgentPick,
  type MemoryAgentSetting,
  type MemoryAgentStart,
} from '../../core/memory-agent.ts';
import { namingModelName, namingModelOf, type NamingAgent } from '../../core/session-naming.ts';
import { choiceFromKey, type ChoicesView } from '../../core/settings-view.ts';

/** What the host detection found; the part of a `ResolveContext` the rows are built from. */
export type HostDetection = Pick<ResolveContext, 'detections' | 'bundledAvailable'>;

export interface PreferencesActions {
  /**
   * Read the settings file and build the rows, with no child process. `null` is before the host has
   * answered (host rows pending); after `detect()` it is called with the answer. Called on open and after
   * every choice.
   */
  readonly load: (detected: HostDetection | null) => ChoicesView;
  /** The host detection, or `null` when there is nothing to wait for. Must not reject. */
  readonly detect: (() => Promise<HostDetection>) | null;
  /**
   * Persist a choice (`null` = Automatic). Returns where an old file was moved, if one was. Throws when
   * the file cannot be written or must not be overwritten.
   */
  readonly save: (choice: AgentChoice | null) => { readonly backup: string | null };
  /** `channel.desktop.mode` as the settings file says now. */
  readonly loadMode: () => DesktopMode;
  /** Persist the mode; throws like `save`. */
  readonly saveMode: (mode: DesktopMode) => { readonly backup: string | null };
  /** The context limit saved for an agent (ADR 0020), `null` for its default. */
  readonly loadContextLimit: (agentId: string) => number | null;
  /** Persist it, `null` to return to the default; throws like `save`. */
  readonly saveContextLimit: (agentId: string, tokens: number | null) => { readonly backup: string | null };
  /** How long a conversation waits before it sends (ADR 0010). Absent: no Conversation group. */
  readonly loadPatience?: () => Patience;
  /** Persist it; throws like `save`. */
  readonly savePatience?: (patience: Patience) => { readonly backup: string | null };
  /** Whether short phrases fill the wait for an answer (ADR 0061). Absent: no row for it. */
  readonly loadFillerWords?: () => boolean;
  /** Persist it; throws like `save`. */
  readonly saveFillerWords?: (on: boolean) => { readonly backup: string | null };
  /** Whether a faster model is offered when a conversation starts (ADR 0069). Absent: no row for it. */
  readonly loadFastModelOffer?: () => boolean;
  /** Persist it; throws like `save`. */
  readonly saveFastModelOffer?: (on: boolean) => { readonly backup: string | null };
  /** What is said after a conversation, and when never (ADR 0061). Absent: no rows for it. */
  readonly loadPromised?: () => PromisedNotices;
  /** Persist it; throws like `save`. */
  readonly savePromised?: (promised: PromisedNotices) => { readonly backup: string | null };
  /** Which voice reads answers aloud (ADR 0022). Absent: no Voice group. */
  readonly loadSpeech?: () => SpeechProviderSettings;
  /** Persist it; throws like `save`. */
  readonly saveSpeech?: (speech: SpeechProviderSettings) => { readonly backup: string | null };
  /** Who hears, a conversation and what is dictated (ADR 0069); `null`: this device. Absent: no Listening group. */
  readonly loadHearing?: () => HearingVendor | null;
  /** Persist it; throws like `save`. */
  readonly saveHearing?: (vendor: HearingVendor | null) => { readonly backup: string | null };
  /** Where a service's API key goes, one for its hearing and its voice: the keyring, never the settings file. */
  readonly speechKeys?: {
    lookup(vendor: SpeechVendor): Promise<string | null>;
    store(vendor: SpeechVendor, key: string): Promise<void>;
    clear(vendor: SpeechVendor): Promise<void>;
  };
  /** Whether the service accepts the key just stored. Absent: it is stored, and no more is said. */
  readonly checkSpeechKey?: (vendor: SpeechVendor, use: KeyUse) => Promise<KeyVerdict>;
  /** The voices of the ElevenLabs account (ADR 0069). Absent: none can be chosen. */
  readonly speechVoices?: VoicesPageActions;
  /** Who names a session its agent did not name (ADR 0039). Absent: no Session names group. */
  readonly loadNaming?: () => NamingSetting;
  /** Persist it; throws like `save`. */
  readonly saveNaming?: (naming: NamingSetting) => { readonly backup: string | null };
  /** The agents the naming group lists, with what each last offered; the same list New chat shows. */
  readonly namingAgents?: () => readonly NamingAgent[];
  /** Who looks for the cause of low memory, and when (ADR 0053). Absent: no Low memory group. */
  readonly loadMemoryAgent?: () => MemoryAgentSetting;
  /** Persist it; throws like `save`. */
  readonly saveMemoryAgent?: (setting: MemoryAgentSetting) => { readonly backup: string | null };
  /** The agents that can be made to ask before every act. */
  readonly memoryAgents?: () => readonly MemoryAgentChoice[];
  /** Whether sessions that ran in Auto go on in it after a restart (ADR 0045). Absent: no such switch. */
  readonly loadAutoAfterRestart?: () => boolean;
  /** The one folder every new chat starts in (ADR 0068), `null` for the one used last. */
  readonly loadStartFolder?: () => string | null;
  readonly saveStartFolder?: (path: string | null) => { readonly backup: string | null };
  /** Whether the working folders of archived chats stay (ADR 0060). */
  readonly loadKeepArchivedFolders?: () => boolean;
  readonly saveKeepArchivedFolders?: (on: boolean) => { readonly backup: string | null };
  /** After how many days chats go into the archive by themselves (ADR 0067). */
  readonly loadAutoArchive?: () => AutoArchiveDays;
  readonly saveAutoArchive?: (days: AutoArchiveDays) => { readonly backup: string | null };
  /** Persist it; throws like `save`. */
  readonly saveAutoAfterRestart?: (on: boolean) => { readonly backup: string | null };
  /** The person's setup commands for new worktrees, by the repository's git folder (ADR 0060). */
  readonly loadFolderSetup?: () => Readonly<Record<string, string>>;
  /** Persist one, `''` to take it away; throws like `save`. */
  readonly saveFolderSetup?: (common: string, command: string) => { readonly backup: string | null };
  /** The main session's folder, roots and child limit (ADR 0021). Absent: no Main session group. */
  readonly loadMainSession?: () => MainSessionSettings;
  /** Persist it; throws like `save`. An empty entry removes it. */
  readonly saveMainSession?: (entry: MainSessionSettings) => { readonly backup: string | null };
  /** The global MCP servers (ADR 0027). Absent: no MCP servers page. */
  readonly mcp?: McpPageActions;
  /** Paired devices and pairing (ADR 0030). Absent: no Devices page. */
  readonly devices?: DevicesPageActions;
  /** The agents' versions and updates (ADR 0054). Absent: no "Agents and updates" row. */
  readonly updates?: ProgramUpdates;
  /** The accounts of Claude Code (ADR 0056). Absent: no "Accounts" row. */
  readonly accounts?: AccountsPageActions;
}

/** What the dialog asks of the chat on screen: the window it last heard of, and a restart. */
export interface PreferencesChat {
  /** The context window the agent last reported, `null` before it said. A limit must fit inside it. */
  readonly contextWindow: () => number | null;
  /** Restart the chat's agent between turns so it picks up a change; `false` while a turn runs. */
  readonly restartAgent: () => Promise<boolean>;
}

/** What `select` did, so a caller never claims a write that did not happen. */
export type SelectOutcome = 'chose' | 'unchanged' | 'refused' | 'failed' | 'missing';

const hearingLine = () =>
  _(
    'Who hears you, in a hands-free conversation and when you dictate by holding the button. A profile marked local-only never uses a service.',
  );

const speechLine = () =>
  _(
    'Which voice reads the answers aloud. A server receives the text of every answer it speaks; a profile marked local-only always uses the local voice.',
  );

const patienceLine = () =>
  _(
    'How long a hands-free conversation waits before it sends what you said. A short answer goes out sooner; a sentence that breaks off in the middle waits longest, and what you say meanwhile joins the same message.',
  );

/** With a service that hears, which judges by the words. */
const serviceTurnLine = (service: string) =>
  fmt(
    _(
      'How long a hands-free conversation waits before it sends what you said. {service} hears in your words whether you have finished; the time counts when it is not sure.',
    ),
    { service },
  );

const serviceTurnSubtitle = (vendor: HearingVendor, patience: Patience): string => {
  // No seconds: elbic's longest wait is the shorter one on this level, which would read as a mistake.
  if (patience === 'long') return _('Waits longer when you pause in the middle of a thought.');
  const { service, silenceMs } = hearingProtocol(vendor);
  if (patience === 'normal' && silenceMs('normal') === silenceMs('short'))
    return fmt(_('With {service} the same as the short pause.'), { service });
  return fmt(_('Sends when your sentence sounds finished, after {seconds} s of silence at the latest.'), {
    seconds: (silenceMs(patience) / 1000).toLocaleString(),
  });
};

/** The seconds are `patienceTimes` in core: a finished sentence, then one that breaks off. */
const patienceRows = (): ReadonlyArray<{ patience: Patience; title: string; subtitle: string }> =>
  PATIENCES.map((patience) => {
    const times = patienceTimes(patience);
    // In the person's own number format: "2,5" in a German window.
    const seconds = (ms: number): string => ((times.silenceMs + ms) / 1000).toLocaleString();
    return {
      patience,
      title:
        patience === 'short' ? _('Short pause') : patience === 'normal' ? _('Normal pause') : _('Long pause'),
      subtitle: fmt(_('Sends after {finished} s, after an unfinished sentence {unfinished} s.'), {
        finished: seconds(times.finishedMs),
        unfinished: seconds(times.unfinishedMs),
      }),
    };
  });

/** Where each is, what it costs and what it keeps, as the vendors said on 2027-01-02 (ADR 0069). */
const hearingRows = (): ReadonlyArray<{ vendor: HearingVendor | null; title: string; subtitle: string }> => [
  {
    vendor: null,
    title: _('On this device'),
    subtitle: _('What you say stays here. Costs nothing.'),
  },
  {
    vendor: 'elbic',
    title: _('elbic (recommended)'),
    subtitle: _(
      'From Berlin, hears you on servers in Italy and Finland. €0.48 per hour plus VAT. Deletes what it heard afterwards.',
    ),
  },
  {
    vendor: 'mistral',
    title: VENDOR_NAMES.mistral,
    subtitle: _(
      'From Paris, does not promise where its servers are. About €0.41 per hour. Keeps what it heard for 30 days to look for abuse.',
    ),
  },
  {
    vendor: 'elevenlabs',
    title: VENDOR_NAMES.elevenlabs,
    subtitle: _('From the US, may store what it heard there. About $0.22 per hour.'),
  },
];

const speechRows = (): ReadonlyArray<{ provider: SpeechProviderId; title: string; subtitle: string }> => [
  {
    provider: 'local',
    title: _('Local voice'),
    subtitle: _('Speaks on this computer. Nothing leaves it.'),
  },
  {
    provider: 'elevenlabs',
    title: _('ElevenLabs (hosted)'),
    subtitle: _(
      'Natural voices that start fast. ElevenLabs receives the text of each answer, for about $0.04 per 1,000 characters. Needs an API key.',
    ),
  },
  {
    provider: 'pocket',
    title: _('Pocket server'),
    subtitle: _('A Kyutai Pocket TTS server you run, at the address below.'),
  },
  {
    provider: 'mistral',
    title: _('Mistral (hosted)'),
    subtitle: _('Voxtral TTS. Mistral receives the text of each answer. Needs an API key.'),
  },
];

/** One row per choice, one of them active. Gives back what brings them in line with `active`. */
function radioRows(
  group: Adw.PreferencesGroup,
  choices: ReadonlyArray<{
    title: string;
    subtitle: string;
    active: () => boolean;
    choose: () => void;
  }>,
): () => void {
  let first: Gtk.CheckButton | null = null;
  const checks = choices.map(({ title, subtitle, active, choose }) => {
    const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: active() });
    if (first) check.set_group(first);
    else first = check;
    const row = new Adw.ActionRow({ title, subtitle, useMarkup: false, activatableWidget: check });
    row.add_prefix(check);
    check.connect('toggled', () => {
      if (check.active && !active()) choose();
    });
    group.add(row);
    return { check, active };
  });
  return () => {
    for (const { check, active } of checks) if (active()) check.active = true;
  };
}

const verdictLine = (verdict: KeyVerdict, service: string): string =>
  fmt(
    verdict === 'works'
      ? _('{service} accepts the key.')
      : verdict === 'refused'
        ? _('{service} does not accept the key.')
        : verdict === 'no-voices'
          ? _('{service} accepts the key, but it may not read the voices.')
          : _('The key is stored. {service} could not be reached to check it.'),
    { service },
  );

const namingLine = () =>
  _(
    'When an agent gives a session no title of its own, a naming agent reads the first message and the first answer, gives the session a short title and picks the symbol of its avatar. A name you give a session always wins.',
  );

const scopeLine = () => _('A change applies the next time Lotsman starts. This window keeps its agent.');

const modeLine = () =>
  _('How lotsman listen shows a question an agent asks. A change applies to the next question.');

const modeRows = (): readonly {
  readonly mode: DesktopMode;
  readonly title: string;
  readonly subtitle: string;
}[] => [
  {
    mode: 'notification',
    title: _('Notification'),
    subtitle: _('Buttons answer in a window, or allow and decline at once.'),
  },
  {
    mode: 'dialog',
    title: _('Answer window'),
    subtitle: _('The window opens as soon as a question arrives.'),
  },
];

const contextLimitLine = () =>
  _(
    'Where Claude Code compacts the conversation on its own. The chat on screen restarts its agent between turns to use it; other chats use it when their agent starts next.',
  );

const mainSessionLine = () =>
  _(
    'The session you talk to and that hands work to others. It starts sessions on its own, at most this many at once. A change applies to its next request.',
  );

export class PreferencesDialog {
  readonly #actions: PreferencesActions;
  readonly #extraPages: () => Adw.PreferencesPage[];
  #dialog: Adw.PreferencesDialog | null = null;
  #group: Adw.PreferencesGroup | null = null;
  #note: Gtk.Label | null = null;
  #rows: Adw.ActionRow[] = [];
  readonly #checks = new Map<string, Gtk.CheckButton>();
  #modes: Adw.PreferencesGroup | null = null;
  #limits: Adw.PreferencesGroup | null = null;
  #naming: Adw.PreferencesGroup | null = null;
  #memory: Adw.PreferencesGroup | null = null;
  #updates: UpdatesPage | null = null;
  #accounts: AccountsPage | null = null;
  readonly #chat: PreferencesChat | null;
  /** A sentence that is not an error: a change that waits for the agent's next start. */
  #info: string | null = null;
  readonly #modeChecks = new Map<DesktopMode, Gtk.CheckButton>();
  #rendering = false;
  #error: string | null = null;
  #backup: string | null = null;
  #detected: HostDetection | null = null;
  #readOnly = false;
  #saved = false;
  #ready: Promise<void> = Promise.resolve();

  /** `extraPages` is asked on every open: a page starts its own server when shown, so it is built fresh. */
  constructor(
    actions: PreferencesActions,
    extraPages: () => Adw.PreferencesPage[] = () => [],
    chat: PreferencesChat | null = null,
  ) {
    this.#actions = actions;
    this.#extraPages = extraPages;
    this.#chat = chat;
  }

  show(parent: Gtk.Widget): void {
    if (this.#dialog) return;
    const dialog = new Adw.PreferencesDialog({ title: _('Preferences') });
    const page = new Adw.PreferencesPage({
      name: 'agent',
      title: _('Agent'),
      iconName: 'utilities-terminal-symbolic',
    });
    const noteGroup = new Adw.PreferencesGroup();
    // Plain text: the note carries paths and error messages, and a path may contain `&`.
    const note = new Gtk.Label({ wrap: true, xalign: 0, visible: false, useMarkup: false });
    noteGroup.add(note);
    const group = new Adw.PreferencesGroup({ title: _('Agent'), description: scopeLine() });
    page.add(noteGroup);
    page.add(group);
    const updates = this.#actions.updates
      ? new UpdatesPage(this.#actions.updates, (sub) => dialog.push_subpage(sub))
      : null;
    const accounts = this.#actions.accounts
      ? new AccountsPage(
          this.#actions.accounts,
          (sub) => dialog.push_subpage(sub),
          () => dialog.pop_subpage(),
        )
      : null;
    if (updates || accounts) {
      const more = new Adw.PreferencesGroup();
      if (accounts) more.add(accounts.row);
      if (updates) more.add(updates.row);
      page.add(more);
    }
    this.#updates = updates;
    this.#accounts = accounts;
    page.add(this.#contextLimitGroup());
    page.add(this.#modeGroup());
    const patience = this.#patienceGroup();
    for (const group of this.#speechGroups()) page.add(group);
    if (patience) page.add(patience);
    const sessions = this.#sessionsGroup();
    if (sessions) page.add(sessions);
    const archive = this.#archiveGroup();
    if (archive) page.add(archive);
    const folderSetup = this.#folderSetupGroup();
    if (folderSetup) page.add(folderSetup);
    const naming = this.#namingGroup();
    if (naming) page.add(naming);
    this.#naming = naming;
    const memory = this.#memoryGroup();
    if (memory) page.add(memory);
    this.#memory = memory;
    const main = this.#mainSessionGroup();
    if (main) page.add(main);
    dialog.add(page);
    if (this.#actions.mcp) dialog.add(new McpServersPage(this.#actions.mcp).page);
    const devices = this.#actions.devices ? new DevicesPage(this.#actions.devices) : null;
    if (devices) dialog.add(devices.page);
    for (const extra of this.#extraPages()) dialog.add(extra);
    this.#dialog = dialog;
    this.#group = group;
    this.#note = note;
    this.#error = null;
    this.#backup = null;
    this.#detected = null;
    dialog.connect('closed', () => {
      devices?.dispose();
      updates?.dispose();
      accounts?.dispose();
      this.#updates = null;
      this.#accounts = null;
      if (this.#dialog === dialog) this.#dialog = null;
      this.#rows = [];
      this.#checks.clear();
      this.#modes = null;
      this.#limits = null;
      this.#naming = null;
      this.#memory = null;
      this.#info = null;
      this.#modeChecks.clear();
    });
    this.#render();
    dialog.present(parent);
    const { detect } = this.#actions;
    if (detect) {
      this.#ready = detect().then(
        (detected) => {
          // A dialog closed (or reopened) while the host answered ignores the late result.
          if (this.#dialog !== dialog) return;
          this.#detected = detected;
          this.#render();
        },
        () => undefined,
      );
    } else {
      this.#ready = Promise.resolve();
    }
  }

  /** Show a page by name (`agent`, `updates`, `accounts`, or a page the caller added); `false` when there is none. */
  showPage(name: string): boolean {
    const dialog = this.#dialog;
    if (!dialog) return false;
    if (name === 'updates' && this.#updates) {
      dialog.push_subpage(this.#updates.page);
      return true;
    }
    if (name === 'accounts' && this.#accounts) {
      this.#accounts.show();
      return true;
    }
    // An unknown name leaves the visible page as it was, so reading it back is the answer.
    dialog.visiblePageName = name;
    return dialog.visiblePageName === name;
  }

  /** Resolves once the rows are final: at once when nothing is detected asynchronously. */
  ready(): Promise<void> {
    return this.#ready;
  }

  /**
   * Choose a row by key, the way a click on it does — `LOTSMAN_APP_PREFERENCES_AGENT` calls this. Only
   * `'chose'` means a write happened.
   */
  select(key: string): SelectOutcome {
    const check = this.#checks.get(key);
    if (!check) return 'missing';
    if (this.#readOnly) return 'refused';
    if (check.active) return 'unchanged';
    this.#saved = false;
    check.set_active(true);
    return this.#saved ? 'chose' : 'failed';
  }

  #render(): void {
    const group = this.#group;
    const note = this.#note;
    if (!group || !note) return;
    let view: ChoicesView;
    try {
      view = this.#actions.load(this.#detected);
    } catch (error) {
      view = {
        rows: [],
        note: fmt(_('Could not read the settings: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        }),
        readOnly: true,
      };
    }
    this.#readOnly = view.readOnly;
    group.set_sensitive(!view.readOnly);
    this.#rendering = true;
    for (const row of this.#rows) group.remove(row);
    this.#rows = [];
    this.#checks.clear();
    let first: Gtk.CheckButton | null = null;
    for (const entry of view.rows) {
      const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: entry.selected });
      if (first) check.set_group(first);
      else first = check;
      const row = new Adw.ActionRow({
        title: entry.title,
        subtitle: entry.subtitle,
        useMarkup: false,
        activatableWidget: check,
      });
      row.add_prefix(check);
      if (!entry.available) row.add_css_class('dim-label');
      check.connect('toggled', () => {
        if (this.#rendering || !check.active) return;
        this.#choose(entry.key);
      });
      group.add(row);
      this.#rows.push(row);
      this.#checks.set(entry.key, check);
    }
    // One file holds both choices, so a file lotsman must not overwrite locks both groups.
    this.#modes?.set_sensitive(!view.readOnly);
    this.#limits?.set_sensitive(!view.readOnly);
    this.#naming?.set_sensitive(!view.readOnly);
    this.#memory?.set_sensitive(!view.readOnly);
    this.#modeChecks.get(this.#currentMode())?.set_active(true);
    this.#rendering = false;
    const moved =
      this.#backup === null
        ? null
        : fmt(_('The earlier settings file was moved to {path}.'), { path: this.#backup });
    const lines = [this.#error, moved, this.#info, view.note].filter((line): line is string => line !== null);
    note.set_label(lines.join('\n'));
    note.set_visible(lines.length > 0);
    note.set_css_classes(['caption', this.#error !== null ? 'error' : 'warning']);
  }

  #modeGroup(): Adw.PreferencesGroup {
    const group = new Adw.PreferencesGroup({ title: _('Questions'), description: modeLine() });
    const current = this.#currentMode();
    let first: Gtk.CheckButton | null = null;
    for (const entry of modeRows()) {
      const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: entry.mode === current });
      if (first) check.set_group(first);
      else first = check;
      const row = new Adw.ActionRow({
        title: entry.title,
        subtitle: entry.subtitle,
        useMarkup: false,
        activatableWidget: check,
      });
      row.add_prefix(check);
      check.connect('toggled', () => {
        if (this.#rendering || !check.active) return;
        this.#chooseMode(entry.mode);
      });
      group.add(row);
      this.#modeChecks.set(entry.mode, check);
    }
    this.#modes = group;
    return group;
  }

  /**
   * The context limit for Claude Code, the one agent with a knob for it (ADR 0020): radio rows for the
   * default and the presets, and an entry for any other value. What the rows say and what a value may be
   * is `@lotsman/core`'s `context-limit.ts`; this draws it.
   */
  #contextLimitGroup(): Adw.PreferencesGroup {
    const agentId = CLAUDE_COMMAND.id;
    const group = new Adw.PreferencesGroup({ title: _('Context limit'), description: contextLimitLine() });
    let current: number | null = null;
    try {
      current = this.#actions.loadContextLimit(agentId);
    } catch {
      current = null;
    }
    const custom = new Adw.EntryRow({
      title: _('Other limit in tokens, such as 300k'),
      showApplyButton: true,
    });
    let first: Gtk.CheckButton | null = null;
    let otherCheck: Gtk.CheckButton | null = null;
    let otherRow: Adw.ActionRow | null = null;
    for (const choice of contextLimitChoices(current)) {
      const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: choice.selected });
      if (first) check.set_group(first);
      else first = check;
      const row = new Adw.ActionRow({
        title: choice.title,
        ...(choice.subtitle !== null ? { subtitle: choice.subtitle } : {}),
        useMarkup: false,
        activatableWidget: check,
      });
      row.add_prefix(check);
      if (choice.other) {
        otherCheck = check;
        otherRow = row;
      }
      check.connect('toggled', () => {
        if (this.#rendering || !check.active) return;
        // "Other" with no value yet saves nothing: the entry below is where the value comes from.
        if (choice.other && choice.tokens === null) {
          custom.grab_focus();
          return;
        }
        void this.#saveContextLimit(agentId, choice.tokens);
      });
      group.add(row);
    }
    custom.connect('apply', () => {
      const tokens = parseTokenCount(custom.get_text());
      if (tokens === undefined) return this.#showError(_('Type a number of tokens, such as 300k.'));
      const problem = contextLimitProblem(tokens, this.#chat?.contextWindow() ?? null);
      if (problem !== null) return this.#showError(problem);
      const shown = contextLimitChoices(tokens).find((choice) => choice.selected);
      // A typed preset selects its own row; anything else lands in "Other", which then names it.
      this.#rendering = true;
      if (shown?.other && otherRow && otherCheck) {
        otherRow.set_subtitle(shown.subtitle ?? '');
        otherCheck.set_active(true);
      }
      this.#rendering = false;
      custom.set_text('');
      void this.#saveContextLimit(agentId, tokens);
    });
    group.add(custom);
    this.#limits = group;
    return group;
  }

  /** Save the limit and restart the chat on screen so it uses it (between turns only). */
  async #saveContextLimit(agentId: string, tokens: number | null): Promise<void> {
    if (this.#readOnly) return;
    try {
      const { backup } = this.#actions.saveContextLimit(agentId, tokens);
      if (backup !== null) this.#backup = backup;
      this.#error = null;
      this.#info = null;
      if (this.#chat && !(await this.#chat.restartAgent()))
        this.#info = _('A turn is running: the chat on screen uses the new limit from its next start.');
    } catch (error) {
      this.#error = fmt(_('Could not save your choice: {reason}'), {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      if (this.#dialog) this.#render();
      return GLib.SOURCE_REMOVE;
    });
  }

  /** Write one choice and draw the page anew, with what went wrong at its top. */
  readonly #saveChoice = (write: () => { readonly backup: string | null }): void => {
    if (this.#readOnly) return;
    try {
      const { backup } = write();
      if (backup !== null) this.#backup = backup;
      this.#error = null;
    } catch (error) {
      this.#error = fmt(_('Could not save your choice: {reason}'), {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      if (this.#dialog) this.#render();
      return GLib.SOURCE_REMOVE;
    });
  };

  /**
   * Settings that hold for every session, not only the main one (ADR 0023, amendment 2026-12-13).
   * Stored with the main session's file, because that is where `askBeforeStart` always lived.
   */
  #sessionsGroup(): Adw.PreferencesGroup | null {
    const load = this.#actions.loadMainSession;
    const store = this.#actions.saveMainSession;
    if (!load || !store) return null;
    const group = new Adw.PreferencesGroup({ title: _('Sessions') });
    const current = (): MainSessionSettings => {
      try {
        return load();
      } catch {
        return {};
      }
    };
    const save = this.#saveChoice;
    const entry = current();
    const start = this.#startFolderRow(save);
    if (start) group.add(start);
    // Off by default (ADR 0021, amendment 2026-12-09); it governs every session since ADR 0023's amendment.
    const ask = new Adw.SwitchRow({
      title: _('Ask before a session is started'),
      subtitle: _(
        'When an agent wants to start a session, show it filled in and run it only once you send it. A Manual start in one of the folders under Main session still runs at once. Another device that moves a session here waits for your yes too.',
      ),
      active: entry.askBeforeStart === true,
    });
    ask.connect('notify::active', () => {
      if (this.#rendering) return;
      const on = ask.active;
      const { askBeforeStart: _old, ...rest } = current();
      save(() => store(on ? { ...rest, askBeforeStart: true } : rest));
    });
    group.add(ask);
    const auto = this.#autoRow(save);
    if (auto) group.add(auto);
    return group;
  }

  #startFolderRow(save: (write: () => { readonly backup: string | null }) => void): Adw.ActionRow | null {
    const { loadStartFolder, saveStartFolder } = this.#actions;
    if (!loadStartFolder || !saveStartFolder) return null;
    const row = new Adw.ActionRow({
      title: _('New chats start in'),
      useMarkup: false,
      subtitleLines: 3,
      activatable: true,
    });
    const last = new Gtk.Button({
      iconName: 'edit-undo-symbolic',
      tooltipText: _('Use the folder used last'),
      valign: Gtk.Align.CENTER,
      cssClasses: ['flat'],
    });
    last.update_property([Gtk.AccessibleProperty.LABEL], [_('Use the folder used last')]);
    row.add_suffix(last);
    row.add_suffix(
      new Gtk.Image({ iconName: 'go-next-symbolic', accessibleRole: Gtk.AccessibleRole.PRESENTATION }),
    );
    let folder: string | null = null;
    const show = (): void => {
      try {
        folder = loadStartFolder();
      } catch {
        // Unreadable settings are said at the top of the page.
      }
      row.subtitle = folder === null ? _('The folder used last') : displayCwd(folder, GLib.get_home_dir());
      last.visible = folder !== null;
    };
    const keep = (path: string | null): void => {
      save(() => saveStartFolder(path));
      show();
    };
    last.connect('clicked', () => keep(null));
    row.connect('activated', () => pickFolder(row, _('Choose the folder new chats start in'), folder, keep));
    show();
    return row;
  }

  /** The setup commands typed in New Chat, to change or take away. Nothing is shown while there is none. */
  #folderSetupGroup(): Adw.PreferencesGroup | null {
    const { loadFolderSetup, saveFolderSetup } = this.#actions;
    if (!loadFolderSetup || !saveFolderSetup) return null;
    let all: readonly (readonly [string, string])[] = [];
    try {
      all = Object.entries(loadFolderSetup());
    } catch {
      // Unreadable settings are said at the top of the page.
    }
    if (all.length === 0) return null;
    const group = new Adw.PreferencesGroup({
      title: _('Setup of Working Folders'),
      description: _(
        'Runs in a new working folder of its own before the first message. An empty command takes it away.',
      ),
    });
    for (const [common, command] of all) {
      const row = new Adw.EntryRow({
        title: displayCwd(common.replace(/\/\.git$/, ''), GLib.get_home_dir()),
        useMarkup: false,
        text: command,
        showApplyButton: true,
        editable: !this.#readOnly,
      });
      row.connect('apply', () => {
        if (this.#readOnly) return;
        try {
          const { backup } = saveFolderSetup(common, row.text);
          if (backup !== null) this.#backup = backup;
          this.#error = null;
        } catch (error) {
          this.#error = fmt(_('Could not save your choice: {reason}'), {
            reason: error instanceof Error ? error.message : String(error),
          });
        }
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
          if (this.#dialog) this.#render();
          return GLib.SOURCE_REMOVE;
        });
      });
      group.add(row);
    }
    return group;
  }

  /** When chats go into the archive (ADR 0067), and what becomes of their folders there (ADR 0060). */
  #archiveGroup(): Adw.PreferencesGroup | null {
    const rows = [this.#autoArchiveRow(this.#saveChoice), this.#archivedFoldersRow(this.#saveChoice)].filter(
      (row) => row !== null,
    );
    if (rows.length === 0) return null;
    // Said here, not in the row: beside a text of that length its choice would be cut off on a phone.
    const group = new Adw.PreferencesGroup({
      title: _('Archived Sessions'),
      description: _(
        'A chat you have not touched for a while leaves the list by itself. Nothing is deleted. Favorites, the main session and chats that wait for you stay.',
      ),
    });
    for (const row of rows) group.add(row);
    return group;
  }

  #autoArchiveRow(save: (write: () => { readonly backup: string | null }) => void): Adw.ComboRow | null {
    const { loadAutoArchive, saveAutoArchive } = this.#actions;
    if (!loadAutoArchive || !saveAutoArchive) return null;
    let days: AutoArchiveDays = 0;
    try {
      days = loadAutoArchive();
    } catch {
      // Unreadable settings: nothing is archived.
    }
    const labels: Record<AutoArchiveDays, string> = {
      0: _('Never'),
      3: _('After 3 days'),
      7: _('After 1 week'),
      14: _('After 2 weeks'),
      30: _('After 1 month'),
    };
    const row = new Adw.ComboRow({
      title: _('Archive chats by themselves'),
      useSubtitle: true,
      model: Gtk.StringList.new(AUTO_ARCHIVE_DAYS.map((one) => labels[one])),
      selected: AUTO_ARCHIVE_DAYS.indexOf(days),
    });
    row.connect('notify::selected', () => {
      const chosen = AUTO_ARCHIVE_DAYS[row.selected];
      if (!this.#rendering && chosen !== undefined) save(() => saveAutoArchive(chosen));
    });
    return row;
  }

  /** On is what Lotsman does by itself, so the row is the other way round than what the file says. */
  #archivedFoldersRow(save: (write: () => { readonly backup: string | null }) => void): Adw.SwitchRow | null {
    const { loadKeepArchivedFolders, saveKeepArchivedFolders } = this.#actions;
    if (!loadKeepArchivedFolders || !saveKeepArchivedFolders) return null;
    let keeps = true;
    try {
      keeps = loadKeepArchivedFolders();
    } catch {
      // Unreadable settings: nothing is removed.
    }
    const row = new Adw.SwitchRow({
      title: _('Remove working folders of archived chats'),
      subtitle: _(
        'An hour after you archive a chat with a working folder of its own, Lotsman saves its changes and commits and removes the folder. Your next message in the chat brings it back. Files that git ignores are not saved: when they cannot be made again, you are asked first.',
      ),
      active: !keeps,
    });
    row.connect('notify::active', () => {
      if (!this.#rendering) save(() => saveKeepArchivedFolders(!row.active));
    });
    return row;
  }

  /** The same choice as “Always” on the window's card about Auto. */
  #autoRow(save: (write: () => { readonly backup: string | null }) => void): Adw.SwitchRow | null {
    const { loadAutoAfterRestart, saveAutoAfterRestart } = this.#actions;
    if (!loadAutoAfterRestart || !saveAutoAfterRestart) return null;
    let active = false;
    try {
      active = loadAutoAfterRestart();
    } catch {
      // Unreadable settings: the window asks, as when it is off.
    }
    const row = new Adw.SwitchRow({
      title: _('Go on in Auto after a restart'),
      subtitle: _(
        'After a restart or a crash, a session that ran in Auto goes on in Auto without asking you, even while you are away. A session in Manual stays in Manual.',
      ),
      active,
    });
    row.connect('notify::active', () => {
      if (!this.#rendering) save(() => saveAutoAfterRestart(row.active));
    });
    return row;
  }

  /**
   * "Name sessions with" (ADR 0039): off, the session's own agent, or one of the person's agents with a
   * model it offers. A row that sends the text somewhere new says where, so the choice is made knowingly.
   */
  #namingGroup(): Adw.PreferencesGroup | null {
    const { loadNaming, saveNaming, namingAgents } = this.#actions;
    if (!loadNaming || !saveNaming) return null;
    let current: NamingSetting;
    try {
      current = loadNaming();
    } catch {
      current = DEFAULT_NAMING;
    }
    const agents = [...(namingAgents?.() ?? [])];
    // A launcher the file names but this machine does not list keeps a row, so the choice stays visible.
    if (current.agent !== 'session' && current.agent !== 'off' && !agents.some((a) => a.id === current.agent))
      agents.push({ id: current.agent, label: current.agent, options: null });
    const group = new Adw.PreferencesGroup({ title: _('Name sessions with'), description: namingLine() });
    const chosenModel = (): string | undefined => ('model' in current ? current.model : undefined);
    const save = (next: NamingSetting): boolean => {
      if (this.#readOnly) return false;
      try {
        const { backup } = saveNaming(next);
        if (backup !== null) this.#backup = backup;
        current = next;
        this.#error = null;
      } catch (error) {
        this.#error = fmt(_('Could not save your choice: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      this.#showNoteLater();
      return current === next;
    };
    const agentSubtitle = (agent: NamingAgent): string => {
      const model = namingModelName(agent, current.agent === agent.id ? chosenModel() : undefined);
      return model === null
        ? fmt(
            _('The first message and answer of each unnamed session go to {agent}, with its default model.'),
            {
              agent: agent.label,
            },
          )
        : fmt(_('The first message and answer of each unnamed session go to {agent}, with {model}.'), {
            agent: agent.label,
            model,
          });
    };
    const model = new Adw.EntryRow({
      title: _("Model for the naming agent (empty: the agent's default)"),
      text: chosenModel() ?? '',
      showApplyButton: true,
      sensitive: current.agent !== 'session' && current.agent !== 'off',
    });
    const agentRows = new Map<string, Adw.ActionRow>();
    const checks = new Map<string, Gtk.CheckButton>();
    const choices: { key: string; title: string; subtitle: () => string }[] = [
      { key: 'off', title: _('Off'), subtitle: () => _('Sessions keep their first line as the title.') },
      {
        key: 'session',
        title: _("The session's own agent"),
        subtitle: () =>
          _('The same agent and model as the session, so the text goes nowhere it has not already gone.'),
      },
      ...agents.map((agent) => ({ key: agent.id, title: agent.label, subtitle: () => agentSubtitle(agent) })),
    ];
    let first: Gtk.CheckButton | null = null;
    for (const choice of choices) {
      const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: choice.key === current.agent });
      if (first) check.set_group(first);
      else first = check;
      const row = new Adw.ActionRow({
        title: choice.title,
        subtitle: choice.subtitle(),
        useMarkup: false,
        activatableWidget: check,
      });
      row.add_prefix(check);
      checks.set(choice.key, check);
      const agent = agents.find((a) => a.id === choice.key);
      if (agent) agentRows.set(agent.id, row);
      check.connect('toggled', () => {
        if (!check.active || current.agent === choice.key) return;
        // A model belongs to one agent: switching agents starts from the new one's default.
        if (!save({ agent: choice.key })) {
          // The file still holds the old choice, so the rows show it again.
          checks.get(current.agent)?.set_active(true);
          return;
        }
        model.set_text('');
        model.sensitive = agent !== undefined;
        for (const [id, other] of agentRows) {
          const a = agents.find((entry) => entry.id === id);
          if (a) other.set_subtitle(agentSubtitle(a));
        }
      });
      group.add(row);
    }
    model.connect('apply', () => {
      const agent = agents.find((a) => a.id === current.agent);
      if (!agent) return;
      const text = model.get_text().trim();
      if (text === '') {
        if (chosenModel() === undefined) return;
        if (save({ agent: agent.id })) agentRows.get(agent.id)?.set_subtitle(agentSubtitle(agent));
        return;
      }
      const id = namingModelOf(agent, text);
      if (id === null) {
        this.#showError(fmt(_('{agent} offers no model "{model}".'), { agent: agent.label, model: text }));
        return;
      }
      // The same refusal the job applies (ADR 0039 amendment), said here instead of failing later.
      if (!modelAllowed(denyFreeHostedModels, id)) {
        this.#showError(
          fmt(_('{model} is a free hosted model, and a free model never names a session.'), { model: id }),
        );
        return;
      }
      if (id === chosenModel()) {
        model.set_text(id);
        return;
      }
      if (save({ agent: agent.id, model: id })) {
        model.set_text(id);
        agentRows.get(agent.id)?.set_subtitle(agentSubtitle(agent));
      }
    });
    group.add(model);
    return group;
  }

  /**
   * "When memory runs low" (ADR 0053): whether an agent may look for the cause, and which one. Only agents that
   * can be made to ask before every act are listed.
   */
  #memoryGroup(): Adw.PreferencesGroup | null {
    const { loadMemoryAgent, saveMemoryAgent, memoryAgents: list } = this.#actions;
    if (!loadMemoryAgent || !saveMemoryAgent) return null;
    let current: MemoryAgentSetting;
    try {
      current = loadMemoryAgent();
    } catch {
      current = DEFAULT_MEMORY_AGENT;
    }
    const agents = list?.() ?? [];
    const group = new Adw.PreferencesGroup({
      title: _('When memory runs low'),
      description: _('An agent can look for the cause. It asks before it does anything.'),
    });
    const save = (next: MemoryAgentSetting): boolean => {
      if (this.#readOnly) return false;
      try {
        const { backup } = saveMemoryAgent(next);
        if (backup !== null) this.#backup = backup;
        current = next;
        this.#error = null;
      } catch (error) {
        this.#error = fmt(_('Could not save your choice: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      this.#showNoteLater();
      return current === next;
    };
    const texts: Record<MemoryAgentStart, { title: string; subtitle: string }> = {
      off: { title: _('Off'), subtitle: _('Lotsman only shows what uses the memory.') },
      offer: { title: _('Offer it'), subtitle: _('You start it with a button on the page Memory Use.') },
      auto: {
        title: _('Start it by itself'),
        subtitle: _('Once each time memory ran low, twice a day at most, and only when there is room again.'),
      },
    };
    const checks = new Map<MemoryAgentStart, Gtk.CheckButton>();
    for (const start of MEMORY_AGENT_STARTS) {
      const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: start === current.start });
      const first = checks.get('off');
      if (first) check.set_group(first);
      checks.set(start, check);
      const row = new Adw.ActionRow({ ...texts[start], useMarkup: false, activatableWidget: check });
      row.add_prefix(check);
      check.connect('toggled', () => {
        if (!check.active || current.start === start) return;
        if (!save({ ...current, start })) checks.get(current.start)?.set_active(true);
      });
      group.add(row);
    }
    if (agents.length === 0) {
      group.add(
        new Adw.ActionRow({
          title: _('No agent for this'),
          subtitle: _('It takes one that can be told to ask every time. Today that is Claude Code.'),
        }),
      );
      return group;
    }
    const pick = (): MemoryAgentPick | null => pickMemoryAgent(current, agents);
    const who = new Adw.ActionRow({ title: _('Agent'), useMarkup: false });
    const describe = (): void => {
      const found = pick();
      who.subtitle = !found
        ? _('Not available here')
        : found.modelName === null
          ? found.agent.label
          : fmt(_('{agent}, with {model}'), { agent: found.agent.label, model: found.modelName });
    };
    describe();
    if (agents.length > 1) {
      const names = Gtk.StringList.new(agents.map(({ label }) => label));
      const choice = new Gtk.DropDown({ model: names, valign: Gtk.Align.CENTER });
      choice.selected = Math.max(
        0,
        agents.findIndex(({ id }) => id === pick()?.agent.id),
      );
      choice.connect('notify::selected', () => {
        const agent = agents[choice.selected];
        // A model belongs to one agent.
        if (!agent || agent.id === pick()?.agent.id) return;
        if (save({ start: current.start, agent: agent.id })) model.set_text('');
        describe();
      });
      who.add_suffix(choice);
    }
    group.add(who);
    const model = new Adw.EntryRow({
      title: _('Model (empty: a cheap one)'),
      text: current.model ?? '',
      showApplyButton: true,
    });
    model.connect('apply', () => {
      const agent = pick()?.agent ?? agents[0]!;
      const text = model.get_text().trim();
      const id = text === '' ? undefined : namingModelOf(agent, text);
      if (id === null) {
        this.#showError(fmt(_('{agent} offers no model "{model}".'), { agent: agent.label, model: text }));
        return;
      }
      if (id !== undefined && !modelAllowed(denyFreeHostedModels, id)) {
        this.#showError(
          fmt(_('{model} is a free hosted model. The names of your programs do not go to one.'), {
            model: id,
          }),
        );
        return;
      }
      const { model: _old, ...rest } = current;
      if (save(id === undefined ? rest : { ...rest, model: id })) model.set_text(id ?? '');
      describe();
    });
    group.add(model);
    return group;
  }

  /**
   * The main session (ADR 0021): its own folder, the roots it may start children in, and how many at
   * once. Read on every request, so a change here applies without a restart.
   */
  #mainSessionGroup(): Adw.PreferencesGroup | null {
    const load = this.#actions.loadMainSession;
    const store = this.#actions.saveMainSession;
    if (!load || !store) return null;
    const group = new Adw.PreferencesGroup({ title: _('Main session'), description: mainSessionLine() });
    const current = (): MainSessionSettings => {
      try {
        return load();
      } catch {
        return {};
      }
    };
    const save = (change: (entry: MainSessionSettings) => MainSessionSettings): void => {
      if (this.#readOnly) return;
      try {
        const { backup } = store(change(current()));
        if (backup !== null) this.#backup = backup;
        this.#error = null;
      } catch (error) {
        this.#error = fmt(_('Could not save your choice: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        if (this.#dialog) this.#render();
        return GLib.SOURCE_REMOVE;
      });
    };
    const entry = current();
    const folder = new Adw.EntryRow({ title: _('Folder'), text: entry.cwd ?? '', showApplyButton: true });
    folder.connect('apply', () => {
      const value = folder.get_text().trim();
      if (value !== '' && !value.startsWith('/'))
        return this.#showError(_('The folder must be an absolute path.'));
      save(({ cwd: _old, ...rest }) => (value === '' ? rest : { ...rest, cwd: value }));
    });
    group.add(folder);
    const roots = new Adw.EntryRow({
      title: _('Folders it may start sessions in without asking (separated by :)'),
      text: formatRoots(entry.roots ?? []),
      showApplyButton: true,
    });
    roots.connect('apply', () => {
      const parsed = parseRootsText(roots.get_text());
      if ('problem' in parsed)
        return this.#showError(fmt(_('Not an absolute path: {path}'), { path: parsed.problem }));
      save(({ roots: _old, ...rest }) => (parsed.length === 0 ? rest : { ...rest, roots: parsed }));
    });
    group.add(roots);
    const children = Adw.SpinRow.new_with_range(0, 16, 1);
    children.set_title(_('Sessions it may run at once'));
    children.set_value(entry.maxChildren ?? DEFAULT_MAX_CHILDREN);
    children.connect('notify::value', () => {
      if (this.#rendering) return;
      const value = Math.round(children.get_value());
      save(({ maxChildren: _old, ...rest }) =>
        value === DEFAULT_MAX_CHILDREN ? rest : { ...rest, maxChildren: value },
      );
    });
    group.add(children);
    return group;
  }

  /**
   * How long a hands-free conversation waits before it sends what was said (ADR 0010): three radio
   * rows. It holds from the next time the microphone opens; no restart.
   */
  #patienceGroup(): Adw.PreferencesGroup | null {
    const { loadPatience, savePatience } = this.#actions;
    if (!loadPatience || !savePatience) return null;
    let current: Patience;
    try {
      current = loadPatience();
    } catch {
      current = DEFAULT_PATIENCE;
    }
    const group = new Adw.PreferencesGroup({ title: _('Conversation'), description: patienceLine() });
    const described: Array<(vendor: HearingVendor | null) => void> = [
      (vendor) => group.set_description(vendor ? serviceTurnLine(VENDOR_NAMES[vendor]) : patienceLine()),
    ];
    this.#describePauses = (vendor) => described.forEach((describe) => describe(vendor));
    let first: Gtk.CheckButton | null = null;
    for (const choice of patienceRows()) {
      const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: choice.patience === current });
      if (first) check.set_group(first);
      else first = check;
      const row = new Adw.ActionRow({
        title: choice.title,
        subtitle: choice.subtitle,
        useMarkup: false,
        activatableWidget: check,
      });
      row.add_prefix(check);
      check.connect('toggled', () => {
        if (!check.active || current === choice.patience || this.#readOnly) return;
        try {
          const { backup } = savePatience(choice.patience);
          if (backup !== null) this.#backup = backup;
          current = choice.patience;
          this.#error = null;
        } catch (error) {
          this.#error = fmt(_('Could not save your choice: {reason}'), {
            reason: error instanceof Error ? error.message : String(error),
          });
        }
        this.#showNoteLater();
      });
      described.push((vendor) =>
        row.set_subtitle(vendor ? serviceTurnSubtitle(vendor, choice.patience) : choice.subtitle),
      );
      group.add(row);
    }
    const { loadFillerWords, saveFillerWords, loadFastModelOffer, saveFastModelOffer } = this.#actions;
    this.#addSwitch(
      group,
      _('Filler words while waiting'),
      _(
        '“Let me see.” when an answer takes a while. Without them, only long work is announced, after 20 seconds.',
      ),
      loadFillerWords,
      saveFillerWords,
    );
    // The way back from "do not ask again".
    this.#addSwitch(
      group,
      _('Offer a faster model'),
      _('Ask when a conversation starts on a model that thinks for a while before it answers.'),
      loadFastModelOffer,
      saveFastModelOffer,
    );
    this.#addPromisedRows(group);
    return group;
  }

  /** A switch of the conversation that is stored as it is. */
  #addSwitch(
    group: Adw.PreferencesGroup,
    title: string,
    subtitle: string,
    load: (() => boolean) | undefined,
    store: ((on: boolean) => { readonly backup: string | null }) | undefined,
  ): void {
    if (!load || !store) return;
    const row = new Adw.SwitchRow({ title, subtitle, active: load() });
    row.connect('notify::active', () => {
      if (this.#readOnly) return;
      try {
        const { backup } = store(row.active);
        if (backup !== null) this.#backup = backup;
        this.#error = null;
      } catch (error) {
        this.#error = fmt(_('Could not save your choice: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      this.#showNoteLater();
    });
    group.add(row);
  }

  /** What Lotsman may say after a conversation: off, and two hours between which it never does. */
  #addPromisedRows(group: Adw.PreferencesGroup): void {
    const { loadPromised, savePromised } = this.#actions;
    if (!loadPromised || !savePromised) return;
    const current = loadPromised();
    const aloud = new Adw.SwitchRow({
      title: _('Tell me afterwards too'),
      subtitle: _(
        'When a session a conversation left working is done, say so once. Never while the screen is locked or Do Not Disturb is on; you get a notification then.',
      ),
      active: current.aloud,
    });
    const hour = (title: string, value: number): Adw.SpinRow => {
      const row = Adw.SpinRow.new_with_range(0, 23, 1);
      row.title = title;
      row.value = value;
      row.wrap = true;
      aloud.bind_property('active', row, 'sensitive', GObject.BindingFlags.SYNC_CREATE);
      return row;
    };
    const from = hour(_('Silent from (hour)'), current.quiet.from);
    const to = hour(_('Silent until (hour)'), current.quiet.to);
    const save = (): void => {
      if (this.#readOnly) return;
      const next = {
        aloud: aloud.active,
        quiet: { from: Math.round(from.value), to: Math.round(to.value) },
      };
      try {
        const { backup } = savePromised(next);
        if (backup !== null) this.#backup = backup;
        this.#error = null;
      } catch (error) {
        this.#error = fmt(_('Could not save your choice: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      this.#showNoteLater();
    };
    aloud.connect('notify::active', save);
    from.connect('notify::value', save);
    to.connect('notify::value', save);
    for (const row of [aloud, from, to]) group.add(row);
  }

  /** The pauses in the words that are true for who hears: a service, or this device. */
  #describePauses: (vendor: HearingVendor | null) => void = () => undefined;

  /**
   * Who hears (ADR 0069) and which voice reads the answers (ADR 0022): two choices. Only the rows
   * of what is chosen are shown. A key serves both, so it is asked for once: where it is needed first.
   */
  #speechGroups(): Adw.PreferencesGroup[] {
    const { loadSpeech, saveSpeech, loadHearing, saveHearing, speechKeys } = this.#actions;
    const load = <T>(read: (() => T) | undefined, otherwise: T): T => {
      try {
        return read ? read() : otherwise;
      } catch {
        return otherwise;
      }
    };
    let hearing = load(loadHearing, null);
    let speech = load<SpeechProviderSettings>(loadSpeech, { provider: 'local' });
    const shows: Array<() => void> = [];
    const store = (write: () => { readonly backup: string | null }, problem: string | null): void => {
      if (this.#readOnly) return;
      try {
        const { backup } = write();
        if (backup !== null) this.#backup = backup;
        this.#error = problem;
        for (const show of shows) show();
      } catch (error) {
        this.#error = fmt(_('Could not save your choice: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      this.#showNoteLater();
    };
    const groups: Adw.PreferencesGroup[] = [];
    const keyRows = (group: Adw.PreferencesGroup, vendor: SpeechVendor, needed: () => boolean): void => {
      if (!speechKeys) return;
      const { rows, show } = this.#keyRows(speechKeys, vendor);
      shows.push(() =>
        show(needed() ? { hearing: hearing === vendor, voice: speech.provider === vendor } : null),
      );
      for (const row of rows) group.add(row);
    };
    if (saveHearing) {
      const group = new Adw.PreferencesGroup({ title: _('Listening'), description: hearingLine() });
      const choose = (vendor: HearingVendor | null) =>
        store(() => {
          const result = saveHearing(vendor);
          hearing = vendor;
          return result;
        }, null);
      shows.push(
        radioRows(
          group,
          hearingRows().map(({ vendor, ...row }) => ({
            ...row,
            active: () => hearing === vendor,
            choose: () => choose(vendor),
          })),
        ),
      );
      for (const vendor of HEARING_VENDORS) keyRows(group, vendor, () => hearing === vendor);
      shows.push(() => this.#describePauses(hearing));
      groups.push(group);
    }
    if (saveSpeech) {
      const group = new Adw.PreferencesGroup({ title: _('Voice'), description: speechLine() });
      const save = (next: SpeechProviderSettings): void =>
        store(() => {
          const result = saveSpeech(next);
          speech = next;
          return result;
        }, speechSettingsProblem(next));
      shows.push(
        radioRows(
          group,
          speechRows().map(({ provider, ...row }) => ({
            ...row,
            active: () => speech.provider === provider,
            choose: () => {
              // The voice belongs to one provider: a Pocket voice name means nothing to Mistral.
              const { voice: _voice, voiceName: _name, model: _model, ...rest } = speech;
              save({ ...rest, provider });
            },
          })),
        ),
      );
      for (const vendor of ['elevenlabs', 'mistral'] as const)
        keyRows(group, vendor, () => speech.provider === vendor && hearing !== vendor);
      this.#voiceRows(group, () => speech, save, shows);
      groups.push(group);
    }
    for (const show of shows) show();
    return groups;
  }

  /** What belongs to one voice: ElevenLabs' list, Pocket's address, a name typed for Pocket or Mistral. */
  #voiceRows(
    group: Adw.PreferencesGroup,
    current: () => SpeechProviderSettings,
    save: (next: SpeechProviderSettings) => void,
    shows: Array<() => void>,
  ): void {
    const { speechVoices } = this.#actions;
    const shownFor = (row: Gtk.Widget, providers: readonly SpeechProviderId[], update?: () => void) =>
      void shows.push(() => {
        row.visible = providers.includes(current().provider);
        update?.();
      });
    if (speechVoices) {
      const chosen = new Adw.ActionRow({ title: _('Voice'), useMarkup: false, activatable: true });
      chosen.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
      chosen.connect('activated', () => {
        this.#dialog?.push_subpage(
          voicesPage(speechVoices, current().voice ?? null, ({ id, name }) =>
            save({ ...current(), voice: id, voiceName: name }),
          ),
        );
      });
      shownFor(chosen, ['elevenlabs'], () =>
        chosen.set_subtitle(
          current().voiceName ?? current().voice ?? _('None chosen yet. Until then the local voice speaks.'),
        ),
      );
      group.add(chosen);
    }
    const url = new Adw.EntryRow({
      title: _('Pocket server address, such as http://192.168.1.20:8020'),
      text: current().url ?? '',
      showApplyButton: true,
    });
    url.connect('apply', () => {
      const text = url.get_text().trim();
      const { url: _old, ...rest } = current();
      save(text === '' ? rest : { ...rest, url: text });
    });
    shownFor(url, ['pocket']);
    group.add(url);
    const voice = new Adw.EntryRow({
      title: _("Voice (empty: the server's default)"),
      text: current().voice ?? '',
      showApplyButton: true,
    });
    voice.connect('apply', () => {
      const text = voice.get_text().trim();
      const { voice: _old, ...rest } = current();
      save(text === '' ? rest : { ...rest, voice: text });
    });
    // Each provider has voices of its own: the name typed for one is not shown for the next.
    shownFor(voice, ['pocket', 'mistral'], () => voice.set_text(current().voice ?? ''));
    group.add(voice);
  }

  /**
   * A service's API key, which goes into the keyring and never comes back into the window; what the service says to
   * it; and where to get one. `show(null)` hides them. A sign-in through the browser would be one more row here.
   */
  #keyRows(
    keys: NonNullable<PreferencesActions['speechKeys']>,
    vendor: SpeechVendor,
  ): { readonly rows: readonly Gtk.Widget[]; readonly show: (use: KeyUse | null) => void } {
    const service = VENDOR_NAMES[vendor];
    const title = (stored: boolean): string =>
      fmt(stored ? _('{service} API key (stored in the keyring)') : _('{service} API key'), { service });
    const row = new Adw.PasswordEntryRow({ title: title(false), showApplyButton: true });
    const verdict = new Adw.ActionRow({ useMarkup: false, visible: false });
    const mark = new Gtk.Image();
    verdict.add_prefix(mark);
    const uri = KEY_PAGES[vendor];
    const page = new Adw.ActionRow({
      title: fmt(_('Get a key from {service}'), { service }),
      useMarkup: false,
      activatable: true,
      tooltipText: uri,
    });
    page.add_suffix(new Gtk.Image({ iconName: 'adw-external-link-symbolic' }));
    page.connect('activated', () =>
      new Gtk.UriLauncher({ uri }).launch(page.get_root() as Gtk.Window | null, null, null),
    );
    let use: KeyUse | null = null;
    // An answer about an older key, or for another choice, is not shown.
    let asked = 0;
    const forget = (): void => {
      asked++;
      verdict.visible = false;
    };
    const say = (text: string, icon: string): void => {
      verdict.title = text;
      mark.iconName = icon;
      verdict.visible = true;
    };
    const check = (wanted: KeyUse): void => {
      const { checkSpeechKey } = this.#actions;
      if (!checkSpeechKey) return;
      const mine = ++asked;
      say(_('Checking the key …'), 'content-loading-symbolic');
      void checkSpeechKey(vendor, wanted).then((found) => {
        if (mine !== asked) return;
        say(
          verdictLine(found, service),
          found === 'works' ? 'object-select-symbolic' : 'dialog-warning-symbolic',
        );
      });
    };
    row.connect('apply', () => {
      const text = row.get_text().trim();
      row.set_text('');
      forget();
      const done = text === '' ? keys.clear(vendor) : keys.store(vendor, text);
      done.then(
        () => {
          row.set_title(title(text !== ''));
          this.#error = null;
          this.#showNoteLater();
          if (text !== '' && use) check(use);
        },
        (error: unknown) =>
          this.#showError(
            fmt(_('Could not store the key in the keyring: {reason}'), {
              reason: error instanceof Error ? error.message : String(error),
            }),
          ),
      );
    });
    return {
      rows: [row, verdict, page],
      show: (next) => {
        if (next?.hearing !== use?.hearing || next?.voice !== use?.voice) forget();
        use = next;
        row.visible = page.visible = next !== null;
        if (!next) return;
        page.subtitle = keyNeeds(vendor, next);
        // Asked each time: the same key may have been typed for the other choice.
        void keys.lookup(vendor).then((stored) => row.set_title(title(Boolean(stored))));
      },
    };
  }

  #showNoteLater(): void {
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      if (this.#dialog) this.#render();
      return GLib.SOURCE_REMOVE;
    });
  }

  #showError(message: string): void {
    this.#error = message;
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      if (this.#dialog) this.#render();
      return GLib.SOURCE_REMOVE;
    });
  }

  #currentMode(): DesktopMode {
    try {
      return this.#actions.loadMode();
    } catch {
      return modeRows()[0]!.mode;
    }
  }

  #chooseMode(mode: DesktopMode): void {
    if (this.#readOnly) return;
    try {
      const { backup } = this.#actions.saveMode(mode);
      if (backup !== null) this.#backup = backup;
      this.#error = null;
    } catch (error) {
      this.#error = fmt(_('Could not save your choice: {reason}'), {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      if (this.#dialog) this.#render();
      return GLib.SOURCE_REMOVE;
    });
  }

  #choose(key: string): void {
    const choice = choiceFromKey(key);
    if (choice === undefined || this.#readOnly) return;
    try {
      const { backup } = this.#actions.save(choice);
      if (backup !== null) this.#backup = backup;
      this.#error = null;
      this.#saved = true;
    } catch (error) {
      this.#error = fmt(_('Could not save your choice: {reason}'), {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    // After the handler returns: the widget that emitted `toggled` must not be removed from inside it.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      if (this.#dialog) this.#render();
      return GLib.SOURCE_REMOVE;
    });
  }
}
