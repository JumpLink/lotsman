// gjsify's `&optional` form: the namespace, or `undefined` where WebKitGTK is not installed.
declare module 'gi://WebKit?version=6.0&optional' {
  import type WebKit6 from '@girs/webkit-6.0';
  const WebKit: typeof WebKit6 | undefined;
  export default WebKit;
}
