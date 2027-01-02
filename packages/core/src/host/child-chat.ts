/**
 * The page of a subagent that an agent runs by itself (ADR 0051): a hosted session like any other, so a
 * window, a second one and a phone reach it on the one path they know, but with no agent behind it.
 *
 * **It drives nothing of its own.** The process, the connection and the record are its parent's
 * (`AgentSession`), which tells it what happens (`SubagentPage`) and is the only writer. So two processes never
 * write one session, and ending this chat ends nothing.
 *
 * What it can do is live state: `stop` only while the subagent runs and only as far as its agent takes it.
 * A message goes to its parent's session, which sends it (`AgentSession.promptSubagent`), when the agent takes
 * one; else it is refused. A question of the subagent stands here and in its parent's chat;
 * `SessionService` lets the first answer count.
 *
 * No `gi://`.
 */

import type { SteerOutcome } from '@lotsman/acp';
import {
  isAgentChild,
  type FragmentAnswer,
  type SessionRecord,
  type SessionStore,
  type TranscriptEntry,
} from '@lotsman/session';
import type { TurnWriter } from '@lotsman/session';

import type {
  AgentSessionEvents,
  AgentSnapshot,
  BoundSession,
  SubagentPage,
  SubagentPrompt,
  SubagentSession,
  SubagentStop,
} from '../agent-session.ts';
import { subagentReadOnly } from '../composer-state.ts';
import { configRowInput } from '../config-row.ts';
import { _, fmt } from '../i18n.ts';
import { ConfirmationBook } from '../confirmation.ts';
import { NO_MCP_TOGGLES } from '../mcp-toggles.ts';
import type { PermissionQuestion } from '../permission.ts';
import { NO_COMMANDS } from '../slash-commands.ts';
import { subagentEnd } from '../task-note.ts';
import { LimitMemory, NO_SESSION_USAGE, usageView } from '../usage-state.ts';
import type { ChatBackend } from './chat-backend.ts';

/** Hands a message to the session the subagent belongs to. Rejects when that one cannot be reached. */
export type SendToSubagent = (text: string, options: SubagentPrompt) => Promise<void>;

/** `AgentSession.checkAnswer` of that session, for this one's record. */
export type CheckSubagentAnswer = (answers: FragmentAnswer, text: string) => FragmentAnswer | null;

export class ChildChat implements ChatBackend, SubagentPage {
  readonly session: SubagentSession;
  readonly #send: SendToSubagent;
  readonly #check: CheckSubagentAnswer;
  #canWrite: boolean;
  /** A message of the person that is on its way or being answered. */
  #sending: { cancelled: boolean } | null = null;
  readonly #events: AgentSessionEvents;
  readonly #open = new Map<string, (optionId: string | null) => void>();
  /** `null`: it does not run here. `stop` inside is `null` when its agent offers none. */
  #run: { stop: SubagentStop | null } | null = null;
  /** The hosted session whose agent runs it. Only that one's questions stand here. `null`: it is only read. */
  owner: object | null = null;
  readonly confirmations = new ConfirmationBook();
  readonly configRow = configRowInput({ options: null, busy: false, error: null });

  constructor(
    session: SubagentSession,
    events: AgentSessionEvents,
    send: SendToSubagent,
    check: CheckSubagentAnswer,
  ) {
    this.#check = check;
    this.session = session;
    this.#events = events;
    this.#send = send;
    this.#canWrite = session.canWrite;
    this.#emit();
  }

  // ─── what its parent tells it ───────────────────────────────────────────────────────────────

  started(stop: SubagentStop | null): void {
    this.#run = { stop };
    this.#emit();
  }

  entries(entries: TranscriptEntry[]): void {
    this.#events.onEntries(entries);
  }

  ended(): void {
    this.#run = null;
    this.#emit();
  }

  readOnly(): void {
    this.#canWrite = false;
    this.#emit();
  }

  /** Put a question of this subagent on its page. `null`: nobody chose. */
  ask(question: PermissionQuestion): Promise<string | null> {
    return new Promise((resolve) => {
      this.#open.set(question.id, resolve);
      this.#emit();
      void this.#events
        .onPermission?.(question)
        .then((optionId) => this.settle(question.id, optionId ?? null));
    });
  }

