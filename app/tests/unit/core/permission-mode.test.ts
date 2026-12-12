/**
 * The per-chat permission mode: what `auto` may answer, what it must still ask, and the desk that
 * shows every question at once for a surface drawing them inline.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  PermissionDesk,
  autoAllowOption,
  parsePermissionMode,
  permissionView,
  type PermissionView,
} from '@lotsman/core';
import type { RequestPermissionRequest } from '@lotsman/acp/types';

const OPTIONS = [
  { optionId: 'ok', name: 'Allow', kind: 'allow_once' },
  { optionId: 'always', name: 'Always', kind: 'allow_always' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
] as const;

const view = (kind: string, options: PermissionView['options'] = [...OPTIONS]): PermissionView => ({
  tool: 'Read File',
  kind,
  locations: [],
  rawInput: null,
  options,
});

const request = (title: string): RequestPermissionRequest => ({
  sessionId: 's1',
  toolCall: { toolCallId: title, status: 'pending', title, kind: 'read' },
  options: [...OPTIONS],
});

export default async () => {
  await describe('permission mode', async () => {
    await it('parses only the two modes; anything else is not a mode', async () => {
      expect(parsePermissionMode('auto')).toBe('auto');
      expect(parsePermissionMode('manual')).toBe('manual');
      expect(parsePermissionMode('bypass')).toBe(null);
      expect(parsePermissionMode(undefined)).toBe(null);
    });

    await it('auto answers read and edit kinds with the agent’s own allow_once, never allow_always', async () => {
      for (const kind of ['read', 'search', 'fetch', 'think', 'edit', 'move']) {
        expect(autoAllowOption(view(kind))).toBe('ok');
      }
    });

    await it('auto still asks about execute, delete, other and kinds it does not know', async () => {
      for (const kind of ['execute', 'delete', 'other', 'unknown', 'switch_mode', '']) {
        expect(autoAllowOption(view(kind))).toBe(null);
      }
    });

    await it('auto never picks a wider option when no allow_once was offered', async () => {
      expect(autoAllowOption(view('read', [OPTIONS[1], OPTIONS[2]]))).toBe(null);
    });
  });

  await describe('PermissionDesk — stack', async () => {
    await it('shows every question at once and answers each by its own id', async () => {
      const desk = new PermissionDesk({ stack: true });
      const shown: string[] = [];
      desk.bind({ show: (question) => shown.push(question.id) });
      const first = desk.ask(request('a'));
      const second = desk.ask(request('b'));
      expect(shown).toStrictEqual(['q1', 'q2']);
      desk.answer('q2', 'no');
      expect(await second).toStrictEqual({ type: 'declined', optionId: 'no' });
      expect(desk.busy).toBe(true);
      desk.answer('q1', 'ok');
      expect(await first).toStrictEqual({ type: 'allowed', optionId: 'ok' });
      expect(desk.busy).toBe(false);
    });

    await it('an unknown id settles nothing, and a cancel fails every open question closed', async () => {
      const desk = new PermissionDesk({ stack: true });
      desk.bind({ show: () => {} });
      const first = desk.ask(request('a'));
      desk.answer('q9', 'ok');
      expect(desk.busy).toBe(true);
      desk.cancel('turn-cancelled');
      expect(await first).toStrictEqual({ type: 'not-answered', reason: 'turn-cancelled' });
      expect(permissionView(request('a')).options.length).toBe(3);
    });
  });
};
