// gjsify's `&optional` form: the namespace, or `undefined` where GDK was built without Wayland.
declare module 'gi://GdkWayland?version=4.0&optional' {
  import type GdkWayland4 from '@girs/gdkwayland-4.0';
  const GdkWayland: typeof GdkWayland4 | undefined;
  export default GdkWayland;
}
