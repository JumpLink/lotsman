import { describe, expect, it } from '@gjsify/unit';

import {
  HEARING_VENDORS,
  hearingProtocol,
  handsFree,
  HEARING_TICK_MS,
  hostedConversationEngine,
  HostedRecognizer,
  speechAccess,
  wordsAfter,
  type HearingVendor,
  type ConversationEngine,
  type StreamingFrame,
  type StreamingRecognizer,
} from '@lotsman/core';

import { fakeSockets, hearingScript } from '../../support/fake-hearing.ts';

/** Long enough for an answer, and for the answer to that one, however busy the computer is. */
const turn = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 1));
};
const CHUNK = 1600;
const audio = (loud: boolean): Float32Array => new Float32Array(CHUNK).fill(loud ? 0.2 : 0);

/** A recogniser on this device that writes `text` once it has heard a voice, and ends after 0.3 s of quiet. */
function localFake(text: string) {
  const log = { loads: 0, chunks: 0, loud: 0, closed: 0 };
  const load = async (): Promise<StreamingRecognizer> => {
    log.loads++;
    let heard = '';
    let quiet = 0;
    return {
      accept: (samples) => {
        log.chunks++;
        if ((samples[0] ?? 0) > 0.1) {
          log.loud++;
          heard = text;
          quiet = 0;
        } else quiet++;
        const endpoint = heard !== '' && quiet >= 3;
        return { text: heard, endpoint, ...(endpoint ? { endpointSource: 'vad' as const } : {}) };
      },
      finish: () => ({ text: heard }),
      reset: () => {
        heard = '';
      },
      close: () => void log.closed++,
    };
  };
  return { log, load };
}

function setup(
  says: string[],
  options: { local?: string; loading?: Promise<void>; key?: string | null; vendor?: HearingVendor } = {},
) {
  const { vendor = 'elevenlabs', key = 'synthetic-key-0001' } = options;
  const script = hearingScript(says, vendor);
  const { state, connect } = fakeSockets(script);
  const local = localFake(options.local ?? '');
  const notices: string[] = [];
  let tick = (): void => undefined;
  let changes = 0;
  let chosen = true;
  const recognizer = new HostedRecognizer({
    protocol: hearingProtocol(vendor, 'http://127.0.0.1:1'),
    access: async () => speechAccess(vendor, key === null ? 'not-connected' : { key }),
    open: connect,
    chosen: () => chosen,
    patience: 'normal',
    language: 'de',
    local: async () =>
      options.local === undefined ? null : async () => (await options.loading, local.load()),
    onNotice: (message) => notices.push(message),
    onChange: () => void changes++,
    clock: (run) => {
      tick = run;
      return () => (tick = () => undefined);
    },
  });
  const hear = async (loud: boolean, chunks: number): Promise<StreamingFrame> => {
    let frame: StreamingFrame = { text: '', endpoint: false };
    for (let i = 0; i < chunks; i++) {
      frame = recognizer.accept(audio(loud));
      await turn();
    }
    return frame;
  };
  const wait = async (ms: number): Promise<void> => {
    for (let i = 0; i < ms / HEARING_TICK_MS; i++) {
      tick();
      await turn();
    }
  };
  const choose = (on: boolean): void => void (chosen = on);
  return { script, state, local: local.log, notices, recognizer, hear, wait, choose, changes: () => changes };
}

