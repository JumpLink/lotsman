/**
 * Which rows of a session tree a sidebar shows, when parents can be collapsed.
 *
 * Pure and keyed by plain strings, not by sessions: a row's key is whatever names its node
 * (a session id today, a device-group id for the remote groups), so any grouped list can reuse the
 * same memory and the same visibility rule. Nothing here is persisted: the state lives as long as
 * the window does.
 *
 * A parent is **collapsed unless it was expanded**, so a session that appears later starts closed
 * without anyone having to register it.
 */

import type { TreeRow } from './session-groups.ts';

export class CollapseState {
  readonly #expanded = new Set<string>();

  isExpanded(key: string): boolean {
    return this.#expanded.has(key);
  }

  /** Set the state; returns whether it changed. */
  set(key: string, expanded: boolean): boolean {
    if (this.#expanded.has(key) === expanded) return false;
    if (expanded) this.#expanded.add(key);
    else this.#expanded.delete(key);
    return true;
  }

  toggle(key: string): boolean {
    const next = !this.isExpanded(key);
    this.set(key, next);
    return next;
  }
}

const parentsOf = (tree: readonly TreeRow[]): ReadonlyMap<string, string | undefined> =>
  new Map(tree.map((row) => [row.record.id, row.parent?.id]));

/** The ids on the way from a row up to its root, nearest parent first, the row itself excluded. */
export function ancestorsOf(tree: readonly TreeRow[], id: string, parentOf = parentsOf(tree)): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  for (let up = parentOf.get(id); up !== undefined && !seen.has(up); up = parentOf.get(up)) {
    seen.add(up);
    out.push(up);
  }
  return out;
}

/** Per row, in tree order: false when some ancestor is collapsed. */
export function visibleRows(tree: readonly TreeRow[], state: CollapseState): boolean[] {
  const open = new Map<string, boolean>(); // id -> the row and all its ancestors are expanded
  return tree.map((row) => {
    const parent = row.parent?.id;
    const shown = parent === undefined || open.get(parent) === true;
    open.set(row.record.id, shown && state.isExpanded(row.record.id));
    return shown;
  });
}

/** Per row: the ids of everything beneath it (children, grandchildren, …). */
export function descendantsOf(tree: readonly TreeRow[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const parentOf = parentsOf(tree);
  for (const row of tree) {
    for (const up of ancestorsOf(tree, row.record.id, parentOf)) {
      const list = out.get(up) ?? [];
      list.push(row.record.id);
      out.set(up, list);
    }
  }
  return out;
}
