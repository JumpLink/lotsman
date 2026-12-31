/**
 * Which actions a session row offers, and which of them a swipe reaches.
 *
 * One answer for the row's menu and its swipe sides, so the two cannot disagree: a swipe that opened
 * on a row whose menu does not offer the same action would be an action with no other way to it.
 * Pure, so both runtimes test it without a display.
 */

/** The `row.*` actions `SessionList` installs, by their action names. */
export type RowAction =
  | 'rename'
  | 'favourite'
  | 'unfavourite'
  | 'reset'
  | 'sub-session'
  | 'move-to'
  | 'hand-over'
  | 'subscribe'
  | 'copy-id'
  | 'restart-agent'
  | 'end-agent'
  | 'archive'
  | 'unarchive'
  | 'delete'
  | 'take-over'
  | 'take-over-quick';

/** The main session's interest in a row (ADR 0021); `null` when it has none. */
export type RowInterest = 'main' | 'held' | 'subscribed' | null;

/** Which handlers the host gave the list. An action without one is never offered. */
export interface RowHandlers {
  readonly rename: boolean;
  /** Its place among the favourites (ADR 0067): what can be done about it. Absent: nothing. */
  readonly favourite?: 'favourite' | 'unfavourite';
  /** Start over (ADR 0029): on every row, the main session's too. */
  readonly reset: boolean;
  /** New sub-session (ADR 0034 §10, #319): a new chat under this row, on any device. */
  readonly subSession: boolean;
  /** Move to another device (ADR 0040): there is one, and the session can go. */
  readonly moveTo: boolean;
  readonly handOver: boolean;
  readonly subscribe: boolean;
  /** Copy the session's id, to name it to an agent. */
  readonly copyId?: boolean;
  /** This row's agent runs, here or in `lotsman listen`: it can be started again (#433). */
  readonly restartAgent?: boolean;
  /** Background work keeps this row's agent alive (`endable`): it can be ended here. */
  readonly endAgent?: boolean;
  /** Put away and delete (ADR 0055). */
  readonly shelf?: boolean;
}

/** The last entries of a row's menu, apart from the rest: they take the row out of the list. */
export const LEAVING_ACTIONS: readonly RowAction[] = ['archive', 'unarchive', 'delete'];

/**
 * The row's actions, in menu order.
 *
 * Hand over and subscribe are offered only while a main session is pinned, never on its own row,
 * and not on a row it already holds: a held session tells it everything a subscription would. A
 * row it already subscribed to keeps hand over, which is the stronger of the two.
 */
export function rowActionsOf(handlers: RowHandlers, mainPinned: boolean, interest: RowInterest): RowAction[] {
  const actions: RowAction[] = [];
  if (handlers.rename) actions.push('rename');
  // The main session stands above the favourites already.
  if (handlers.favourite && interest !== 'main') actions.push(handlers.favourite);
  if (handlers.reset) actions.push('reset');
  if (handlers.subSession) actions.push('sub-session');
  if (handlers.moveTo) actions.push('move-to');
  const effective = mainPinned ? interest : 'main';
  if (effective !== 'main' && effective !== 'held') {
    if (handlers.handOver) actions.push('hand-over');
    if (handlers.subscribe && effective !== 'subscribed') actions.push('subscribe');
  }
  if (handlers.copyId) actions.push('copy-id');
  if (handlers.restartAgent) actions.push('restart-agent');
  if (handlers.endAgent) actions.push('end-agent');
  // The main session is the one always at hand, so it is not put away.
  if (handlers.shelf) actions.push(...(interest === 'main' ? [] : (['archive'] as const)), 'delete');
  return actions;
}

/** What a row in the archive offers: it does nothing there, so only what finds, names or moves it. */
export function archivedRowActionsOf(
  handlers: Pick<RowHandlers, 'rename' | 'copyId' | 'shelf'>,
): RowAction[] {
  return [
    ...(handlers.rename ? (['rename'] as const) : []),
    ...(handlers.copyId ? (['copy-id'] as const) : []),
    ...(handlers.shelf ? (['unarchive', 'delete'] as const) : []),
  ];
}

/** A swipe side per action, or none. Priel's swipe bin holds one action per side. */
export interface SwipeSides {
  /** Revealed by moving the row towards the end (rightwards in a left-to-right locale). */
  readonly start: RowAction | null;
  /** Revealed by moving the row towards the start. */
  readonly end: RowAction | null;
}

/**
 * Archive at the end, as messengers have it, and back again in the archive; hand over (or else subscribe)
 * at the start.
 *
 * **At the end**, because Priel gives up the start side on a page that can be navigated back from, where a
 * swipe from the start edge goes back (swipe-bin.md: "Put the action people need on every page at the end").
 * A row that cannot be put away has rename there. Start over and delete have no side: a swipe must not be
 * the way a conversation goes. The main-session actions take the start side, one of them: hand over when
 * it applies, since it includes what a subscription would tell; the other stays in the menu.
 */
export function swipeSidesOf(actions: readonly RowAction[]): SwipeSides {
  const has = (action: RowAction): boolean => actions.includes(action);
  return {
    start: has('hand-over') ? 'hand-over' : has('subscribe') ? 'subscribe' : null,
    end: (['archive', 'unarchive', 'rename'] as const).find(has) ?? null,
  };
}

/**
 * What a row of another device offers (ADR 0040): to continue the session here, with the old agent's
 * hand-over round first, or at once. Only while the device is reachable and the session was not already
 * taken over by someone; the round and the move run on the other device, which is asked. `restart`: its
 * agent runs there, and that device lets this one restart it (#433). `copyId` needs nothing of the device,
 * so it stays on a row that is out of reach or was taken over. `shelf`: that device lets this one archive
 * and delete, what was taken over too. `favourite`: that device keeps such a mark for this one.
 */
export function remoteRowActionsOf(
  takeOver: boolean,
  row: {
    online: boolean;
    moved: boolean;
    restart?: boolean;
    copyId?: boolean;
    shelf?: boolean;
    archived?: boolean;
    favourite?: 'favourite' | 'unfavourite';
  },
): RowAction[] {
  const copy: RowAction[] = row.copyId ? ['copy-id'] : [];
  if (!row.online) return copy;
  const leaving: RowAction[] = row.shelf ? [row.archived ? 'unarchive' : 'archive', 'delete'] : [];
  if (row.moved || row.archived) return [...copy, ...leaving];
  return [
    ...(takeOver ? (['take-over', 'take-over-quick'] as const) : []),
    ...(row.favourite ? [row.favourite] : []),
    ...copy,
    ...(row.restart ? (['restart-agent'] as const) : []),
    ...leaving,
  ];
}
