/**
 * PipeWire's echo canceller against a fake `pw-cli`: when a load counts as ready, failed or timed out,
 * and that every way out ends the child (which unloads the module). No PipeWire, no sound.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  echoCancelCommand,
  echoCancelSourceName,
  PipewireEchoCancel,
  pipewireEchoCancel,
  type LineProcess,
} from '../../../src/frontends/gui/echo-cancel.ts';
import { gjsifyConversation, type StreamingApi } from '../../../src/frontends/gui/dictation-engine.ts';

function fakePwCli() {
  const lines: ((line: string) => void)[] = [];
  const exits: (() => void)[] = [];
  const child = {
    written: [] as string[],
    ends: 0,
    say: (line: string) => lines.forEach((listener) => listener(line)),
    exit: () => exits.forEach((listener) => listener()),
    process: {
      write: (line: string) => void child.written.push(line),
      onLine: (listener: (line: string) => void) => void lines.push(listener),
      onExit: (listener: () => void) => void exits.push(listener),
      end: () => void child.ends++,
    } satisfies LineProcess,
  };
  return child;
}

/** What `pw-cli` prints while a load settles: the source's port, the capture node's port, the link. */
function sayPorts(child: ReturnType<typeof fakePwCli>, name: string, node = '94', idFirst = false): void {
  const port = (path: string, id: string) => {
    child.say('remote 0 added global: id 70, type PipeWire:Interface:Port/3');
    if (idFirst) child.say(` \t\tnode.id = "${id}"`);
    child.say(` \t\tobject.path = "${path}"`);
    child.say(' \t\tformat.dsp = "32 bit float mono audio"');
    if (!idFirst) child.say(` \t\tnode.id = "${id}"`);
  };
  // The source's own port belongs to another node than the capture side the microphone feeds.
  port(`${name}:capture_0`, '95');
  port(`${name}-capture:input_0`, node);
  port(`${name}-playback:output_0`, '96');
}
function sayLink(child: ReturnType<typeof fakePwCli>, node: string): void {
  child.say('remote 0 added global: id 71, type PipeWire:Interface:Link/3');
  child.say(' \t\tlink.output.node = "50"');
  child.say(` \t\tlink.input.node = "${node}"`);
}
function sayLinked(child: ReturnType<typeof fakePwCli>, name: string, node = '94'): void {
  sayPorts(child, name, node);
  sayLink(child, node);
}

const tick = async (n = 10) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