export default async () => {
  await describe('hearing through a service', async () => {
    await it('shows the words as they come and ends the turn when the service says so', async () => {
      const t = setup(['Mach das Licht an.', 'Danke.']);
      await turn();
      expect((await t.hear(true, 2)).text).toBe('Mach');
      await t.hear(true, 2);
      const ended = await t.hear(false, 5);
      expect(ended.text).toBe('Mach das Licht an.');
      expect(ended.endpoint).toBe(true);
      expect(ended.endpointSource).toBe('turn');
      t.recognizer.reset();
      expect(t.recognizer.accept(audio(false)).text).toBe('');
      await t.hear(true, 1);
      expect((await t.hear(false, 5)).text).toBe('Danke.');
      expect(t.state.requests.length).toBe(1);
      t.recognizer.close();
      expect(t.state.open).toBe(0);
    });
    await it('keeps what is said before the connection is there', async () => {
      const t = setup(['Guten Morgen zusammen.']);
      for (let i = 0; i < 3; i++) t.recognizer.accept(audio(true));
      await turn();
      await turn();
      expect((await t.hear(false, 5)).text).toBe('Guten Morgen zusammen.');
      t.recognizer.close();
    });
    await it('keeps an end that nobody took until it is taken', async () => {
      const t = setup(['Nein warte.', 'Ich meine das andere.']);
      await turn();
      await t.hear(true, 2);
      await t.hear(false, 6);
      expect((await t.hear(false, 3)).endpoint).toBe(true);
      const on = await t.hear(true, 2);
      expect(on.text).toBe('Nein warte. Ich');
      expect(on.endpoint).toBe(false);
      t.recognizer.close();
    });
    await it('what is taken early does not come back, and what it lacked does', async () => {
      const t = setup(['Eins zwei drei vier.', 'Fünf.']);
      await turn();
      await t.hear(true, 2);
      // Sent, and not written down yet when the person presses Send.
      t.recognizer.accept(audio(true));
      expect(t.recognizer.finish().text).toBe('Eins zwei');
      t.recognizer.reset();
      await turn();
      const rest = await t.hear(false, 1);
      expect(rest.text).toBe('drei');
      expect(rest.endpoint).toBe(true);
      t.recognizer.close();
    });
    await it('forgets everything when told to, words on their way too', async () => {
      const t = setup(['Eins zwei drei.', 'Weiter.']);
      t.script.textMs = 6;
      await turn();
      for (let i = 0; i < 3; i++) t.recognizer.accept(audio(true));
      t.recognizer.discard();
      await t.hear(false, 8);
      expect(t.recognizer.finish().text).toBe('');
      await t.hear(true, 1);
      expect((await t.hear(false, 12)).text).toBe('Weiter.');
      t.recognizer.close();
    });
    await it('sends silence of its own, and nothing else, while the microphone is closed', async () => {
      const t = setup(['Hallo.']);
      await turn();
      await t.hear(true, 1);
      await t.hear(false, 5);
      t.recognizer.discard();
      const before = t.state.sessions[0]!.got.length;
      await t.wait(60_000);
      const sent = t.state.sessions[0]!.got.slice(before);
      expect(sent.length).toBe(12);
      expect(sent.some((one) => one.loud || one.seconds > 0.11)).toBe(false);
      expect(t.state.requests.length).toBe(1);
      t.recognizer.close();
    });
    await it('opens a lost connection again and says the sentence once more', async () => {
      const t = setup(['Eins zwei drei vier fünf.'], { local: 'auf dem Gerät' });
      await turn();
      await t.hear(true, 3);
      await t.wait(6000);
      t.state.cut();
      const meanwhile = await t.hear(true, 2);
      expect(meanwhile.text.startsWith('Eins zwei drei')).toBe(true);
      const ended = await t.hear(false, 6);
      expect(ended.text).toBe('Eins zwei drei vier fünf.');
      expect(t.state.requests.length).toBe(2);
      expect(t.local.loads).toBe(0);
      expect(t.notices.length).toBe(0);
      t.recognizer.close();
    });
    await it('a service that refuses hands over to this device with everything said', async () => {
      const t = setup(['Hallo.'], { local: 'Auf dem Gerät gehört' });
      t.script.refuse = true;
      for (let i = 0; i < 4; i++) t.recognizer.accept(audio(true));
      await turn();
      const ended = await t.hear(false, 6);
      expect(ended.text).toBe('Auf dem Gerät gehört');
      expect(ended.endpointSource).toBe('vad');
      expect(t.local.loud).toBe(4);
      expect(t.recognizer.service).toBe(undefined);
      expect(t.recognizer.bargeIn).toBe(undefined);
      expect(t.notices.length).toBe(1);
      expect(t.notices[0]!.includes('credit')).toBe(true);
      expect(t.changes() > 0).toBe(true);
      t.recognizer.close();
      expect(t.local.closed).toBe(1);
    });
    await it('a service that falls silent is noticed, and a person who says nothing is not', async () => {
      const t = setup(['Hallo du.'], { local: 'Auf dem Gerät gehört' });
      await turn();
      for (let i = 0; i < 20; i++) {
        await t.hear(false, 5);
        await t.wait(500);
      }
      expect(t.state.requests.length).toBe(1);
      t.script.silent = true;
      await t.hear(true, 2);
      await t.wait(2250);
      expect(t.state.requests.length).toBe(1);
      await t.wait(250);
      // Both at once, and this device is ready first.
      expect(t.state.requests.length).toBe(2);
      expect((await t.hear(false, 6)).text).toBe('Auf dem Gerät gehört');
      expect(t.recognizer.service).toBe(undefined);
      expect(t.notices.length).toBe(1);
      t.recognizer.close();
    });
    await it('after a silence the service goes on when it is back before this device is ready', async () => {
      let ready = (): void => undefined;
      const t = setup(['Eins zwei drei.'], {
        local: 'zu spät',
        loading: new Promise<void>((resolve) => (ready = resolve)),
      });
      await turn();
      await t.hear(true, 2);
      t.script.silent = true;
      await t.hear(true, 1);
      await t.wait(2250);
      t.script.silent = false;
      await t.wait(250);
      expect((await t.hear(false, 6)).text).toBe('Eins zwei drei.');
      expect(t.recognizer.service).toBe('ElevenLabs');
      ready();
      await turn();
      expect(t.local.closed).toBe(1);
      expect(t.notices.length).toBe(0);
      expect(t.recognizer.service).toBe('ElevenLabs');
      t.recognizer.close();
    });
    await it('a service that stays silent ends it where this device cannot hear', async () => {
      const t = setup(['Hallo.']);
      await turn();
      t.script.silent = true;
      await t.hear(true, 2);
      // Nothing was ever written down: it gets a second more.
      await t.wait(3500);
      await t.hear(true, 1);
      await t.wait(1500);
      let message = '';
      try {
        await t.hear(true, 1);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message.includes('does not answer')).toBe(true);
      expect(t.state.requests.length).toBe(2);
      t.recognizer.close();
    });
    await it('goes back to the service in a quiet moment', async () => {
      const t = setup(['Wieder da.'], { local: 'lokal' });
      t.state.reachable = false;
      await t.hear(false, 3);
      await turn();
      expect(t.recognizer.service).toBe(undefined);
      await t.wait(61_000);
      expect(t.recognizer.service).toBe(undefined);
      t.state.reachable = true;
      await t.wait(61_000);
      await t.hear(true, 1);
      expect(t.recognizer.service).toBe(undefined);
      await t.hear(false, 4);
      t.recognizer.reset();
      await t.hear(false, 6);
      expect(t.recognizer.service).toBe('ElevenLabs');
      expect(t.local.closed).toBe(1);
      await t.hear(true, 2);
      expect((await t.hear(false, 5)).text).toBe('Wieder da.');
      expect(t.notices.length).toBe(1);
      t.recognizer.close();
    });
    await it('switched off in the middle of a sentence, nothing more goes out and this device goes on', async () => {
      const t = setup(['bitte lies die Nachricht'], { local: 'bitte lies die Nachricht' });
      await turn();
      await t.hear(true, 3);
      const session = t.state.sessions[0]!;
      const sent = session.got.length;
      expect(sent > 0).toBe(true);
      t.choose(false);
      await t.hear(true, 3);
      const frame = await t.hear(false, 6);
      expect(session.got.length).toBe(sent);
      expect(t.state.open).toBe(0);
      expect(frame.text).toBe('bitte lies die Nachricht');
      expect(t.local.loud).toBe(6);
      expect(t.recognizer.service).toBe(undefined);
      expect(t.notices).toStrictEqual(['This device listens now: ElevenLabs is switched off.']);
      // Not tried again while it is off, and back when it is chosen again.
      t.recognizer.reset();
      await t.wait(61_000);
      expect(t.state.requests.length).toBe(1);
      t.choose(true);
      await t.wait(61_000);
      await t.hear(false, 8);
      expect(t.recognizer.service).toBe('ElevenLabs');
      t.recognizer.close();
    });
    await it('switched off while the microphone is closed, the connection ends and no silence is sent', async () => {
      const t = setup([], { local: '' });
      await turn();
      const session = t.state.sessions[0]!;
      const sent = session.got.length;
      t.choose(false);
      t.recognizer.discard();
      t.recognizer.reset();
      await t.wait(20_000);
      expect(session.got.length).toBe(sent);
      expect(t.state.open).toBe(0);
      t.recognizer.close();
    });
    await it('switched off before the connection stands, none is opened', async () => {
      const t = setup([], { local: '' });
      t.choose(false);
      await t.wait(1000);
      expect(t.state.requests.length).toBe(0);
      t.recognizer.close();
    });
    await it('without a recogniser here it says so instead of listening on', async () => {
      const t = setup([], { key: null });
      await turn();
      await turn();
      let message = '';
      try {
        t.recognizer.accept(audio(true));
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message.includes('no API key')).toBe(true);
      expect(t.state.requests.length).toBe(0);
      t.recognizer.close();
    });
    await it('takes text that stands still for a turn', async () => {
      const t = setup(['Guten Tag.']);
      t.script.turnMs = 1e9;
      await turn();
      await t.hear(true, 2);
      await t.wait(4250);
      const ended = await t.hear(false, 1);
      expect(ended.text).toBe('Guten Tag.');
      expect(ended.endpoint).toBe(true);
      t.recognizer.reset();
      expect((await t.hear(false, 2)).text).toBe('');
      t.recognizer.close();
    });
    await it('finds what came after the words taken', async () => {
      expect(wordsAfter('Mach das', 'Mach das Licht an.')).toBe('Licht an.');
      expect(wordsAfter('mach das.', 'Mach das')).toBe('');
      expect(wordsAfter('zu Hause', 'zuhause ist es')).toBe('');
    });
  });

  for (const vendor of HEARING_VENDORS) {
    const end = async (t: ReturnType<typeof setup>): Promise<StreamingFrame> => {
      await t.hear(false, 5);
      return t.hear(false, 1);
    };
    await describe(`a conversation heard by ${vendor}`, async () => {
      await it('words as they come, one message per turn, one connection', async () => {
        const t = setup(['Mach das Licht an.', 'Danke.'], { vendor });
        await turn();
        await turn();
        await t.hear(true, 3);
        expect((await t.hear(false, 1)).text.startsWith('Mach das')).toBe(true);
        t.recognizer.accept(audio(true));
        const ended = await end(t);
        expect(ended.text).toBe('Mach das Licht an.');
        expect(ended.endpointSource).toBe('turn');
        t.recognizer.reset();
        expect((await t.hear(false, 3)).text).toBe('');
        await t.hear(true, 1);
        expect((await end(t)).text).toBe('Danke.');
        expect(t.state.requests.length).toBe(1);
        expect(t.local.loads).toBe(0);
        t.recognizer.close();
        expect(t.state.open).toBe(0);
      });
      await it('what is said before the connection stands is not lost', async () => {
        const t = setup(['Guten Morgen zusammen.'], { vendor });
        for (let i = 0; i < 3; i++) t.recognizer.accept(audio(true));
        await turn();
        await turn();
        expect((await end(t)).text).toBe('Guten Morgen zusammen.');
        t.recognizer.close();
      });
      await it('what was taken early does not come back, and what follows does', async () => {
        const t = setup(['Eins zwei drei vier.', 'Fünf.'], { vendor });
        await turn();
        await turn();
        await t.hear(true, 3);
        const taken = t.recognizer.finish().text;
        expect(taken.startsWith('Eins zwei')).toBe(true);
        t.recognizer.reset();
        expect(t.recognizer.accept(audio(false)).text).toBe('');
        await t.hear(true, 1);
        const rest = (await end(t)).text;
        expect(`${taken} ${rest}`).toBe('Eins zwei drei vier.');
        t.recognizer.close();
      });
      await it('forgets everything when told to, words on their way too', async () => {
        const t = setup(['Eins zwei drei.', 'Weiter.'], { vendor });
        await turn();
        await turn();
        for (let i = 0; i < 3; i++) t.recognizer.accept(audio(true));
        t.recognizer.discard();
        // The sentence is over for the person; a new connection of the stand-in would start it again.
        t.script.says = ['Weiter.'];
        await t.hear(false, 8);
        expect(t.recognizer.finish().text).toBe('');
        t.script.says = ['Weiter.'];
        await t.hear(true, 1);
        expect((await end(t)).text).toBe('Weiter.');
        t.recognizer.close();
      });
      await it('a cut in the middle of a sentence loses nothing', async () => {
        const t = setup(['Eins zwei drei vier fünf.'], { vendor, local: 'auf dem Gerät' });
        await turn();
        await turn();
        await t.hear(true, 3);
        await t.wait(1000);
        t.state.end = { code: 1012 };
        t.state.cut();
        await t.hear(true, 2);
        expect((await end(t)).text).toBe('Eins zwei drei vier fünf.');
        expect(t.state.requests.length).toBe(2);
        expect(t.local.loads).toBe(0);
        t.recognizer.close();
      });
      await it('a used up credit hands over to this device, with everything said and no other service', async () => {
        const t = setup(['Hallo.'], { vendor, local: 'Auf dem Gerät gehört' });
        t.script.refuse = true;
        for (let i = 0; i < 4; i++) t.recognizer.accept(audio(true));
        await turn();
        expect((await end(t)).text).toBe('Auf dem Gerät gehört');
        expect(t.local.loud).toBe(4);
        expect(t.notices.length).toBe(1);
        expect(t.notices[0]!.includes('credit')).toBe(true);
        expect(t.state.requests.length).toBe(1);
        t.recognizer.close();
      });
      await it('silence of its own keeps it open while the microphone is closed', async () => {
        const t = setup([], { vendor });
        await turn();
        await turn();
        await t.wait(60_000);
        const sent = t.state.sessions[0]!.got;
        expect(sent.length).toBe(12);
        expect(sent.some((one) => one.loud || one.seconds > 0.11)).toBe(false);
        expect(t.state.requests.length).toBe(1);
        t.recognizer.close();
      });
      await it('falls silent in the middle of a sentence: this device goes on with all of it', async () => {
        const t = setup(['Eins zwei drei vier fünf sechs.'], { vendor, local: 'Auf dem Gerät gehört' });
        await turn();
        await turn();
        await t.hear(true, 2);
        t.script.silent = true;
        for (let i = 0; i < 30; i++) {
          await t.hear(true, 1);
          if (i % 5 === 4) await t.wait(500);
        }
        expect(t.local.loads).toBe(1);
        expect((await t.hear(false, 12)).text).toBe('Auf dem Gerät gehört');
        t.recognizer.close();
      });
      await it('over the voice "Stopp" is enough, a noise is not, and a sentence arrives whole', async () => {
        const script = hearingScript([], vendor);
        const { state, connect } = fakeSockets(script);
        let running = false;
        const mic: boolean[] = [];
        let stopped = false;
        const device: ConversationEngine = {
          sampleRate: 16000,
          engine: 'none',
          availability: async () => ({ kind: 'unavailable', reason: '' }),
          openSource: () => ({
            start() {},
            read: async () => (await turn(), stopped ? null : audio(mic.shift() ?? false)),
            stop() {},
          }),
          openRecognizer: async () => {
            throw new Error('not asked for');
          },
          echoCancel: {
            open: async () => (running = true),
            get running() {
              return running;
            },
            close: () => void (running = false),
          },
        };
        const sent: string[] = [];
        let speaking = false;
        let interrupts = 0;
        const hf = handsFree({
          engine: hostedConversationEngine(device, {
            protocol: (vendor) => hearingProtocol(vendor, 'http://127.0.0.1:1'),
            access: async () => ({ headers: {} }),
            open: connect,
            chosen: () => vendor,
          }).bind!({ voice: 'any' }),
          voice: 'any',
          silenceSeconds: 0,
          onSend: (text) => sent.push(text),
          onCommand: () => false,
          speaking: () => speaking,
          interruptVoice: () => {
            interrupts++;
            speaking = false;
          },
        });
        const say = async (text: string): Promise<void> => {
          if (text !== '') script.says.push(text);
          speaking = true;
          for (let i = 0; i < 4; i++) await turn();
          mic.push(...Array.from({ length: Math.max(1, text.split(' ').length) }, () => true));
          while (mic.length > 0) await turn();
          for (let i = 0; i < 20; i++) await turn();
        };
        void hf.start();
        for (let i = 0; i < 10; i++) await turn();
        expect(hf.fullDuplex).toBe(true);
        await say('');
        expect(interrupts).toBe(0);
        await say('Stopp.');
        expect(interrupts).toBe(1);
        expect(sent.length).toBe(0);
        // Too short for a service: the voice goes on, and the words are not a message.
        await say('Ja genau.');
        expect(interrupts).toBe(1);
        expect(sent.length).toBe(0);
        speaking = false;
        for (let i = 0; i < 10; i++) await turn();
        await say('Nein, ich meine die andere Sitzung von heute Morgen, bitte.');
        expect(interrupts).toBe(2);
        expect(sent.join('|')).toBe('Nein, ich meine die andere Sitzung von heute Morgen, bitte.');
        // elbic cannot end a turn that runs: what is to be forgotten is left behind with its connection.
        if (vendor !== 'elbic') expect(state.requests.length).toBe(1);
        stopped = true;
        hf.stop('cancelled');
        expect(state.open).toBe(0);
      });
      await it('falls silent, and the person has finished soon after: nothing is sent without its end', async () => {
        for (const local of ['Eins zwei drei vier fünf.', undefined]) {
          const t = setup(['Eins zwei drei vier fünf.'], { vendor, ...(local ? { local } : {}) });
          await turn();
          await turn();
          await t.hear(true, 3);
          t.script.silent = true;
          let message = '';
          let ended: StreamingFrame | null = null;
          try {
            for (let i = 0; i < 7; i++) await t.hear(true, 1);
            for (let i = 0; i < 60 && !ended?.endpoint; i++) {
              await t.wait(250);
              ended = await t.hear(false, 2);
            }
          } catch (error) {
            message = (error as Error).message;
          }
          // This device goes on with the whole sentence, or the person is told.
          if (local) expect(ended?.text).toBe(local);
          else expect(message.includes('does not answer')).toBe(true);
          expect(t.notices.length).toBe(local ? 1 : 0);
          t.recognizer.close();
        }
      });
    });
  }

  await describe('a service without signs of life', async () => {
    await it('a noise is no reason to leave it, a voice that is never written down is', async () => {
      const t = setup([], { vendor: 'elbic', local: 'Auf dem Gerät gehört' });
      await turn();
      for (let i = 0; i < 4; i++) {
        await t.hear(true, 10);
        await t.wait(1000);
      }
      expect(t.state.requests.length).toBe(1);
      await t.hear(true, 10);
      await t.wait(250);
      // First a new connection alone: noise is no proof.
      expect(t.state.requests.length).toBe(2);
      expect(t.local.loads).toBe(0);
      await t.hear(true, 50);
      await t.wait(250);
      expect(t.local.loads).toBe(1);
      expect(t.notices.length).toBe(1);
      t.recognizer.close();
    });
    await it('one that is back is so with its first word, and this device is not needed', async () => {
      let ready = (): void => undefined;
      const t = setup(['Eins zwei drei vier.'], {
        vendor: 'elbic',
        local: 'zu spät',
        loading: new Promise<void>((resolve) => (ready = resolve)),
      });
      await turn();
      await t.hear(true, 2);
      t.script.silent = true;
      await t.hear(true, 8);
      await t.wait(2250);
      t.script.silent = false;
      t.script.says = ['Eins zwei drei vier fünf sechs sieben acht neun zehn.'];
      await t.wait(250);
      expect(t.state.requests.length).toBe(2);
      expect((await t.hear(false, 7)).text).toBe('Eins zwei drei vier fünf sechs sieben acht neun zehn.');
      expect(t.recognizer.service).toBe('elbic');
      ready();
      await turn();
      expect(t.local.closed).toBe(1);
      expect(t.notices.length).toBe(0);
      t.recognizer.close();
    });
    await it('Mistral without an answer to a flush: the last words still belong to their turn', async () => {
      const t = setup(['Eins zwei drei.', 'Vier.'], { vendor: 'mistral' });
      t.script.flushes = false;
      await turn();
      await turn();
      await t.hear(true, 3);
      const open = await t.hear(false, 6);
      expect(open.endpoint).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 40));
      await t.wait(1000);
      const ended = await t.hear(false, 1);
      expect(ended.text).toBe('Eins zwei drei.');
      expect(ended.endpoint).toBe(true);
      t.recognizer.reset();
      await t.hear(true, 1);
      await t.hear(false, 6);
      await new Promise((resolve) => setTimeout(resolve, 40));
      await t.wait(1000);
      expect((await t.hear(false, 1)).text).toBe('Vier.');
      expect(t.state.requests.length).toBe(1);
      t.recognizer.close();
    });
  });
};
