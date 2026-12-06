/**
 * A permission request that names only its call is shown with what the session already received about
 * that call (ADR 0016). Synthetic ids and paths only.
 */
import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import { ReceivedCalls } from '@lotsman/acp/received-calls';
import type { PermissionOption, RequestPermissionRequest, SessionNotification } from '@lotsman/acp/types';
import { changesText, describe as describeForTerminal, describeCall, permissionView } from '@lotsman/core';

import { FixtureAgent } from '../../support/fixture-agent.ts';

const SESSION = 'ses_fixture_received';
const OPTIONS: PermissionOption[] = [
  { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
];
const PATH = '/fixture/src/hello.ts';
const DIFF = { type: 'diff', path: PATH, oldText: 'const a = 1;', newText: 'const a = 2;' };

/** The streamed call, as the adapter sends it before it asks: kind, locations and the diff. */
const TOOL_CALL = {
  sessionUpdate: 'tool_call',
  toolCallId: 'call_edit',
  title: 'Edit src/hello.ts',
  kind: 'edit',
  status: 'pending',
  locations: [{ path: PATH }],
  content: [DIFF],
  rawInput: { file_path: PATH },
};

/** The AIR request: the call id, the title and a raw input without `old_string`/`new_string`. */
const AIR_REQUEST = {
  sessionId: SESSION,
  toolCall: { toolCallId: 'call_edit', title: 'Edit src/hello.ts', rawInput: { file_path: PATH } },
  options: OPTIONS,
};

/** The plain request: the whole call again, its raw input carrying both texts. */
const PLAIN_REQUEST: RequestPermissionRequest = {
  sessionId: SESSION,
  toolCall: {
    toolCallId: 'call_edit',
    title: 'Edit src/hello.ts',
    kind: 'edit',
    status: 'pending',
    locations: [{ path: PATH }],
    content: [DIFF],
    rawInput: { file_path: PATH, old_string: 'const a = 1;', new_string: 'const a = 2;' },
  },
  options: OPTIONS,
};

function note(update: Record<string, unknown>, sessionId = SESSION): SessionNotification {
  return { sessionId, update } as unknown as SessionNotification;
}

export default async () => {
  await describe('ReceivedCalls — completing a request from the call it names', async () => {
    await it('fills in kind, locations and content an AIR request leaves out', async () => {
      const calls = new ReceivedCalls();
      calls.take(note(TOOL_CALL));
      const completed = calls.complete(AIR_REQUEST as unknown as RequestPermissionRequest);
      expect(completed.toolCall.kind).toBe('edit');
      expect(completed.toolCall.locations).toStrictEqual([{ path: PATH }]);
      expect(completed.toolCall.content).toStrictEqual([DIFF]);
      // The request's own raw input wins, stripped as it is: nothing is invented.
      expect(completed.toolCall.rawInput).toStrictEqual({ file_path: PATH });
    });

    await it('merges a call split over several updates', async () => {
      const calls = new ReceivedCalls();
      calls.take(note({ sessionUpdate: 'tool_call', toolCallId: 'call_edit', title: 'Edit', kind: 'edit' }));
      calls.take(
        note({ sessionUpdate: 'tool_call_update', toolCallId: 'call_edit', locations: [{ path: PATH }] }),
      );
      calls.take(note({ sessionUpdate: 'tool_call_update', toolCallId: 'call_edit', content: [DIFF] }));
      const view = permissionView(calls.complete(AIR_REQUEST as unknown as RequestPermissionRequest));
      expect(view.kind).toBe('edit');
      expect(view.locations).toStrictEqual([PATH]);
      expect(view.changes).toStrictEqual([{ path: PATH, oldText: 'const a = 1;', newText: 'const a = 2;' }]);
    });

    await it('passes a request that describes itself through untouched', async () => {
      const calls = new ReceivedCalls();
      calls.take(note(TOOL_CALL));
      expect(calls.complete(PLAIN_REQUEST)).toBe(PLAIN_REQUEST);
    });

    await it("prefers the request's own session over another session's call with that id", async () => {
      const calls = new ReceivedCalls();
      calls.take(note({ ...TOOL_CALL, kind: 'delete' }, 'ses_fixture_elsewhere'));
      calls.take(note(TOOL_CALL));
      expect(calls.complete(AIR_REQUEST as unknown as RequestPermissionRequest).toolCall.kind).toBe('edit');
    });

    await it('falls back to the one open call with that id when the session misses', async () => {
      // A subagent's call streamed before its child was announced, asked under the child's id.
      const calls = new ReceivedCalls();
      calls.take(note(TOOL_CALL, 'ses_fixture_parent'));
      expect(calls.complete(AIR_REQUEST as unknown as RequestPermissionRequest).toolCall.kind).toBe('edit');
      // Two open calls with the id: ambiguous, nothing is filled in.
      calls.take(note(TOOL_CALL, 'ses_fixture_other'));
      const request = AIR_REQUEST as unknown as RequestPermissionRequest;
      expect(calls.complete(request)).toBe(request);
    });

    await it('completes a request on arrival, before it waits in the queue', async () => {
      const fixture = new FixtureAgent();
      const seen: RequestPermissionRequest[] = [];
      let release = (): void => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const client = new AcpClient({
        transport: fixture.transport,
        gate: {
          permission: async (request) => {
            seen.push(request);
            if (seen.length === 1) await held;
            return 'no';
          },
        },
      });
      await client.initialize();
      const first = fixture.requestPermission({
        ...AIR_REQUEST,
        toolCall: { toolCallId: 'call_first', title: 'x' },
      });
      fixture.pushUpdate(SESSION, TOOL_CALL);
      const second = fixture.requestPermission(AIR_REQUEST);
      // The call ends while its request still waits behind the first one.
      fixture.pushUpdate(SESSION, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_edit',
        status: 'failed',
      });
      release();
      await first;
      await second;
      expect(seen[1]?.toolCall.kind).toBe('edit');
      client.close();
    });

    await it('lets go of a call once it finished', async () => {
      const calls = new ReceivedCalls();
      calls.take(note(TOOL_CALL));
      calls.take(note({ sessionUpdate: 'tool_call_update', toolCallId: 'call_edit', status: 'completed' }));
      expect(calls.get(SESSION, 'call_edit')).toBe(undefined);
    });
  });

  await describe('permissionView — an AIR-shaped request shows what a plain one shows', async () => {
    await it('a plain request projects exactly as before: no changes field', async () => {
      const view = permissionView(PLAIN_REQUEST);
      expect('changes' in view).toBe(false);
      expect(view).toStrictEqual({
        tool: 'Edit src/hello.ts',
        kind: 'edit',
        locations: [PATH],
        toolCallId: 'call_edit',
        rawInput: JSON.stringify(PLAIN_REQUEST.toolCall.rawInput, null, 2),
        options: [OPTIONS[1]!, OPTIONS[0]!],
      });
    });

    await it('a plain Write whose raw input holds the content lists no change', async () => {
      const write: RequestPermissionRequest = {
        ...PLAIN_REQUEST,
        toolCall: {
          ...PLAIN_REQUEST.toolCall,
          content: [{ type: 'diff', path: PATH, oldText: null, newText: 'hello' } as never],
          rawInput: { file_path: PATH, content: 'hello' },
        },
      };
      expect(permissionView(write).changes).toBe(undefined);
    });

    await it('end to end: the gate is handed the kind, the path and the diff', async () => {
      const fixture = new FixtureAgent();
      const seen: RequestPermissionRequest[] = [];
      const client = new AcpClient({
        transport: fixture.transport,
        gate: { permission: (request) => (seen.push(request), 'no') },
      });
      await client.initialize();
      fixture.pushUpdate(SESSION, TOOL_CALL);
      const outcome = await fixture.requestPermission(AIR_REQUEST);
      expect(outcome.outcome).toStrictEqual({ outcome: 'selected', optionId: 'no' });
      const view = permissionView(seen[0]!);
      expect(view.kind).toBe('edit');
      expect(view.locations).toStrictEqual([PATH]);
      expect(view.changes).toStrictEqual([{ path: PATH, oldText: 'const a = 1;', newText: 'const a = 2;' }]);
      // The terminal gate (`lotsman start`) and `listen` describe from the same projection.
      expect(describeForTerminal(seen[0]!)).toContain('+ const a = 2;');
      expect(describeCall(seen[0]!)).toContain('+ const a = 2;');
      expect(changesText(view)).toBe(`--- ${PATH}\n- const a = 1;\n+ const a = 2;`);
      client.close();
    });
  });
};
