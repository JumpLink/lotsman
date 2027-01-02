/** The folders *Change Folder…* offers a chat (ADR 0068): those a person knows from chats before. */

export interface FolderChoicesInput {
  /** Where the chat runs now. */
  readonly now: string;
  /** The one every new chat starts in, and those chosen last, the newest first. */
  readonly chosen: readonly string[];
  /** Where the chats of this device run, the newest first. */
  readonly used: Iterable<string>;
  /** Asked for no more folders than are shown: one of them may be on a disk that is slow. */
  readonly isUsable: (path: string) => boolean;
}

/** More than that is looked for with the folder dialog. */
const SHOWN = 8;
/** Many chats in folders that are gone must not make the dialog slow. */
const LOOKED_AT = 40;

export function folderChoices({ now, chosen, used, isUsable }: FolderChoicesInput): string[] {
  const seen = new Set([now]);
  const found: string[] = [];
  let looked = 0;
  for (const list of [chosen, used])
    for (const path of list) {
      if (found.length === SHOWN || looked === LOOKED_AT) return found;
      if (seen.has(path)) continue;
      seen.add(path);
      looked += 1;
      if (isUsable(path)) found.push(path);
    }
  return found;
}
