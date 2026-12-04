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
import { MODEL_CATEGORY } from './config.ts';
import type { ConfigRowControl, ConfigRowSwitch, ConfigRowView } from './config-row.ts';
import type { McpToggle, McpTogglesView } from './mcp-toggles.ts';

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
  agentMode: null,
  hasMore: false,
  label: '',
  detail: null,
  tooltip: '',
  modelOnOwnPage: false,
};

/** The label of the generic button, for an agent whose options carry no model category. */
const genericLabel = () => _('Options');

/** The current value's name, or `null` when nothing is selected (a host policy denied it). */
export function currentName(control: ConfigRowControl): string | null {
  const value = control.selected >= 0 ? control.values[control.selected] : undefined;
  return value ? value.name : null;
}

/**
 * What the mode button says about the agent's own mode: its current name, but **only when it is not the
 * agent's default** (the value id `default`, which Claude uses). "Default" on the button told a person
 * nothing; "Plan" or "Accept edits" does, because it changes what the agent will do.
 */
export function agentModeBadge(control: ConfigRowControl | null): string | null {
  if (control === null || control.selected < 0) return null;
  const value = control.values[control.selected];
  if (value === undefined || value.value.toLowerCase() === 'default') return null;
  return value.name;
}

function toolRow(toggle: McpToggle, selectable: boolean): ComposerToolRow {
  const own = toggle.name === LOTSMAN_SERVER;
  return {
    name: toggle.name,
    title: own ? _('Lotsman tools') : fmt(_('Tools: {name}'), { name: toggle.name }),
    subtitle: selectable ? _('Lets the agent use them in this chat.') : toggle.tooltip,
    on: toggle.on,
    selectable,
    label: toggle.label,
  };
}

export function composerMenu(view: ConfigRowView, mcp: McpTogglesView): ComposerMenu {
  if (!view.visible && !mcp.visible) return NO_COMPOSER_MENU;
  const model = view.controls.find((control) => control.category === MODEL_CATEGORY) ?? null;
  // The effort is only a row under a model button; with no model it is one option among the others.
  const found =
    model === null ? null : (view.controls.find((control) => control.category === EFFORT_CATEGORY) ?? null);
  const effort = found === null ? null : { ...found, name: _('Effort') };
  const agentMode = view.controls.find((control) => control.category === AGENT_MODE_CATEGORY) ?? null;
  const more: ComposerMore = {
    selects: view.controls.filter(
      (control) => control !== model && control !== found && control !== agentMode,
    ),
    switches: view.switches,
    tools: mcp.toggles.map((toggle) => toolRow(toggle, mcp.selectable)),
  };
  const hasMore = more.selects.length + more.switches.length + more.tools.length > 0;
  if (model === null) {
    const label = genericLabel();
    return {
      visible: true,
      model: null,
      effort: null,
      more,
      agentMode,
      hasMore,
      label,
      detail: null,
      tooltip: label,
      modelOnOwnPage: false,
    };
  }
  const label = currentName(model) ?? model.placeholder ?? model.name;
  const detail = effort === null ? null : currentName(effort);
  return {
    visible: true,
    model,
    effort,
    more,
    agentMode,
    hasMore,
    label,
    detail,
    tooltip: detail === null ? `${model.name}: ${label}` : `${model.name}: ${label} · ${detail}`,
    modelOnOwnPage: model.searchable,
  };
}
