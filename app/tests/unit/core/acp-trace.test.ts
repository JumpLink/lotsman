import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { tracedTransport, type Transport, type TraceEntry } from '@lotsman/acp';
import { acpTraceFile, fileTraceSink, readAcpTrace, traceOfSession } from '@lotsman/core';

/** An in-memory peer: `push` plays a line from the agent, `end` its exit. */
function fakePeer() {
  const sent: string[] = [];
  let onMessage: (data: string) => void = () => {};
  let onClose: (reason: Error | undefined) => void = () => {};
  let closed = false;
  const transport: Transport = {
    write: (data) => void sent.push(data),
    onMessage: (listener) => void (onMessage = listener),
    onClose: (listener) => void (onClose = listener),
    close: () => void (closed = true),
    get closed() {
      return closed;
    },
  };
  return {
    transport,
    sent,
    push: (line: string) => onMessage(line),
    end: (reason?: Error) => onClose(reason),
  };
}

export default async () => {
  await describe('ACP trace (LOTSMAN_ACP_TRACE)', async () => {
    await it('records every line both ways and the close, and changes nothing it passes on', async () => {
      const peer = fakePeer();
      const entries: TraceEntry[] = [];
      const traced = tracedTransport(peer.transport, (entry) => entries.push(entry), 'pi');
      const heard: string[] = [];
      let gone: Error | undefined | null = null;
      traced.onMessage((line) => heard.push(line));
      traced.onClose((reason) => (gone = reason));
      traced.write('{"id":1,"method":"session/prompt"}');
      peer.push('{"id":1,"result":{"stopReason":"end_turn"}}');
      peer.end(new Error('exit 1'));
      expect(peer.sent).toStrictEqual(['{"id":1,"method":"session/prompt"}']);
      expect(heard).toStrictEqual(['{"id":1,"result":{"stopReason":"end_turn"}}']);
      expect((gone as Error | null)?.message).toBe('exit 1');
      expect(entries.map((e) => e.dir)).toStrictEqual(['out', 'in', 'close']);
      expect(entries[0]!.agent).toBe('pi');
      expect(entries[1]!.line).toBe('{"id":1,"result":{"stopReason":"end_turn"}}');
      expect(entries[2]!.line).toBe('exit 1');
      expect(typeof entries[0]!.at).toBe('string');
    });

    await it('one entry per line, however the reads cut them', async () => {
      const peer = fakePeer();
      const entries: TraceEntry[] = [];
      const traced = tracedTransport(peer.transport, (entry) => entries.push(entry));
      const heard: string[] = [];
      traced.onMessage((data) => heard.push(data));
      traced.onClose(() => {});
      peer.push('{"id":1,"result":{}}\n{"method":"session/upd');
      peer.push('ate"}\n{"id":2,"res');
      peer.end();
      expect(heard.join('')).toBe('{"id":1,"result":{}}\n{"method":"session/update"}\n{"id":2,"res');
      expect(entries.map((e) => `${e.dir}:${e.line}`)).toStrictEqual([
        'in:{"id":1,"result":{}}',
        'in:{"method":"session/update"}',
        'in:{"id":2,"res',
        'close:',
      ]);
    });

    await it('a sink that throws never breaks the connection', async () => {
      const peer = fakePeer();
      const traced = tracedTransport(peer.transport, () => {
        throw new Error('disk full');
      });
      const heard: string[] = [];
      traced.onMessage((line) => heard.push(line));
      traced.write('a');
      peer.push('b');
      expect(peer.sent).toStrictEqual(['a']);
      expect(heard).toStrictEqual(['b']);
    });

    await it('is off unless the knob is on; on means a file in the state directory', async () => {
      expect(acpTraceFile({}, '/s')).toBe(null);
      expect(acpTraceFile({ LOTSMAN_ACP_TRACE: '0' }, '/s')).toBe(null);
      expect(acpTraceFile({ LOTSMAN_ACP_TRACE: 'false' }, '/s')).toBe(null);
      expect(acpTraceFile({ LOTSMAN_ACP_TRACE: '1' }, '/s')).toBe('/s/acp-trace.jsonl');
      expect(acpTraceFile({ KURIER_ACP_TRACE: 'true' }, '/s')).toBe('/s/acp-trace.jsonl');
    });

    await it('writes one JSON line per entry, file 0600 in a 0700 directory', async () => {
      const dir = join(mkdtempSync(join(tmpdir(), 'lotsman-trace-')), 'state');
      const file = join(dir, 'acp-trace.jsonl');
      const sink = fileTraceSink(file);
      sink({ at: '2026-01-01T00:00:00.000Z', dir: 'out', line: '{"x":1}', agent: 'pi', conn: 7 });
      sink({ at: '2026-01-01T00:00:01.000Z', dir: 'in', line: '{"y":2}' });
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      expect(lines.length).toBe(2);
      expect(JSON.parse(lines[1]!).line).toBe('{"y":2}');
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    });

    await it('filters by ACP method (with the answers to it) and by time', async () => {
      const e = (at: string, line: string) => JSON.stringify({ at, dir: 'in', line, conn: 1 });
      const text = [
        e('2026-01-01T00:00:00Z', '{"id":1,"method":"session/load","params":{"sessionId":"S1"}}'),
        e('2026-01-01T00:00:01Z', '{"id":1,"result":{}}'),
        e('2026-01-01T00:00:02Z', '{"id":2,"method":"session/prompt","params":{"sessionId":"S1"}}'),
        e('2026-01-01T00:00:03Z', '{"method":"session/update","params":{"sessionId":"S1"}}'),
        e('2026-01-01T00:00:04Z', '{"id":2,"result":{"stopReason":"end_turn"}}'),
      ].join('\n');
      const prompt = traceOfSession(text, 'S1', 10, { method: 'session/prompt' });
      expect(prompt.length).toBe(2);
      expect(prompt[1]).toContain('end_turn');
      const late = traceOfSession(text, 'S1', 10, { since: '2026-01-01T00:00:03Z' });
      expect(late.length).toBe(2);
    });

    await it('picks the connections that ever named a session, newest lines last, at most `last`', async () => {
      const e = (conn: number, line: string) => JSON.stringify({ at: 't', dir: 'in', line, conn });
      const text = [
        e(1, '{"method":"initialize"}'),
        e(2, '{"method":"initialize"}'),
        e(1, '{"params":{"sessionId":"S1"}}'),
        e(2, '{"params":{"sessionId":"S2"}}'),
        e(1, '{"id":9,"result":{"stopReason":"end_turn"}}'),
        'not json',
      ].join('\n');
      const all = traceOfSession(text, 'S1', 10);
      expect(all.length).toBe(3);
      expect(all[0]).toContain('initialize');
      expect(all[2]).toContain('end_turn');
      expect(traceOfSession(text, 'S1', 1).length).toBe(1);
      expect(traceOfSession(text, 'S9', 10)).toStrictEqual([]);
    });

    await it('keeps a restarted process apart: its connection numbers start at 1 again', async () => {
      const e = (run: string, conn: number, line: string) =>
        JSON.stringify({ at: 't', dir: 'in', line, conn, run });
      const text = [
        e('a', 1, '{"params":{"sessionId":"S2"}}'),
        e('a', 1, '{"id":3,"result":{"stopReason":"end_turn"}}'),
        e('b', 1, '{"params":{"sessionId":"S1"}}'),
        e('b', 1, '{"id":5,"result":{"stopReason":"end_turn"}}'),
      ].join('\n');
      const mine = traceOfSession(text, 'S1', 10);
      expect(mine.length).toBe(2);
      expect(mine.some((line) => line.includes('S2') || line.includes('"id\\":3'))).toBe(false);
    });

    await it('stamps every entry with the process run, one value per process', async () => {
      const entries: TraceEntry[] = [];
      tracedTransport(fakePeer().transport, (entry) => entries.push(entry)).write('{}\n');
      tracedTransport(fakePeer().transport, (entry) => entries.push(entry)).write('{}\n');
      expect(typeof entries[0]?.run).toBe('string');
      expect(entries[0]?.run).toBe(entries[1]?.run);
      expect(entries[0]?.conn === entries[1]?.conn).toBe(false);
    });

    await it('keeps the last lines in two files and no more', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-trace-'));
      const file = join(dir, 'acp-trace.jsonl');
      const older = join(dir, 'acp-trace.1.jsonl');
      const sink = fileTraceSink(file, 1000);
      for (let n = 0; n < 60; n += 1) sink({ at: '2026-01-01T00:00:00Z', dir: 'in', line: `line ${n}` });
      expect(statSync(file).size < 1100).toBe(true);
      expect(statSync(older).size < 1100).toBe(true);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(older).mode & 0o777).toBe(0o600);
      const kept = readAcpTrace(dir)!
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as TraceEntry).line);
      // Unbroken across both files, up to the newest.
      expect(kept).toStrictEqual(
        Array.from({ length: kept.length }, (_, i) => `line ${60 - kept.length + i}`),
      );
      expect(kept.length > 10).toBe(true);
    });

    await it('drops a file from before the limit', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-trace-'));
      const file = join(dir, 'acp-trace.jsonl');
      writeFileSync(file, 'x'.repeat(5000), { mode: 0o600 });
      fileTraceSink(file, 1000)({ at: '2026-01-01T00:00:00Z', dir: 'in', line: 'new' });
      expect(existsSync(join(dir, 'acp-trace.1.jsonl'))).toBe(false);
      expect(readAcpTrace(dir)!.includes('new')).toBe(true);
      expect(statSync(file).size < 1000).toBe(true);
    });

    await it('has nothing to read when no trace is kept', async () => {
      expect(readAcpTrace(mkdtempSync(join(tmpdir(), 'lotsman-trace-')))).toBe(null);
    });
  });
};
