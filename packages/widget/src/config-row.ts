/**
 * The config row: the agent's own model, thought level and mode, at the composer's bottom edge.
 *
 * **It is at the composer and not in the header, and the plan says why (plan §5).** What you pick
 * applies to *the next thing you are about to send*, which is where a person looks when picking it; the
 * header already carries the title and Stop; and a 400-entry searchable dropdown is not a header
 * widget. So it sits in the content pane, with the entry — the same place the composer reads for "what
 * is this conversation for".
 *
 * **Inside the composer's card, not in a strip above it, and that cost the per-control captions.**
 * `Composer` packs this widget along the card's bottom edge next to the Send button, which is where
 * every chat surface this window is drawn from puts the model picker. The row therefore has no clamp
 * and no margins of its own — the card is the surface and the composer owns both — and it has room for
 * three controls plus a button only with the captions gone: a `name` label and a 160 px dropdown three
 * times over already filled the 720 px column on its own (measured), so keeping the labels would have
 * wrapped the row to three lines at *every* width rather than only at the phone floor.
 *
 * **So the name moved to the dropdown, where a person and a screen reader can still get at it.** The
 * tooltip names the control and adds the agent's description when it sent one — `core/config-row.ts`
 * signals "it sent none" by making `description` the `name` — and `AccessibleProperty.LABEL` is the
 * name on its own. An unlabelled dropdown with neither would be three anonymous controls, which is the
 * failure no screenshot shows.
 *
 * **`Gtk.DropDown`, not `Adw.DropDown`, and not `Adw.ComboRow`.** There is no `Adw.DropDown` at all,
 * and a `Gtk.DropDown` over a `Gtk.StringList` with a `Gtk.PropertyExpression` is what the 400-entry
 * requirement actually needs: `enableSearch` needs an expression over the row's string or there is
 * nothing to search *for*. `Gtk.DropDown` also hands back an **index**, which is the value-id mapping
 * `core/config-row.ts` exists to own.
 *
 * **A `Gtk.FlowBox` that puts the three controls on one line while they fit, and wraps when they do not.**
 * Each dropdown asks for at most `CONFIG_CONTROL_WIDTH_PX`, so at the 720 px clamp the model, thought
 * level and mode share one line, and narrower they wrap (measured with the real widgets: one line at
 * 720 and 1024, three at 500 and 360, window granted 360) — three side by side at 360 px would leave
 * about 90 px each, an ellipsis with no way to read the model. The row does not raise the window's
 * width floor: `scripts/probes/window-min-width.mjs` measures that the floor is
 * `Adw.NavigationSplitView`'s, not lotsman's content's.
 *
 * **What the cap does not do is make a dropdown narrow.** `Adw.Clamp` caps a *natural* width; the
 * minimum passes straight through, so a clamp around a dropdown whose longest value is 32 characters
 * measures the dropdown's own 287 px (the probe prints both). The row asks for 293 and the floor is
 * 360, so this costs nothing today — but a control that has to fit a narrow pane needs an ellipsis,
 * not a clamp.
 *
 * **Every label that could carry an agent's words says `useMarkup: false` in the constructor.** Not a
 * flag set later: Pango parses on assignment, so a `set_use_markup(false)` after the text is in arrives
 * too late (measured, `css.ts`; the plan §12 lists this as the most likely way a surface becomes the
 * theatre it exists to replace). That is `#caption`, which carries the agent's own refusal sentence.
 * The agent's other words here are value names inside a `Gtk.StringList`, which `Gtk.DropDown` renders
 * through labels of its own that have no markup at all — and `a < b` is a plausible model name.
 *
 * **Rebuilt from the view on every change, never diffed.** The same reason `Composer` and
 * `SessionList` do it: a half-updated row is the shape of the bug, and a rebuilt dropdown is one line
 * of code where a correct diff would be forty. The `isConfigChange` guard is what keeps the rebuild
 * from being an act — see the header of `core/config-row.ts`.
 *
 * **No Apply and no Reset.** One action per control, which is the rule `composer.ts` already states:
 * a control the person must remember to commit is a control that will not be committed.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  configSelection,
  emptyConfigRow,
  isConfigChange,
  modelControl,
  NO_MCP_TOGGLES,
  _,
  fmt,
  type ConfigRowControl,
  type ConfigRowSwitch,
  type ConfigRowView,
  type McpTogglesView,
} from '@lotsman/core';
import { CSS } from './css.ts';

/** Widest a dropdown asks to be; three of them and the Send button fit the content clamp on one line. */
const CONFIG_CONTROL_WIDTH_PX = 150;

