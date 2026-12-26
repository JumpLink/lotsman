/**
 * The composer's controls as menus, as data: which button says what, and what is behind it.
 *
 * **The row under the entry is two flat text buttons, not one control per option.** The agent's own
 * options are far more than a phone-wide row can hold, so this file splits them by the role the agent
 * itself gave them (`category`): the model and its effort are what a person changes between messages
 * and get the button; everything else is one step further in, under "More options". An agent that
 * categorises nothing gets one generic button that opens the "more" list directly — never a guess at
 * which of its options is "really" the model (`modelControl` makes the same promise).
 *
 * The widget draws this and decides nothing: Node can test the split, the labels and the empty cases.
 */
import { _, fmt } from './i18n.ts';
import { isAgentDefault, MODEL_CATEGORY, shownName } from './config.ts';
import type { ConfigRowControl, ConfigRowSwitch, ConfigRowView } from './config-row.ts';
import type { McpToggle, McpTogglesView } from './mcp-toggles.ts';
import type { AccountChoice } from './change-account.ts';
import { permissionModeName, type PermissionMode } from './permission-mode.ts';

/** The agent's category for an effort / thinking-level option. */
export const EFFORT_CATEGORY = 'thought_level';

/** ACP's category for the agent's own mode (Claude's default / acceptEdits / plan, opencode's build / plan). */
export const AGENT_MODE_CATEGORY = 'mode';

/** The server name lotsman's own tools are announced under; it gets a name a person can read. */
const LOTSMAN_SERVER = 'lotsman';

/** One per-chat tool server, worded for a settings row. */
export interface ComposerToolRow {
  readonly name: string;
  readonly title: string;
  readonly subtitle: string;
  readonly on: boolean;
  readonly selectable: boolean;
  /** The accessible name: the server, not the sentence. */
  readonly label: string;
}

/** What the "more options" page lists, each kind in the agent's own order. */
export interface ComposerMore {
  readonly selects: readonly ConfigRowControl[];
  readonly switches: readonly ConfigRowSwitch[];
  readonly tools: readonly ComposerToolRow[];
}

export interface ComposerMenu {
  /** False when the agent reported nothing and no tool server is offered: no button at all. */
  readonly visible: boolean;
  /** The agent's model option, or `null` — then the button is the generic one. */
  readonly model: ConfigRowControl | null;
  /** The agent's effort option, shown as its own row under the model list. */
  readonly effort: ConfigRowControl | null;
  readonly more: ComposerMore;
  /** The accounts the session can be on (ADR 0056), its own included; empty when there is one. */
  readonly accounts: readonly AccountChoice[];
  /** The agent's own `mode` option: shown in the mode sheet under lotsman's permission mode, never as a second mode button. */
  readonly agentMode: ConfigRowControl | null;
  /** Whether "more options" has anything on it. */
  readonly hasMore: boolean;
  /** The button text: the current model (or "Options"), then the effort in dimmer type. */
  readonly label: string;
  readonly detail: string | null;
  /** The tooltip, and what a screen reader says in place of the two fragments. */
  readonly tooltip: string;
  /**
   * True while the control belongs in a sub-page of its own: a long model list is searched, and a
   * search field plus 400 rows is not something to put above the effort row.
   */
  readonly modelOnOwnPage: boolean;
}

export const NO_COMPOSER_MENU: ComposerMenu = {
  visible: false,
  model: null,
  effort: null,
  more: { selects: [], switches: [], tools: [] },
  accounts: [],
  agentMode: null,
  hasMore: false,
  label: '',
  detail: null,
  tooltip: '',
  modelOnOwnPage: false,
};

/** The label of the generic button, for an agent whose options carry no model category. */
const genericLabel = () => _('Options');

/** The current value's name (`shownName`), or `null` when nothing is selected (denied by a host, or not known). */
export function currentName(control: ConfigRowControl): string | null {
  const value = control.selected >= 0 ? control.values[control.selected] : undefined;
  return value ? shownName(control.values, value) : null;
}

/** What a settings row says as the value: the current name, or the words in its place. */
export function valueText(control: ConfigRowControl): string | null {
  return currentName(control) ?? control.placeholder;
}

/**
 * What the mode button says about the agent's own mode: its current name, but **only when it is not the
 * agent's default** (the value id `default`, which Claude uses). "Default" on the button told a person
 * nothing; "Plan" or "Accept edits" does, because it changes what the agent will do.
 */
export function agentModeBadge(control: ConfigRowControl | null): string | null {
  return unlessDefault(control);
}

/** The current value's name, or `null` when there is none or it is the agent's `default` value id. */
function unlessDefault(control: ConfigRowControl | null): string | null {
  if (control === null || control.selected < 0) return null;
  const value = control.values[control.selected];
  if (value === undefined || isAgentDefault(value.value)) return null;
  return value.name;
}

/**
 * A button's second word, or `null` when it would only repeat the first. Claude names its own mode
 * `auto` "Auto", which is also lotsman's permission mode: "Auto Auto" on the button was the result.
 */
export function distinctDetail(label: string, detail: string | null): string | null {
  if (detail === null || detail.trim() === '') return null;
  return detail.trim().toLowerCase() === label.trim().toLowerCase() ? null : detail;
}

/** What the permission-mode button says: lotsman's mode, then the agent's own when it adds something. */
export interface ModeButton {
  readonly label: string;
  readonly detail: string | null;
  readonly tooltip: string;
}

export function modeButton(mode: PermissionMode, agentMode: ConfigRowControl | null): ModeButton {
  const label = permissionModeName(mode);
  return {
    label,
    detail: distinctDetail(label, agentModeBadge(agentMode)),
    tooltip: `${_('Permissions')}: ${label}`,
  };
}

