/**
 * Starting a session over (ADR 0029), the pure half: the settings the fresh session gets, what moves
 * with its slot, the note's wording, when an agent's own reset may run, and the confirmation.
 * Synthetic sessions only.
 */

import { describe, expect, it } from '@gjsify/unit';

import type { SessionConfigOption } from '@lotsman/acp/types';
import { newSession, withParent, withUserTitle } from '@lotsman/session';

import { MAIN_SESSION_ROLE } from '../../../src/core/main-session.ts';
import {
  carryOverContext,
  resetConfirmation,
  resetDue,
  resetSlot,
  resetSpec,
} from '../../../src/core/session-reset.ts';
import { TOOL_SESSION_RESET } from '../../../src/frontends/cli/tools.ts';

const AT = '2026-12-01T10:00:00.000Z';
const OPTIONS: SessionConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    type: 'select',
    category: 'model',
    currentValue: 'large',
    options: [
      { value: 'default', name: 'Default' },
      { value: 'large', name: 'Large' },
    ],
  },
  {
    id: 'effort',
    name: 'Effort',
    type: 'select',
    category: 'thought_level',
    currentValue: 'high',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
    ],
  },
];

export default async () => {
  await describe('session reset: what the fresh session gets', async () => {
    const record = newSession({ id: 'ses_a', agent: 'alpha', cwd: '/synthetic/work', title: 'Old', at: AT });

    await it('keeps the agent, the folder, and the live model, effort and mode', async () => {
      expect(resetSpec(record, { options: OPTIONS, mode: 'auto' }, 'manual')).toStrictEqual({
        agent: { id: 'alpha' },
        model: 'large',
        effort: 'high',
        mode: 'auto',
        cwd: '/synthetic/work',
        mcp: [],
      });
      const copy = { ...record, agentSource: 'bundled' as const };
      expect(resetSpec(copy, { options: null, mode: 'manual', mcp: ['notes'] }, 'auto')).toStrictEqual({
        agent: { id: 'alpha', source: 'bundled' },
        mode: 'manual',
        cwd: '/synthetic/work',
        mcp: ['notes'],
      });
    });

    await it('stays on the account of the session (ADR 0056)', async () => {
      expect(resetSpec({ ...record, agentAccount: 'work' }, null, 'manual').agent).toStrictEqual({
        id: 'alpha',
        account: 'work',
      });
    });

    await it('a retired session starts on the fallback mode and names no model: the agent’s own default decides', async () => {
      expect(resetSpec(record, null, 'manual')).toStrictEqual({
        agent: { id: 'alpha' },
        mode: 'manual',
        cwd: '/synthetic/work',
        mcp: [],
      });
    });

    await it('has the servers of the replaced session, with or without a chat, never the defaults (ADR 0052)', async () => {
      const had = { ...record, mcp: ['notes'] };
      expect(resetSpec(had, null, 'manual', ['notes', 'mail']).mcp).toStrictEqual(['notes']);
      expect(resetSpec({ ...record, mcp: [] }, null, 'manual', ['notes']).mcp).toStrictEqual([]);
      // A record from before the field: that session had every server.
      expect(resetSpec(record, null, 'manual', ['notes', 'mail']).mcp).toStrictEqual(['notes', 'mail']);
    });

    await it('what the person picked goes along, live or retired, before what the agent shows', async () => {
      const picked = { ...record, wanted: { model: 'picked-model', effort: 'max' } };
      expect(resetSpec(picked, null, 'manual')).toStrictEqual({
        agent: { id: 'alpha' },
        model: 'picked-model',
        effort: 'max',
        mode: 'manual',
        cwd: '/synthetic/work',
        mcp: [],
      });
      expect(resetSpec(picked, { options: OPTIONS, mode: 'auto' }, 'manual').model).toBe('picked-model');
    });

    await it('the slot carries the person’s own name and the parent, never a made-up title', async () => {
      expect(resetSlot(record)).toStrictEqual({ from: 'ses_a' });
      const named = withParent(withUserTitle(record, 'Planning'), 'ses_parent');
      expect(resetSlot(named)).toStrictEqual({ from: 'ses_a', title: 'Planning', parent: 'ses_parent' });
      // The person's star too (ADR 0067), where there is one to see.
      expect(resetSlot({ ...record, favouriteAt: AT })).toStrictEqual({ from: 'ses_a', favourite: true });
      expect('favourite' in resetSlot({ ...named, favouriteAt: AT })).toBe(false);
    });
  });

  await describe('session reset: an agent’s own reset', async () => {
    await it('waits for the turn that asked and for its answer to be spoken', async () => {
      expect(resetDue({ turnRunning: true, speaking: false })).toBe(false);
      expect(resetDue({ turnRunning: false, speaking: true })).toBe(false);
      expect(resetDue({ turnRunning: false, speaking: false })).toBe(true);
      // No chat at all (retired meanwhile): nothing to wait for.
      expect(resetDue(null)).toBe(true);
    });

    await it('hands the note on as context that is not the person’s request', async () => {
      const context = carryOverContext('Session A counts files.');
      expect(context.endsWith('\nSession A counts files.')).toBe(true);
      expect(context).toContain('not a request from the person');
    });

    await it('the role names the tool and keeps the short-answer contract', async () => {
      expect(MAIN_SESSION_ROLE).toContain(TOOL_SESSION_RESET);
      expect(MAIN_SESSION_ROLE).toContain('Answer in one or two sentences.');
    });
  });

  await describe('session reset: the confirmation', async () => {
    await it('says what happens to the conversation, a running answer and unsent text', async () => {
      const plain = resetConfirmation({ main: false, running: false });
      expect(plain.heading).toBe('Start Over?');
      expect(plain.body).toContain('stays in the list');
      expect(plain.body).toContain('stays in the entry');
      expect(plain.body).not.toContain('stopped');
      expect(resetConfirmation({ main: false, running: true }).body).toContain(
        'The running answer is stopped.',
      );
      expect(plain.body).not.toContain('first message');
      const first = resetConfirmation({ main: false, running: false, restores: true });
      expect(first.body).toContain('Your first message is put into the entry again.');
      const main = resetConfirmation({ main: true, running: false });
      expect(main.heading).toBe('Start the Main Session Over?');
      expect(main.body).toContain('Sessions it holds stay with it.');
    });
  });
};
