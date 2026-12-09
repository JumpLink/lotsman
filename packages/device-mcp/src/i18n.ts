/**
 * Translation calls for the server's own messages (help, start-up notes, argument errors).
 *
 * Pure, so it runs on Node too: without a registered translator every call returns its msgid, which is
 * the English source text. `i18n-gettext.ts` registers the gettext-backed one. The MCP tool results and
 * descriptions are for the model and stay English, untranslated.
 */

/** The gettext domain of this package. */
export const TEXT_DOMAIN = 'lotsman-device-mcp';

interface Translator {
  (msgid: string): string;
}

let translate: Translator = (msgid) => msgid;

export function setTranslator(translator: Translator | null): void {
  translate = translator ?? ((msgid) => msgid);
}

export function _(msgid: string): string {
  return translate(msgid);
}

/** Fill `{name}` placeholders in an already translated string. */
export function fmt(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}