export interface ConfigRowOptions {
  /**
   * Called with a control id and a **value id** when a person picks one.
   *
   * The value id and not the dropdown index: `configSelection` does the mapping in core, because an
   * index is only meaningful against the list the widget was built from and the widget is rebuilt on
   * every answer.
   */
  readonly onSelect: (controlId: string, value: string) => void;
  /** A boolean option (switch) was flipped by the person. */
  readonly onSwitch?: (controlId: string, on: boolean) => void;
  /** An MCP server toggle was flipped by the person. */
  readonly onMcpToggle?: (name: string, on: boolean) => void;
}

export class ConfigRow {
  /**
   * Hand this to `Composer`, which packs it along the inside of its card. Starts `visible: false`: a
   * window with no agent must not have a gap where a row would be.
   */
  readonly widget: Gtk.Widget;

  readonly #box: Gtk.Box;
  readonly #flow: Gtk.Box;
  readonly #scroller: Gtk.ScrolledWindow;
  readonly #caption: Gtk.Label;
  readonly #onSelect: (controlId: string, value: string) => void;
  readonly #onSwitch: (controlId: string, on: boolean) => void;
  readonly #onMcpToggle: (name: string, on: boolean) => void;
  #mcp: McpTogglesView = NO_MCP_TOGGLES;
  /**
   * The last view rendered.
   *
   * Held because `notify::selected` fires with a *number* and the guard needs the view it belongs to:
   * `isConfigChange` asks whether this value is the one the agent last reported, and "the last
   * reported" is a fact about the view this widget drew, not about the dropdown that fired.
   */
  #view: ConfigRowView;
  /**
   * True while this widget is writing `selected` itself.
   *
   * **The second of two guards, and the cheap one.** `isConfigChange` answers the substantive question
   * ("is this value the one the agent last reported?"), which is the rule and is tested; this one only
   * knows that the signal came from our own rebuild rather than from a person. Keeping it makes the
   * rebuild silent *by construction* instead of by having every rule about the agent's answer hold at
   * the same time — and it costs one boolean.
   */
  #rendering = false;
  /**
   * The dropdown this widget drew per control id, so a caller can point **at** one.
   *
   * **Rebuilt from scratch in `#render`, because the row is.** Everything here is rebuilt whole on
   * every agent answer (see the header), so a map that outlived a render would name widgets GTK has
   * already collected — and a stale `Gtk.DropDown` asked to pop down is a use-after-free wearing a
   * control's clothes. Holding the widget is also the only thing that makes `openModelDropdown` mean
   * "the dropdown the person sees" rather than "a dropdown we once made".
   */
  readonly #dropdowns = new Map<string, Gtk.DropDown>();

