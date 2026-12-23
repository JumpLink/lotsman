/** Two channels that carry the same updates, in any mix (ADR 0051 step 3). Synthetic only. */

import { describe, expect, it } from '@gjsify/unit';
import type { SessionUpdate } from '@lotsman/acp/types';
import { TwinUpdates, childUpdate } from '@lotsman/core';

const CHILD = 'ses_fixture_child';
const says = (text: string, more: object = {}): SessionUpdate =>
  ({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
    ...more,
  }) as SessionUpdate;

export default async function run(): Promise<void> {
  await describe('twin updates', async () => {
    await it('what both channels bring counts once, whichever is first', async () => {
      const twins = new TwinUpdates();
      expect(twins.isNew('wrapped', says('one'))).toBe(true);
      expect(twins.isNew('own', says('one'))).toBe(false);
      expect(twins.isNew('own', says('two'))).toBe(true);
      expect(twins.isNew('wrapped', says('two'))).toBe(false);
    });

    await it('the same words twice on one channel are said twice, also when both bring them', async () => {
      const twins = new TwinUpdates();
      const heard = [
        twins.isNew('wrapped', says('ha ')),
        twins.isNew('wrapped', says('ha ')),
        twins.isNew('own', says('ha ')),
        twins.isNew('own', says('ha ')),
        twins.isNew('own', says('ha ')),
      ];
      expect(heard).toStrictEqual([true, true, false, false, true]);
    });

    await it('`_meta` and the order of the keys tell no twins apart', async () => {
      const twins = new TwinUpdates();
      expect(twins.isNew('wrapped', says('one', { _meta: { a: 1 }, messageId: 'm' }))).toBe(true);
      expect(
        twins.isNew('own', {
          messageId: 'm',
          content: { text: 'one', type: 'text' },
          sessionUpdate: 'agent_message_chunk',
        } as SessionUpdate),
      ).toBe(false);
    });

    await it('a call has one id on both, with and without the child in front', async () => {
      const twins = new TwinUpdates();
      const call = (toolCallId: string) =>
        childUpdate(CHILD, { sessionUpdate: 'tool_call', toolCallId, title: 'read' } as SessionUpdate);
      expect(call('call_1')).toStrictEqual(call(`${CHILD}:call_1`));
      expect(twins.isNew('wrapped', call(`${CHILD}:call_1`))).toBe(true);
      expect(twins.isNew('own', call('call_1'))).toBe(false);
      expect(childUpdate(CHILD, says('one'))).toStrictEqual(says('one'));
    });

    await it('one that never gets its twin is forgotten in time', async () => {
      const twins = new TwinUpdates();
      for (let i = 0; i < 500; i++) twins.isNew('own', says(`${i}`));
      expect(twins.isNew('wrapped', says('499'))).toBe(false);
      expect(twins.isNew('wrapped', says('0'))).toBe(true);
    });
  });
}