function toolRow(toggle: McpToggle, selectable: boolean, waiting: boolean): ComposerToolRow {
  const own = toggle.name === LOTSMAN_SERVER;
  return {
    name: toggle.name,
    title: own ? _('Lotsman tools') : (toggle.title ?? fmt(_('Tools: {name}'), { name: toggle.name })),
    subtitle: selectable && !waiting ? _('Lets the agent use them in this chat.') : toggle.tooltip,
    on: toggle.on,
    selectable,
    label: toggle.label,
  };
}

export function composerMenu(
  view: ConfigRowView,
  mcp: McpTogglesView,
  accounts: readonly AccountChoice[] = [],
): ComposerMenu {
  if (!view.visible && !mcp.visible && accounts.length === 0) return NO_COMPOSER_MENU;
  const modelFound = view.controls.find((control) => control.category === MODEL_CATEGORY) ?? null;
  // Both by Lotsman's name: the agent's is English in every language.
  const model = modelFound === null ? null : { ...modelFound, name: _('Model') };
  // The effort is only a row under a model button; with no model it is one option among the others.
  const found =
    model === null ? null : (view.controls.find((control) => control.category === EFFORT_CATEGORY) ?? null);
  const effort = found === null ? null : { ...found, name: _('Effort') };
  const agentMode = view.controls.find((control) => control.category === AGENT_MODE_CATEGORY) ?? null;
  const more: ComposerMore = {
    selects: view.controls.filter(
      (control) => control !== modelFound && control !== found && control !== agentMode,
    ),
    switches: view.switches,
    tools: (mcp.visible ? mcp.toggles : []).map((toggle) =>
      toolRow(toggle, mcp.selectable, mcp.waiting === true),
    ),
  };
  const hasMore = more.selects.length + more.switches.length + more.tools.length > 0;
  if (model === null) {
    const label = genericLabel();
    return {
      visible: true,
      model: null,
      effort: null,
      more,
      accounts,
      agentMode,
      hasMore,
      label,
      detail: null,
      tooltip: label,
      modelOnOwnPage: false,
    };
  }
  // Not known: the button names the setting, for "Not known yet" alone does not say what, and an effort beside
  // it would read as the model's.
  const label = model.unknown ? model.name : (valueText(model) ?? model.name);
  // Claude's effort `default` is named "Default", next to a model named "Default (recommended)": the
  // second word said nothing, so the effort only shows once it is a choice the person made.
  const detail = model.unknown ? null : distinctDetail(label, unlessDefault(effort));
  const named = `${model.name}: ${valueText(model) ?? model.name}`;
  return {
    visible: true,
    model,
    effort,
    more,
    accounts,
    agentMode,
    hasMore,
    label,
    detail,
    tooltip:
      effort === null || currentName(effort) === null
        ? named
        : `${named} · ${effort.name}: ${currentName(effort)}`,
    modelOnOwnPage: model.searchable,
  };
}

/** A page of the composer's menu: what the settings sheet's rows open, and what a hook can ask for. */
export const COMPOSER_PAGES = ['model', 'effort', 'account', 'mode', 'more'] as const;
export type ComposerPage = (typeof COMPOSER_PAGES)[number];

/** One row of the settings sheet's first page: a name, the current value, and the page it opens. */
export interface ComposerSettingsRow {
  readonly page: ComposerPage;
  readonly title: string;
  readonly value: string | null;
}

/** The row that opens the accounts, and the one the session is on; `null` with nothing to choose. */
export function accountRow(
  menu: ComposerMenu,
): { readonly title: string; readonly value: string | null } | null {
  if (menu.accounts.length === 0) return null;
  return { title: _('Account'), value: menu.accounts.find(({ current }) => current)?.label ?? null };
}

/**
 * The narrow window's one settings button. At 360 px the row could not hold the slash, the mic, a model
 * with its effort and a permission mode, so on a phone all of them sit behind one icon whose first
 * page lists them; each row opens the page the wide window's buttons open. The rows here are the
 * whole decision; the widget draws them.
 */
export interface ComposerSettings {
  /** False when there is nothing to set: no button. */
  readonly visible: boolean;
  readonly rows: readonly ComposerSettingsRow[];
  /** The tooltip and accessible name of the icon button. */
  readonly label: string;
}

/**
 * `mode` is `null` for a chat without a permission mode to choose (a host that passes no handler).
 * The permission row's value is lotsman's mode with the agent's own after it, as on the wide button.
 */
export function composerSettings(menu: ComposerMenu, mode: PermissionMode | null): ComposerSettings {
  const rows: ComposerSettingsRow[] = [];
  if (menu.model !== null) {
    rows.push({ page: 'model', title: menu.model.name, value: valueText(menu.model) });
  }
  if (menu.effort !== null) {
    rows.push({ page: 'effort', title: menu.effort.name, value: valueText(menu.effort) });
  }
  const account = accountRow(menu);
  if (account !== null) rows.push({ page: 'account', ...account });
  if (mode !== null) {
    const button = modeButton(mode, menu.agentMode);
    rows.push({
      page: 'mode',
      title: _('Permissions'),
      value: button.detail === null ? button.label : `${button.label} · ${button.detail}`,
    });
  }
  if (menu.hasMore) {
    // With no model row above it, "more" than what? The same page, named for what it is then.
    rows.push({ page: 'more', title: menu.model === null ? _('Options') : _('More options'), value: null });
  }
  return { visible: rows.length > 0, rows, label: _('Session settings') };
}
