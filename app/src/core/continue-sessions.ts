/**
 * Going on with the sessions a restart, a crash or a quit cut off (ADR 0045): what is continued by itself,
 * what waits for the person's tap, what is asked about Auto, and what the list and each chat say.
 *
 * Pure over `ContinuePorts`, which the window implements with its chats. The window draws `view` and calls
 * back; it decides nothing.
 *
 * **Permissions.** Every session is begun in Manual, whatever the stored default is. Two things put one that
 * ran in Auto back into it, and only in memory: `answerAuto(true)`, the person's own tap in this run, and
 * their choice for every restart (`autoAfterRestart`), which is that tap given beforehand. A message
 * from another agent or a notice is no such tap: while the person has not gone on with a session themselves,
 * whatever wakes it goes through `holds` and `wake`.
 */

import { MissingFolderError } from '@lotsman/core';

import { _, _n, fmt } from '../i18n.ts';
import { ContinuationQueue } from './continuation-queue.ts';
import { SUSPECT_DEATHS } from './death-count.ts';
import { continuationText, relativesOf } from './continuation-text.ts';
import type { ResetConfirmation } from './session-reset.ts';
import type {
  InterruptedEntry,
  InterruptedJournal,
  Interruption,
  LostQuestion,
  SkipReason,
} from './interrupted.ts';

export interface ContinueRecord {
  readonly id: string;
  readonly title: string;
  readonly parent?: string;
  /** It continues on another device (ADR 0040). */
  readonly moved: boolean;
  /** It asks before every act (ADR 0053), so it is never put into Auto. */
  readonly supervised?: boolean;
}

/** What whoever started a session is told beside that it does not go on. */
export interface NotContinued {
  /** Its folder, which is not there any more. */
  readonly folder?: string;
  /** It waited for the person's answer. That it did, not what it asked: that is another session's text. */
  readonly asked?: true;
}

export interface ContinuePorts {
  readonly version: string;
  readonly journal: Pick<
    InterruptedJournal,
    'carry' | 'drop' | 'continuing' | 'settled' | 'keepLost' | 'stand'
  >;
  records(): readonly ContinueRecord[];
  /** Memory for one more agent. */
  room(): boolean;
  /**
   * Open the session out of sight if it has no chat, put it into the mode (this session only) and send
   * `text`. Resolves once the turn runs or has ended; rejects with why it cannot.
   */
  begin(id: string, text: string, auto: boolean): Promise<void>;
  /** A turn runs in it now. */
  running(id: string): boolean;
  /** The mode of a session's chat, for as long as that chat lives; nothing without a chat. */
  setMode(id: string, mode: 'manual' | 'auto'): void;
  /** It has a chat now. */
  open(id: string): boolean;
  /** Stop its turn, like the Stop button. */
  cancel(id: string): void;
  /** A line in the chat that is not a message. */
  note(id: string, text: string): void;
  /** The notices waiting for it, taken; `null` for none. */
  takeNotices(id: string): string | null;
  /** The session's folder when it is not there any more, else `null`. */
  missingFolder(id: string): string | null;
  /** Whoever started it is told that it does not go on. */
  notContinued(id: string, facts: NotContinued): void;
  /** The person chose that sessions that ran in Auto go on in it without a question. */
  autoAfterRestart(): boolean;
  onChange(): void;
  log(line: string): void;
  /** For `ContinuationQueue`. */
  readonly later?: (run: () => void, ms: number) => void;
  readonly now?: () => number;
}

/** Sessions that were cut off and do not go on, until the person dealt with them. */
export interface StandingView {
  readonly titles: readonly string[];
  /** The one reason they share, or `null` for several. */
  readonly why: SkipReason | null;
  /** The tap puts those that ran in Auto back into it, by the person's choice for every restart. */
  readonly auto: boolean;
  /** Whether any of them can go on now; without its folder none can. */
  readonly canGoOn: boolean;
  readonly first: string;
}

/** A row's mark: it waits for its turn, or it was not continued and nobody has looked yet. */
export type ContinueMark = 'queued' | 'stuck';

