/** The person's own clock, for the times a message or a status line shows. */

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
