/** The person's own clock, for the times a message or a status line shows. */

/** A deadline as the person's clock shows it ("Tue, 10/13, 18:14"); an unreadable one stays as it came.
 * `locale` is for tests; people get the host's. */
export function localDeadline(iso: string, locale?: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

/** A moment as the person's clock shows it ("15.10., 18:10"); an unreadable one stays as it came. */
export function localTime(iso: string, locale?: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleString(locale, {
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}