export interface ContinueView {
  /** Sessions going on by themselves; `null` when there is nothing to say or to stop. */
  readonly progress: {
    readonly started: number;
    readonly total: number;
    readonly shortOfMemory: boolean;
    /** Those still to come go on one at a time, because Lotsman died more than once with them. */
    readonly oneAtATime: boolean;
    /** Those of them that go on in Auto. */
    readonly auto: readonly string[];
  } | null;
  /** How many were cut off by a quit and wait for the tap. */
  readonly offered: number;
  /** The tap puts those that ran in Auto back into it, by the person's choice for every restart. */
  readonly offeredAuto: boolean;
  /** The sessions that ran in Auto, to be asked about once; `null` when there is no question. */
  readonly auto: readonly string[] | null;
  /** The one notice about sessions that stand still; `null` for none. */
  readonly standing: StandingView | null;
  /** Questions that went with their agent, in sessions that do not go on. Oldest first. */
  readonly lost: readonly (Omit<LostQuestion, 'at'> & { readonly title: string })[];
}

const skippedText = (why: SkipReason): string =>
  why === 'crash'
    ? _(
        'Lotsman ended unexpectedly more than once while it was going on with this session, so it waits for you.',
      )
    : _('This session was cut off more than a day ago, so Lotsman does not go on with it by itself.');

/**
 * Asked before "Stop All": the button ends every one of these turns at once, wherever it is, and stands on a
 * card that comes up by itself. Seven were stopped that way seconds after a restart, not on purpose.
 */
export function stopAllConfirmation(count: number): ResetConfirmation {
  return {
    heading: fmt(_n('Stop {count} Session?', 'Stop {count} Sessions?', count), { count }),
    body: _(
      'The work stops at once, also in the middle of a command. A session goes on only when you write to it.',
    ),
    confirm: _('Stop All'),
    cancel: _('Cancel'),
  };
}

/** Its own work was cut off, as opposed to one that only has something to read. */
const wasCut = ({ work }: InterruptedEntry): boolean => work.includes('turn') || work.includes('tasks');

export class ContinueSessions {
  readonly #ports: ContinuePorts;
  readonly #queue: ContinuationQueue;
  readonly #entries = new Map<string, InterruptedEntry>();
  readonly #offered = new Set<string>();
  /** Continued by this run: what "Stop all" ends. */
  readonly #started = new Set<string>();
  readonly #stuck = new Set<string>();
  /** Not continued, and in the one notice about it until the person dealt with them. */
  readonly #standing = new Map<string, { readonly entry: InterruptedEntry; readonly why: SkipReason }>();
  /** Go on one at a time: one of them may be what Lotsman dies of. */
  readonly #suspects = new Set<string>();
  /** Not continued because the folder is gone: what they go on with once the person has given it back. */
  readonly #noFolder = new Map<string, InterruptedEntry>();
  /** Until the person opened the session, dismissed the card, or went on there. */
  readonly #lost = new Map<string, LostQuestion>();
  /** Lotsman kept dying with these: only a message wakes them, no notice, until they have worked again. */
  readonly #crashed = new Set<string>();
  /** Stopped while their agent was still coming up. */
  readonly #stopped = new Set<string>();
  /** Ran in Auto before, and the person has not said yet. */
  readonly #autoOpen = new Set<string>();
  readonly #autoYes = new Set<string>();
  /** At rest themselves, waiting for a sub-session's notice, which wakes them without the person. */
  readonly #resting = new Set<string>();
  /** Those of them that ran in Auto. */
  readonly #restingAuto = new Set<string>();
  /** Everything the last copy left, until the person goes on with it themselves: never woken in a default. */
  readonly #guarded = new Set<string>();
  /** Being woken by a notice or a message right now. */
  readonly #waking = new Set<string>();
  #ended: Interruption['ended'] = 'died';
  #dismissed = false;
  #closed = false;

