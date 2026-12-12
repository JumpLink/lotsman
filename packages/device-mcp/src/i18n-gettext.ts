/**
 * Binds gettext for the server: the only file that imports it (`gettext` does not exist on Node).
 *
 * The catalogue directory: `GJSIFY_LOCALE_DIR` (a launcher sets it), else `dist/locale` next to the
 * bundle when it runs from the build tree, else the system's `/usr/share/locale`. A missing catalogue
 * is not an error: `dgettext` returns the msgid, and the msgids are the English text.
 */

import Gettext from 'gettext';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TEXT_DOMAIN, setTranslator } from './i18n.ts';

function localeDir(): string {
  const fromLauncher = process.env['GJSIFY_LOCALE_DIR'];
  if (fromLauncher) return fromLauncher;
  const url = import.meta.url;
  if (url.startsWith('file:') && url.includes('/dist/')) {
    const dev = join(dirname(fileURLToPath(url)), 'locale');
    if (existsSync(dev)) return dev;
  }
  return '/usr/share/locale';
}

export function initI18n(): void {
  Gettext.setlocale(Gettext.LocaleCategory.ALL, '');
  Gettext.bindtextdomain(TEXT_DOMAIN, localeDir());
  setTranslator((msgid) => Gettext.dgettext(TEXT_DOMAIN, msgid));
}

initI18n();