  /** The question is answered, here or in its parent's chat. */
  settle(questionId: string, optionId: string | null): void {
    const resolve = this.#open.get(questionId);
    if (!resolve) return;
    this.#open.delete(questionId);
    resolve(optionId);
    this.#emit();
  }

  /** Whether its agent says that it works now. */
  get running(): boolean {
    return this.#run !== null;
  }

  // ─── what a surface asks ─────────────────────────────────────────────────────────────────────

  get snapshot(): AgentSnapshot {
    return {
      state: this.#open.size > 0 ? 'waiting-for-you' : this.turnRunning ? 'thinking' : 'idle',
      attachment: { status: 'none' },
      sessionId: this.session.id,
      startsConversation: false,
      modelBlock: null,
      freeModel: null,
      compaction: null,
      limitNotice: null,
      agentProcess: null,
      // A message joins the work the agent gave it. One of the person's own is answered first: the agent takes
      // one at a time.
      canSteer: this.#canWrite && this.#run !== null && this.#sending === null,
      steerWait: null,
      subagent: {
        // One that has not gone out yet is only taken back.
        canStop: this.#run === null ? this.#sending !== null : this.#run.stop !== null,
        canWrite: this.#canWrite,
      },
    };
  }

  /** Stop the subagent, not its parent. What it still asks is over with it. */
  stop(): void {
    if (this.#sending) this.#sending.cancelled = true;
    const stop = this.#run?.stop;
    if (!stop) return;
    this.dismissPermission();
    void stop();
  }

  dismissPermission(): void {
    for (const id of [...this.#open.keys()]) this.settle(id, null);
  }

  /** A surface leaves. The subagent goes on: its parent runs it. */
  async shutdown(): Promise<void> {}

  // Its work keeps a list row busy. It names no turn, so nothing continues it after a restart (ADR 0045).
  get turnRunning(): boolean {
    return this.running || this.#sending !== null;
  }
  readonly turnSessionId = null;
  // The process is the parent's: there is none to end here and none to give memory back (ADR 0050).
  readonly agentRunning = false;
  readonly tasksRunning = false;
  get permissionWaiting(): boolean {
    return this.#open.size > 0;
  }
  // A restart asks its parent's chat, which goes on; this page never does (ADR 0045).
  readonly waitingQuestion = null;
  get permissionAsked(): boolean {
    return this.permissionWaiting;
  }

  /** Not measured with any agent, so a picture is not offered. */
  readonly acceptsImages = false;
  readonly activeMcpServers = [];
  readonly commands = NO_COMMANDS;
  readonly configOptions = null;
  readonly confirmationReady = false;
  readonly mcpToggles = NO_MCP_TOGGLES;
  /** Its questions always go to the person. */
  readonly permissionMode = 'manual';
  readonly startedWith = {};
  readonly usage = usageView({ ...NO_SESSION_USAGE, ...new LimitMemory().recall('') }, new Date(0));

  // ─── writing to it ───────────────────────────────────────────────────────────────────────────

  checkAnswer(answers: FragmentAnswer | null, text: string): FragmentAnswer | null {
    return answers === null ? null : this.#check(answers, text);
  }

  /** Resolves when it has answered. Its pictures, notes and earlier messages do not exist here. */
  async prompt(
    text: string,
    _images?: unknown,
    _note?: unknown,
    _again?: unknown,
    _earlier?: unknown,
    answers: FragmentAnswer | null = null,
  ): Promise<void> {
    if (!this.#canWrite) throw new Error(subagentReadOnly());
    if (text.trim() === '' || this.#sending) return;
    this.checkAnswer(answers, text);
    await this.#write(text, { answers });
  }

  /** Resolves when the message is in the running work, not when that ends. */
  async steer(
    text: string,
    _images?: unknown,
    _note?: unknown,
    _id?: unknown,
    answers: FragmentAnswer | null = null,
  ): Promise<SteerOutcome> {
    if (!this.snapshot.canSteer || text.trim() === '') return 'promptRequired';
    try {
      this.checkAnswer(answers, text);
    } catch {
      return 'promptRequired';
    }
    return new Promise((resolve) => {
      void this.#write(text, { answers, steered: true, onSent: () => resolve('injected') }).then(() =>
        resolve('failed'),
      );
    });
  }

  async #write(text: string, options: SubagentPrompt): Promise<void> {
    const sending = { cancelled: false };
    this.#sending = sending;
    this.#emit();
    try {
      await this.#send(text, { ...options, cancelled: () => sending.cancelled });
    } catch (error) {
      // It never reached its parent's session, so it is on no record. Said here, for who wrote it.
      const at = new Date().toISOString();
      const sessionId = this.session.id;
      const reason = error instanceof Error ? error.message : String(error);
      this.entries([
        { kind: 'user', text: text.trim(), at, sessionId, prompt: true },
        {
          kind: 'system',
          text: fmt(_('The message did not go through: {reason}'), { reason }),
          at,
          sessionId,
        },
      ]);
    } finally {
      this.#sending = null;
      this.#emit();
    }
  }

  // ─── what it does not do ─────────────────────────────────────────────────────────────────────

  bind(): void {}
  chooseNewChatAgent(): void {}
  chooseNewChatFolder(): void {}
  chooseNewChatMode(): void {}
  chooseNewChatOptions(): void {}
  chooseNewChatOwnFolder(): null {
    return null;
  }
  chooseNewChatServers(): void {}
  setMcpServer(): void {}
  setPermissionMode(): void {}
  setSessionMode(): void {}
  startConversation(): void {}
  startNow(): void {}
  async restartAgent(): Promise<boolean> {
    return false;
  }
  async warmUp(): Promise<void> {}
  async rewindTargets(): Promise<{ loaded: true; offered: false; points: [] }> {
    return { loaded: true, offered: false, points: [] };
  }
  async stopTask(): Promise<boolean> {
    return false;
  }
  superviseNewChat(): never {
    throw new Error(subagentReadOnly());
  }
  appendHostEntry(): never {
    throw new Error(subagentReadOnly());
  }
  async rewind(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  async restoreFolder(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  async changeFolder(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  async changeAccount(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  async setConfigOption(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  async setConfigSwitch(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  async stageConfigOption(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  async stagePermissionRequest(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  async confirm(): Promise<never> {
    throw new Error(subagentReadOnly());
  }
  stageConfirmation(): never {
    throw new Error(subagentReadOnly());
  }

  #emit(): void {
    this.#events.onSnapshot(this.snapshot);
  }
}

/** A subagent's session as the store holds it, and what was missing in it. */
export interface StoredSubagent {
  readonly session: SubagentSession;
  /** Lines added just now, for whoever read the record before. */
  readonly late: TranscriptEntry[];
}

/**
 * The stored session `id` when it is a subagent's that does not run here, else `null`. Only the host of the
 * profile may ask: it writes. **A subagent whose record has no end was cut off with its agent**, so the line
 * that says it stopped is added now, with the time of its last line: it is not news, and its row stays where
 * it is.
 */
export function storedSubagent(
  store: Pick<SessionStore, 'get'>,
  writer: Pick<TurnWriter, 'append' | 'flush'>,
  bind: (record: SessionRecord) => BoundSession,
): (id: string) => StoredSubagent | null {
  return (id) => {
    writer.flush();
    const record = store.get(id);
    if (!record || !isAgentChild(record)) return null;
    const last = record.turns.at(-1);
    const at = last?.at ?? record.updatedAt;
    const late: TranscriptEntry[] = [];
    if (last?.task?.event !== 'ended') {
      const begun =
        [...record.turns].reverse().find((entry) => entry.kind === 'user')?.at ?? record.createdAt;
      late.push(subagentEnd(id, record.agentTitle ?? id, 'stopped', begun, at));
      writer.append(id, late);
    }
    const session: SubagentSession = {
      ...bind(record),
      agentChild: true,
      parent: record.parent!,
      name: record.agentTitle ?? id,
      canWrite: record.reattach === 'resume',
    };
    return { session, late };
  };
}