  constructor(options: ConfigRowOptions) {
    this.#onSelect = options.onSelect;
    this.#onSwitch = options.onSwitch ?? (() => {});
    this.#onMcpToggle = options.onMcpToggle ?? (() => {});
    this.#view = emptyConfigRow();

    this.#caption = new Gtk.Label({
      // In the constructor: this label can carry the refusal sentence about an agent's refusal, and
      // Pango parses on assignment.
      useMarkup: false,
      xalign: 0,
      wrap: true,
      label: '',
      cssClasses: ['caption'],
    });

    this.#flow = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      halign: Gtk.Align.START,
    });

    // **No margins and no clamp.** Both used to be here because the row was its own strip in the
    // bottom bar; inside the composer's card the inset is the card's padding and the width cap is the
    // composer's clamp, and a second set of either would be this file holding an opinion about a
    // surface it does not own. `valign: CENTER` so the controls line up with the Send button beside
    // them rather than stretching to its row's height.
    this.#box = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 6,
      valign: Gtk.Align.CENTER,
      hexpand: true,
    });
    // **One scrolling line, not a stack.** At 360 px five controls stacked took half the screen
    // (docs/surface-rules.md: the phone floor is the design width). A horizontal scroller with the
    // vertical policy NEVER keeps the row one control high at every width and lets the rest be swiped.
    this.#scroller = new Gtk.ScrolledWindow({
      hscrollbarPolicy: Gtk.PolicyType.AUTOMATIC,
      vscrollbarPolicy: Gtk.PolicyType.NEVER,
      propagateNaturalHeight: true,
      hexpand: true,
      child: this.#flow,
    });
    this.#scroller.add_css_class(CSS.configScroller);
    this.#box.append(this.#scroller);
    this.#box.append(this.#caption);
    this.widget = this.#box;
  }

  /** A new view. Rendered whole — see the header on why this is not a diff. */
  setView(view: ConfigRowView): void {
    this.#view = view;
    this.#render();
  }

  /**
   * The MCP server toggles. Drawn in the same flow as the dropdowns, so the 360 px floor wraps them
   * with the rest instead of the row growing a second layout.
   */
  setMcpToggles(view: McpTogglesView): void {
    this.#mcp = view;
    this.#render();
  }

  #render(): void {
    // `visible` on the box, because the box **is** the widget the composer lays out. It used to be the
    // clamp around it, for the same reason: hiding something further in leaves the parent allocating
    // space for a row that is not there.
    const shown = this.#view.visible || this.#mcp.visible;
    this.#box.visible = shown;
    if (!shown) {
      this.#caption.label = '';
      this.#caption.visible = false;
      return;
    }
    this.#rendering = true;
    try {
      this.#dropdowns.clear();
      while (this.#flow.get_first_child() !== null) {
        const child = this.#flow.get_first_child();
        if (!child) break;
        this.#flow.remove(child);
      }
      for (const control of this.#view.controls) {
        this.#flow.append(this.#buildControl(control));
      }
      for (const entry of this.#view.switches) {
        this.#flow.append(this.#buildSwitch(entry));
      }
      for (const toggle of this.#mcp.toggles) {
        this.#flow.append(this.#buildMcpToggle(toggle, this.#mcp.selectable));
      }
    } finally {
      this.#rendering = false;
    }
    this.#caption.label = this.#view.error ?? '';
    this.#caption.visible = this.#caption.label !== '';
  }

  /**
   * A boolean option: the name beside a `Gtk.Switch`. The agent's words go in a label created with
   * `useMarkup: false`, like every other label that can carry them.
   */
  #buildSwitch(entry: ConfigRowSwitch): Gtk.Widget {
    // A toggle button named after the option: it is the same width as its name, which is what keeps
    // two switches in the scrolling row, and "on" is the button's pressed state.
    const button = new Gtk.ToggleButton({
      label: entry.name,
      active: entry.on,
      sensitive: entry.selectable,
      valign: Gtk.Align.CENTER,
      tooltipText: entry.description === entry.name ? entry.name : `${entry.name} — ${entry.description}`,
      cssClasses: ['pill', CSS.configControl],
    });
    button.update_property([Gtk.AccessibleProperty.LABEL], [entry.name]);
    button.connect('toggled', () => {
      if (this.#rendering || button.active === entry.on) return;
      this.#onSwitch(entry.id, button.active);
    });
    return button;
  }

  /**
   * One MCP server of the conversation: a toggle button named after the server. A button, not a switch,
   * so the server name is the control and the row stays as narrow as a dropdown. The tooltip is core's
   * sentence, which says why it is disabled when the agent cannot resume.
   */
  #buildMcpToggle(entry: McpTogglesView['toggles'][number], selectable: boolean): Gtk.Widget {
    const button = new Gtk.ToggleButton({
      label: fmt(_('MCP: {name}'), { name: entry.name }),
      active: entry.on,
      sensitive: selectable,
      tooltipText: entry.tooltip,
      valign: Gtk.Align.CENTER,
      cssClasses: ['pill', CSS.configControl],
    });
    button.update_property([Gtk.AccessibleProperty.LABEL], [entry.label]);
    // A flat toggle draws no checked state, so "off" is shown by dimming the name.
    const dim = () =>
      button.active ? button.remove_css_class('dim-label') : button.add_css_class('dim-label');
    dim();
    button.connect('toggled', () => {
      dim();
      if (this.#rendering || button.active === entry.on) return;
      this.#onMcpToggle(entry.name, button.active);
    });
    return button;
  }

  /** One control: a dropdown, clamped so it shares the measure with the others. */
  #buildControl(control: ConfigRowControl): Gtk.Widget {
    const list = new Gtk.StringList();
    // **The placeholder is a real row, because GTK has no unselected state.** Measured on GTK 4.22.5
    // (`scripts/probes/dropdown-no-selection.mjs`): `Gtk.INVALID_LIST_POSITION` written to `selected`
    // is silently kept at `0`, so the dropdown would show the first allowed model as though it were
    // in use — and picking that row would emit nothing, because GTK already considers it selected.
    // Core decides whether there is a placeholder and what it says; here it is appended first and
    // selected, so every value below it is a move and therefore emits.
    if (control.placeholder !== null) list.append(control.placeholder);
    for (const value of control.values) list.append(value.name);

    const dropdown = new Gtk.DropDown({
      model: list,
      // Row 0 is the placeholder exactly when core drew one, which is the same case `selected < 0`
      // marks; otherwise every value sits one row lower than its index in `values`. `#onSelected`
      // hands the row straight back to `configSelection`, which owns that offset.
      selected: control.placeholder === null ? control.selected : control.selected + 1,
      // The expression is what makes search work at all: `Gtk.DropDown`'s search matches against the
      // *model's* strings through this expression, and without it a 400-entry list has a search field
      // that finds nothing. `Gtk.StringObject` is the row type of a `Gtk.StringList` — and the `$gtype`,
      // not the class, because the constructor wants a `GType` and the class is not one in the typings
      // (`Gtk.PropertyExpression.new(this_type: GObject.GType, …)`).
      expression: Gtk.PropertyExpression.new(Gtk.StringObject.$gtype, null, 'string'),
      // Only a long list needs it — 400 model ids cannot be scanned; six effort levels can. The
      // decision is a fact about the data and lives in `core/config.ts`.
      enableSearch: control.searchable,
      sensitive: control.selectable,
      // **Names the control, then describes it.** With no caption beside it this tooltip is where a
      // person reads *which* setting they are about to change, so the name comes first and the
      // agent's description follows it. `core/config-row.ts` sets `description` to the `name` when
      // the agent sent none, which is exactly the case where there is nothing to append.
      tooltipText:
        control.description === control.name ? control.name : `${control.name} — ${control.description}`,
      valign: Gtk.Align.CENTER,
      // `flat`: Adwaita's own name for a control with no raised surface of its own, which is what a
      // dropdown sitting on the composer's card has to be — a bordered button inside a card reads as
      // a second card. The theme keeps the hover and the pressed state, so it is still visibly a
      // control.
      cssClasses: [CSS.configControl],
    });
    // **The one thing a caption was still doing.** An icon-less dropdown announces its *value*, so
    // without this a screen reader reads "claude-opus-5, button" three times with nothing saying
    // which of the three settings it is. The name on its own, not the tooltip's sentence: the
    // description is help text, and an accessible name is a label.
    dropdown.update_property([Gtk.AccessibleProperty.LABEL], [control.name]);

    dropdown.connect('notify::selected', () => this.#onSelected(control, dropdown));
    // Registered here rather than returned, because `#render` throws the reference away and the one
    // caller that needs it later (`openModelDropdown`) cannot be handed a widget from a method whose
    // return value nobody keeps. Keyed by the control id, so the map is read by the same name the rest
    // of the row is.
    this.#dropdowns.set(control.id, dropdown);

    // A long model id would make the dropdown's natural width the line's, and the row would wrap at
    // 720 px with room to spare. The clamp caps what it *asks* for, so the row is one line when the
    // three fit and wraps (`FlowBox`) when they do not; the child still shrinks below the cap.
    // **The name over the value.** A dropdown shows only its value ("Default"), and three of them in
    // a phone-wide row cannot be told apart. The name is the agent's text, so `useMarkup: false`.
    const name = new Gtk.Label({
      label: control.name,
      useMarkup: false,
      xalign: 0,
      ellipsize: Pango.EllipsizeMode.END,
      cssClasses: ['dim-label', CSS.configName],
    });
    const stack = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 0 });
    stack.append(name);
    stack.append(dropdown);
    return new Adw.Clamp({
      child: stack,
      maximumSize: CONFIG_CONTROL_WIDTH_PX,
      tighteningThreshold: CONFIG_CONTROL_WIDTH_PX,
      halign: Gtk.Align.START,
    });
  }

  /**
   * A person picked something. One request, or none — and no queue: the next pick has to wait for the
   * answer, because two sets in flight against one agent's option list is a race nobody can act on.
   *
   * Three refusals before anything goes out, none of them defensive:
   *
   * - `#rendering` — a write from our own rebuild. `isConfigChange` catches those as well; this one is
   *   true by construction.
   * - `isConfigChange` — the value is the one the agent already reported, so a re-selection sends
   *   nothing. This is the rule, and it is what makes the rebuild silent.
   * - `configSelection` — an index that is not on the list resolves to nothing rather than to a value
   *   from another control.
   *
   * The mapping is done **once** here rather than in each of the two checks above, so the row cannot
   * decide about one value and then act on another.
   */
  #onSelected(control: ConfigRowControl, dropdown: Gtk.DropDown): void {
    if (this.#rendering) return;
    const selection = configSelection(this.#view, control.id, dropdown.selected);
    if (!selection) return;
    if (!isConfigChange(this.#view, selection.controlId, selection.value)) return;
    this.#onSelect(selection.controlId, selection.value);
  }

  /**
   * Whether the row has a model dropdown at all — the fact `core/failure.ts`'s `failureAction` needs
   * before it offers a "Choose another model" button.
   *
   * **A getter over the last rendered view, not over the raw options.** The view is what the person
   * sees; a window that answered this from the agent's raw list could offer a button for a control
   * `projectConfigOptions` had dropped, and it would open nothing.
   */
  hasModelControl(): boolean {
    return modelControl(this.#view) !== null;
  }

  /**
   * Pop the model dropdown down. `false` when there is nothing to open.
   *
   * **This is the only way out of the process for "open the dropdown", and the caller is a failure
   * dialog** (`core/failure.ts`'s `'choose-model'`). It does not pick anything: the person still chooses
   * a value, the row still sends the set through `onSelect`, and `isConfigChange` still decides whether
   * that is a change. A dialog that picked a model on the person's behalf would be lotsman holding
   * configuration authority over the agent, which is the "always allow" mistake in different clothes.
   */
  openModelDropdown(): boolean {
    const control = modelControl(this.#view);
    if (control === null) return false;
    const dropdown = this.#dropdowns.get(control.id);
    if (dropdown === undefined) return false;
    activateDropdown(dropdown);
    return true;
  }
}

/**
 * Open a `Gtk.DropDown`'s popover, which is the call a click, Enter and Space all end at.
 *
 * **A cast, and here is why one is the honest answer rather than a workaround.** `gtk_drop_down_activate`
 * is what a press on the control does, and it is **not declared in `node_modules/@girs/gtk-4.0`** — that
 * class block lists `get_model`, `set_selected`, `set_enable_search` and the four factories, and nothing
 * else. The other way in, `gtk_drop_down_get_popup`, is not even introspectable: `typeof dropdown.get_popup`
 * is `undefined` on GTK 4.22.5.
 *
 * **Measured, not assumed:** on a realized dropdown inside a presented `Adw.ApplicationWindow`,
 * `activate()` flips the control's internal `Gtk.Popover` from `visible=false` to `visible=true` on the
 * next main-loop turn (`gjs -m`, `GDK_BACKEND=x11`) — see the sibling probe the AGENTS.md dev-fixtures
 * recipe points at. The alternatives are worse: a second widget for the same value is a second control
 * for one setting, and reaching for the popover by walking `get_first_child()` would make the open depend
 * on GTK's internal child order.
 */
function activateDropdown(dropdown: Gtk.DropDown): void {
  (dropdown as Gtk.DropDown & { activate(): void }).activate();
}
