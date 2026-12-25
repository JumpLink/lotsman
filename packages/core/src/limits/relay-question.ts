/** A held call of a host's tool, in the shape every question has, so one path decides both. */

import type { RequestPermissionRequest } from '@lotsman/acp';

import { matchesTool, type ToolRef } from '../host-tools.ts';
import type { HostLimits } from './host-limits.ts';
import type { RelayCall } from './relay.ts';

/** The one answer that lets a held call run. */
export const RELAY_ONCE = 'once';

/**
 * Its names for the host's rules: `server.tool` and `tool`. **Only from the call itself.** The arguments are the
 * model's, and `toolRefOf` reads names out of those, so a write could pass itself off as a read.
 */
export function relayToolRef(call: RelayCall): ToolRef {
  const name = `${call.server}.${call.tool}`;
  return { title: name, kind: call.kind, names: [name, call.tool] };
}

/** Whether the host lets this tool of its own run without a question. */
export function runsUnasked(limits: HostLimits, call: RelayCall): boolean {
  return (limits.unasked ?? []).some((rule) => matchesTool(rule, relayToolRef(call)));
}

let count = 0;

export function relayRequest(sessionId: string, call: RelayCall): RequestPermissionRequest {
  return {
    sessionId,
    toolCall: {
      toolCallId: `host-tool-${++count}`,
      title: relayToolRef(call).title,
      kind: call.kind,
      rawInput: call.input,
    },
    options: [
      { optionId: RELAY_ONCE, name: 'Allow once', kind: 'allow_once' },
      { optionId: 'chat', name: 'Always allow in this chat', kind: 'allow_always' },
      { optionId: 'no', name: 'Decline', kind: 'reject_once' },
    ],
  };
}
