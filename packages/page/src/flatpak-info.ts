/** Which instance of a Flatpak a program is in. A file of its own, for the viewer has no other module of the app's side. */

/** The number Flatpak gave an instance, from the text of its `/.flatpak-info`. */
export const instanceFrom = (info: string): string | null => /^instance-id=(\d+)$/m.exec(info)?.[1] ?? null;
