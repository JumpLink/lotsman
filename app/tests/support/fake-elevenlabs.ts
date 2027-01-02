/**
 * A stand-in for ElevenLabs on 127.0.0.1: it checks what is asked as the vendor documents it and answers with
 * silence, after the delays it is given. No audio, no text and no key of a person is involved.
 */
import { createServer, type ServerResponse } from 'node:http';

export const FAKE_KEY = 'synthetic-key-0001';

export interface FakeSpeech {
  /** Before the first audio of the n-th request (from 0). `null`: it never answers. */
  firstMs: (request: number) => number | null;
  /** Milliseconds of audio per character of text, and per piece. */
  msPerCharacter: number;
  pieceMs: number;
  /** How much faster than it sounds the audio arrives. */
  pace: number;
  /** Break the connection after this many pieces. */
  breakAfter: number | null;
  /** Answer with this status and body instead. */
  refuse: { status: number; body: string } | null;
}

export interface FakeElevenLabs {
  readonly url: string;
  readonly speech: FakeSpeech;
  /** What was asked to be said, in order, with the address and the time. */
  readonly said: Array<{ path: string; body: Record<string, unknown>; at: number; closedAt: number | null }>;
  /** `METHOD path` of everything else. */
  readonly other: string[];
  voices: unknown;
  close(): Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function fakeElevenLabs(): Promise<FakeElevenLabs> {
  const open = new Set<ServerResponse>();
  const fake = {
    speech: {
      firstMs: () => 0,
      msPerCharacter: 2,
      pieceMs: 20,
      pace: 20,
      breakAfter: null,
      refuse: null,
    } as FakeSpeech,
    said: [] as FakeElevenLabs['said'],
    other: [] as string[],
    voices: { voices: [] } as unknown,
  };
  const server = createServer((request, response) => {
    open.add(response);
    let body = '';
    request.on('data', (chunk: Uint8Array | string) => (body += chunk.toString()));
    request.on(
      'end',
      () => void answer(request.method ?? '', request.url ?? '', body).catch(() => response.end()),
    );
    const json = (status: number, value: string): void => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(value);
    };
    const answer = async (method: string, url: string, text: string): Promise<void> => {
      const { pathname, searchParams } = new URL(url, 'http://127.0.0.1');
      const speaks = /^\/v1\/(text-to-dialogue|text-to-speech\/[^/]+)\/stream$/.test(pathname);
      if (!speaks) fake.other.push(`${method} ${pathname}`);
      if (pathname === '/') return void response.writeHead(200).end();
      if (request.headers['xi-api-key'] !== FAKE_KEY)
        return json(401, '{"detail":{"status":"invalid_api_key","message":"Invalid API key"}}');
      if (pathname === '/v1/voices') return json(200, JSON.stringify(fake.voices));
      if (!speaks || method !== 'POST') return json(404, '{"detail":"Not Found"}');
      const asked = JSON.parse(text) as Record<string, unknown>;
      const record = { path: pathname, body: asked, at: Date.now(), closedAt: null as number | null };
      const number = fake.said.push(record) - 1;
      let gone = false;
      response.on('close', () => {
        gone = true;
        record.closedAt = Date.now();
      });
      if (fake.speech.refuse) return json(fake.speech.refuse.status, fake.speech.refuse.body);
      const inputs = asked['inputs'] as Array<{ text: string; voice_id: string }> | undefined;
      const sentence = pathname.includes('dialogue') ? inputs?.[0]?.text : asked['text'];
      if (typeof sentence !== 'string' || searchParams.get('output_format') !== 'pcm_24000')
        return json(422, '{"detail":[{"loc":["body"],"msg":"field required"}]}');
      const first = fake.speech.firstMs(number);
      if (first === null) return;
      await sleep(first);
      response.writeHead(200, { 'Content-Type': 'audio/pcm' });
      const { pieceMs, pace, breakAfter } = fake.speech;
      const pieces = Math.max(1, Math.round((sentence.length * fake.speech.msPerCharacter) / pieceMs));
      for (let i = 0; i < pieces && !gone; i++) {
        if (i === breakAfter) return void response.destroy();
        // Cut in the middle of a sample on purpose: a network does not know where one ends.
        const bytes = pieceMs * 48 + (i === 0 && pieces > 1 ? 1 : i === pieces - 1 && pieces > 1 ? -1 : 0);
        response.write(new Uint8Array(bytes));
        await sleep(pieceMs / pace);
      }
      response.end();
    };
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  return Object.assign(fake, {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const response of open) response.destroy();
        server.close(() => resolve());
        // Connections kept open for the next sentence do not hold the run.
        (server as { closeAllConnections?: () => void }).closeAllConnections?.();
        setTimeout(resolve, 500);
      }),
  });
}
