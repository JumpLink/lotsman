/**
 * `frontends/gui/mcp-keyring.ts` — the values of a global MCP server's secret headers (ADR 0027), in the
 * desktop keyring through libsecret, schema `eu.jumplink.Lotsman.McpSecret`, attributes `server` and
 * `header`. Same rules as the speech key (`speech-keyring.ts`): never in a file, never in a log, and a
 * host without a keyring answers "no value", which skips the server rather than sending it unauthenticated.
 */

export interface McpSecrets {
  lookup(server: string, header: string): Promise<string | null>;
  store(server: string, header: string, value: string): Promise<void>;
  clear(server: string, header: string): Promise<void>;
}

const SCHEMA_NAME = 'eu.jumplink.Lotsman.McpSecret';

export async function loadMcpSecrets(): Promise<McpSecrets> {
  const Secret = (await import('gi://Secret?version=1')).default;
  const schema = Secret.Schema.new(SCHEMA_NAME, Secret.SchemaFlags.NONE, {
    server: Secret.SchemaAttributeType.STRING,
    header: Secret.SchemaAttributeType.STRING,
  });
  const call = <T>(
    start: (done: (_source: unknown, result: unknown) => void) => void,
    finish: (r: unknown) => T,
  ) =>
    new Promise<T>((resolve, reject) => {
      start((_source, result) => {
        try {
          resolve(finish(result));
        } catch (error) {
          reject(error);
        }
      });
    });
  return {
    lookup: (server, header) =>
      call(
        (done) => Secret.password_lookup(schema, { server, header }, null, done),
        (result) => Secret.password_lookup_finish(result) ?? null,
      ),
    store: (server, header, value) =>
      call(
        (done) =>
          Secret.password_store(
            schema,
            { server, header },
            Secret.COLLECTION_DEFAULT,
            `Lotsman MCP header (${server}: ${header})`,
            value,
            null,
            done,
          ),
        (result) => {
          Secret.password_store_finish(result);
        },
      ),
    clear: (server, header) =>
      call(
        (done) => Secret.password_clear(schema, { server, header }, null, done),
        (result) => {
          Secret.password_clear_finish(result);
        },
      ),
  };
}

/** Lazy and tolerant: a keyring that cannot load answers `null` to every lookup and rejects writes. */
export function mcpSecrets(load: () => Promise<McpSecrets> = loadMcpSecrets): McpSecrets & {
  /** As `lookup`, but rejects when the keyring does not answer, where that says `null`. */
  readonly fresh: McpSecrets['lookup'];
} {
  let ring: Promise<McpSecrets | null> | null = null;
  const get = () => (ring ??= load().catch(() => null));
  const need = async () => {
    const r = await get();
    if (!r) throw new Error('no keyring is available on this computer');
    return r;
  };
  return {
    lookup: async (server, header) => (await (await get())?.lookup(server, header).catch(() => null)) ?? null,
    fresh: async (server, header) => (await need()).lookup(server, header),
    store: async (server, header, value) => (await need()).store(server, header, value),
    clear: async (server, header) => (await need()).clear(server, header),
  };
}
