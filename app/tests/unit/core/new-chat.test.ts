/**
 * Which agents a new chat offers — pure over a synthetic machine, so every case hands in detections and
 * reads the list back. The first entry is the default; the picker only exists for more than one.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  agentLabel,
  needsPicker,
  newChatAgents,
  type AgentDetection,
  type ResolveContext,
} from '@lotsman/core';

const dirs = { config: '/synthetic/c', data: '/synthetic/d', cache: '/synthetic/x', state: '/synthetic/s' };

function context(detections: AgentDetection[]): ResolveContext {
  return {
    detections,
    isolationFor: () => dirs as unknown as ReturnType<ResolveContext['isolationFor']>,
    bundledAvailable: () => false,
  };
}

const host = (id: string): AgentDetection => ({
  id,
  source: 'host',
  path: `/synthetic/${id}`,
  version: null,
});
const none = (id: string): AgentDetection => ({ id, source: 'none', path: null, version: null });

export default async () => {
  await describe('agentLabel', async () => {
    await it('names the three launchers shortly and leaves an unknown id as it is', async () => {
      expect(agentLabel('opencode')).toBe('OpenCode');
      expect(agentLabel('claude')).toBe('Claude Code');
      expect(agentLabel('pi')).toBe('Pi');
      expect(agentLabel('other')).toBe('other');
    });
  });

  await describe('newChatAgents', async () => {
    await it('lists the default first and then every other agent that was found', async () => {
      const list = newChatAgents(context([host('opencode'), host('claude')]), null);
      expect(list.map((entry) => `${entry.id}/${entry.source}`)).toStrictEqual([
        'opencode/host',
        'claude/host',
      ]);
      expect(needsPicker(list)).toBe(true);
    });

    await it('puts the saved setting first', async () => {
      const list = newChatAgents(context([host('opencode'), host('claude')]), {
        id: 'claude',
        source: 'host',
      });
      expect(list[0]!.id).toBe('claude');
      expect(list.length).toBe(2);
    });

    await it('leaves out an agent that was not found, and draws no picker for one', async () => {
      const list = newChatAgents(context([host('opencode'), none('claude')]), null);
      expect(list.map((entry) => entry.id)).toStrictEqual(['opencode']);
      expect(needsPicker(list)).toBe(false);
      expect(newChatAgents(context([none('opencode'), none('claude')]), null).length).toBe(0);
    });
  });
};
