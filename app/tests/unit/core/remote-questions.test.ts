/**
 * Questions mirrored from other devices as the window shows them (plan 2.3): rows, the events a surface
 * needs, and the inbox through which the window hands an answer to `listen`.
 */

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { RESOLVED_KEEP_MS, RemoteQuestionTracker, UNDELIVERED_AFTER_MS, type Question } from '@lotsman/core';

import { MAX_AGE_MS, answerInbox } from '../../../src/core/answer-inbox.ts';

const T0 = new Date('2026-12-13T12:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

function mirror(patch: Partial<Question> = {}): Question {
  return {
    id: 'R1',
    user: 'me',
    task: 'backup',
    kind: 'permission',
    sessionId: '',
    action: null,
    text: 'Allow   the synthetic\ntool?',
    createdAt: at(-60_000).toISOString(),
    expiresAt: at(3_600_000).toISOString(),
    status: 'open',
    answer: null,
    answeredAt: null,
    resolution: null,
    origin: { device: 'dev-a', name: 'Server', id: 'A7' },
    ...patch,
  };
}

export default async () => {
  await describe('RemoteQuestionTracker', async () => {
    await it('shows only mirrors, names the device and offers the quick replies', async () => {
      const tracker = new RemoteQuestionTracker();
      const local = mirror({ id: 'A1' });
      delete (local as { origin?: unknown }).origin;
      const update = tracker.update([local, mirror()], T0);
      expect(update.rows.length).toBe(1);
      const row = update.rows[0]!;
      expect(row.id).toBe('R1');
      expect(row.status).toBe('Asked on Server');
      expect(row.summary).toBe('Allow the synthetic tool?');
      expect(row.replies).toStrictEqual(['yes', 'no']);
      expect(row.canType).toBe(false);
      expect(update.appeared.map((r) => r.id)).toStrictEqual(['R1']);
    });

    await it('a row that leads to a card says what the agent wants, without its input', async () => {
      const card = {
        kind: 'permission',
        tool: 'Publish the website',
        toolKind: 'execute',
        locations: [],
        input: '{ "command": "./publish.sh" }',
        options: [],
      } as const;
      const asked = mirror({ origin: { device: 'dev-a', name: 'Server', id: 'W7' }, sessionId: 's1', card });
      const line = (question: Question) =>
        new RemoteQuestionTracker().update([question], T0).rows[0]!.summary;
      expect(line(asked)).toBe('The agent wants to run a command: Publish the website');
      const edit = { ...card, tool: 'Edit', toolKind: 'edit', locations: ['/home/me/site/index.html:3'] };
      expect(line({ ...asked, card: edit })).toBe('The agent wants to change a file: Edit · index.html');
      expect(line({ ...asked, card: { ...edit, tool: 'Edit index.html' } })).toBe(
        'The agent wants to change a file: Edit index.html',
      );
      // Answered in the row itself: the text stays whole.
      expect(line({ ...asked, sessionId: '' })).toBe('Allow the synthetic tool?');
    });

    await it('a reply question takes typed text and no quick reply', async () => {
      const row = new RemoteQuestionTracker().update([mirror({ kind: 'reply' })], T0).rows[0]!;
      expect(row.replies).toStrictEqual([]);
      expect(row.canType).toBe(true);
    });

    await it('announces a question once', async () => {
      const tracker = new RemoteQuestionTracker();
      expect(tracker.update([mirror()], T0).appeared.length).toBe(1);
      expect(tracker.update([mirror()], at(2000)).appeared.length).toBe(0);
    });

    await it('says "answered on <device>" and drops the row after a while', async () => {
      const tracker = new RemoteQuestionTracker();
      tracker.update([mirror()], T0);
      const closed = mirror({ status: 'answered', answer: 'yes', resolution: 'answered on Laptop' });
      const update = tracker.update([closed], at(5000));
      expect(update.resolved.map((r) => r.id)).toStrictEqual(['R1']);
      expect(update.rows[0]!.state).toBe('resolved');
      expect(update.rows[0]!.status).toBe('answered on Laptop');
      expect(update.rows[0]!.replies).toStrictEqual([]);
      expect(tracker.update([closed], at(5000 + RESOLVED_KEEP_MS - 1)).rows.length).toBe(1);
      expect(tracker.update([closed], at(5000 + RESOLVED_KEEP_MS)).rows.length).toBe(0);
    });

    await it('never shows a mirror that was closed before the window saw it open', async () => {
      const update = new RemoteQuestionTracker().update([mirror({ status: 'expired' })], T0);
      expect(update.rows.length).toBe(0);
      expect(update.resolved.length).toBe(0);
    });

    await it('an expired time counts as closed even while the store says open', async () => {
      const tracker = new RemoteQuestionTracker();
      tracker.update([mirror()], T0);
      const update = tracker.update([mirror({ expiresAt: at(1000).toISOString() })], at(2000));
      expect(update.resolved.length).toBe(1);
    });

    await it('a row that left the store is resolved, not stuck', async () => {
      const tracker = new RemoteQuestionTracker();
      tracker.update([mirror()], T0);
      expect(tracker.update([], at(1000)).resolved.map((r) => r.id)).toStrictEqual(['R1']);
    });

    await it('marks an answer as sending, then as not delivered when listen never took it', async () => {
      const tracker = new RemoteQuestionTracker();
      tracker.update([mirror()], T0);
      tracker.sent('R1', at(1000));
      expect(tracker.update([mirror()], at(2000)).rows[0]!.state).toBe('sending');
      const late = tracker.update([mirror()], at(1000 + UNDELIVERED_AFTER_MS)).rows[0]!;
      expect(late.state).toBe('undelivered');
      expect(late.status.includes('lotsman listen')).toBe(true);
    });
  });

  await describe('answer inbox', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lotsman-answer-inbox-'));
    try {
      await it('hands an answer out once, oldest first', async () => {
        const inbox = answerInbox(dir);
        inbox.submit('R1', 'yes');
        inbox.submit('R2', 'because it is fine');
        expect(inbox.take()).toStrictEqual([
          { question: 'R1', text: 'yes' },
          { question: 'R2', text: 'because it is fine' },
        ]);
        expect(inbox.take()).toStrictEqual([]);
      });

      await it('only a mirror and only with text', async () => {
        const inbox = answerInbox(dir);
        expect(() => inbox.submit('A1', 'yes')).toThrow();
        expect(() => inbox.submit('R1', '  ')).toThrow();
        expect(inbox.take()).toStrictEqual([]);
      });

      await it('drops a hand-written file that names a local question or is not JSON', async () => {
        const folder = join(dir, 'answer-requests');
        writeFileSync(join(folder, `${Date.now()}-a.json`), JSON.stringify({ question: 'A1', text: 'yes' }));
        writeFileSync(join(folder, `${Date.now()}-b.json`), 'not json');
        expect(answerInbox(dir).take()).toStrictEqual([]);
        expect(readdirSync(folder)).toStrictEqual([]);
      });

      await it('drops an answer nobody took in time', async () => {
        const inbox = answerInbox(dir);
        inbox.submit('R3', 'yes');
        expect(inbox.take(Date.now() + MAX_AGE_MS + 1000)).toStrictEqual([]);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
};
