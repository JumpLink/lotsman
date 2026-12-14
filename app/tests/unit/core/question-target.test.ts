/**
 * One navigation target for every question (ADR 0034): a local window question and a mirror lead to a
 * card by the same key, and the tracker points at both. Synthetic questions only.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  RemoteQuestionTracker,
  decodeTarget,
  encodeTarget,
  noticeFor,
  routeTarget,
  sameTarget,
  targetOf,
  type Question,
} from '@lotsman/core';

const T0 = new Date('2026-12-14T12:00:00Z');

function question(patch: Partial<Question> = {}): Question {
  return {
    id: 'W2',
    user: 'window',
    task: 'window',
    kind: 'permission',
    sessionId: 'ses_synthetic_1',
    action: null,
    text: 'Allow once: synthetic_tool',
    createdAt: new Date(T0.getTime() - 1000).toISOString(),
    expiresAt: new Date(T0.getTime() + 3_600_000).toISOString(),
    status: 'open',
    answer: null,
    answeredAt: null,
    resolution: null,
    ...patch,
  };
}

const mirror = (patch: Partial<Question> = {}): Question =>
  question({
    id: 'R4',
    sessionId: 'ses_remote_9',
    origin: { device: 'dev-phone', name: 'Phone', id: 'W2' },
    ...patch,
  });

export default async () => {
  await describe('question targets', async () => {
    await it('a window question targets its own session and id on this device', async () => {
      expect(targetOf(question())).toStrictEqual({
        device: null,
        sessionId: 'ses_synthetic_1',
        question: 'W2',
      });
    });

    await it('a mirror targets the origin device, its session and the origin id', async () => {
      expect(targetOf(mirror())).toStrictEqual({
        device: 'dev-phone',
        sessionId: 'ses_remote_9',
        question: 'W2',
      });
    });

    await it('a question with no card has no target', async () => {
      expect(targetOf(question({ id: 'A1', user: 'me', task: 'backup' }))).toBe(null);
      expect(targetOf(question({ sessionId: '' }))).toBe(null);
      expect(targetOf(mirror({ sessionId: '' }))).toBe(null);
      expect(targetOf(mirror({ origin: { device: 'd', name: 'D', id: 'A3' } }))).toBe(null);
    });

    await it('survives an action target round trip', async () => {
      for (const target of [targetOf(question())!, targetOf(mirror())!]) {
        const back = decodeTarget(encodeTarget(target));
        expect(back !== null && sameTarget(back, target)).toBe(true);
      }
      expect(decodeTarget('garbage')).toBe(null);
      expect(decodeTarget(['', '', 'W1'].join('\u001f'))).toBe(null);
    });

    await it('routes a local target only to a session this window has', async () => {
      const target = targetOf(question())!;
      expect(routeTarget(target, { hasLocal: (id) => id === 'ses_synthetic_1' })).toStrictEqual({
        kind: 'local',
        sessionId: 'ses_synthetic_1',
        question: 'W2',
      });
      expect(routeTarget(target, { hasLocal: () => false }).kind).toBe('none');
      expect(routeTarget(null, { hasLocal: () => true }).kind).toBe('none');
    });

    await it('routes a remote target only where the remote session can be shown', async () => {
      const target = targetOf(mirror())!;
      expect(routeTarget(target, { hasLocal: () => true }).kind).toBe('none');
      expect(
        routeTarget(target, {
          hasLocal: () => false,
          hasRemote: (d, s) => d === 'dev-phone' && s === 'ses_remote_9',
        }),
      ).toStrictEqual({ kind: 'remote', device: 'dev-phone', sessionId: 'ses_remote_9', question: 'W2' });
    });
  });

  await describe('the question list points at local and remote questions alike', async () => {
    await it('without `here` it keeps to mirrors', async () => {
      expect(
        new RemoteQuestionTracker().update([question(), mirror()], T0).rows.map((r) => r.id),
      ).toStrictEqual(['R4']);
    });

    await it('with `here` a window question is a row with a target, asked here', async () => {
      const update = new RemoteQuestionTracker({ here: 'Desk' }).update(
        [question(), mirror(), question({ id: 'A1', user: 'me', task: 'backup' })],
        T0,
      );
      expect(update.rows.map((r) => r.id)).toStrictEqual(['W2', 'R4']);
      const local = update.rows[0]!;
      expect(local.local).toBe(true);
      expect(local.device).toBe('Desk');
      expect(local.status).toBe('Waiting in this window');
      expect(local.target).toStrictEqual({ device: null, sessionId: 'ses_synthetic_1', question: 'W2' });
      expect(update.rows[1]!.local).toBe(false);
      expect(update.rows[1]!.target?.device).toBe('dev-phone');
    });

    await it('a local notification says a session waits, not that a device asks', async () => {
      const row = new RemoteQuestionTracker({ here: 'Desk' }).update([question()], T0).rows[0]!;
      expect(noticeFor(row, false).title).toBe('A session waits for you');
      expect(noticeFor(row, true).body).toBe(null);
    });
  });
};