  constructor(ports: ContinuePorts) {
    this.#ports = ports;
    this.#queue = new ContinuationQueue({
      start: (id) => this.#start(id),
      room: () => ports.room(),
      onChange: () => ports.onChange(),
      onFailed: (id, error) => {
        if (!this.#closed) this.#failed(id, error);
      },
      alone: (id) => this.#suspects.has(id),
      running: (id) => ports.running(id),
      ...(ports.now ? { now: ports.now } : {}),
      ...(ports.later ? { later: ports.later } : {}),
    });
  }

  /** Take over what the last copy left. Sessions that are not here, or moved to another device, are not touched. */
  take(left: Interruption, restoreNotices: () => void = () => {}): void {
    this.#ended = left.ended;
    const records = new Map(this.#ports.records().map((record) => [record.id, record]));
    const here = ({ id }: { readonly id: string }): boolean => records.get(id)?.moved === false;
    // Someone with nothing but notices to read is woken in the same line as the rest.
    const listed = new Set([...left.go, ...left.offer].map(({ id }) => id));
    const told: InterruptedEntry[] = Object.keys(left.notices)
      .filter((id) => id !== '' && !listed.has(id))
      .map((id) => ({
        id,
        at: Date.now(),
        work: [],
        ...(left.autoHolders.includes(id) ? { ranAuto: true as const } : {}),
      }));
    const quit = left.ended === 'quit';
    const go = [...left.go, ...(quit ? [] : told)].filter(here);
    const offer = [...left.offer, ...(quit ? told : [])].filter(here);
    for (const entry of [...go, ...offer]) this.#entries.set(entry.id, entry);
    for (const { id } of offer) this.#offered.add(id);
    const skipped = left.skipped.filter(({ entry }) => here(entry));
    for (const id of left.oneByOne) this.#suspects.add(id);
    for (const { id } of [...go, ...offer, ...skipped.map(({ entry }) => entry)]) this.#guarded.add(id);
    const cut = [...go, ...offer, ...left.skipped.map(({ entry }) => entry)];
    for (const id of [...left.awaited, ...cut.map((entry) => entry.id)]) {
      const holder = records.get(id)?.parent;
      if (holder === undefined || this.#entries.has(holder) || !here({ id: holder })) continue;
      this.#resting.add(holder);
      this.#guarded.add(holder);
      this.#ports.setMode(holder, 'manual');
      if (left.autoHolders.includes(holder)) this.#restingAuto.add(holder);
    }
    if (!quit) this.#askAboutResting();
    this.#queue.reserve(go.map(({ id }) => id));
    restoreNotices();
    this.#ports.journal.carry([...go, ...offer].filter(({ work }) => work.length > 0));
    for (const question of left.lost.filter(here)) this.#lost.set(question.id, question);
    if (this.#lost.size > 0) this.#keepLost();
    for (const { entry, why, known } of skipped)
      if (known) this.#stand(entry, why);
      else this.#leave(entry.id, skippedText(why), entry.asked ? { asked: entry.asked } : {}, { entry, why });
    this.#add(go);
  }

  /**
   * Another instance takes over, because what ran these sessions ended and was started again. What this one
   * still had in hand is on the record the other one reads, so nothing here may touch it any more.
   */
  close(): void {
    this.#closed = true;
    this.#queue.stop();
  }

  /** The person's tap on "Continue All" of the notice. One without its folder stays where it is. */
  goOnStanding(): void {
    const ready = [...this.#standing.values()].flatMap(({ entry }) =>
      this.#ports.missingFolder(entry.id) === null ? [entry] : [],
    );
    for (const entry of ready) {
      const { id } = entry;
      this.#standing.delete(id);
      this.#stuck.delete(id);
      this.#noFolder.delete(id);
      this.#dropLost(id);
      this.#entries.set(id, entry);
      this.#guarded.add(id);
      if ((entry.deaths ?? 0) >= SUSPECT_DEATHS) this.#suspects.add(id);
    }
    this.#ports.journal.carry(ready);
    this.#add(ready);
  }

  /** The person has read that they stand still, and leaves them so. */
  dismissStanding(): void {
    for (const id of this.#standing.keys()) this.#ports.journal.drop(id);
    this.#standing.clear();
    this.#ports.onChange();
  }

  /** The person's tap on "Continue All" after a quit. */
  acceptOffer(): void {
    const accepted = [...this.#offered].flatMap((id) => this.#entries.get(id) ?? []);
    this.#offered.clear();
    this.#askAboutResting();
    this.#add(accepted);
  }

  /** The person does not want them continued; nothing is offered again. */
  declineOffer(): void {
    for (const id of this.#offered) this.#giveUp(id, _('Not continued: you did not want it to go on.'));
    this.#offered.clear();
    this.#ports.onChange();
  }

  /** The one question about Auto. A no, or no answer, leaves every session in Manual. */
  answerAuto(yes: boolean): void {
    const asked = [...this.#autoOpen];
    this.#autoOpen.clear();
    if (yes) for (const id of asked) this.#allowAuto(id);
    this.#ports.onChange();
  }

  /** The person chose Manual in the chat of `id` themselves: that ends every yes for it. */
  choseManual(id: string): void {
    const open = this.#autoOpen.delete(id);
    this.#autoYes.delete(id);
    this.#restingAuto.delete(id);
    const entry = this.#entries.get(id);
    if (entry?.ranAuto) {
      const { ranAuto: _was, ...rest } = entry;
      this.#entries.set(id, rest);
    }
    if (open) this.#ports.onChange();
  }

  /** Stop all of it: nothing more starts, and what was started here is stopped. */
  stopAll(): void {
    for (const id of this.#queue.stop()) {
      const why = _('Not continued: you stopped it.');
      this.#ports.note(id, why);
      this.#giveUp(id, why);
    }
    for (const id of this.#entries.keys()) if (this.#queue.stateOf(id) === 'starting') this.#stopped.add(id);
    for (const id of this.#waking) this.#stopped.add(id);
    for (const id of this.#started) if (this.#ports.running(id)) this.#ports.cancel(id);
    this.#dismissed = true;
    this.#ports.onChange();
  }

  /** The person has read that they go on. */
  dismiss(): void {
    this.#dismissed = true;
    this.#ports.onChange();
  }

  /** The person opened `id`, so its "not continued" mark and its lost question have done their work. */
  seen(id: string): void {
    // Its card may be from an earlier start, and is all that is known of the session by now.
    const lost = this.#lost.get(id);
    if (lost?.folder && !this.#noFolder.has(id))
      this.#noFolder.set(id, { id, at: lost.at, work: ['turn'], asked: lost.asked });
    const marked = this.#stuck.delete(id);
    if (this.#dropLost(id) || marked) this.#ports.onChange();
  }

  /** These sessions were deleted (ADR 0055): they do not go on, and no card names them. */
  deleted(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      this.#queue.release(id);
      for (const known of [
        this.#offered,
        this.#started,
        this.#stuck,
        this.#suspects,
        this.#crashed,
        this.#stopped,
        this.#autoYes,
        this.#resting,
        this.#restingAuto,
        this.#guarded,
      ])
        known.delete(id);
      this.#noFolder.delete(id);
      this.#standing.delete(id);
      this.#dropLost(id);
      this.#forget(id);
    }
    this.#ports.onChange();
  }

  /** The person has read about the question of `id`. */
  dismissLost(id: string): void {
    if (this.#dropLost(id)) this.#ports.onChange();
  }

  /**
   * The person gave `id` its folder back and wrote nothing that waits: go on where it was cut off, in Manual
   * like everything that could not go on. `false` when nothing was cut off here.
   */
  folderBack(id: string): boolean {
    const entry = this.#noFolder.get(id);
    if (!entry || this.holds(id)) return false;
    this.#noFolder.delete(id);
    this.#stuck.delete(id);
    this.#dropLost(id);
    const text = this.#textFor(entry);
    if (text === '') return false;
    this.#waking.add(id);
    void this.#ports
      .begin(id, text, false)
      .then(
        () => void this.#started.add(id),
        (error: unknown) => {
          this.#entries.set(id, entry);
          this.#failed(id, error);
        },
      )
      .finally(() => {
        this.#waking.delete(id);
        this.#ports.onChange();
      });
    return true;
  }

  /** `id` waits here for its turn or for the tap: nobody else sends to it by itself meanwhile. */
  holds(id: string): boolean {
    return this.#offered.has(id) || this.#queue.stateOf(id) !== null || this.#waking.has(id);
  }

  /** Lotsman kept dying with `id`, so a notice does not wake it: it goes along when somebody goes on with it. */
  leavesNotices(id: string): boolean {
    return this.#crashed.has(id);
  }

  /** `id` is being started right now: its chat is idle until the mode is confirmed, and must stay. */
  beginning(id: string): boolean {
    return this.#queue.stateOf(id) === 'starting' || this.#waking.has(id);
  }

  /** Where the person went on themselves, the mode is theirs again and there is nothing left to ask. */
  observe(): void {
    for (const id of this.#lost.keys()) if (this.#ports.running(id)) this.#dropLost(id);
    for (const id of this.#noFolder.keys()) if (this.#ports.running(id)) this.#noFolder.delete(id);
    for (const id of this.#standing.keys()) if (this.#ports.running(id)) this.#standing.delete(id);
    for (const id of this.#crashed) if (this.#ports.running(id)) this.#crashed.delete(id);
    for (const id of this.#guarded)
      if (!this.#started.has(id) && !this.holds(id) && this.#ports.running(id)) {
        this.#guarded.delete(id);
        this.#resting.delete(id);
        this.#autoOpen.delete(id);
      }
  }

  /** `id` was continued without a yes for Auto: a chat opened for it again starts in Manual. */
  staysManual(id: string): boolean {
    return this.#started.has(id) && !this.#autoYes.has(id);
  }

  /** `id` is a parent at rest whose next notice wakes it in Auto: over another restart too. */
  restsInAuto(id: string): boolean {
    return this.#resting.has(id) && this.#autoYes.has(id);
  }

  /**
   * A notice or an agent's message for `id`: `true` when it is delivered here, because the last copy left
   * `id` and nobody has gone on with it. It starts in Manual like every other one without a yes, not in the
   * stored default.
   */
  wake(id: string, text: string): boolean {
    if (!this.#guarded.has(id) || this.holds(id)) return false;
    // Its mode is set already, and the chat still has it; after a yes the default applies again.
    if (this.#started.has(id) && (this.#ports.open(id) || this.#autoYes.has(id))) return false;
    this.#resting.delete(id);
    this.#waking.add(id);
    const folder = this.#ports.missingFolder(id);
    const begun =
      folder === null
        ? this.#ports.begin(id, text, this.#autoYes.has(id))
        : Promise.reject(new MissingFolderError(folder));
    void begun
      .then(
        () => {
          this.#started.add(id);
          if (this.#stopped.delete(id)) this.#ports.cancel(id);
          else if (this.#autoYes.has(id)) this.#ports.setMode(id, 'auto');
        },
        (error: unknown) => {
          this.#failed(id, error);
          // What woke it is not lost with the start: it goes along when there is a folder again.
          if (error instanceof MissingFolderError)
            this.#keepForFolder({ id, at: Date.now(), work: [], messages: text });
        },
      )
      .finally(() => {
        this.#waking.delete(id);
        this.#ports.onChange();
      });
    return true;
  }

  marks(): Map<string, ContinueMark> {
    const marks = new Map<string, ContinueMark>();
    for (const id of this.#stuck) marks.set(id, 'stuck');
    for (const id of this.#entries.keys()) if (this.#queue.stateOf(id) !== null) marks.set(id, 'queued');
    return marks;
  }

  get view(): ContinueView {
    const { left, total, shortOfMemory, oneAtATime } = this.#queue;
    const going = left > 0 || [...this.#started].some((id) => this.#ports.running(id));
    return {
      progress:
        going && !this.#dismissed
          ? {
              started: total - left,
              total,
              shortOfMemory,
              oneAtATime,
              auto: [...this.#autoYes].filter((id) => !this.#stuck.has(id)).map((id) => this.#titleOf(id)),
            }
          : null,
      offered: this.#offered.size,
      offeredAuto: this.#backInAuto([...this.#offered].flatMap((id) => this.#entries.get(id) ?? [])),
      auto: this.#autoOpen.size > 0 ? [...this.#autoOpen].map((id) => this.#titleOf(id)) : null,
      standing: this.#standingView(),
      lost: [...this.#lost.values()].map(({ id, asked, why, folder }) => ({
        id,
        title: this.#titleOf(id),
        asked,
        why,
        ...(folder ? { folder } : {}),
      })),
    };
  }

  #standingView(): StandingView | null {
    const all = [...this.#standing.values()];
    const [first] = all;
    if (!first) return null;
    return {
      titles: all.map(({ entry }) => this.#titleOf(entry.id)),
      why: all.every(({ why }) => why === first.why) ? first.why : null,
      auto: this.#backInAuto(all.map(({ entry }) => entry)),
      canGoOn: all.some(({ entry }) => this.#ports.missingFolder(entry.id) === null),
      first: first.entry.id,
    };
  }

  /** Whether any of `entries` goes on in Auto without a question, by the person's choice for every restart. */
  #backInAuto(entries: readonly InterruptedEntry[]): boolean {
    return (
      this.#ports.autoAfterRestart() && entries.some(({ id, ranAuto }) => ranAuto && !this.#isSupervised(id))
    );
  }

  #askAboutResting(): void {
    this.#askAuto([...this.#restingAuto].filter((id) => this.#resting.has(id)));
    this.#restingAuto.clear();
  }

  /** These ran in Auto: the person said for every restart that they go on in it, or is asked now. */
  #askAuto(ids: readonly string[]): void {
    const chosen = this.#ports.autoAfterRestart();
    for (const id of ids)
      if (this.#isSupervised(id)) continue;
      else if (chosen) this.#allowAuto(id);
      else this.#autoOpen.add(id);
  }

  #allowAuto(id: string): void {
    this.#autoYes.add(id);
    if (this.#started.has(id) || this.#resting.has(id)) this.#ports.setMode(id, 'auto');
  }

  #isSupervised(id: string): boolean {
    return this.#ports.records().find((record) => record.id === id)?.supervised === true;
  }

  #add(all: readonly InterruptedEntry[]): void {
    // Sorted out before the first one starts: a parent is not told that such a child goes on, and has the
    // notice that it does not in the same prompt.
    const entries = all.filter(({ id }) => !this.#failedForFolder(id));
    if (entries.length === 0) {
      this.#ports.onChange();
      return;
    }
    this.#dismissed = false;
    this.#askAuto(entries.flatMap(({ id, ranAuto }) => (ranAuto ? [id] : [])));
    this.#queue.add(entries.map(({ id }) => id));
  }

  /** Whether `id` cannot go on because its folder is gone; then that is said, and it leaves the line. */
  #failedForFolder(id: string): boolean {
    if (this.#ports.running(id)) return false;
    const folder = this.#ports.missingFolder(id);
    if (folder === null) return false;
    this.#queue.release(id);
    this.#ports.journal.drop(id);
    this.#failed(id, new MissingFolderError(folder));
    return true;
  }

  async #start(id: string): Promise<void> {
    if (this.#closed) return;
    const entry = this.#entries.get(id);
    // Moved to another device while it waited: it goes on there, and nothing is written here.
    if (this.#ports.records().find((record) => record.id === id)?.moved) {
      this.#forget(id);
      return;
    }
    // The person was faster: their turn runs, and a second prompt would only get in its way.
    if (!entry || this.#ports.running(id)) {
      this.#guarded.delete(id);
      this.#forget(id);
      return;
    }
    // It may have gone while this one waited. Before anything is taken or recorded: nothing was tried.
    const folder = this.#ports.missingFolder(id);
    if (folder !== null) {
      this.#ports.journal.drop(id);
      throw new MissingFolderError(folder);
    }
    // Taken now. On the entry, or a start that fails would lose them.
    const told = [entry.messages, this.#ports.takeNotices(id)].filter((part) => part).join('\n\n');
    const whole: InterruptedEntry = told === '' ? entry : { ...entry, messages: told };
    const text = this.#textFor(whole);
    if (text === '') {
      this.#forget(id);
      return;
    }
    this.#entries.set(id, whole);
    // Before anything is sent: a death from here on counts against it.
    this.#ports.journal.continuing(id);
    if (wasCut(entry)) this.#ports.note(id, _('Lotsman goes on with this session by itself.'));
    try {
      await this.#ports.begin(id, text, this.#autoYes.has(id));
      if (this.#closed) return;
      this.#started.add(id);
      if (this.#stopped.delete(id)) {
        this.#ports.cancel(id);
        return;
      }
      // The yes may have come while the agent was coming up.
      if (this.#autoYes.has(id)) this.#ports.setMode(id, 'auto');
    } finally {
      if (!this.#closed) this.#ports.journal.settled(id);
    }
  }

  /** Everything `entry` goes on with, its notices taken; empty for nothing. */
  #textFor(entry: InterruptedEntry): string {
    return [
      wasCut(entry) ? this.#text(entry) : '',
      entry.messages ?? '',
      this.#ports.takeNotices(entry.id) ?? '',
    ]
      .filter((part) => part !== '')
      .join('\n\n');
  }

  #keepForFolder(entry: InterruptedEntry): void {
    const before = this.#noFolder.get(entry.id);
    const messages = [before?.messages, entry.messages].filter((part) => part).join('\n\n');
    this.#noFolder.set(entry.id, { ...entry, ...before, ...(messages ? { messages } : {}) });
  }

  #text(entry: InterruptedEntry): string {
    const continued = new Set([...this.#entries.keys()].filter((id) => !this.#offered.has(id)));
    return continuationText({
      version: this.#ports.version,
      ended: this.#ended,
      work: entry.work,
      asked: entry.asked ?? null,
      ...relativesOf(entry.id, this.#ports.records(), continued),
    });
  }

  #failed(id: string, error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    const entry = this.#entries.get(id);
    const asked = entry?.asked;
    if (entry && error instanceof MissingFolderError) this.#keepForFolder(entry);
    this.#ports.log(`${id}: not continued: ${reason}`);
    this.#autoOpen.delete(id);
    // It did not go on, so whatever wakes it later does so in Manual.
    this.#autoYes.delete(id);
    this.#leave(
      id,
      error instanceof MissingFolderError
        ? reason
        : fmt(_('Lotsman could not go on with this session: {reason}'), { reason }),
      { ...(asked ? { asked } : {}), ...(error instanceof MissingFolderError ? { folder: error.cwd } : {}) },
      entry && { entry, why: 'failed' },
    );
    this.#entries.delete(id);
  }

  /**
   * Say in the chat why it stands still, mark its row, keep what it asked, and tell whoever started it.
   * `standing`: it was cut off, so it is in the notice as well.
   */
  #leave(
    id: string,
    why: string,
    facts: { readonly asked?: string; readonly folder?: string },
    standing?: { readonly entry: InterruptedEntry; readonly why: SkipReason },
  ): void {
    const { asked, folder } = facts;
    this.#stuck.add(id);
    // One without its folder has a card of its own if it had asked something, and that is enough.
    if (standing && !(asked && folder !== undefined)) this.#stand(standing.entry, standing.why);
    const question = asked && fmt(_('It was waiting for your answer: {question}'), { question: asked });
    this.#ports.note(id, question ? `${why}\n${question}` : why);
    if (asked) this.#lose(id, asked, why, folder !== undefined);
    this.#ports.notContinued(id, {
      ...(folder === undefined ? {} : { folder }),
      ...(asked ? { asked: true as const } : {}),
    });
  }

  #stand(entry: InterruptedEntry, why: SkipReason): void {
    this.#stuck.add(entry.id);
    if (why === 'crash') this.#crashed.add(entry.id);
    this.#standing.set(entry.id, { entry, why });
    this.#ports.journal.stand(entry, why);
  }

  /** The person said no: its notices go as well, or delivering them would wake it all the same. */
  #giveUp(id: string, why: string): void {
    const asked = this.#entries.get(id)?.asked;
    this.#ports.takeNotices(id);
    // A yes for going on is none for whoever wakes it later.
    this.#autoYes.delete(id);
    this.#forget(id);
    if (asked) this.#lose(id, asked, why);
  }

  #lose(id: string, asked: string, why: string, folder = false): void {
    this.#lost.set(id, { id, asked, why, at: Date.now(), ...(folder ? { folder } : {}) });
    this.#keepLost();
  }

  #dropLost(id: string): boolean {
    if (!this.#lost.delete(id)) return false;
    this.#keepLost();
    return true;
  }

  #keepLost(): void {
    this.#ports.journal.keepLost([...this.#lost.values()]);
  }

  #forget(id: string): void {
    this.#entries.delete(id);
    this.#autoOpen.delete(id);
    this.#ports.journal.drop(id);
  }

  #titleOf(id: string): string {
    return this.#ports.records().find((record) => record.id === id)?.title ?? id;
  }
}

/** What starting a continuation needs of a chat; `LotsmanChat` satisfies it. */
export interface ContinueChat {
  readonly permissionMode: 'manual' | 'auto';
  readonly snapshot: { readonly attachment: { readonly status: string; readonly message?: string } };
  readonly turnRunning: boolean;
  /** Lines the agent has sent so far. */
  readonly streamed: number;
  readonly sendReason: string | undefined;
  /** Resolves once whoever runs the session has taken it. */
  setSessionMode(mode: 'manual' | 'auto'): Promise<void>;
  send(text: string): 'sent' | 'queued' | 'ignored';
}

/** How long the mode may take to be confirmed; a chat in `lotsman listen` answers over a link. */
const MODE_WAIT_MS = 5000;
/** A start holds its place in the line until the agent says something, at most this long. */
const START_WAIT_MS = 45_000;
const LOOK_MS = 200;

/**
 * Put `chat` into the mode, send, and wait until its agent is at work. **The mode first, and confirmed**: a
 * host that does not know the command would otherwise run the turn in the stored default, which may be Auto.
 * `permissionMode` alone does not confirm it: a chat in `lotsman listen` reads Manual until its host answers.
 */
export async function beginIn(
  chat: ContinueChat,
  text: string,
  auto: boolean,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<void> {
  const mode = auto ? 'auto' : 'manual';
  let answer: 'none' | 'taken' | 'refused' = 'none';
  chat.setSessionMode(mode).then(
    () => (answer = 'taken'),
    () => (answer = 'refused'),
  );
  // An in-process chat has answered by the next microtask.
  await Promise.resolve();
  const confirmed = (): boolean => answer === 'taken' && chat.permissionMode === mode;
  for (let waited = 0; !confirmed(); waited += LOOK_MS) {
    if (waited >= MODE_WAIT_MS || (answer as string) === 'refused')
      throw new Error(_('its permission mode could not be set'));
    await sleep(LOOK_MS);
  }
  const before = chat.streamed;
  if (chat.send(text) === 'ignored') throw new Error(chat.sendReason ?? _('it cannot take a message now'));
  let ran = false;
  for (let waited = 0; waited < START_WAIT_MS; waited += LOOK_MS) {
    const { status, message } = chat.snapshot.attachment;
    if (status === 'failed' || status === 'gone') throw new Error(message ?? _('its agent did not start'));
    ran ||= chat.turnRunning;
    if (status === 'attached' && (chat.streamed > before || (ran && !chat.turnRunning))) return;
    await sleep(LOOK_MS);
  }
}
