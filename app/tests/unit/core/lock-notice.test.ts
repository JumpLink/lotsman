/** What a notification says while the screen is locked (plan 2.5). */

import { describe, expect, it } from '@gjsify/unit';

import { noticeFor, sessionLabel, type RemoteRow } from '@lotsman/core';

const row: RemoteRow = {
  id: 'R1',
  kind: 'permission',
  task: 'backup',
  device: 'Server',
  summary: 'Allow once: rm -rf secret-project',
  text: 'Allow once: rm -rf secret-project\ninput: {"path":"/secret"}',
  state: 'open',
  status: 'asked on Server',
  replies: ['yes', 'no'],
  canType: false,
  local: false,
  target: null,
};

export default async () => {
  await describe('lock-screen notification', async () => {
    await it('says only that there is a question and for which session while locked', async () => {
      const text = noticeFor(row, true);
      expect(text.title).toBe('Lotsman has a question (session backup)');
      expect(text.body).toBe(null);
      expect(text.buttons).toBe(false);
      expect(text.title.includes('Server')).toBe(false);
      expect(text.title.includes('secret')).toBe(false);
    });

    await it('shows the device, the question and the buttons once unlocked', async () => {
      const text = noticeFor(row, false);
      expect(text.title).toBe('Question from Server');
      expect(text.body).toBe(row.summary);
      expect(text.buttons).toBe(true);
    });

    await it('names a window chat by its device, since its task is not a name', async () => {
      expect(sessionLabel({ task: 'window', device: 'Laptop' })).toBe('Laptop');
      expect(noticeFor({ ...row, task: 'window', device: 'Laptop' }, true).title).toBe(
        'Lotsman has a question (session Laptop)',
      );
    });
  });
};
