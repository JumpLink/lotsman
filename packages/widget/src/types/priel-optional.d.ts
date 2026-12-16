// gjsify's `&optional` form (ADR 0087): the namespace, or `undefined` where libpriel is not installed.
declare module 'gi://Priel?version=0&optional' {
  import type Priel0 from '@girs/priel-0';
  const Priel: typeof Priel0 | undefined;
  export default Priel;
}
