// The slice of libsecret's GI binding `speech-keyring.ts` uses. Declared here rather than pulling in
// `@girs/secret-1`: one dynamic import of four functions does not earn a type package.
declare module 'gi://Secret?version=1' {
  type Callback = (source: unknown, result: unknown) => void;
  interface Schema {
    readonly name: string;
  }
  const Secret: {
    Schema: { new: (name: string, flags: number, attributes: Record<string, number>) => Schema };
    SchemaFlags: { readonly NONE: number };
    SchemaAttributeType: { readonly STRING: number };
    readonly COLLECTION_DEFAULT: string;
    password_lookup(
      schema: Schema,
      attributes: Record<string, string>,
      cancellable: null,
      callback: Callback,
    ): void;
    password_lookup_finish(result: unknown): string | null;
    password_store(
      schema: Schema,
      attributes: Record<string, string>,
      collection: string,
      label: string,
      password: string,
      cancellable: null,
      callback: Callback,
    ): void;
    password_store_finish(result: unknown): boolean;
    password_clear(
      schema: Schema,
      attributes: Record<string, string>,
      cancellable: null,
      callback: Callback,
    ): void;
    password_clear_finish(result: unknown): boolean;
  };
  export default Secret;
}