export default async function run(): Promise<void> {
  await describe('the PipeWire echo canceller', async () => {
    await it('loads the WebRTC module in monitor mode, with a per-process source name', async () => {
      const name = echoCancelSourceName(4242);
      expect(name).toBe('lotsman-echo-cancel-4242');
      const command = echoCancelCommand(name);
      expect(command.startsWith('load-module libpipewire-module-echo-cancel {')).toBe(true);
      expect(command.includes('library.name = aec/libspa-aec-webrtc')).toBe(true);
      expect(command.includes('monitor.mode = true')).toBe(true);
      expect(command.includes(`node.name = "${name}"`)).toBe(true);
      // Never the default source.
      expect(command.includes('priority.session = 1')).toBe(true);
    });

    await it('is ready once the microphone is linked to it, not when its source shows', async () => {
      const child = fakePwCli();
      const aec = new PipewireEchoCancel({ spawn: () => child.process, sourceName: 'aec-test' });
      const opening = aec.open();
      expect(child.written.length).toBe(1);
      // pw-cli echoes the command, which names the source too: not yet a sign of anything.
      child.say(`>> ${child.written[0]}`);
      child.say('1 = @module:22');
      await tick();
      expect(aec.running).toBe(false);
      // A capture opened now, with the source there and the microphone not yet linked, hears nothing
      // for good: that was "Listening…" with no reaction in every conversation after the first.
      sayPorts(child, 'aec-test-1');
      // Somebody else's link (the sink side) is not the microphone's.
      sayLink(child, '96');
      await tick();
      expect(aec.running).toBe(false);
      expect(aec.target).toBe(null);
      sayLink(child, '94');
      expect(await opening).toBe(true);
      expect(aec.running).toBe(true);
      expect(aec.target).toBe('aec-test-1');
      expect(await aec.open()).toBe(true);
      aec.close();
      aec.close();
      expect(child.ends).toBe(1);
      expect(aec.target).toBe(null);
    });

    await it('finds the capture node whichever of its properties pw-cli prints first', async () => {
      const child = fakePwCli();
      const aec = new PipewireEchoCancel({ spawn: () => child.process, sourceName: 'aec-test' });
      const opening = aec.open();
      child.say('1 = @module:22');
      sayPorts(child, 'aec-test-1', '94', true);
      // The neighbouring ports' nodes are not the one the microphone is linked into.
      sayLink(child, '95');
      sayLink(child, '96');
      await tick();
      expect(aec.running).toBe(false);
      sayLink(child, '94');
      expect(await opening).toBe(true);
      aec.close();
    });

    await it('names a new source for every load, and reads only its own lines', async () => {
      const children = [fakePwCli(), fakePwCli()];
      let spawned = 0;
      const aec = new PipewireEchoCancel({
        spawn: () => children[spawned++]?.process ?? null,
        sourceName: 'aec-test',
      });
      const targets: (string | null)[] = [];
      for (const [index, child] of children.entries()) {
        const opening = aec.open();
        child.say('1 = @module:22');
        // The port of an earlier load's node is not this load's.
        sayLinked(child, 'aec-test', '80');
        if (index === 1) sayLinked(child, 'aec-test-1', '81');
        await tick();
        expect(aec.running).toBe(false);
        sayLinked(child, `aec-test-${index + 1}`);
        expect(await opening).toBe(true);
        expect(child.written[0]?.includes(`node.name = "aec-test-${index + 1}"`)).toBe(true);
        targets.push(aec.target);
        aec.close();
      }
      expect(JSON.stringify(targets)).toBe(JSON.stringify(['aec-test-1', 'aec-test-2']));
    });

    await it('answers false, and ends the child, when the module cannot load', async () => {
      const child = fakePwCli();
      const aec = new PipewireEchoCancel({ spawn: () => child.process, sourceName: 'aec-test' });
      const opening = aec.open();
      child.say('Error: "Could not load module"');
      expect(await opening).toBe(false);
      expect(child.ends).toBe(1);
      expect(aec.target).toBe(null);
    });

    await it('answers false without pw-cli, on a timeout, and when pw-cli exits', async () => {
      expect(await new PipewireEchoCancel({ spawn: () => null }).open()).toBe(false);
      const slow = fakePwCli();
      const timedOut = new PipewireEchoCancel({ spawn: () => slow.process, timeoutMs: 5 });
      expect(await timedOut.open()).toBe(false);
      expect(slow.ends).toBe(1);
      const dying = fakePwCli();
      const aec = new PipewireEchoCancel({ spawn: () => dying.process, sourceName: 'aec-test' });
      const opening = aec.open();
      dying.say('1 = @module:3');
      sayLinked(dying, 'aec-test-1');
      expect(await opening).toBe(true);
      // The child died mid-conversation: no longer running, so hands-free falls back to half duplex.
      dying.exit();
      expect(aec.running).toBe(false);
      expect(aec.target).toBe(null);
    });

    await it('a close while loading leaves no child behind', async () => {
      const child = fakePwCli();
      const aec = new PipewireEchoCancel({ spawn: () => child.process, sourceName: 'aec-test' });
      const opening = aec.open();
      aec.close();
      child.say('1 = @module:3');
      sayLinked(child, 'aec-test-1');
      expect(await opening).toBe(false);
      expect(aec.running).toBe(false);
      expect(child.ends > 0).toBe(true);
    });

    await it('LOTSMAN_ECHO_CANCEL=0 switches it off', async () => {
      expect(pipewireEchoCancel({ LOTSMAN_ECHO_CANCEL: '0' })).toBe(null);
      expect(pipewireEchoCancel({ LOTSMAN_ECHO_CANCEL: 'false' })).toBe(null);
      expect(pipewireEchoCancel({}) !== null).toBe(true);
    });

    await it('the conversation captures from the cancelled source only while it runs', async () => {
      const devices: (string | undefined)[] = [];
      const streaming: StreamingApi = {
        backend: () => ({ ok: true, detail: '' }),
        model: () => ({ id: 'zipformer-fake', bytes: 1 }),
        state: async () => 'available',
        install: async () => true,
        open: async () => ({
          accept: () => ({ text: '', endpoint: false }),
          finish: () => ({ text: '' }),
          close() {},
        }),
      };
      const child = fakePwCli();
      const aec = new PipewireEchoCancel({ spawn: () => child.process, sourceName: 'aec-test' });
      const engine = gjsifyConversation(
        streaming,
        {
          open: (deviceId) => {
            devices.push(deviceId);
            return { synthetic: false, start() {}, read: async () => null, stop() {} };
          },
        },
        aec,
      );
      expect(engine.echoCancel === aec).toBe(true);
      engine.openSource().start();
      const opening = engine.echoCancel!.open();
      child.say('1 = @module:3');
      sayLinked(child, 'aec-test-1');
      await opening;
      engine.openSource().start();
      aec.close();
      engine.openSource().start();
      expect(JSON.stringify(devices)).toBe(JSON.stringify([undefined, 'aec-test-1', undefined]));
    });
  });
}
